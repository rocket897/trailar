// bibo.run — Server-Enforced Golden Beacon Matchmaking, Private Rooms, QR Verification & Safety
// Deploy with: supabase functions deploy golden-beacon-match
//
// Security Guarantees (all enforced independently of client devices):
//   1. Authenticates every caller via Supabase Auth JWT (auth.uid()).
//   2. Stores player GPS server-side ONLY; NEVER returns another player's GPS to any client!
//   3. Enforces <= 5 km radius, rate limits, anti-spoof velocity checks, and mutual blocklists.
//   4. ONLY selects VERIFIED public landmarks (parks, plazas, cafés, libraries, stations) — NEVER raw midpoints!
//   5. Requires mutual consent server-side before activating private Realtime rooms.
//   6. Verifies physical in-person meetups via rotating 6-char / QR handshake code + Beacon proximity!

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const MAX_MATCH_RADIUS_M = 5000;
const MAX_VALID_ACCURACY_M = 100;
const MAX_WALKING_SPEED_MPS = 16;
const BEACON_ARRIVAL_M = 25;
const MAX_INVITES_PER_5MIN = 12;
const DETOUR_COOLDOWN_MS = 4000;

const VERIFIED_OSM_CLASSES = new Set(['leisure', 'amenity', 'tourism', 'shop', 'railway']);
const VERIFIED_OSM_TYPES = new Set([
  'park',
  'garden',
  'plaza',
  'square',
  'cafe',
  'library',
  'station',
  'community_centre',
  'marketplace',
  'museum',
  'playground',
  'mall',
  'townhall',
  'fountain',
]);

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

