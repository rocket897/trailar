// Privacy-First Golden Beacon Matchmaking via Supabase Realtime (Presence + Broadcast)
//
// PRIVACY & SAFETY ARCHITECTURE:
//   - NEVER transmits a player's exact GPS coordinates to other players (not in lobby, NOT even in rooms!).
//   - Public lobby shares ONLY coarse ~2.2 km neighborhood grid cells to find nearby explorers.
//   - Matched explorers both walk toward a shared PUBLIC GOLDEN BEACON landmark (park/plaza/café/crossing).
//   - Room updates share ONLY coarse distance bands ("150–300 m"), general direction ("Northeast"),
//     and boolean arrival status at the public Golden Beacon.
//   - Requires MUTUAL CONSENT before activating a Golden Beacon walk.
//   - Includes ephemeral session IDs, rate limiting, persistent block/report, and 20-min auto-expiry.

import {
  bearingDeg,
  bearingToGeneralDirection,
  findPublicGoldenBeacon,
  formatCoarseDistanceBand,
  haversineDistance,
} from './geo.js?v=47';

const SUPABASE_URL = 'https://pqrrgnvjocofeazswerw.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_tOu0bXrFAercs9IBDlPWuQ_xqGnFw8i';
const SUPABASE_ESM_URL = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';

let _supabaseCreateClientPromise = null;
async function loadCreateClient() {
  if (!_supabaseCreateClientPromise) {
    _supabaseCreateClientPromise = import(SUPABASE_ESM_URL)
      .then((mod) => mod.createClient)
      .catch((err) => {
        _supabaseCreateClientPromise = null;
        throw err;
      });
  }
  return _supabaseCreateClientPromise;
}

const LOBBY_CHANNEL = 'bibo-duo-lobby-v1';
const BLOCKLIST_STORAGE_KEY = 'bibo_blocked_peers_v1';
const REPORTS_STORAGE_KEY = 'bibo_safety_reports_v1';

const MAX_MATCH_DISTANCE_METERS = 5000; // Local walkable radius (<= 5 km)
const BEACON_ARRIVAL_RADIUS_M = 25; // Must be within 25m of the PUBLIC Golden Beacon
const DETOUR_SKIP_MS = 30000;
const INVITE_LOCK_MS = 4500;
const CONSENT_TTL_MS = 35000; // Mutual consent prompt expires automatically after 35s
const BEACON_SESSION_TTL_MS = 20 * 60 * 1000; // Beacon sharing auto-expires after 20 minutes!

// Rate limits
const MIN_INVITE_INTERVAL_MS = 4000;
const MAX_INVITES_PER_5MIN = 12;
const MIN_WAVE_INTERVAL_MS = 2500;
const MIN_DETOUR_INTERVAL_MS = 4000;

const ADJECTIVES = ['RED', 'GOLD', 'PINE', 'SUN', 'SWIFT', 'BOLD', 'WILD', 'MINT'];
const ANIMALS = ['FOX', 'BEAR', 'OTTER', 'HAWK', 'PANDA', 'LYNX', 'DEER', 'OWL'];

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

/**
 * Coarse ~2.2 km neighborhood grid cell (0.02 deg) — NEVER reveals exact street or home!
 */
function coarsenCoord(val) {
  if (typeof val !== 'number' || !Number.isFinite(val)) return null;
  return Math.round(val * 50) / 50;
}

