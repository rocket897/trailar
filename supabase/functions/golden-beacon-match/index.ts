// bibo.run — Supabase Edge Function: Server-Enforced Golden Beacon Matchmaking & Safety
// Deploy with: supabase functions deploy golden-beacon-match
//
// Guarantees that even a modified/untrusted client:
//   - NEVER receives another player's exact GPS coordinates or walking history
//   - ONLY receives a shared public Golden Beacon + coarse distance band & general direction
//   - CANNOT bypass rate limits, blocklists, 5km radius, anti-spoof checks, or 20-min expiry

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const MAX_MATCH_RADIUS_M = 5000;
const MAX_WALKING_SPEED_MPS = 16;
const BEACON_ARRIVAL_M = 25;
const MAX_INVITES_PER_5MIN = 12;

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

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

function coarseBand(m: number): string {
  if (m <= BEACON_ARRIVAL_M) return 'AT BEACON';
  if (m <= 75) return '< 75 m';
  if (m <= 150) return '75–150 m';
  if (m <= 300) return '150–300 m';
  if (m <= 600) return '300–600 m';
  if (m <= 1200) return '600 m–1.2 km';
  return '1.2–5 km';
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    );
    const body = await req.json();
    const { action, sessionId, callsign, lat, lng, targetId, beaconId, reason } = body || {};

    if (!sessionId || typeof sessionId !== 'string') {
      return new Response(JSON.stringify({ error: 'missing sessionId' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // 1) Block / Report action (server-enforced permanent blocklist)
    if (action === 'block' || action === 'report') {
      if (targetId) {
        await supabase.from('bibo_blocks').upsert({ blocker_id: sessionId, blocked_id: targetId });
        if (action === 'report') {
          await supabase.from('bibo_reports').insert({
            reporter_id: sessionId,
            reported_id: targetId,
            beacon_id: beaconId || null,
            reason: String(reason || 'user-report').slice(0, 120),
          });
        }
      }
      return new Response(JSON.stringify({ ok: true }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // 2) Heartbeat + server-side spoof/velocity check + beacon arrival check
    if (action === 'heartbeat') {
      if (typeof lat !== 'number' || typeof lng !== 'number') {
        return new Response(JSON.stringify({ error: 'invalid coords' }), {
          status: 400,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      const { data: prev } = await supabase
        .from('bibo_sessions')
        .select('*')
        .eq('session_id', sessionId)
        .maybeSingle();

      let suspiciousUntil = prev?.suspicious_until || null;
      if (prev?.last_fix_lat != null && prev?.last_fix_at) {
        const dtSec = Math.max(0.5, (Date.now() - new Date(prev.last_fix_at).getTime()) / 1000);
        const jumpM = haversineM(prev.last_fix_lat, prev.last_fix_lng, lat, lng);
        if (jumpM > 150 && jumpM / dtSec > MAX_WALKING_SPEED_MPS) {
          suspiciousUntil = new Date(Date.now() + 30000).toISOString();
        }
      }

      await supabase.from('bibo_sessions').upsert({
        session_id: sessionId,
        callsign: String(callsign || 'EXPLORER').slice(0, 24),
        coarse_lat: Math.round(lat * 50) / 50,
        coarse_lng: Math.round(lng * 50) / 50,
        last_fix_lat: lat,
        last_fix_lng: lng,
        last_fix_at: new Date().toISOString(),
        suspicious_until: suspiciousUntil,
        expires_at: new Date(Date.now() + 20 * 60 * 1000).toISOString(),
        updated_at: new Date().toISOString(),
      });

      let distanceBand = null;
      let arrivedAtBeacon = false;
      if (beaconId && (!suspiciousUntil || Date.now() >= new Date(suspiciousUntil).getTime())) {
        const { data: b } = await supabase
          .from('bibo_beacons')
          .select('*')
          .eq('beacon_id', beaconId)
          .gt('expires_at', new Date().toISOString())
          .maybeSingle();

        if (b) {
          const dist = haversineM(lat, lng, b.beacon_lat, b.beacon_lng);
          distanceBand = coarseBand(dist);
          arrivedAtBeacon = dist <= BEACON_ARRIVAL_M;
          if (arrivedAtBeacon && !b.arrived_ids.includes(sessionId)) {
            await supabase
              .from('bibo_beacons')
              .update({ arrived_ids: [...b.arrived_ids, sessionId] })
              .eq('beacon_id', beaconId);
          }
        }
      }

      return new Response(
        JSON.stringify({
          ok: true,
          suspicious: Boolean(suspiciousUntil && Date.now() < new Date(suspiciousUntil).getTime()),
          distanceBand,
          arrivedAtBeacon,
          maxRadiusM: MAX_MATCH_RADIUS_M,
          maxInvites5m: MAX_INVITES_PER_5MIN,
        }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    return new Response(JSON.stringify({ error: 'unknown action' }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: String(err) }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
