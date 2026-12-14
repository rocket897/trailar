// Live 2-Player Stranger Duo Matchmaking via Supabase Realtime (Presence + Broadcast)
// Zero links, zero login — open the game and automatically pair with another live Explorer!
// Orange Bibo always leads you along the trail directly to Blue Bibo (your matched partner).

import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { haversineDistance } from './geo.js?v=19';

const SUPABASE_URL = 'https://pqrrgnvjocofeazswerw.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_tOu0bXrFAercs9IBDlPWuQ_xqGnFw8i';

const LOBBY_CHANNEL = 'bibo-duo-lobby-v1';

const ADJECTIVES = ['RED', 'GOLD', 'PINE', 'SUN', 'SWIFT', 'BOLD', 'WILD', 'MINT'];
const ANIMALS = ['FOX', 'BEAR', 'OTTER', 'HAWK', 'PANDA', 'LYNX', 'DEER', 'OWL'];

function makePlayerId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().slice(0, 12);
  }
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

function makeCallsign() {
  const adj = ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)];
  const ani = ANIMALS[Math.floor(Math.random() * ANIMALS.length)];
  return `${adj} ${ani}`;
}

export class DuoMatchmaker {
  constructor({ onStatusChange, onMatched, onPartnerState, onPartnerWave, onPartnerLeft } = {}) {
    this.onStatusChange = onStatusChange || (() => {});
    this.onMatched = onMatched || (() => {});
    this.onPartnerState = onPartnerState || (() => {});
    this.onPartnerWave = onPartnerWave || (() => {});
    this.onPartnerLeft = onPartnerLeft || (() => {});

    this.myId = makePlayerId();
    this.myName = makeCallsign();

    this.client = null;
    this.lobby = null;
    this.room = null;
    this.roomId = null;

    this.status = 'offline'; // 'offline' | 'searching' | 'matched'
    this.mode = null; // 'rendezvous' | 'coop'
    this.midpoint = null;

    this.partner = null; // { id, name, lat, lng, hasGps, heading, steps, orbs, totalOrbs, lastSeen }
    this._mySnapshot = {
      lat: 0,
      lng: 0,
      hasGps: false,
      heading: 0,
      steps: 0,
      orbs: 0,
      totalOrbs: 0,
    };

    this._pendingInviteTo = null;
    this._pendingInviteAt = 0;
    this._heartbeatTimer = null;
    this._lobbyTrackTimer = null;
  }

  async start(initialSnapshot = {}) {
    if (this.status !== 'offline') return;
    Object.assign(this._mySnapshot, initialSnapshot);

    try {
      this.client = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
        realtime: {
          params: { eventsPerSecond: 10 },
        },
      });

      this._setStatus('searching');
      await this._joinLobby();