function makeEphemeralId() {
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

function loadBlockedSet() {
  try {
    const raw = localStorage.getItem(BLOCKLIST_STORAGE_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return new Set(Array.isArray(arr) ? arr : []);
  } catch {
    return new Set();
  }
}

function saveBlockedSet(set) {
  try {
    localStorage.setItem(BLOCKLIST_STORAGE_KEY, JSON.stringify(Array.from(set).slice(-200)));
  } catch {
    // ignore storage errors
  }
}

function appendSafetyReport(entry) {
  try {
    const raw = localStorage.getItem(REPORTS_STORAGE_KEY);
    const list = raw ? JSON.parse(raw) : [];
    list.push(entry);
    localStorage.setItem(REPORTS_STORAGE_KEY, JSON.stringify(list.slice(-50)));
  } catch {
    // ignore
  }
}

export class DuoMatchmaker {
  constructor({
    onStatusChange,
    onBeaconProposal,
    onMatched,
    onPartnerState,
    onPartnerWave,
    onPartnerLeft,
    onSquadChange,
    onSquadMeetup,
  } = {}) {
    this.onStatusChange = onStatusChange || (() => {});
    this.onBeaconProposal = onBeaconProposal || (() => {});
    this.onMatched = onMatched || (() => {});
    this.onPartnerState = onPartnerState || (() => {});
    this.onPartnerWave = onPartnerWave || (() => {});
    this.onPartnerLeft = onPartnerLeft || (() => {});
    this.onSquadChange = onSquadChange || (() => {});
    this.onSquadMeetup = onSquadMeetup || (() => {});

    // Ephemeral random identity per session — zero persistent personal identity!
    this.myId = makeEphemeralId();
    this.myName = makeCallsign();

    this.client = null;
    this.lobby = null;
    this.room = null;
    this.roomId = null;

    this.status = 'offline'; // 'offline' | 'searching' | 'pending_consent' | 'matched'
    this.mode = 'golden-beacon';

    // Shared public Golden Beacon ({ id, name, kind, lat, lng, expiresAt }) — NEVER a player's GPS!
    this.beacon = null;
    this.pendingProposal = null;

    // Current target Bibo (contains ONLY coarse distanceBand, general direction, arrivedAtBeacon — NEVER lat/lng!)
    this.partner = null;
    this._pendingPartnerSquad = [];

    // Already-met squadmates marching WITH us (Map<id, member>)
    this.squadMembers = new Map();
    this.metIds = new Set([this.myId]);
    this._processedMeetupIds = new Set();

    // Local-only GPS snapshot (NEVER sent to other players!)
    this._mySnapshot = {
      lat: 0,
      lng: 0,
      hasGps: false,
      heading: 0,
      steps: 0,
      orbs: 0,
      totalOrbs: 0,
    };
    this._lastTrackedCoarseKey = '';

    // Safety, rate limits & single-flight locks
    this._blockedIds = loadBlockedSet();
    this._skippedTargets = new Map();
    this._inviteAttempts = new Map();
    this._inviteTimestamps = [];
    this._lastInviteAt = 0;
    this._lastWaveAt = 0;
    this._lastDetourAt = 0;
    this._peerRateMap = new Map();

    this._pendingInviteTo = null;
    this._pendingInviteAt = 0;
    this._pendingInviteRoomId = null;
    this._isFindingBeacon = false;

    this._heartbeatTimer = null;
    this._lobbyTrackTimer = null;
  }

  get squadSize() {
    return 1 + this.squadMembers.size;
  }

  get nextBiboNumber() {
    return this.squadSize + 1;
  }

  getSquadFollowers() {
    return Array.from(this.squadMembers.values()).sort(
      (a, b) => (a.order || 2) - (b.order || 2) || String(a.id).localeCompare(String(b.id))
    );
  }

  isSquadLeader() {
    let minId = this.myId;
    for (const id of this.squadMembers.keys()) {
      if (id < minId) minId = id;
    }
    return minId === this.myId;
  }

  /** True ONLY when player has verified live GPS within <=25m of the shared Public Golden Beacon */
  isAtBeacon() {
    if (!this.beacon || !this._mySnapshot.hasGps) return false;
    return haversineDistance(this._mySnapshot, this.beacon) <= BEACON_ARRIVAL_RADIUS_M;
  }

  /** Remaining minutes before this Golden Beacon session auto-expires */
  getBeaconRemainingMinutes() {
    if (!this.beacon || !this.beacon.expiresAt) return 0;
    return Math.max(0, Math.ceil((this.beacon.expiresAt - Date.now()) / 60000));
  }

  _pruneSkipped() {
    const now = Date.now();
    for (const [id, exp] of this._skippedTargets.entries()) {
      if (exp <= now) this._skippedTargets.delete(id);
    }
  }

  _isBlockedOrSkipped(id) {
    if (!id) return true;
    if (this._blockedIds.has(id)) return true;
    this._pruneSkipped();
    return this._skippedTargets.has(id);
  }

  _skipTarget(id, ms = DETOUR_SKIP_MS) {
    if (!id || id === this.myId) return;
    this._skippedTargets.set(id, Date.now() + ms);
    this._inviteAttempts.delete(id);
  }

  _canSendInviteNow() {
    const now = Date.now();
    if (now - this._lastInviteAt < MIN_INVITE_INTERVAL_MS) return false;
    this._inviteTimestamps = this._inviteTimestamps.filter((ts) => now - ts < 5 * 60 * 1000);
    return this._inviteTimestamps.length < MAX_INVITES_PER_5MIN;
  }

  _recordOutboundInvite() {
    const now = Date.now();
    this._lastInviteAt = now;
    this._inviteTimestamps.push(now);
  }

  _isPeerSpamming(peerId, minGapMs = 1500) {
    const now = Date.now();
    const prev = this._peerRateMap.get(peerId) || 0;
    if (now - prev < minGapMs) return true;
    this._peerRateMap.set(peerId, now);
    return false;
  }

  _clearPendingInvite() {
    this._pendingInviteTo = null;
    this._pendingInviteAt = 0;
    this._pendingInviteRoomId = null;
  }

  _hasActivePendingInvite() {
    if (!this._pendingInviteTo) return false;
    if (Date.now() - this._pendingInviteAt > INVITE_LOCK_MS) {
      const prevId = this._pendingInviteTo;
      const fails = (this._inviteAttempts.get(prevId) || 0) + 1;
      this._inviteAttempts.set(prevId, fails);
      if (fails >= 2) {
        this._skipTarget(prevId, 20000);
      }
      this._clearPendingInvite();
      return false;
    }
    return true;
  }

  _sendLobbyCancel(toId, roomId, reason = 'busy') {
    if (!this.lobby || !toId) return;
    try {
      this.lobby.send({
        type: 'broadcast',
        event: 'duo_cancel',
        payload: {
          to: toId,
          from: this.myId,
          roomId,
          reason,
          ts: Date.now(),
        },
      });
    } catch {
      // ignore
    }
  }

  async start(initialSnapshot = {}) {
    if (this.status !== 'offline') return;
    Object.assign(this._mySnapshot, initialSnapshot);

    try {
      const createClient = await loadCreateClient();
      this.client = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
        realtime: {
          params: { eventsPerSecond: 10 },
        },
      });

      this._setStatus('searching');
      await this._joinLobby();

      this._heartbeatTimer = setInterval(() => this._tickHeartbeat(), 1500);
    } catch (err) {
      console.warn('[DuoMatch] Failed to connect:', err);
      this._setStatus('offline');
    }
  }

  updateMyState(snapshot) {
    const prevHasGps = Boolean(this._mySnapshot.hasGps);
    Object.assign(this._mySnapshot, snapshot);

    if (this.status === 'searching' && this.lobby) {
      const nowHasGps = Boolean(this._mySnapshot.hasGps);
      const coarseKey = nowHasGps
        ? `${coarsenCoord(this._mySnapshot.lat)},${coarsenCoord(this._mySnapshot.lng)}`
        : 'none';
      if ((!prevHasGps && nowHasGps) || (nowHasGps && coarseKey !== this._lastTrackedCoarseKey)) {
        this._lastTrackedCoarseKey = coarseKey;
        this._trackLobbyPresence().then(() => {
          if (this.status === 'searching') this._tryMatchFromLobby();
        });
      }
    }
  }

  sendWave() {
    if (!this.room || this.status !== 'matched') return false;
    const now = Date.now();
    if (now - this._lastWaveAt < MIN_WAVE_INTERVAL_MS) return false;
    this._lastWaveAt = now;

    this.room.send({
      type: 'broadcast',
      event: 'duo_wave',
      payload: {
        from: this.myId,
        name: this.myName,
        squadSize: this.squadSize,
        ts: now,
      },
    });
    return true;
  }

  /**
   * Safety control: permanently block a peer locally (+ optionally record a safety report)
   * and immediately sever any pending proposal or active Golden Beacon match with them!
   */
  async blockPeer(peerId, { reportReason = null } = {}) {
    const targetId =
      peerId ||
      (this.pendingProposal && this.pendingProposal.partnerId) ||
      (this.partner && this.partner.id);
    if (!targetId || targetId === this.myId) return false;

    this._blockedIds.add(targetId);
    saveBlockedSet(this._blockedIds);

    if (reportReason) {
      appendSafetyReport({
        reportedId: targetId,
        reason: reportReason,
        beaconName: this.beacon?.name || this.pendingProposal?.beacon?.name || null,
        ts: Date.now(),
      });
    }

    if (this.pendingProposal && this.pendingProposal.partnerId === targetId) {
      this._sendLobbyCancel(targetId, this.pendingProposal.roomId, 'blocked');
      this.pendingProposal = null;
      this.onBeaconProposal(null);
    }

    if (this.partner && this.partner.id === targetId) {
      this._sendLobbyCancel(targetId, this.roomId, 'blocked');
      if (this.room) {
        try {
          this.room.send({
            type: 'broadcast',
            event: 'squad_detour',
            payload: { from: this.myId, oldTargetId: targetId, reason: 'blocked', ts: Date.now() },
          });
        } catch {
          // ignore
        }
      }
      await this._onCurrentTargetLeft({ reason: 'blocked' });
    } else if (this.status === 'pending_consent') {
      this._setStatus('searching');
      this._trackLobbyPresence();
    }

    return true;
  }

  /**
   * Player explicitly consents to walk to the proposed shared Public Golden Beacon!
   */
  async acceptBeaconProposal() {
    const prop = this.pendingProposal;
    if (!prop || this.status !== 'pending_consent') return false;
    if (Date.now() > prop.expiresAt) {
      this.declineBeaconProposal('expired');
      return false;
    }

    prop.myConsent = true;
    this.onBeaconProposal({ ...prop });

    if (this.lobby) {
      this.lobby.send({
        type: 'broadcast',
        event: 'beacon_consent',
        payload: {
          to: prop.partnerId,
          from: this.myId,
          fromName: this.myName,
          fromSquadSize: this.squadSize,
          fromSquadMembers: this._serializeSquadList(),
          roomId: prop.roomId,
          beacon: prop.beacon,
          ts: Date.now(),
        },
      });
    }

    // Activate Golden Beacon walk ONLY once BOTH players have given mutual consent!
    if (prop.myConsent && prop.partnerConsent) {
      await this._activateConsentedBeacon(prop);
    }
    return true;
  }

  /**
   * Player declines the proposed Golden Beacon meetup.
   */
  declineBeaconProposal(reason = 'declined') {
    const prop = this.pendingProposal;
    if (!prop) return;
    this.pendingProposal = null;
    this._clearPendingInvite();
    if (prop.partnerId) {
      this._skipTarget(prop.partnerId, 60000);
      this._sendLobbyCancel(prop.partnerId, prop.roomId, reason);
    }
    this.onBeaconProposal(null);
    this._setStatus('searching');
    this._trackLobbyPresence();
  }

  async _activateConsentedBeacon(prop) {
    this.pendingProposal = null;
    this.onBeaconProposal(null);
    this._clearPendingInvite();

    const beacon = {
      ...prop.beacon,
      expiresAt: Date.now() + BEACON_SESSION_TTL_MS,
    };

    await this._enterSquadRoom({
      roomId: prop.roomId,
      beacon,
      partnerId: prop.partnerId,
      partnerName: prop.partnerName,
      partnerSquadSize: prop.partnerSquadSize,
      partnerSquadMembers: prop.partnerSquadMembers,
      targetNumber: prop.targetNumber,
    });

    // Notify existing squadmates so the whole squad walks to the same Public Golden Beacon!
    if (this.room && this.squadMembers.size > 0 && this.isSquadLeader()) {
      this.room.send({
        type: 'broadcast',
        event: 'squad_next_target',
        payload: {
          from: this.myId,
          target: this.partner,
          beacon,
          partnerSquadMembers: prop.partnerSquadMembers,
          targetNumber: prop.targetNumber,
          ts: Date.now(),
        },
      });
    }
  }

  /**
   * Confirmed meetup at the Public Golden Beacon (BOTH players verified within <= 25m of Beacon!).
   */
  confirmMeetup({ broadcast = true, joinedMember = null, meetupId = null } = {}) {
    const newcomer = joinedMember || this.partner;
    if (!newcomer || !newcomer.id || this.metIds.has(newcomer.id)) {
      return null;
    }

    const incomingGroup = [
      {
        id: newcomer.id,
        name: newcomer.name || `BIBO #${this.squadSize + 1}`,
        colorHex: newcomer.colorHex,
      },
      ...this._pendingPartnerSquad,
    ];

    const allIds = new Set([...this.metIds, ...incomingGroup.map((m) => m && m.id).filter(Boolean)]);
    const canonicalMeetupId =
      meetupId || `${this.roomId || 'local'}:roster:${Array.from(allIds).sort().join('+')}`;
    if (this._processedMeetupIds.has(canonicalMeetupId)) {
      return null;
    }
    this._processedMeetupIds.add(canonicalMeetupId);

    const newlyAdded = this._mergeSquadRoster(incomingGroup);
    const member = this.squadMembers.get(newcomer.id) || newlyAdded[0] || null;
    this._pendingPartnerSquad = [];
    this.beacon = null;

    if (this.partner && this.metIds.has(this.partner.id)) {
      this.partner = null;
    }

    const roster = this._serializeSquadList();
    if (broadcast && this.room) {
      this.room.send({
        type: 'broadcast',
        event: 'squad_meetup',
        payload: {
          meetupId: canonicalMeetupId,
          by: this.myId,
          byName: this.myName,
          joinedId: newcomer.id,
          joinedName: newcomer.name || (member && member.name) || 'BIBO',
          squadSize: this.squadSize,
          members: roster,
          ts: Date.now(),
        },
      });
    }

    this._clearPendingInvite();
    this._setStatus('searching');
    this._trackLobbyPresence();
    this.onSquadChange(this.getSquadFollowers(), this.squadSize);

    setTimeout(() => {
      if (this.status === 'searching') {
        this._tryMatchFromLobby();
      }
    }, 1000);

    return member;
  }

  searchForNextBibo() {
    if (this.status === 'offline') return;
    if (this.partner && !this.metIds.has(this.partner.id)) return;
    this._clearPendingInvite();
    this._setStatus('searching');
    this._trackLobbyPresence();
    this._tryMatchFromLobby();
  }

  /**
   * DETOUR: Rate-limited switch to find a nearer Public Golden Beacon from your current spot!
   */
  async detourToNearest(snapshot = {}) {
    Object.assign(this._mySnapshot, snapshot);
    const now = Date.now();
    if (now - this._lastDetourAt < MIN_DETOUR_INTERVAL_MS) {
      return { found: false, rateLimited: true, prevName: this.partner?.name || null };
    }
    this._lastDetourAt = now;

    const prevPartner = this.partner;
    const prevName = prevPartner ? prevPartner.name : null;

    if (this.pendingProposal) {
      this.declineBeaconProposal('detour');
    }

    if (this.status === 'offline' || !this.lobby) {
      return { found: false, offline: true, prevName };
    }

    if (prevPartner && prevPartner.id) {
      this._skipTarget(prevPartner.id, DETOUR_SKIP_MS);
    }

    if (this.room && prevPartner) {
      try {
        this.room.send({
          type: 'broadcast',
          event: 'squad_detour',
          payload: {
            from: this.myId,
            name: this.myName,
            oldTargetId: prevPartner.id,
            ts: now,
          },
        });
      } catch {
        // ignore
      }
    }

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
    this.beacon = null;
    this._pendingPartnerSquad = [];
    this._clearPendingInvite();
    this._setStatus('searching');
    await this._trackLobbyPresence();

    const scan = await this._tryMatchFromLobby({ forceInvite: true });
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
      },
    ];
    for (const m of this.getSquadFollowers()) {
      list.push({
        id: m.id,
        name: m.name,
        order: m.order,
        colorHex: m.colorHex,
      });
    }
    return list;
  }

  _mergeSquadRoster(members = []) {
    const newlyAdded = [];
    const sorted = [...members].sort(
      (a, b) => (a?.order || 99) - (b?.order || 99) || String(a?.id || '').localeCompare(String(b?.id || ''))
    );

    for (const m of sorted) {
      if (!m || !m.id || m.id === this.myId) continue;
      if (!this.squadMembers.has(m.id)) {
        const order = this.squadSize + 1;
        const memberObj = {
          id: m.id,
          name: m.name || `BIBO #${order}`,
          steps: 0,
          order,
          colorHex: m.colorHex || SQUAD_COLORS[(order - 1) % SQUAD_COLORS.length],
          joinedAt: Date.now(),
          lastSeen: Date.now(),
        };
        this.squadMembers.set(m.id, memberObj);
        this.metIds.add(m.id);
        newlyAdded.push(memberObj);
      }
    }
    if (newlyAdded.length > 0) {
      this.onSquadChange(this.getSquadFollowers(), this.squadSize);
    }
    return newlyAdded;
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

    ch.on('broadcast', { event: 'beacon_consent' }, ({ payload }) => {
      this._handleConsent(payload);
    });

    ch.on('broadcast', { event: 'duo_cancel' }, ({ payload }) => {
      this._handleCancel(payload);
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

    clearInterval(this._lobbyTrackTimer);
    this._lobbyTrackTimer = setInterval(() => {
      if (this.status === 'searching') {
        this._trackLobbyPresence();
        this._tryMatchFromLobby();
      }
    }, 4000);
  }

  async _trackLobbyPresence() {
    if (!this.lobby) return;
    try {
      const hasGps = Boolean(this._mySnapshot.hasGps);
      // PRIVACY: Only publish ~2.2 km coarse neighborhood grid cell in public lobby!
      const cLat = hasGps ? coarsenCoord(this._mySnapshot.lat) : null;
      const cLng = hasGps ? coarsenCoord(this._mySnapshot.lng) : null;
      this._lastTrackedCoarseKey = hasGps ? `${cLat},${cLng}` : 'none';

      await this.lobby.track({
        id: this.myId,
        name: this.myName,
        status: this.status,
        squadSize: this.squadSize,
        isLeader: this.isSquadLeader(),
        roomId: this.roomId || null,
        lat: cLat,
        lng: cLng,
        hasGps,
        ts: Date.now(),
      });
    } catch {
      // ignore transient track errors
    }
  }

  async _tryMatchFromLobby({ forceInvite = false } = {}) {
    if (this.status !== 'searching' || !this.lobby || this._isFindingBeacon) return { found: false };
    if (!this.isSquadLeader()) return { found: false };
    if (!forceInvite && this._hasActivePendingInvite()) return { found: false };
    if (!forceInvite && !this._canSendInviteNow()) return { found: false };

    const myPos = this._mySnapshot;
    if (!myPos.hasGps || typeof myPos.lat !== 'number' || typeof myPos.lng !== 'number') {
      return { found: false };
    }
    const myCoarse = { lat: coarsenCoord(myPos.lat), lng: coarsenCoord(myPos.lng) };

    const now = Date.now();
    this._pruneSkipped();

    const state = this.lobby.presenceState();
    const candidates = [];
    for (const entries of Object.values(state)) {
      for (const p of entries) {
        if (!p || !p.id || p.id === this.myId) continue;
        if (this.metIds.has(p.id)) continue;
        if (this._isBlockedOrSkipped(p.id)) continue;
        if (p.status !== 'searching') continue;
        if (!p.hasGps || typeof p.lat !== 'number' || typeof p.lng !== 'number') continue;
        if (p.squadSize > 1 && p.isLeader === false) continue;

        const dist = haversineDistance(myCoarse, p);
        if (dist > MAX_MATCH_DISTANCE_METERS) continue;

        candidates.push({ peer: p, dist });
      }
    }
    if (candidates.length === 0) return { found: false };

    candidates.sort((a, b) => a.dist - b.dist || String(a.peer.id).localeCompare(String(b.peer.id)));
    const { peer: target, dist: distanceMeters } = candidates[0];
    const targetSize = Number(target.squadSize) || 1;

    const shouldInitiate =
      forceInvite ||
      this.squadSize > targetSize ||
      (this.squadSize === targetSize && this.myId < target.id);

    if (!shouldInitiate) {
      return { found: true, candidate: target, distanceMeters };
    }

    this._isFindingBeacon = true;
    try {
      // Pick a neutral PUBLIC Golden Beacon landmark near the coarse midpoint!
      const publicSpot = await findPublicGoldenBeacon(myCoarse, { lat: target.lat, lng: target.lng });
      if (this.status !== 'searching') return { found: false };

      // Make sure the chosen public landmark is actually within <= 5 km of our true GPS!
      const distToBeacon = haversineDistance(myPos, publicSpot);
      if (distToBeacon > MAX_MATCH_DISTANCE_METERS) {
        this._skipTarget(target.id, 60000);
        return { found: false };
      }

      const roomId =
        this.roomId ||
        `${this.myId.slice(0, 5)}-${target.id.slice(0, 5)}-${Date.now().toString(36).slice(-4)}`;
      const beacon = {
        id: `b-${Date.now().toString(36).slice(-5)}`,
        name: publicSpot.name,
        kind: publicSpot.kind,
        lat: publicSpot.lat,
        lng: publicSpot.lng,
        expiresAt: Date.now() + BEACON_SESSION_TTL_MS,
      };

      this._recordOutboundInvite();
      this._pendingInviteTo = target.id;
      this._pendingInviteAt = Date.now();
      this._pendingInviteRoomId = roomId;

      // Enter mutual consent state on initiator side too!
      this.pendingProposal = {
        roomId,
        partnerId: target.id,
        partnerName: target.name || 'EXPLORER',
        partnerSquadSize: targetSize,
        partnerSquadMembers: [],
        beacon,
        targetNumber: this.nextBiboNumber,
        distanceBand: formatCoarseDistanceBand(distToBeacon),
        direction: bearingToGeneralDirection(bearingDeg(myPos, beacon)),
        myConsent: false,
        partnerConsent: false,
        expiresAt: Date.now() + CONSENT_TTL_MS,
      };
      this._setStatus('pending_consent');
      this._trackLobbyPresence();
      this.onBeaconProposal({ ...this.pendingProposal });

      // PRIVACY: Invite sends ONLY the public Golden Beacon location — NEVER our exact GPS!
      this.lobby.send({
        type: 'broadcast',
        event: 'duo_invite',
        payload: {
          to: target.id,
          from: this.myId,
          fromName: this.myName,
          fromSquadSize: this.squadSize,
          fromSquadMembers: this._serializeSquadList(),
          beacon,
          roomId,
          targetNumber: this.nextBiboNumber,
        },
      });

      return { found: true, candidate: target, distanceMeters: distToBeacon };
    } finally {
      this._isFindingBeacon = false;
    }
  }

  _handleInvite(payload) {
    if (!payload || payload.to !== this.myId) return;
    if (this._isPeerSpamming(payload.from, 1200)) return;

    if (
      this.metIds.has(payload.from) ||
      this._isBlockedOrSkipped(payload.from) ||
      !payload.beacon ||
      typeof payload.beacon.lat !== 'number' ||
      typeof payload.beacon.lng !== 'number'
    ) {
      this._sendLobbyCancel(payload.from, payload.roomId, 'busy');
      return;
    }

    // Handle simultaneous invite race cleanly
    if (this.status === 'pending_consent' && this.pendingProposal) {
      if (this.pendingProposal.partnerId === payload.from) {
        if (this.myId < payload.from) return; // Smaller ID's beacon proposal wins!
        this.pendingProposal = null;
        this._clearPendingInvite();
      } else {
        this._sendLobbyCancel(payload.from, payload.roomId, 'busy');
        return;
      }
    } else if (this.status !== 'searching') {
      this._sendLobbyCancel(payload.from, payload.roomId, 'busy');
      return;
    }

    const myPos = this._mySnapshot;
    if (!myPos.hasGps) {
      this._sendLobbyCancel(payload.from, payload.roomId, 'no-gps');
      return;
    }

    // Verify the proposed PUBLIC Golden Beacon is within <= 5 km of our true GPS!
    const distToBeacon = haversineDistance(myPos, payload.beacon);
    if (distToBeacon > MAX_MATCH_DISTANCE_METERS) {
      this._skipTarget(payload.from, 60000);
      this._sendLobbyCancel(payload.from, payload.roomId, 'too-far');
      return;
    }

    this.pendingProposal = {
      roomId: payload.roomId,
      partnerId: payload.from,
      partnerName: payload.fromName || 'EXPLORER',
      partnerSquadSize: Number(payload.fromSquadSize) || 1,
      partnerSquadMembers: Array.isArray(payload.fromSquadMembers) ? payload.fromSquadMembers : [],
      beacon: payload.beacon,
      targetNumber: payload.targetNumber || this.nextBiboNumber,
      distanceBand: formatCoarseDistanceBand(distToBeacon),
      direction: bearingToGeneralDirection(bearingDeg(myPos, payload.beacon)),
      myConsent: false,
      partnerConsent: false,
      expiresAt: Date.now() + CONSENT_TTL_MS,
    };

    this._setStatus('pending_consent');
    this._trackLobbyPresence();
    this.onBeaconProposal({ ...this.pendingProposal });
  }

  async _handleConsent(payload) {
    if (!payload || payload.to !== this.myId) return;
    if (this._isBlockedOrSkipped(payload.from)) {
      this._sendLobbyCancel(payload.from, payload.roomId, 'blocked');
      return;
    }

    if (
      this.status !== 'pending_consent' ||
      !this.pendingProposal ||
      this.pendingProposal.roomId !== payload.roomId ||
      this.pendingProposal.partnerId !== payload.from
    ) {
      this._sendLobbyCancel(payload.from, payload.roomId, 'stale');
      return;
    }

    this.pendingProposal.partnerConsent = true;
    if (Array.isArray(payload.fromSquadMembers)) {
      this.pendingProposal.partnerSquadMembers = payload.fromSquadMembers;
    }
    this.onBeaconProposal({ ...this.pendingProposal });

    if (this.pendingProposal.myConsent && this.pendingProposal.partnerConsent) {
      await this._activateConsentedBeacon(this.pendingProposal);
    }
  }

  async _handleCancel(payload) {
    if (!payload || payload.to !== this.myId) return;

    if (
      this.pendingProposal &&
      this.pendingProposal.partnerId === payload.from &&
      (!payload.roomId || this.pendingProposal.roomId === payload.roomId)
    ) {
      this.pendingProposal = null;
      this._clearPendingInvite();
      this.onBeaconProposal(null);
      if (payload.reason === 'too-far' || payload.reason === 'blocked' || payload.reason === 'declined') {
        this._skipTarget(payload.from, 60000);
      } else {
        this._skipTarget(payload.from, 6000);
      }
      this._setStatus('searching');
      this._trackLobbyPresence();
      return;
    }

    if (this._pendingInviteTo === payload.from) {
      this._clearPendingInvite();
      this._skipTarget(payload.from, payload.reason === 'too-far' ? 60000 : 6000);
      return;
    }

    if (
      this.status === 'matched' &&
      this.roomId === payload.roomId &&
      this.partner &&
      this.partner.id === payload.from
    ) {
      await this._onCurrentTargetLeft({ reason: payload.reason || 'cancelled' });
    }
  }

  async _enterSquadRoom({
    roomId,
    beacon,
    partnerId,
    partnerName,
    partnerSquadSize = 1,
    partnerSquadMembers = [],
    targetNumber = 2,
  }) {
    const colorHex = SQUAD_COLORS[(Math.max(2, targetNumber) - 1) % SQUAD_COLORS.length];

    this.beacon = beacon;
    this._pendingPartnerSquad = Array.isArray(partnerSquadMembers) ? partnerSquadMembers : [];

    // PRIVACY: Partner object NEVER stores partner GPS! Only coarse band + general direction + arrival bool!
    this.partner = {
      id: partnerId,
      name: partnerName,
      squadSize: partnerSquadSize,
      targetNumber,
      colorHex,
      distanceBand: 'ON THE WAY',
      direction: '',
      arrivedAtBeacon: false,
      steps: 0,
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
        if (this._blockedIds.has(payload.id)) return;

        // Accept ONLY privacy-safe coarse fields (explicitly ignore any lat/lng if a modified client sends them!)
        const safeUpdate = {
          distanceBand:
            typeof payload.distanceBand === 'string' ? payload.distanceBand.slice(0, 24) : 'NEARBY',
          direction:
            typeof payload.direction === 'string' ? payload.direction.slice(0, 16) : '',
          arrivedAtBeacon: Boolean(payload.arrivedAtBeacon),
          steps: Math.max(0, Number(payload.steps) || 0),
          lastSeen: Date.now(),
        };

        if (this.partner && payload.id === this.partner.id) {
          this.partner = { ...this.partner, ...safeUpdate };
          this.onPartnerState(this.partner, this.beacon);
        } else if (this.squadMembers.has(payload.id)) {
          const prev = this.squadMembers.get(payload.id);
          this.squadMembers.set(payload.id, { ...prev, ...safeUpdate });
        }
      });

      ch.on('broadcast', { event: 'duo_wave' }, ({ payload }) => {
        if (!payload || payload.from === this.myId) return;
        if (this._blockedIds.has(payload.from) || this._isPeerSpamming(payload.from, 2000)) return;
        this.onPartnerWave(payload);
      });

      ch.on('broadcast', { event: 'squad_detour' }, ({ payload }) => {
        if (!payload || payload.from === this.myId) return;
        if (this.partner && (payload.from === this.partner.id || payload.oldTargetId === this.partner.id)) {
          const skipMs = payload.reason === 'too-far' || payload.reason === 'blocked' ? 60000 : DETOUR_SKIP_MS;
          this._skipTarget(payload.from, skipMs);
          if (payload.oldTargetId) this._skipTarget(payload.oldTargetId, skipMs);
          this._onCurrentTargetLeft({ reason: payload.reason || 'detour' });
        }
      });

      ch.on('broadcast', { event: 'squad_next_target' }, ({ payload }) => {
        if (!payload || !payload.target || !payload.beacon || payload.target.id === this.myId) return;
        if (this.metIds.has(payload.target.id) || this._blockedIds.has(payload.target.id)) return;
        this.beacon = payload.beacon;
        this._pendingPartnerSquad = Array.isArray(payload.partnerSquadMembers)
          ? payload.partnerSquadMembers
          : [];
        this.partner = {
          id: payload.target.id,
          name: payload.target.name || 'EXPLORER',
          squadSize: payload.target.squadSize || 1,
          targetNumber: payload.targetNumber || this.nextBiboNumber,
          colorHex: payload.target.colorHex || SQUAD_COLORS[(this.nextBiboNumber - 1) % SQUAD_COLORS.length],
          distanceBand: 'ON THE WAY',
          direction: '',
          arrivedAtBeacon: false,
          steps: 0,
          lastSeen: Date.now(),
        };
        this._setStatus('matched');
        this._trackLobbyPresence();
        this.onMatched({
          roomId: this.roomId,
          mode: this.mode,
          beacon: this.beacon,
          partner: this.partner,
          squadSize: this.squadSize,
          targetNumber: this.partner.targetNumber,
        });
      });

      ch.on('broadcast', { event: 'squad_meetup' }, ({ payload }) => {
        if (!payload) return;

        const prevPartner = this.partner;
        const incomingRoster = Array.isArray(payload.members) ? payload.members : [];
        const combined = [...incomingRoster, ...this._pendingPartnerSquad];
        if (payload.by && payload.by !== this.myId) {
          combined.push({ id: payload.by, name: payload.byName || 'EXPLORER' });
        }
        if (payload.joinedId && payload.joinedId !== this.myId) {
          combined.push({ id: payload.joinedId, name: payload.joinedName || 'EXPLORER' });
        }

        const newlyAdded = this._mergeSquadRoster(combined);
        const fullRoster = this._serializeSquadList();

        if (fullRoster.length > incomingRoster.length) {
          try {
            ch.send({
              type: 'broadcast',
              event: 'squad_roster_sync',
              payload: { from: this.myId, members: fullRoster, ts: Date.now() },
            });
          } catch {
            // ignore
          }
        }

        const mId =
          payload.meetupId ||
          `${this.roomId || 'local'}:roster:${Array.from(this.metIds).sort().join('+')}`;
        if (this._processedMeetupIds.has(mId)) return;
        this._processedMeetupIds.add(mId);

        const partnerNowMet = Boolean(prevPartner && this.metIds.has(prevPartner.id));
        if (partnerNowMet || newlyAdded.length > 0) {
          const celebratedMember =
            (prevPartner && this.squadMembers.get(prevPartner.id)) ||
            newlyAdded[newlyAdded.length - 1] ||
            { id: payload.joinedId || payload.by, name: payload.joinedName || payload.byName || 'BIBO' };

          if (partnerNowMet) {
            this.partner = null;
            this.beacon = null;
            this._pendingPartnerSquad = [];
          }
          this._clearPendingInvite();
          this._setStatus('searching');
          this._trackLobbyPresence();

          this.onSquadMeetup({
            member: celebratedMember,
            squadSize: this.squadSize,
            nextBiboNumber: this.nextBiboNumber,
          });
        }
      });

      ch.on('broadcast', { event: 'squad_roster_sync' }, ({ payload }) => {
        if (!payload || !Array.isArray(payload.members)) return;
        const added = this._mergeSquadRoster(payload.members);
        if (added.length > 0) {
          if (this.partner && this.metIds.has(this.partner.id)) {
            this.partner = null;
            this.beacon = null;
            this._pendingPartnerSquad = [];
            this._setStatus('searching');
          }
          this._trackLobbyPresence();
        }
      });

      ch.on('presence', { event: 'leave' }, ({ key }) => {
        if (this.partner && key === this.partner.id) {
          this._onCurrentTargetLeft({ reason: 'left' });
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
          if (this.squadMembers.size > 0) {
            ch.send({
              type: 'broadcast',
              event: 'squad_roster_sync',
              payload: { from: this.myId, members: this._serializeSquadList(), ts: Date.now() },
            });
          }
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
      beacon: this.beacon,
      partner: this.partner,
      squadSize: this.squadSize,
      targetNumber,
    });
  }

  /**
   * PRIVACY-SAFE STATE BROADCAST:
   * Transmits ONLY coarse distance band to the PUBLIC Golden Beacon, general 8-point direction,
   * and boolean arrival flag — NEVER exact player GPS coordinates or walking history!
   */
  _broadcastMyState() {
    if (!this.room) return;
    let distanceBand = 'ON THE WAY';
    let direction = '';
    let arrivedAtBeacon = false;

    if (this.beacon && this._mySnapshot.hasGps) {
      const distM = haversineDistance(this._mySnapshot, this.beacon);
      distanceBand = formatCoarseDistanceBand(distM);
      // General direction from beacon toward our approach sector (never exact coordinates!)
      direction = bearingToGeneralDirection(bearingDeg(this.beacon, this._mySnapshot));
      arrivedAtBeacon = distM <= BEACON_ARRIVAL_RADIUS_M;
    }

    this.room.send({
      type: 'broadcast',
      event: 'duo_state',
      payload: {
        id: this.myId,
        name: this.myName,
        distanceBand,
        direction,
        arrivedAtBeacon,
        steps: this._mySnapshot.steps || 0,
        squadSize: this.squadSize,
      },
    });
  }

  _tickHeartbeat() {
    const now = Date.now();

    // Auto-expire unanswered mutual consent prompts after 35s
    if (this.status === 'pending_consent' && this.pendingProposal) {
      if (now > this.pendingProposal.expiresAt) {
        this.declineBeaconProposal('expired');
      }
      return;
    }

    if (this.status === 'searching') {
      if (!this._hasActivePendingInvite()) {
        this._tryMatchFromLobby();
      }
      return;
    }

    // Auto-expire active Golden Beacon sessions after 20 minutes so sharing never lingers!
    if (this.status === 'matched' && this.beacon && this.beacon.expiresAt && now > this.beacon.expiresAt) {
      this._onCurrentTargetLeft({ reason: 'expired' });
      return;
    }

    if (!this.room) return;
    this._broadcastMyState();

    if (this.status === 'matched' && this.partner && now - this.partner.lastSeen > 18000) {
      this._onCurrentTargetLeft({ reason: 'timeout' });
    }
  }

  async _onCurrentTargetLeft({ reason = 'left' } = {}) {
    const prevName = this.partner ? this.partner.name : 'Explorer';
    this.partner = null;
    this.beacon = null;
    this._pendingPartnerSquad = [];
    this._clearPendingInvite();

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
    this.onPartnerLeft(prevName, { wasSquadmate: false, reason });
  }

  _setStatus(next) {
    this.status = next;
    this.onStatusChange(next, this.partner, this.beacon, this.squadSize);
  }
}

/**
 * Lightweight live presence counter for the title screen.
 * Tracks with status: 'lobby' and ZERO GPS coordinates.
 */
export function observeLiveBiboCount(onUpdate) {
  let active = true;
  let client = null;
  let channel = null;
  const viewerId = `v-${makeEphemeralId()}`;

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
      if (latest && (latest.status === 'searching' || latest.status === 'matched' || latest.status === 'pending_consent')) {
        walkingCount += 1;
      }
    }

    const liveCount = Math.max(1, uniqueIds.size);
    try {
      onUpdate({ liveCount, walkingCount });
    } catch {
      // ignore
    }
  };

  (async () => {
    try {
      const createClient = await loadCreateClient();
      if (!active) return;
      client = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
        realtime: { params: { eventsPerSecond: 4 } },
      });

      channel = client.channel(LOBBY_CHANNEL, {
        config: { presence: { key: viewerId } },
      });

      channel.on('presence', { event: 'sync' }, computeAndEmit);
      channel.on('presence', { event: 'join' }, computeAndEmit);
      channel.on('presence', { event: 'leave' }, computeAndEmit);

      channel.subscribe(async (state) => {
        if (!active) return;
        if (state === 'SUBSCRIBED') {
          try {
            await channel.track({ id: viewerId, status: 'lobby', ts: Date.now() });
          } catch {
            // ignore
          }
          computeAndEmit();
        }
      });
    } catch (err) {
      console.warn('[LiveBiboCount] Could not subscribe (offline?):', err);
    }
  })();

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
