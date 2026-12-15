// Live Growing-Squad Chain Matchmaking via Supabase Realtime (Presence + Broadcast)
// How Bibo works:
//   1. First 2 Bibos meet -> they high-five and form a Squad of 2!
//   2. Together, those 2 Bibos search for & walk to find the 3rd Bibo -> Squad of 3!
//   3. Together, those 3 Bibos find the 4th Bibo -> Squad of 4, and so on infinitely!
//
// Privacy, Consensus & Fairness Guarantees:
//   - Public lobby ONLY shares coarse neighborhood coordinates (~1.1km grid), NEVER exact GPS!
//   - Exact GPS is only exchanged inside the private matched room after both explorers pair.
//   - Matchmaking strictly verifies <= 5 km radius BOTH coarsely in lobby AND on exact room GPS!
//   - Single-flight invite locks + duo_cancel prevent split-room simultaneous invitation races.
//   - 3+ player meetups use canonical union roster sync so every squadmate agrees on squad size.

import { haversineDistance } from './geo.js?v=46';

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
const MAX_MATCH_DISTANCE_METERS = 5000; // Strict 5 km max local radius (verified on exact GPS too!)
const DETOUR_SKIP_MS = 25000;
const INVITE_LOCK_MS = 3500;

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

/**
 * Round GPS coordinates to ~1.1 km neighborhood grid cell for public lobby privacy.
 */