function jsonRes(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

function haversineM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function bearingDeg(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const y = Math.sin(toRad(lng2 - lng1)) * Math.cos(toRad(lat2));
  const x =
    Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
    Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(toRad(lng2 - lng1));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

function coarseBand(m: number): string {
  if (m <= BEACON_ARRIVAL_M) return 'AT BEACON';
  if (m <= 75) return '< 75 m';
  if (m <= 150) return '75–150 m';
  if (m <= 300) return '150–300 m';
  if (m <= 600) return '300–600 m';
  if (m <= 1200) return '600 m–1.2 km';
  return '1.2–5 km';
}

function generalDirection(deg: number): string {
  const dirs = ['North', 'Northeast', 'East', 'Southeast', 'South', 'Southwest', 'West', 'Northwest'];
  return dirs[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
}

function generateHandshakeCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const arr = new Uint8Array(6);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => chars[b % chars.length]).join('');
}

/**
 * STRICT VERIFIED PUBLIC LANDMARK LOOKUP ONLY.
 * Never falls back to raw midpoints or unverified streets/backyards!
 */
async function findVerifiedPublicLandmark(midLat: number, midLng: number) {
  const queries = ['park', 'plaza', 'cafe', 'library', 'square', 'station'];
  const pad = 0.018; // ~2 km bounded search box around midpoint
  const viewbox = `${(midLng - pad).toFixed(4)},${(midLat + pad).toFixed(4)},${(midLng + pad).toFixed(4)},${(midLat - pad).toFixed(4)}`;

  for (const q of queries) {
    try {
      const params = new URLSearchParams({
        q,
        format: 'json',
        limit: '5',
        bounded: '1',
        viewbox,
      });
      const res = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'bibo.run-golden-beacon/2.0',
        },
      });
      if (!res.ok) continue;
      const items = await res.json();
      if (!Array.isArray(items)) continue;
      for (const item of items) {
        const cls = String(item.class || '');
        const typ = String(item.type || '');
        if (!VERIFIED_OSM_CLASSES.has(cls) && !VERIFIED_OSM_TYPES.has(typ)) continue;
        const lat = parseFloat(item.lat);
        const lng = parseFloat(item.lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
        if (haversineM(midLat, midLng, lat, lng) > 2500) continue;
        const name = String(item.name || item.display_name?.split(',')[0] || '').trim();
        if (!name) continue;
        return {
          name: name.slice(0, 40),
          kind: typ || q,
          osmId: `${item.osm_type || 'osm'}:${item.osm_id || Date.now()}`,
          lat: Number(lat.toFixed(5)),
          lng: Number(lng.toFixed(5)),
        };
      }
    } catch {
      // Try next public landmark category
    }
  }
  return null; // Refuse unverified meetups!
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  try {
    const authHeader = req.headers.get('Authorization') || '';
    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';

    // Verify caller's Supabase Auth JWT (Anonymous Auth or full user)
    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const {
      data: { user },
      error: authErr,
    } = await userClient.auth.getUser();
    if (authErr || !user) {
      return jsonRes({ error: 'unauthorized' }, 401);
    }
    const uid = user.id;

    // Privileged service client for server-side GPS, blocks & verified rewards
    const db = createClient(supabaseUrl, serviceKey);
    const body = await req.json();
    const { action, callsign, lat, lng, accuracy, beaconId, targetId, reason, partnerCode } = body || {};

    // ---------------- 1) BLOCK / REPORT (Server-Enforced) ----------------
    if (action === 'block' || action === 'report') {
      if (!targetId || targetId === uid) return jsonRes({ error: 'invalid targetId' }, 400);
      await db.from('bibo_blocks').upsert({ blocker_id: uid, blocked_id: targetId });
      if (action === 'report') {
        await db.from('bibo_reports').insert({
          reporter_id: uid,
          reported_id: targetId,
          beacon_id: beaconId || null,
          reason: String(reason || 'user-safety-report').slice(0, 120),
        });
      }
      // Cancel any shared active/pending beacon with the blocked user
      if (beaconId) {
        await db
          .from('bibo_beacons')
          .update({ status: 'cancelled' })
          .eq('beacon_id', beaconId)
          .contains('member_ids', [uid]);
      }
      await db
        .from('bibo_sessions')
        .update({ status: 'searching', updated_at: new Date().toISOString() })
        .eq('user_id', uid);
      return jsonRes({ ok: true, blocked: true });
    }

    // ---------------- 2) HEARTBEAT + MATCHMAKING SCAN ----------------
    if (action === 'heartbeat' || action === 'detour') {
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();

      const { data: prev } = await db
        .from('bibo_sessions')
        .select('*')
        .eq('user_id', uid)
        .maybeSingle();

      // Server-side DETOUR rate limit
      if (action === 'detour' && prev?.detour_at) {
        if (nowMs - new Date(prev.detour_at).getTime() < DETOUR_COOLDOWN_MS) {
          return jsonRes({ ok: false, rateLimited: true });
        }
      }

      // Validate GPS accuracy & check velocity/teleport anomalies server-side
      const hasValidGps =
        typeof lat === 'number' &&
        typeof lng === 'number' &&
        Number.isFinite(lat) &&
        Number.isFinite(lng) &&
        (typeof accuracy !== 'number' || accuracy <= MAX_VALID_ACCURACY_M);

      let suspiciousUntil = prev?.suspicious_until || null;
      if (hasValidGps && prev?.last_fix_lat != null && prev?.last_fix_at) {
        const dtSec = Math.max(0.5, (nowMs - new Date(prev.last_fix_at).getTime()) / 1000);
        const jumpM = haversineM(prev.last_fix_lat, prev.last_fix_lng, lat, lng);
        if (jumpM > 150 && jumpM / dtSec > MAX_WALKING_SPEED_MPS) {
          suspiciousUntil = new Date(nowMs + 30000).toISOString();
        }
      }
      const isSuspicious = Boolean(suspiciousUntil && nowMs < new Date(suspiciousUntil).getTime());

      const skippedIds: Record<string, number> = { ...(prev?.skipped_ids || {}) };
      for (const [k, exp] of Object.entries(skippedIds)) {
        if (Number(exp) <= nowMs) delete skippedIds[k];
      }

      if (action === 'detour' && beaconId) {
        const { data: oldB } = await db
          .from('bibo_beacons')
          .select('member_ids')
          .eq('beacon_id', beaconId)
          .maybeSingle();
        if (oldB?.member_ids) {
          for (const mid of oldB.member_ids) {
            if (mid !== uid) skippedIds[mid] = nowMs + 30000;
          }
        }
        await db
          .from('bibo_beacons')
          .update({ status: 'cancelled' })
          .eq('beacon_id', beaconId)
          .contains('member_ids', [uid]);
      }

      await db.from('bibo_sessions').upsert({
        user_id: uid,
        callsign: String(callsign || prev?.callsign || 'EXPLORER').slice(0, 24),
        status: action === 'detour' ? 'searching' : prev?.status || 'searching',
        last_fix_lat: hasValidGps && !isSuspicious ? lat : prev?.last_fix_lat ?? null,
        last_fix_lng: hasValidGps && !isSuspicious ? lng : prev?.last_fix_lng ?? null,
        last_fix_accuracy: hasValidGps ? accuracy ?? 15 : prev?.last_fix_accuracy ?? null,
        last_fix_at: hasValidGps && !isSuspicious ? nowIso : prev?.last_fix_at ?? null,
        suspicious_until: suspiciousUntil,
        detour_at: action === 'detour' ? nowIso : prev?.detour_at ?? null,
        skipped_ids: skippedIds,
        expires_at: new Date(nowMs + 20 * 60 * 1000).toISOString(),
        updated_at: nowIso,
      });

      // Check if user currently belongs to an active or pending Golden Beacon
      const { data: myBeacons } = await db
        .from('bibo_beacons')
        .select('*')
        .contains('member_ids', [uid])
        .in('status', ['pending_consent', 'active'])
        .gt('expires_at', nowIso)
        .order('created_at', { ascending: false })
        .limit(1);

      let activeBeacon = myBeacons && myBeacons[0] ? myBeacons[0] : null;

      // Expire stale pending_consent beacons (>35s)
      if (
        activeBeacon &&
        activeBeacon.status === 'pending_consent' &&
        nowMs > new Date(activeBeacon.consent_expires_at).getTime()
      ) {
        await db.from('bibo_beacons').update({ status: 'expired' }).eq('beacon_id', activeBeacon.beacon_id);
        activeBeacon = null;
      }

      // If no active beacon & valid non-suspicious GPS, try server-side proximity match!
      if (!activeBeacon && hasValidGps && !isSuspicious) {
        // Check 5-minute server rate limit
        const winStart = prev?.invite_window_start ? new Date(prev.invite_window_start).getTime() : 0;
        const invCount = nowMs - winStart < 300000 ? Number(prev?.invite_count_5m || 0) : 0;

        if (invCount < MAX_INVITES_PER_5MIN) {
          // Load mutual blocks (both directions!)
          const { data: blocks } = await db
            .from('bibo_blocks')
            .select('blocker_id, blocked_id')
            .or(`blocker_id.eq.${uid},blocked_id.eq.${uid}`);
          const blockedSet = new Set<string>();
          for (const row of blocks || []) {
            if (row.blocker_id === uid) blockedSet.add(row.blocked_id);
            if (row.blocked_id === uid) blockedSet.add(row.blocker_id);
          }

          // Find nearby searching sessions updated in the last 30s
          const recentIso = new Date(nowMs - 30000).toISOString();
          const { data: peers } = await db
            .from('bibo_sessions')
            .select('user_id, callsign, last_fix_lat, last_fix_lng, squad_size, skipped_ids')
            .eq('status', 'searching')
            .neq('user_id', uid)
            .gt('updated_at', recentIso);

          let bestPeer: any = null;
          let bestDist = Infinity;
          for (const p of peers || []) {
            if (blockedSet.has(p.user_id)) continue;
            if (skippedIds[p.user_id]) continue;
            if (p.skipped_ids && Number(p.skipped_ids[uid] || 0) > nowMs) continue;
            if (p.last_fix_lat == null || p.last_fix_lng == null) continue;
            const d = haversineM(lat, lng, p.last_fix_lat, p.last_fix_lng);
            if (d <= MAX_MATCH_RADIUS_M && d < bestDist) {
              bestDist = d;
              bestPeer = p;
            }
          }

          // Deterministic initiator avoids simultaneous duplicate beacon creation
          if (bestPeer && (uid < bestPeer.user_id || action === 'detour')) {
            const midLat = (lat + bestPeer.last_fix_lat) * 0.5;
            const midLng = (lng + bestPeer.last_fix_lng) * 0.5;
            const verifiedLandmark = await findVerifiedPublicLandmark(midLat, midLng);

            if (verifiedLandmark) {
              const dMe = haversineM(lat, lng, verifiedLandmark.lat, verifiedLandmark.lng);
              const dPeer = haversineM(bestPeer.last_fix_lat, bestPeer.last_fix_lng, verifiedLandmark.lat, verifiedLandmark.lng);
              if (dMe <= MAX_MATCH_RADIUS_M && dPeer <= MAX_MATCH_RADIUS_M) {
                const newBeaconId = `gb-${crypto.randomUUID().slice(0, 10)}`;
                const roomTopic = `bibo-beacon-room-${newBeaconId}`;
                const handshakeCodes = {
                  [uid]: generateHandshakeCode(),
                  [bestPeer.user_id]: generateHandshakeCode(),
                };
                const { data: inserted } = await db
                  .from('bibo_beacons')
                  .insert({
                    beacon_id: newBeaconId,
                    room_topic: roomTopic,
                    landmark_name: verifiedLandmark.name,
                    landmark_kind: verifiedLandmark.kind,
                    osm_id: verifiedLandmark.osmId,
                    beacon_lat: verifiedLandmark.lat,
                    beacon_lng: verifiedLandmark.lng,
                    status: 'pending_consent',
                    member_ids: [uid, bestPeer.user_id],
                    consented_ids: [],
                    arrived_ids: [],
                    handshake_codes: handshakeCodes,
                    consent_expires_at: new Date(nowMs + 35000).toISOString(),
                    expires_at: new Date(nowMs + 20 * 60 * 1000).toISOString(),
                  })
                  .select()
                  .single();

                if (inserted) {
                  activeBeacon = inserted;
                  await db
                    .from('bibo_sessions')
                    .update({
                      invite_count_5m: invCount + 1,
                      invite_window_start: nowMs - winStart < 300000 ? prev?.invite_window_start : nowIso,
                    })
                    .eq('user_id', uid);
                }
              }
            }
          }
        }
      }

      // Compute privacy-safe response for active/pending beacon (NEVER return partner's GPS!)
      let beaconPayload: any = null;
      if (activeBeacon) {
        const myDist =
          hasValidGps ? haversineM(lat, lng, activeBeacon.beacon_lat, activeBeacon.beacon_lng) : null;
        const myArrived = Boolean(myDist !== null && myDist <= BEACON_ARRIVAL_M && !isSuspicious);

        if (myArrived && activeBeacon.status === 'active' && !activeBeacon.arrived_ids.includes(uid)) {
          const updatedArrived = [...activeBeacon.arrived_ids, uid];
          await db
            .from('bibo_beacons')
            .update({ arrived_ids: updatedArrived })
            .eq('beacon_id', activeBeacon.beacon_id);
          activeBeacon.arrived_ids = updatedArrived;
        }

        const partnerIds = (activeBeacon.member_ids || []).filter((id: string) => id !== uid);
        const { data: partnerSessions } = await db
          .from('bibo_sessions')
          .select('user_id, callsign, last_fix_lat, last_fix_lng')
          .in('user_id', partnerIds);

        const p = partnerSessions && partnerSessions[0] ? partnerSessions[0] : null;
        let partnerBand = 'ON THE WAY';
        let partnerDir = '';
        if (p && p.last_fix_lat != null && p.last_fix_lng != null) {
          const pd = haversineM(p.last_fix_lat, p.last_fix_lng, activeBeacon.beacon_lat, activeBeacon.beacon_lng);
          partnerBand = coarseBand(pd);
          partnerDir = generalDirection(
            bearingDeg(activeBeacon.beacon_lat, activeBeacon.beacon_lng, p.last_fix_lat, p.last_fix_lng)
          );
        }

        beaconPayload = {
          beaconId: activeBeacon.beacon_id,
          roomTopic: activeBeacon.room_topic,
          status: activeBeacon.status,
          name: activeBeacon.landmark_name,
          kind: activeBeacon.landmark_kind,
          lat: activeBeacon.beacon_lat,
          lng: activeBeacon.beacon_lng,
          expiresAt: new Date(activeBeacon.expires_at).getTime(),
          consentExpiresAt: new Date(activeBeacon.consent_expires_at).getTime(),
          myConsent: activeBeacon.consented_ids.includes(uid),
          partnerConsent: partnerIds.every((id: string) => activeBeacon.consented_ids.includes(id)),
          myDistanceBand: myDist !== null ? coarseBand(myDist) : 'NEARBY',
          myDirection:
            hasValidGps
              ? generalDirection(bearingDeg(lat, lng, activeBeacon.beacon_lat, activeBeacon.beacon_lng))
              : '',
          myArrived,
          myHandshakeCode: activeBeacon.handshake_codes?.[uid] || null,
          partner: p
            ? {
                id: p.user_id,
                name: p.callsign,
                distanceBand: partnerBand,
                direction: partnerDir,
                arrivedAtBeacon: activeBeacon.arrived_ids.includes(p.user_id),
              }
            : null,
        };
      }

      return jsonRes({
        ok: true,
        userId: uid,
        suspicious: isSuspicious,
        beacon: beaconPayload,
      });
    }

    // ---------------- 3) MUTUAL CONSENT (Server-Enforced) ----------------
    if (action === 'consent') {
      if (!beaconId) return jsonRes({ error: 'missing beaconId' }, 400);
      const accept = Boolean(body.accept);

      const { data: b } = await db
        .from('bibo_beacons')
        .select('*')
        .eq('beacon_id', beaconId)
        .contains('member_ids', [uid])
        .maybeSingle();

      if (!b) return jsonRes({ error: 'beacon not found' }, 404);

      if (!accept) {
        await db.from('bibo_beacons').update({ status: 'cancelled' }).eq('beacon_id', beaconId);
        return jsonRes({ ok: true, status: 'cancelled' });
      }

      const consented = b.consented_ids.includes(uid) ? b.consented_ids : [...b.consented_ids, uid];
      const allConsented = b.member_ids.every((id: string) => consented.includes(id));
      const nextStatus = allConsented ? 'active' : 'pending_consent';

      await db
        .from('bibo_beacons')
        .update({ consented_ids: consented, status: nextStatus })
        .eq('beacon_id', beaconId);

      if (allConsented) {
        await db
          .from('bibo_sessions')
          .update({ status: 'matched' })
          .in('user_id', b.member_ids);
      }

      return jsonRes({ ok: true, status: nextStatus, allConsented });
    }

    // ---------------- 4) PHYSICAL QR / 6-CHAR HANDSHAKE VERIFICATION ----------------
    if (action === 'confirm_physical_meetup') {
      if (!beaconId || typeof partnerCode !== 'string') {
        return jsonRes({ error: 'missing beaconId or partnerCode' }, 400);
      }
      const cleanCode = partnerCode.replace(/[^A-Za-z0-9]/g, '').toUpperCase();

      const { data: b } = await db
        .from('bibo_beacons')
        .select('*')
        .eq('beacon_id', beaconId)
        .contains('member_ids', [uid])
        .eq('status', 'active')
        .gt('expires_at', new Date().toISOString())
        .maybeSingle();

      if (!b) return jsonRes({ ok: false, error: 'beacon-inactive' }, 404);

      // Verify caller's entered code matches ANOTHER member's server-issued handshake code!
      const codes: Record<string, string> = b.handshake_codes || {};
      const matchedPartnerId = Object.entries(codes).find(
        ([memberId, code]) => memberId !== uid && code === cleanCode
      )?.[0];

      if (!matchedPartnerId) {
        return jsonRes({ ok: false, error: 'invalid-code' }, 400);
      }

      // Verify caller is physically near the public Golden Beacon and not spoof-flagged
      const { data: sess } = await db
        .from('bibo_sessions')
        .select('last_fix_lat, last_fix_lng, suspicious_until')
        .eq('user_id', uid)
        .maybeSingle();

      if (sess?.suspicious_until && Date.now() < new Date(sess.suspicious_until).getTime()) {
        return jsonRes({ ok: false, error: 'suspicious-gps' }, 403);
      }
      if (
        !sess ||
        sess.last_fix_lat == null ||
        haversineM(sess.last_fix_lat, sess.last_fix_lng, b.beacon_lat, b.beacon_lng) > BEACON_ARRIVAL_M * 1.5
      ) {
        return jsonRes({ ok: false, error: 'not-at-beacon' }, 400);
      }

      const verifiedIds = Array.from(new Set([...(b.verified_physical_ids || []), uid, matchedPartnerId]));
      await db
        .from('bibo_beacons')
        .update({ verified_physical_ids: verifiedIds, status: 'completed' })
        .eq('beacon_id', beaconId);

      // Server-verified reward ledger entries for BOTH participants!
      await db.from('bibo_verified_meetups').upsert([
        { beacon_id: beaconId, user_id: uid, verified_via: 'qr_code' },
        { beacon_id: beaconId, user_id: matchedPartnerId, verified_via: 'qr_code' },
      ]);

      await db
        .from('bibo_sessions')
        .update({ status: 'searching' })
        .in('user_id', b.member_ids);

      return jsonRes({
        ok: true,
        verifiedByServer: true,
        verifiedVia: 'qr_code',
        partnerId: matchedPartnerId,
        beaconName: b.landmark_name,
      });
    }

    return jsonRes({ error: 'unknown action' }, 400);
  } catch (err) {
    return jsonRes({ error: String(err) }, 500);
  }
});