      // Periodic state sync + stale partner watchdog
      this._heartbeatTimer = setInterval(() => this._tickHeartbeat(), 1200);
    } catch (err) {
      console.warn('[DuoMatch] Failed to connect:', err);
      this._setStatus('offline');
    }
  }

  updateMyState(snapshot) {
    Object.assign(this._mySnapshot, snapshot);
  }

  sendWave() {
    if (this.status !== 'matched' || !this.room) return false;
    this.room.send({
      type: 'broadcast',
      event: 'duo_wave',
      payload: { from: this.myId, name: this.myName, ts: Date.now() },
    });
    return true;
  }

  async _joinLobby() {
    if (this.lobby) {
      try {
        await this.client.removeChannel(this.lobby);
      } catch {
        // ignore
      }
      this.lobby = null;
    }

    const ch = this.client.channel(LOBBY_CHANNEL, {
      config: {
        presence: { key: this.myId },
        broadcast: { self: false },
      },
    });

    ch.on('presence', { event: 'sync' }, () => {
      if (this.status === 'searching') {
        this._tryMatchFromLobby();
      }
    });

    ch.on('broadcast', { event: 'duo_invite' }, ({ payload }) => {
      this._handleInvite(payload);
    });

    ch.on('broadcast', { event: 'duo_accept' }, ({ payload }) => {
      this._handleAccept(payload);
    });

    this.lobby = ch;

    await new Promise((resolve) => {
      ch.subscribe(async (state) => {
        if (state === 'SUBSCRIBED') {
          await this._trackLobbyPresence();
          this._tryMatchFromLobby();
          resolve();
        }
      });
    });

    // Refresh lobby presence periodically while searching so GPS lock propagates
    clearInterval(this._lobbyTrackTimer);
    this._lobbyTrackTimer = setInterval(() => {
      if (this.status === 'searching') {
        this._trackLobbyPresence();
        this._tryMatchFromLobby();
      }
    }, 3500);
  }

  async _trackLobbyPresence() {
    if (!this.lobby) return;
    try {
      await this.lobby.track({
        id: this.myId,
        name: this.myName,
        status: this.status,
        lat: Number((this._mySnapshot.lat || 0).toFixed(5)),
        lng: Number((this._mySnapshot.lng || 0).toFixed(5)),
        hasGps: Boolean(this._mySnapshot.hasGps),
        steps: this._mySnapshot.steps || 0,
        ts: Date.now(),
      });
    } catch {
      // ignore transient track errors
    }
  }

  _tryMatchFromLobby() {
    if (this.status !== 'searching' || !this.lobby) return;

    const state = this.lobby.presenceState();
    const candidates = [];
    for (const entries of Object.values(state)) {
      for (const p of entries) {
        if (!p || !p.id || p.id === this.myId) continue;
        if (p.status !== 'searching') continue;
        candidates.push(p);
      }
    }
    if (candidates.length === 0) return;

    // Sort closest real-GPS peer first
    const myPos = this._mySnapshot;
    candidates.sort((a, b) => {
      const da = myPos.hasGps && a.hasGps ? haversineDistance(myPos, a) : 1e9;
      const db = myPos.hasGps && b.hasGps ? haversineDistance(myPos, b) : 1e9;
      return da - db;
    });

    const target = candidates[0];

    // Deterministic initiator: smaller ID sends the invite to avoid dual-room races
    if (this.myId < target.id) {
      const now = Date.now();
      if (this._pendingInviteTo === target.id && now - this._pendingInviteAt < 2800) {
        return;
      }
      this._pendingInviteTo = target.id;
      this._pendingInviteAt = now;

      const mode = 'meetup';
      const roomId = `${this.myId.slice(0, 5)}-${target.id.slice(0, 5)}-${now.toString(36).slice(-4)}`;
      this.lobby.send({
        type: 'broadcast',
        event: 'duo_invite',
        payload: {
          to: target.id,
          from: this.myId,
          fromName: this.myName,
          fromLat: myPos.hasGps ? myPos.lat : null,
          fromLng: myPos.hasGps ? myPos.lng : null,
          fromHasGps: Boolean(myPos.hasGps),
          roomId,
          mode,
        },
      });
    }
  }

  async _handleInvite(payload) {
    if (!payload || payload.to !== this.myId || this.status !== 'searching') return;

    const myPos = this._mySnapshot;
    // Accept invite and enter the shared Duo room
    this.lobby.send({
      type: 'broadcast',
      event: 'duo_accept',
      payload: {
        to: payload.from,
        from: this.myId,
        fromName: this.myName,
        fromLat: myPos.hasGps ? myPos.lat : null,
        fromLng: myPos.hasGps ? myPos.lng : null,
        fromHasGps: Boolean(myPos.hasGps),
        roomId: payload.roomId,
        mode: 'meetup',
      },
    });

    await this._enterDuoRoom({
      roomId: payload.roomId,
      mode: 'meetup',
      partnerId: payload.from,
      partnerName: payload.fromName || 'EXPLORER',
      partnerLat: typeof payload.fromLat === 'number' ? payload.fromLat : null,
      partnerLng: typeof payload.fromLng === 'number' ? payload.fromLng : null,
      partnerHasGps: Boolean(payload.fromHasGps),
    });
  }

  async _handleAccept(payload) {
    if (!payload || payload.to !== this.myId || this.status !== 'searching') return;
    this._pendingInviteTo = null;

    await this._enterDuoRoom({
      roomId: payload.roomId,
      mode: 'meetup',
      partnerId: payload.from,
      partnerName: payload.fromName || 'EXPLORER',
      partnerLat: typeof payload.fromLat === 'number' ? payload.fromLat : null,
      partnerLng: typeof payload.fromLng === 'number' ? payload.fromLng : null,
      partnerHasGps: Boolean(payload.fromHasGps),
    });
  }

  async _enterDuoRoom({
    roomId,
    mode,
    partnerId,
    partnerName,
    partnerLat = null,
    partnerLng = null,
    partnerHasGps = false,
  }) {
    if (this.room) {
      try {
        await this.client.removeChannel(this.room);
      } catch {
        // ignore
      }
      this.room = null;
    }

    this.roomId = roomId;
    this.mode = mode || 'meetup';
    this.midpoint = null;
    this.partner = {
      id: partnerId,
      name: partnerName,
      lat: partnerLat,
      lng: partnerLng,
      hasGps: Boolean(partnerHasGps && typeof partnerLat === 'number' && typeof partnerLng === 'number'),
      heading: 0,
      steps: 0,
      orbs: 0,
      totalOrbs: 0,
      lastSeen: Date.now(),
    };

    this._setStatus('matched');
    this._trackLobbyPresence();

    const ch = this.client.channel(`bibo-duo-room-${roomId}`, {
      config: {
        presence: { key: this.myId },
        broadcast: { self: false },
      },
    });

    ch.on('broadcast', { event: 'duo_state' }, ({ payload }) => {
      if (!payload || payload.id === this.myId) return;
      this.partner = {
        ...this.partner,
        ...payload,
        lastSeen: Date.now(),
      };
      this.onPartnerState(this.partner, this.mode);
    });

    ch.on('broadcast', { event: 'duo_wave' }, ({ payload }) => {
      if (!payload || payload.from === this.myId) return;
      this.onPartnerWave(payload);
    });

    ch.on('presence', { event: 'leave' }, ({ key }) => {
      if (this.partner && key === this.partner.id) {
        this._leaveDuoAndSearch();
      }
    });

    this.room = ch;
    ch.subscribe(async (state) => {
      if (state === 'SUBSCRIBED') {
        await ch.track({ id: this.myId, name: this.myName });
        this._broadcastMyState();
      }
    });

    this.onMatched({
      roomId: this.roomId,
      mode: this.mode,
      midpoint: this.midpoint,
      partner: this.partner,
    });
  }

  _broadcastMyState() {
    if (this.status !== 'matched' || !this.room) return;
    this.room.send({
      type: 'broadcast',
      event: 'duo_state',
      payload: {
        id: this.myId,
        name: this.myName,
        lat: this._mySnapshot.lat,
        lng: this._mySnapshot.lng,
        hasGps: this._mySnapshot.hasGps,
        heading: Math.round(this._mySnapshot.heading || 0),
        steps: this._mySnapshot.steps || 0,
        orbs: this._mySnapshot.orbs || 0,
        totalOrbs: this._mySnapshot.totalOrbs || 0,
      },
    });
  }

  _tickHeartbeat() {
    if (this.status !== 'matched') return;
    this._broadcastMyState();

    // If partner goes silent for 16s, gracefully return to searching
    if (this.partner && Date.now() - this.partner.lastSeen > 16000) {
      this._leaveDuoAndSearch();
    }
  }

  async _leaveDuoAndSearch() {
    const prevName = this.partner ? this.partner.name : 'Partner';
    if (this.room) {
      try {
        await this.client.removeChannel(this.room);
      } catch {
        // ignore
      }
      this.room = null;
    }
    this.roomId = null;
    this.mode = null;
    this.midpoint = null;
    this.partner = null;
    this._pendingInviteTo = null;

    this._setStatus('searching');
    this._trackLobbyPresence();
    this.onPartnerLeft(prevName);
  }

  _setStatus(next) {
    this.status = next;
    this.onStatusChange(next, this.partner, this.mode);
  }
}