function coarsenCoord(val) {
  if (typeof val !== 'number' || !Number.isFinite(val)) return null;
  return Math.round(val * 100) / 100;
}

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
    this.partner = null;
    // Squadmates belonging to our current target (so 3-player / squad-merge meetups stay 100% in sync!)
    this._pendingPartnerSquad = [];

    // Already-met squadmates marching WITH us (Map<id, member>)
    this.squadMembers = new Map();
    this.metIds = new Set([this.myId]);
    this._processedMeetupIds = new Set();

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

    // Single-flight invite state & retry guard
    this._pendingInviteTo = null;
    this._pendingInviteAt = 0;
    this._pendingInviteRoomId = null;
    this._inviteAttempts = new Map(); // id -> count
    this._skippedTargets = new Map(); // id -> expireTs (symmetric cooldown after DETOUR / too-far / unresponsive)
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
    return Array.from(this.squadMembers.values()).sort(
      (a, b) => (a.order || 2) - (b.order || 2) || String(a.id).localeCompare(String(b.id))
    );
  }

  /** Deterministic leader of our current squad (smallest player ID) coordinates lobby invites */
  isSquadLeader() {
    let minId = this.myId;
    for (const id of this.squadMembers.keys()) {
      if (id < minId) minId = id;
    }
    return minId === this.myId;
  }

  _pruneSkipped() {
    const now = Date.now();
    for (const [id, exp] of this._skippedTargets.entries()) {
      if (exp <= now) this._skippedTargets.delete(id);
    }
  }

  _isSkipped(id) {
    if (!id) return false;
    this._pruneSkipped();
    return this._skippedTargets.has(id);
  }

  _skipTarget(id, ms = DETOUR_SKIP_MS) {
    if (!id || id === this.myId) return;
    this._skippedTargets.set(id, Date.now() + ms);
    this._inviteAttempts.delete(id);
  }

  _clearPendingInvite() {
    this._pendingInviteTo = null;
    this._pendingInviteAt = 0;
    this._pendingInviteRoomId = null;
  }

  _hasActivePendingInvite() {
    if (!this._pendingInviteTo) return false;
    if (Date.now() - this._pendingInviteAt > INVITE_LOCK_MS) {
      // Unanswered invite expired -> count failure so unresponsive ghosts don't block matchmaking!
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

      // Periodic state sync + stale partner / stuck-search watchdog
      this._heartbeatTimer = setInterval(() => this._tickHeartbeat(), 1200);
    } catch (err) {
      console.warn('[DuoMatch] Failed to connect:', err);
      this._setStatus('offline');
    }
  }

  updateMyState(snapshot) {
    const prevHasGps = Boolean(this._mySnapshot.hasGps);
    Object.assign(this._mySnapshot, snapshot);

    // As soon as GPS locks (or moves into a new neighborhood cell), push lobby presence immediately
    // so searching players never stay stuck waiting!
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
   * Called when you physically meet the current target Bibo (<= 20m verified GPS)!
   * Moves them (and any squadmates they brought!) into your growing Squad, syncs canonical
   * union roster across all 3+ members, and immediately resumes searching for Bibo #(N+1)!
   */
  confirmMeetup({ broadcast = true, joinedMember = null, meetupId = null } = {}) {
    const newcomer = joinedMember || this.partner;
    if (!newcomer || !newcomer.id || this.metIds.has(newcomer.id)) {
      return null;
    }

    // Build full union of our squad + newcomer + newcomer's known squadmates (for 3+ player sync!)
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
    }, 800);

    return member;
  }

  /**
   * Manually resume searching for the next Bibo in the chain (e.g. clicking "Find Bibo #3 →").
   */
  searchForNextBibo() {
    if (this.status === 'offline') return;
    if (this.partner && !this.metIds.has(this.partner.id)) {
      return;
    }
    this._clearPendingInvite();
    this._setStatus('searching');
    this._trackLobbyPresence();
    this._tryMatchFromLobby();
  }

  /**
   * DETOUR: Switch away from a far-away Bibo and immediately search for the NEAREST live Bibo
   * within local range from the player's current GPS location right now!
   */
  async detourToNearest(snapshot = {}) {
    Object.assign(this._mySnapshot, snapshot);
    const prevPartner = this.partner;
    const prevName = prevPartner ? prevPartner.name : null;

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
            ts: Date.now(),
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
    this._pendingPartnerSquad = [];
    this._clearPendingInvite();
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

  /**
   * Roster metadata shared in room consensus or public invites (NO precise GPS coordinates!).
   */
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
          lat: null,
          lng: null,
          hasGps: false,
          heading: 0,
          steps: 0,
          orbs: 0,
          totalOrbs: 0,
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

    ch.on('broadcast', { event: 'duo_accept' }, ({ payload }) => {
      this._handleAccept(payload);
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
    }, 3500);
  }

  async _trackLobbyPresence() {
    if (!this.lobby) return;
    try {
      const hasGps = Boolean(this._mySnapshot.hasGps);
      const cLat = hasGps ? coarsenCoord(this._mySnapshot.lat) : null;
      const cLng = hasGps ? coarsenCoord(this._mySnapshot.lng) : null;
      this._lastTrackedCoarseKey = hasGps ? `${cLat},${cLng}` : 'none';

      // PRIVACY: Only publish coarse ~1.1km grid coordinates in the public lobby!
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
        steps: this._mySnapshot.steps || 0,
        ts: Date.now(),
      });
    } catch {
      // ignore transient track errors
    }
  }

  _tryMatchFromLobby({ forceInvite = false } = {}) {
    if (this.status !== 'searching' || !this.lobby) return { found: false };
    if (!this.isSquadLeader()) return { found: false };

    // Single-flight invite lock prevents splitting players across two simultaneous invitations!
    if (!forceInvite && this._hasActivePendingInvite()) {
      return { found: false };
    }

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
        if (this._skippedTargets.has(p.id)) continue;
        if (p.status !== 'searching') continue;
        if (!p.hasGps || typeof p.lat !== 'number' || typeof p.lng !== 'number') continue;
        if (p.squadSize > 1 && p.isLeader === false) continue;

        const dist = haversineDistance(myCoarse, p);
        // Coarse pre-filter allows ~1.6km grid slack; exact <= 5km is strictly enforced in room!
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

    if (shouldInitiate) {
      const mode = 'meetup';
      const roomId =
        this.roomId ||
        `${this.myId.slice(0, 5)}-${target.id.slice(0, 5)}-${now.toString(36).slice(-4)}`;

      this._pendingInviteTo = target.id;
      this._pendingInviteAt = now;
      this._pendingInviteRoomId = roomId;

      this.lobby.send({
        type: 'broadcast',
        event: 'duo_invite',
        payload: {
          to: target.id,
          from: this.myId,
          fromName: this.myName,
          fromSquadSize: this.squadSize,
          fromSquadMembers: this._serializeSquadList(),
          fromLat: myCoarse.lat,
          fromLng: myCoarse.lng,
          fromHasGps: true,
          roomId,
          mode,
          targetNumber: this.nextBiboNumber,
        },
      });
    }

    return { found: true, candidate: target, distanceMeters };
  }

  async _handleInvite(payload) {
    if (!payload || payload.to !== this.myId) return;

    // If we are no longer searching or already met/skipped, tell sender immediately so they aren't stuck!
    if (this.status !== 'searching' || this.metIds.has(payload.from) || this._isSkipped(payload.from)) {
      this._sendLobbyCancel(payload.from, payload.roomId, 'busy');
      return;
    }

    // Resolve simultaneous invite race cleanly (zero split rooms!)
    if (this._hasActivePendingInvite()) {
      if (this._pendingInviteTo === payload.from) {
        // Mutual simultaneous invite: smaller ID's roomId wins deterministically!
        if (this.myId < payload.from) {
          return; // Ignore theirs; they will accept ours!
        }
        // Yield to smaller ID's invite
        this._clearPendingInvite();
      } else {
        // 3-way race (A->B and B->C): smaller initiator wins, cancel the other!
        if (payload.from < this.myId) {
          this._sendLobbyCancel(this._pendingInviteTo, this._pendingInviteRoomId, 'preempted');
          this._clearPendingInvite();
        } else {
          this._sendLobbyCancel(payload.from, payload.roomId, 'busy');
          return;
        }
      }
    }

    const myPos = this._mySnapshot;
    if (!myPos.hasGps || typeof myPos.lat !== 'number' || typeof myPos.lng !== 'number') {
      this._sendLobbyCancel(payload.from, payload.roomId, 'no-gps');
      return;
    }
    const myCoarse = { lat: coarsenCoord(myPos.lat), lng: coarsenCoord(myPos.lng) };

    if (
      !payload.fromHasGps ||
      typeof payload.fromLat !== 'number' ||
      typeof payload.fromLng !== 'number'
    ) {
      this._sendLobbyCancel(payload.from, payload.roomId, 'no-gps');
      return;
    }
    const approxDist = haversineDistance(myCoarse, { lat: payload.fromLat, lng: payload.fromLng });
    if (approxDist > MAX_MATCH_DISTANCE_METERS) {
      this._sendLobbyCancel(payload.from, payload.roomId, 'too-far');
      return;
    }

    const fromSquadSize = Number(payload.fromSquadSize) || 1;
    const incomingSquad = Array.isArray(payload.fromSquadMembers) ? payload.fromSquadMembers : [];

    // PRIVACY: Public accept carries ONLY coarse neighborhood coordinates + roster IDs/names
    this.lobby.send({
      type: 'broadcast',
      event: 'duo_accept',
      payload: {
        to: payload.from,
        from: this.myId,
        fromName: this.myName,
        fromSquadSize: this.squadSize,
        fromSquadMembers: this._serializeSquadList(),
        fromLat: myCoarse.lat,
        fromLng: myCoarse.lng,
        fromHasGps: true,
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
      partnerSquadMembers: incomingSquad,
      targetNumber: payload.targetNumber || this.nextBiboNumber,
    });
  }

  async _handleAccept(payload) {
    if (!payload || payload.to !== this.myId) return;

    // If this accept is stale, conflicting, or for a skipped peer, cancel immediately so acceptor doesn't sit in an orphaned room!
    if (
      this.status !== 'searching' ||
      this.metIds.has(payload.from) ||
      this._isSkipped(payload.from) ||
      (this._pendingInviteRoomId && payload.roomId !== this._pendingInviteRoomId)
    ) {
      this._sendLobbyCancel(payload.from, payload.roomId, 'stale');
      return;
    }

    this._clearPendingInvite();
    this._inviteAttempts.delete(payload.from);

    const targetNumber = this.nextBiboNumber;
    const incomingSquad = Array.isArray(payload.fromSquadMembers) ? payload.fromSquadMembers : [];

    await this._enterSquadRoom({
      roomId: payload.roomId,
      mode: 'meetup',
      partnerId: payload.from,
      partnerName: payload.fromName || 'EXPLORER',
      partnerSquadSize: Number(payload.fromSquadSize) || 1,
      partnerSquadMembers: incomingSquad,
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
          partnerSquadMembers: incomingSquad,
          targetNumber,
          ts: Date.now(),
        },
      });
    }
  }

  async _handleCancel(payload) {
    if (!payload || payload.to !== this.myId) return;
    if (this._pendingInviteTo === payload.from) {
      this._clearPendingInvite();
      if (payload.reason === 'too-far') {
        this._skipTarget(payload.from, 60000);
      } else {
        this._skipTarget(payload.from, 5000);
      }
      if (this.status === 'searching') {
        this._tryMatchFromLobby();
      }
      return;
    }

    // If we already entered an orphaned room that the initiator cancelled, leave immediately!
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
    mode,
    partnerId,
    partnerName,
    partnerSquadSize = 1,
    partnerSquadMembers = [],
    targetNumber = 2,
  }) {
    const colorHex = SQUAD_COLORS[(Math.max(2, targetNumber) - 1) % SQUAD_COLORS.length];

    this.mode = mode || 'meetup';
    this.midpoint = null;
    this._pendingPartnerSquad = Array.isArray(partnerSquadMembers) ? partnerSquadMembers : [];
    // Partner exact GPS begins as null/false until their first private room duo_state arrives!
    this.partner = {
      id: partnerId,
      name: partnerName,
      squadSize: partnerSquadSize,
      targetNumber,
      colorHex,
      lat: null,
      lng: null,
      hasGps: false,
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
        const validCoords =
          Boolean(payload.hasGps) &&
          typeof payload.lat === 'number' &&
          typeof payload.lng === 'number' &&
          Number.isFinite(payload.lat) &&
          Number.isFinite(payload.lng);

        if (this.partner && payload.id === this.partner.id) {
          // STRICT EXACT 5 KM CHECK: Reject players who passed coarse grid check but are >5 km apart!
          if (validCoords && this._mySnapshot.hasGps) {
            const exactDist = haversineDistance(this._mySnapshot, {
              lat: payload.lat,
              lng: payload.lng,
            });
            if (exactDist > MAX_MATCH_DISTANCE_METERS) {
              this._skipTarget(payload.id, 60000);
              try {
                ch.send({
                  type: 'broadcast',
                  event: 'squad_detour',
                  payload: {
                    from: this.myId,
                    name: this.myName,
                    oldTargetId: payload.id,
                    reason: 'too-far',
                    ts: Date.now(),
                  },
                });
              } catch {
                // ignore
              }
              this._onCurrentTargetLeft({ reason: 'too-far' });
              return;
            }
          }

          this.partner = {
            ...this.partner,
            ...payload,
            lat: validCoords ? payload.lat : null,
            lng: validCoords ? payload.lng : null,
            hasGps: validCoords,
            lastSeen: Date.now(),
          };
          this.onPartnerState(this.partner, this.mode);
        } else if (this.squadMembers.has(payload.id)) {
          const prev = this.squadMembers.get(payload.id);
          this.squadMembers.set(payload.id, {
            ...prev,
            ...payload,
            lat: validCoords ? payload.lat : prev.lat,
            lng: validCoords ? payload.lng : prev.lng,
            hasGps: validCoords,
            lastSeen: Date.now(),
          });
        }
      });

      ch.on('broadcast', { event: 'duo_wave' }, ({ payload }) => {
        if (!payload || payload.from === this.myId) return;
        this.onPartnerWave(payload);
      });

      ch.on('broadcast', { event: 'squad_detour' }, ({ payload }) => {
        if (!payload || payload.from === this.myId) return;
        if (this.partner && (payload.from === this.partner.id || payload.oldTargetId === this.partner.id)) {
          const skipMs = payload.reason === 'too-far' ? 60000 : DETOUR_SKIP_MS;
          this._skipTarget(payload.from, skipMs);
          if (payload.oldTargetId) this._skipTarget(payload.oldTargetId, skipMs);
          this._onCurrentTargetLeft({ reason: payload.reason || 'detour' });
        }
      });

      ch.on('broadcast', { event: 'squad_next_target' }, ({ payload }) => {
        if (!payload || !payload.target || payload.target.id === this.myId) return;
        if (this.metIds.has(payload.target.id)) return;
        this._pendingPartnerSquad = Array.isArray(payload.partnerSquadMembers)
          ? payload.partnerSquadMembers
          : [];
        this.partner = {
          ...payload.target,
          lat: null,
          lng: null,
          hasGps: false,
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

      // Full-union 3+ player meetup consensus handler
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

        // If our local union has MORE members than payload.members (e.g. #3 triggered meetup before
        // learning about #2), broadcast squad_roster_sync so EVERYONE converges to identical squadSize!
        if (fullRoster.length > incomingRoster.length) {
          try {
            ch.send({
              type: 'broadcast',
              event: 'squad_roster_sync',
              payload: {
                from: this.myId,
                members: fullRoster,
                ts: Date.now(),
              },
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

      // Silent roster convergence for 3+ player squads so every player shows identical squadSize!
      ch.on('broadcast', { event: 'squad_roster_sync' }, ({ payload }) => {
        if (!payload || !Array.isArray(payload.members)) return;
        const added = this._mergeSquadRoster(payload.members);
        if (added.length > 0) {
          if (this.partner && this.metIds.has(this.partner.id)) {
            this.partner = null;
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
          // Share current squad roster on join so late/3rd joiners stay synced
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
      midpoint: this.midpoint,
      partner: this.partner,
      squadSize: this.squadSize,
      targetNumber,
    });
  }

  _broadcastMyState() {
    if (!this.room) return;
    const hasGps = Boolean(this._mySnapshot.hasGps);
    this.room.send({
      type: 'broadcast',
      event: 'duo_state',
      payload: {
        id: this.myId,
        name: this.myName,
        lat: hasGps ? this._mySnapshot.lat : null,
        lng: hasGps ? this._mySnapshot.lng : null,
        hasGps,
        heading: Math.round(this._mySnapshot.heading || 0),
        steps: this._mySnapshot.steps || 0,
        orbs: this._mySnapshot.orbs || 0,
        totalOrbs: this._mySnapshot.totalOrbs || 0,
      },
    });
  }

  _tickHeartbeat() {
    if (this.status === 'searching') {
      // Unblock expired invites & continuously scan so matchmaking never gets stuck!
      if (!this._hasActivePendingInvite()) {
        this._tryMatchFromLobby();
      }
      return;
    }

    if (!this.room) return;
    this._broadcastMyState();

    const now = Date.now();
    if (this.status === 'matched' && this.partner && now - this.partner.lastSeen > 16000) {
      this._onCurrentTargetLeft({ reason: 'timeout' });
    }
  }

  async _onCurrentTargetLeft({ reason = 'left' } = {}) {
    const prevName = this.partner ? this.partner.name : 'Explorer';
    this.partner = null;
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
    this.onStatusChange(next, this.partner, this.mode, this.squadSize);
  }
}

/**
 * Lightweight live presence counter for the title screen.
 * Tracks with status: 'lobby' (and NO GPS coordinates!) so browsing players are counted live
 * without ever being matched into active AR walks.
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

  (async () => {
    try {
      const createClient = await loadCreateClient();
      if (!active) return;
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
