// Live Growing-Squad Chain Matchmaking via Supabase Realtime (Presence + Broadcast)
// How Bibo works:
//   1. First 2 Bibos meet -> they high-five and form a Squad of 2!
//   2. Together, those 2 Bibos search for & walk to find the 3rd Bibo -> Squad of 3!
//   3. Together, those 3 Bibos find the 4th Bibo -> Squad of 4, and so on infinitely!

import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { haversineDistance } from './geo.js?v=19';

const SUPABASE_URL = 'https://pqrrgnvjocofeazswerw.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_tOu0bXrFAercs9IBDlPWuQ_xqGnFw8i';

const LOBBY_CHANNEL = 'bibo-duo-lobby-v1';

const ADJECTIVES = ['RED', 'GOLD', 'PINE', 'SUN', 'SWIFT', 'BOLD', 'WILD', 'MINT'];
const ANIMALS = ['FOX', 'BEAR', 'OTTER', 'HAWK', 'PANDA', 'LYNX', 'DEER', 'OWL'];

// Distinct cheerful sunlit palette for Bibo #2, #3, #4, #5, #6...
export const SQUAD_COLORS = [
  0xff4d1a, // #1 Orange Bibo (you)
  0x2155cd, // #2 Blue Bibo
  0x1f6e43, // #3 Pine Green Bibo
  0xf4b400, // #4 Sun Gold Bibo
  0xff6b9d, // #5 Sakura Bibo
  0x7c3aed, // #6 Violet Bibo
  0x0ea5a4, // #7 Teal Harbor Bibo
  0xea580c, // #8 Sunset Bibo
];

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
  constructor({
    onStatusChange,
    onMatched,
    onPartnerState,
    onPartnerWave,
    onPartnerLeft,
    onSquadChange,
    onSquadMeetup,
  } = {}) {
    this.onStatusChange = onStatusChange || (() => {});
    this.onMatched = onMatched || (() => {});
    this.onPartnerState = onPartnerState || (() => {});
    this.onPartnerWave = onPartnerWave || (() => {});
    this.onPartnerLeft = onPartnerLeft || (() => {});
    this.onSquadChange = onSquadChange || (() => {});
    this.onSquadMeetup = onSquadMeetup || (() => {});

    this.myId = makePlayerId();
    this.myName = makeCallsign();

    this.client = null;
    this.lobby = null;
    this.room = null;
    this.roomId = null;

    this.status = 'offline'; // 'offline' | 'searching' | 'matched'
    this.mode = null; // 'meetup'
    this.midpoint = null;

    // Current target Bibo we (and our existing squad!) are walking to find next
    this.partner = null; // { id, name, lat, lng, hasGps, heading, steps, orbs, totalOrbs, targetNumber, colorHex, lastSeen }

    // Already-met squadmates marching WITH us (Map<id, member>)
    this.squadMembers = new Map();
    this.metIds = new Set([this.myId]);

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
    this._skippedTargets = new Map(); // id -> expireTs (temporarily skip far-away Bibo after Detour)
    this._heartbeatTimer = null;
    this._lobbyTrackTimer = null;
  }

  /** Total Bibos currently teamed up (1 = solo, 2 = duo, 3 = trio, etc.) */
  get squadSize() {
    return 1 + this.squadMembers.size;
  }

  /** The next Bibo number our squad is searching for / walking to meet (#2, #3, #4...) */
  get nextBiboNumber() {
    return this.squadSize + 1;
  }

  /** Ordered list of already-met squadmates (excluding self) for AR rendering & HUD */
  getSquadFollowers() {
    return Array.from(this.squadMembers.values()).sort((a, b) => (a.order || 2) - (b.order || 2));
  }

  /** Deterministic leader of our current squad (smallest player ID) coordinates lobby invites */
  isSquadLeader() {
    let minId = this.myId;
    for (const id of this.squadMembers.keys()) {
      if (id < minId) minId = id;
    }
    return minId === this.myId;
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
    if (!this.room) return false;
    this.room.send({
      type: 'broadcast',
      event: 'duo_wave',
      payload: {
        from: this.myId,
        name: this.myName,
        squadSize: this.squadSize,
        ts: Date.now(),
      },
    });
    return true;
  }

  /**
   * Called when you physically meet the current target Bibo (<= 20m or final meetup)!
   * Moves them into your growing Squad and immediately resumes searching for Bibo #(N+1)!
   */
  confirmMeetup({ broadcast = true, joinedMember = null } = {}) {
    const newcomer = joinedMember || this.partner;
    if (!newcomer || !newcomer.id || this.metIds.has(newcomer.id)) {
      return null;
    }

    const order = this.squadSize + 1;
    const colorHex =
      newcomer.colorHex || SQUAD_COLORS[(order - 1) % SQUAD_COLORS.length];

    const member = {
      id: newcomer.id,
      name: newcomer.name || `BIBO #${order}`,
      lat: newcomer.lat ?? null,
      lng: newcomer.lng ?? null,
      hasGps: Boolean(newcomer.hasGps),
      heading: newcomer.heading || 0,
      steps: newcomer.steps || 0,
      orbs: newcomer.orbs || 0,
      totalOrbs: newcomer.totalOrbs || 0,
      order,
      colorHex,
      joinedAt: Date.now(),
      lastSeen: Date.now(),
    };

    this.squadMembers.set(member.id, member);
    this.metIds.add(member.id);

    // If the newcomer was our current target, clear target so we can hunt for Bibo #(N+1)!
    if (this.partner && this.partner.id === member.id) {
      this.partner = null;
    }

    if (broadcast && this.room) {
      this.room.send({
        type: 'broadcast',
        event: 'squad_meetup',
        payload: {
          by: this.myId,
          byName: this.myName,
          joinedId: member.id,
          joinedName: member.name,
          squadSize: this.squadSize,
          members: this._serializeSquadList(),
          ts: Date.now(),
        },
      });
    }

    this._pendingInviteTo = null;
    this._setStatus('searching');
    this._trackLobbyPresence();
    this.onSquadChange(this.getSquadFollowers(), this.squadSize);

    // Kick off lobby scan right away so Squad of 2 finds Bibo #3, Squad of 3 finds #4, etc.!
    setTimeout(() => {
      if (this.status === 'searching') {
        this._tryMatchFromLobby();
      }
    }, 800);

    return member;
  }

  /**
   * Manually resume searching for the next Bibo in the chain (e.g. clicking "Find Bibo #3 →").
   */
  searchForNextBibo() {
    if (this.status === 'offline') return;
    if (this.partner && !this.metIds.has(this.partner.id)) {
      // Already matched with a live target!
      return;
    }
    this._pendingInviteTo = null;
    this._setStatus('searching');
    this._trackLobbyPresence();
    this._tryMatchFromLobby();
  }

  /**
   * DETOUR: Switch away from a far-away Bibo and immediately search for the NEAREST live Bibo
   * from the player's current GPS location right now!
   */
  async detourToNearest(snapshot = {}) {
    Object.assign(this._mySnapshot, snapshot);
    const prevPartner = this.partner;
    const prevName = prevPartner ? prevPartner.name : null;

    if (this.status === 'offline' || !this.lobby) {
      return { found: false, offline: true, prevName };
    }

    // Temporarily skip the far-away Bibo we just detoured away from (25s cooldown)
    if (prevPartner && prevPartner.id) {
      this._skippedTargets.set(prevPartner.id, Date.now() + 25000);
    }

    // Let the previous target (or squad) know we're re-targeting from a new location
    if (this.room && prevPartner) {
      try {
        this.room.send({
          type: 'broadcast',
          event: 'squad_detour',
          payload: {
            from: this.myId,
            name: this.myName,
            oldTargetId: prevPartner.id,
            ts: Date.now(),
          },
        });
      } catch {
        // ignore
      }
    }

    // If we were solo (no met squadmates yet), leave the old 1-on-1 room cleanly
    if (this.squadMembers.size === 0 && this.room) {
      try {
        await this.client.removeChannel(this.room);
      } catch {
        // ignore
      }
      this.room = null;
      this.roomId = null;
    }

    this.partner = null;
    this._pendingInviteTo = null;
    this._setStatus('searching');
    await this._trackLobbyPresence();

    const scan = this._tryMatchFromLobby({ forceInvite: true });
    return {
      found: Boolean(scan && scan.found),
      candidate: scan ? scan.candidate : null,
      distanceMeters: scan ? scan.distanceMeters : null,
      prevName,
      offline: false,
    };
  }

  _serializeSquadList() {
    const list = [
      {
        id: this.myId,
        name: this.myName,
        order: 1,
        colorHex: SQUAD_COLORS[0],
        lat: this._mySnapshot.hasGps ? this._mySnapshot.lat : null,
        lng: this._mySnapshot.hasGps ? this._mySnapshot.lng : null,
        hasGps: Boolean(this._mySnapshot.hasGps),
      },
    ];
    for (const m of this.getSquadFollowers()) {
      list.push({
        id: m.id,
        name: m.name,
        order: m.order,
        colorHex: m.colorHex,
        lat: m.lat,
        lng: m.lng,
        hasGps: m.hasGps,
      });
    }
    return list;
  }

  _mergeSquadRoster(members = []) {
    let changed = false;
    for (const m of members) {
      if (!m || !m.id || m.id === this.myId) continue;
      if (!this.squadMembers.has(m.id)) {
        const order = this.squadSize + 1;
        this.squadMembers.set(m.id, {
          id: m.id,
          name: m.name || `BIBO #${order}`,
          lat: m.lat ?? null,
          lng: m.lng ?? null,
          hasGps: Boolean(m.hasGps),
          heading: 0,
          steps: 0,
          orbs: 0,
          totalOrbs: 0,
          order,
          colorHex: m.colorHex || SQUAD_COLORS[(order - 1) % SQUAD_COLORS.length],
          joinedAt: Date.now(),
          lastSeen: Date.now(),
        });
        this.metIds.add(m.id);
        changed = true;
      }
    }
    if (changed) {
      this.onSquadChange(this.getSquadFollowers(), this.squadSize);
    }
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

    // Refresh lobby presence periodically while searching so GPS lock & squadSize propagate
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
        squadSize: this.squadSize,
        isLeader: this.isSquadLeader(),
        roomId: this.roomId || null,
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

  _tryMatchFromLobby({ forceInvite = false } = {}) {
    if (this.status !== 'searching' || !this.lobby) return { found: false };
    // Only the Squad Leader initiates invites so Squad #1+#2 never splits into two separate hunts!
    if (!this.isSquadLeader()) return { found: false };

    const now = Date.now();
    // Prune expired Detour skip cooldowns
    for (const [id, exp] of this._skippedTargets.entries()) {
      if (exp <= now) this._skippedTargets.delete(id);
    }

    const state = this.lobby.presenceState();
    const candidates = [];
    for (const entries of Object.values(state)) {
      for (const p of entries) {
        if (!p || !p.id || p.id === this.myId) continue;
        if (this.metIds.has(p.id)) continue; // Already in our squad!
        if (this._skippedTargets.has(p.id)) continue; // Recently detoured away from this far Bibo
        if (p.status !== 'searching') continue;
        // Only target solo players or another squad's leader so we don't invite non-leader followers
        if (p.squadSize > 1 && p.isLeader === false) continue;
        candidates.push(p);
      }
    }
    if (candidates.length === 0) return { found: false };

    // Sort strictly by closest real-GPS peer from user's CURRENT location!
    const myPos = this._mySnapshot;
    candidates.sort((a, b) => {
      const da = myPos.hasGps && a.hasGps ? haversineDistance(myPos, a) : 1e9;
      const db = myPos.hasGps && b.hasGps ? haversineDistance(myPos, b) : 1e9;
      return da - db;
    });

    const target = candidates[0];
    const targetSize = Number(target.squadSize) || 1;
    const distanceMeters =
      myPos.hasGps && target.hasGps ? haversineDistance(myPos, target) : null;

    // Larger squad leads the invite; tie-break by smaller ID (or immediate on explicit Detour!)
    const shouldInitiate =
      forceInvite ||
      this.squadSize > targetSize ||
      (this.squadSize === targetSize && this.myId < target.id);

    if (shouldInitiate) {
      if (!forceInvite && this._pendingInviteTo === target.id && now - this._pendingInviteAt < 2800) {
        return { found: true, candidate: target, distanceMeters };
      }
      this._pendingInviteTo = target.id;
      this._pendingInviteAt = now;

      const mode = 'meetup';
      // Reuse our existing squad room so Bibo #3, #4, #5... join the exact same live squad room!
      const roomId =
        this.roomId ||
        `${this.myId.slice(0, 5)}-${target.id.slice(0, 5)}-${now.toString(36).slice(-4)}`;

      this.lobby.send({
        type: 'broadcast',
        event: 'duo_invite',
        payload: {
          to: target.id,
          from: this.myId,
          fromName: this.myName,
          fromSquadSize: this.squadSize,
          fromSquadMembers: this._serializeSquadList(),
          fromLat: myPos.hasGps ? myPos.lat : null,
          fromLng: myPos.hasGps ? myPos.lng : null,
          fromHasGps: Boolean(myPos.hasGps),
          roomId,
          mode,
          targetNumber: this.nextBiboNumber,
        },
      });
    }

    return { found: true, candidate: target, distanceMeters };
  }

  async _handleInvite(payload) {
    if (!payload || payload.to !== this.myId || this.status !== 'searching') return;
    if (this.metIds.has(payload.from)) return;

    const myPos = this._mySnapshot;
    const fromSquadSize = Number(payload.fromSquadSize) || 1;

    // Accept invite and enter the squad's shared room
    this.lobby.send({
      type: 'broadcast',
      event: 'duo_accept',
      payload: {
        to: payload.from,
        from: this.myId,
        fromName: this.myName,
        fromSquadSize: this.squadSize,
        fromLat: myPos.hasGps ? myPos.lat : null,
        fromLng: myPos.hasGps ? myPos.lng : null,
        fromHasGps: Boolean(myPos.hasGps),
        roomId: payload.roomId,
        mode: 'meetup',
      },
    });

    await this._enterSquadRoom({
      roomId: payload.roomId,
      mode: 'meetup',
      partnerId: payload.from,
      partnerName: payload.fromName || 'EXPLORER',
      partnerSquadSize: fromSquadSize,
      partnerLat: typeof payload.fromLat === 'number' ? payload.fromLat : null,
      partnerLng: typeof payload.fromLng === 'number' ? payload.fromLng : null,
      partnerHasGps: Boolean(payload.fromHasGps),
      targetNumber: payload.targetNumber || this.nextBiboNumber,
    });
  }

  async _handleAccept(payload) {
    if (!payload || payload.to !== this.myId || this.status !== 'searching') return;
    if (this.metIds.has(payload.from)) return;
    this._pendingInviteTo = null;

    const targetNumber = this.nextBiboNumber;

    await this._enterSquadRoom({
      roomId: payload.roomId,
      mode: 'meetup',
      partnerId: payload.from,
      partnerName: payload.fromName || 'EXPLORER',
      partnerSquadSize: Number(payload.fromSquadSize) || 1,
      partnerLat: typeof payload.fromLat === 'number' ? payload.fromLat : null,
      partnerLng: typeof payload.fromLng === 'number' ? payload.fromLng : null,
      partnerHasGps: Boolean(payload.fromHasGps),
      targetNumber,
    });

    // Notify all existing squadmates in the shared room so everyone walks to Bibo #3/#4 together!
    if (this.room && this.squadMembers.size > 0) {
      this.room.send({
        type: 'broadcast',
        event: 'squad_next_target',
        payload: {
          from: this.myId,
          target: this.partner,
          targetNumber,
          ts: Date.now(),
        },
      });
    }
  }

  async _enterSquadRoom({
    roomId,
    mode,
    partnerId,
    partnerName,
    partnerSquadSize = 1,
    partnerLat = null,
    partnerLng = null,
    partnerHasGps = false,
    targetNumber = 2,
  }) {
    const colorHex = SQUAD_COLORS[(Math.max(2, targetNumber) - 1) % SQUAD_COLORS.length];

    this.mode = mode || 'meetup';
    this.midpoint = null;
    this.partner = {
      id: partnerId,
      name: partnerName,
      squadSize: partnerSquadSize,
      targetNumber,
      colorHex,
      lat: partnerLat,
      lng: partnerLng,
      hasGps: Boolean(partnerHasGps && typeof partnerLat === 'number' && typeof partnerLng === 'number'),
      heading: 0,
      steps: 0,
      orbs: 0,
      totalOrbs: 0,
      lastSeen: Date.now(),
    };

    const sameRoom = this.room && this.roomId === roomId;
    if (!sameRoom) {
      if (this.room) {
        try {
          await this.client.removeChannel(this.room);
        } catch {
          // ignore
        }
        this.room = null;
      }

      this.roomId = roomId;
      const ch = this.client.channel(`bibo-duo-room-${roomId}`, {
        config: {
          presence: { key: this.myId },
          broadcast: { self: false },
        },
      });

      ch.on('broadcast', { event: 'duo_state' }, ({ payload }) => {
        if (!payload || payload.id === this.myId) return;
        // Update either our current distant target OR one of our marching squadmates!
        if (this.partner && payload.id === this.partner.id) {
          this.partner = {
            ...this.partner,
            ...payload,
            lastSeen: Date.now(),
          };
          this.onPartnerState(this.partner, this.mode);
        } else if (this.squadMembers.has(payload.id)) {
          const prev = this.squadMembers.get(payload.id);
          this.squadMembers.set(payload.id, {
            ...prev,
            ...payload,
            lastSeen: Date.now(),
          });
        }
      });

      ch.on('broadcast', { event: 'duo_wave' }, ({ payload }) => {
        if (!payload || payload.from === this.myId) return;
        this.onPartnerWave(payload);
      });

      // Handle a peer detouring to a nearer Bibo from their new location
      ch.on('broadcast', { event: 'squad_detour' }, ({ payload }) => {
        if (!payload || payload.from === this.myId) return;
        if (this.partner && (payload.from === this.partner.id || payload.oldTargetId === this.partner.id)) {
          this._onCurrentTargetLeft();
        }
      });

      // Squad Leader announces Bibo #3, #4, #5... to all existing squadmates!
      ch.on('broadcast', { event: 'squad_next_target' }, ({ payload }) => {
        if (!payload || !payload.target || payload.target.id === this.myId) return;
        if (this.metIds.has(payload.target.id)) return;
        this.partner = {
          ...payload.target,
          lastSeen: Date.now(),
        };
        this._setStatus('matched');
        this._trackLobbyPresence();
        this.onMatched({
          roomId: this.roomId,
          mode: this.mode,
          midpoint: null,
          partner: this.partner,
          squadSize: this.squadSize,
          targetNumber: payload.targetNumber || this.nextBiboNumber,
        });
      });

      // Sync meetup across the entire squad + newly arrived Bibo!
      ch.on('broadcast', { event: 'squad_meetup' }, ({ payload }) => {
        if (!payload) return;
        if (Array.isArray(payload.members)) {
          this._mergeSquadRoster(payload.members);
        }
        // If our current target just joined the squad, trigger local meetup confirmation too!
        if (this.partner && (this.partner.id === payload.joinedId || this.partner.id === payload.by)) {
          const joined = this.confirmMeetup({ broadcast: false });
          if (joined) {
            this.onSquadMeetup({
              member: joined,
              squadSize: this.squadSize,
              nextBiboNumber: this.nextBiboNumber,
            });
          }
        }
      });

      ch.on('presence', { event: 'leave' }, ({ key }) => {
        if (this.partner && key === this.partner.id) {
          this._onCurrentTargetLeft();
        } else if (this.squadMembers.has(key)) {
          const left = this.squadMembers.get(key);
          this.squadMembers.delete(key);
          this.metIds.delete(key);
          this.onSquadChange(this.getSquadFollowers(), this.squadSize);
          this._trackLobbyPresence();
          this.onPartnerLeft(left?.name || 'Squadmate', { wasSquadmate: true });
        }
      });

      this.room = ch;
      ch.subscribe(async (state) => {
        if (state === 'SUBSCRIBED') {
          await ch.track({ id: this.myId, name: this.myName, squadSize: this.squadSize });
          this._broadcastMyState();
        }
      });
    } else {
      this._broadcastMyState();
    }

    this._setStatus('matched');
    this._trackLobbyPresence();

    this.onMatched({
      roomId: this.roomId,
      mode: this.mode,
      midpoint: this.midpoint,
      partner: this.partner,
      squadSize: this.squadSize,
      targetNumber,
    });
  }

  _broadcastMyState() {
    if (!this.room) return;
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
    if (!this.room) return;
    this._broadcastMyState();

    const now = Date.now();
    // If current target goes silent for 16s, gracefully search for another next Bibo
    // while KEEPING all already-met squadmates intact!
    if (this.status === 'matched' && this.partner && now - this.partner.lastSeen > 16000) {
      this._onCurrentTargetLeft();
    }
  }

  async _onCurrentTargetLeft() {
    const prevName = this.partner ? this.partner.name : 'Explorer';
    this.partner = null;
    this._pendingInviteTo = null;

    // Only close the room if we have no squadmates left; otherwise keep the squad room alive!
    if (this.squadMembers.size === 0 && this.room) {
      try {
        await this.client.removeChannel(this.room);
      } catch {
        // ignore
      }
      this.room = null;
      this.roomId = null;
    }

    this._setStatus('searching');
    this._trackLobbyPresence();
    this.onPartnerLeft(prevName, { wasSquadmate: false });
  }

  _setStatus(next) {
    this.status = next;
    this.onStatusChange(next, this.partner, this.mode, this.squadSize);
  }
}

/**
 * Lightweight live presence counter for the title screen.
 * Tracks with status: 'lobby' so browsing players are counted live without ever being
 * matched into active AR walks, and cleans up cleanly when START RUN is tapped!
 */
export function observeLiveBiboCount(onUpdate) {
  let active = true;
  let client = null;
  let channel = null;
  const viewerId = `v-${makePlayerId()}`;

  const computeAndEmit = () => {
    if (!active || !channel) return;
    const state = channel.presenceState();
    const uniqueIds = new Set();
    let walkingCount = 0;

    for (const [key, entries] of Object.entries(state)) {
      if (!Array.isArray(entries) || entries.length === 0) continue;
      const latest = entries[entries.length - 1];
      const pid = (latest && latest.id) || key;
      uniqueIds.add(pid);
      if (latest && (latest.status === 'searching' || latest.status === 'matched')) {
        walkingCount += 1;
      }
    }

    const liveCount = Math.max(1, uniqueIds.size);
    try {
      onUpdate({ liveCount, walkingCount });
    } catch {
      // ignore listener errors
    }
  };

  try {
    client = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
      realtime: {
        params: { eventsPerSecond: 4 },
      },
    });

    channel = client.channel(LOBBY_CHANNEL, {
      config: {
        presence: { key: viewerId },
      },
    });

    channel.on('presence', { event: 'sync' }, computeAndEmit);
    channel.on('presence', { event: 'join' }, computeAndEmit);
    channel.on('presence', { event: 'leave' }, computeAndEmit);

    channel.subscribe(async (state) => {
      if (!active) return;
      if (state === 'SUBSCRIBED') {
        try {
          await channel.track({
            id: viewerId,
            status: 'lobby',
            ts: Date.now(),
          });
        } catch {
          // ignore transient track errors
        }
        computeAndEmit();
      }
    });
  } catch (err) {
    console.warn('[LiveBiboCount] Could not subscribe:', err);
  }

  return async () => {
    if (!active) return;
    active = false;
    if (client && channel) {
      try {
        await channel.untrack();
        await client.removeChannel(channel);
      } catch {
        // ignore
      }
    }
    channel = null;
    client = null;
  };
}
