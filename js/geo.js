// Geodesic utilities, pedestrian routing (OSRM), obstacle detouring, and shareable trail encoding.

const EARTH_RADIUS = 6371000; // meters
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

/**
 * Great-circle distance in meters between two { lat, lng } coordinates.
 */
export function haversineDistance(a, b) {
  const dLat = (b.lat - a.lat) * DEG2RAD;
  const dLng = (b.lng - a.lng) * DEG2RAD;
  const lat1 = a.lat * DEG2RAD;
  const lat2 = b.lat * DEG2RAD;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Initial compass bearing in degrees [0, 360) from point a to point b.
 * 0 = North, 90 = East, 180 = South, 270 = West.
 */
export function bearingDeg(a, b) {
  const lat1 = a.lat * DEG2RAD;
  const lat2 = b.lat * DEG2RAD;
  const dLng = (b.lng - a.lng) * DEG2RAD;
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return ((Math.atan2(y, x) * RAD2DEG) + 360) % 360;
}

/**
 * Convert a target lat/lng into local East-North-Up (ENU) meters relative to origin.
 * In Three.js: x = east, z = -north.
 */
export function latLngToLocalENU(origin, target) {
  const dLat = (target.lat - origin.lat) * DEG2RAD;
  const dLng = (target.lng - origin.lng) * DEG2RAD;
  const meanLat = ((origin.lat + target.lat) / 2) * DEG2RAD;
  return {
    east: dLng * EARTH_RADIUS * Math.cos(meanLat),
    north: dLat * EARTH_RADIUS,
  };
}

/**
 * Offset a coordinate by local meters (east, north).
 */
export function offsetLatLng(origin, eastMeters, northMeters) {
  const dLat = (northMeters / EARTH_RADIUS) * RAD2DEG;
  const dLng =
    (eastMeters / (EARTH_RADIUS * Math.cos(origin.lat * DEG2RAD))) * RAD2DEG;
  return {
    lat: origin.lat + dLat,
    lng: origin.lng + dLng,
  };
}

/**
 * Signed shortest angle difference (target - current) in [-180, 180].
 */
export function angleDeltaDeg(current, target) {
  let diff = ((target - current + 540) % 360) - 180;
  return diff;
}

/**
 * Human-readable relative direction cue based on relative angle [-180, 180].
 */
export function getTurnCue(relAngle) {
  const abs = Math.abs(relAngle);
  if (abs <= 22) return { label: 'Straight', icon: '↑', side: 'ahead' };
  if (abs <= 65) {
    return relAngle > 0
      ? { label: 'Bear Right', icon: '↗', side: 'right' }
      : { label: 'Bear Left', icon: '↖', side: 'left' };
  }
  if (abs <= 130) {
    return relAngle > 0
      ? { label: 'Turn Right', icon: '→', side: 'right' }
      : { label: 'Turn Left', icon: '←', side: 'left' };
  }
  return { label: 'Turn Around', icon: '↺', side: 'behind' };
}

/**
 * Format distance nicely (e.g. "42 m" or "1.2 km").
 */
export function formatDistance(meters) {
  if (!Number.isFinite(meters)) return '—';
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(2)} km`;
}

/**
 * Resample a polyline into evenly spaced AR breadcrumbs while preserving corners and endpoints.
 */
export function densifyRoute(points, spacingMeters = 18) {
  if (!points || points.length === 0) return [];
  if (points.length === 1) return [{ ...points[0], isMilestone: true }];

  const result = [];
  for (let i = 0; i < points.length - 1; i++) {
    const start = points[i];
    const end = points[i + 1];
    const segDist = haversineDistance(start, end);

    if (i === 0) {
      result.push({
        lat: start.lat,
        lng: start.lng,
        label: start.label || null,
        isMilestone: Boolean(start.isMilestone),
      });
    }

    if (segDist <= spacingMeters) {
      result.push({
        lat: end.lat,
        lng: end.lng,
        label: end.label || null,
        isMilestone: Boolean(end.isMilestone || i === points.length - 2),
      });
      continue;
    }

    const steps = Math.max(1, Math.round(segDist / spacingMeters));
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      const isEnd = s === steps;
      result.push({
        lat: start.lat + (end.lat - start.lat) * t,
        lng: start.lng + (end.lng - start.lng) * t,
        label: isEnd ? (end.label || null) : null,
        isMilestone: isEnd && Boolean(end.isMilestone || i === points.length - 2),
      });
    }
  }

  // Filter out points that are way too close to each other (< 4m) unless final destination
  const cleaned = [];
  for (let i = 0; i < result.length; i++) {
    const pt = result[i];
    const isLast = i === result.length - 1;
    if (
      cleaned.length === 0 ||
      isLast ||
      pt.isMilestone ||
      haversineDistance(cleaned[cleaned.length - 1], pt) >= 6
    ) {
      cleaned.push(pt);
    }
  }
  return cleaned;
}

/**
 * Minimum distance (meters) from a point to a polyline (array of { lat, lng }).
 */
export function distanceToPolyline(pos, polyline) {
  if (!polyline || polyline.length === 0) return Infinity;
  if (polyline.length === 1) return haversineDistance(pos, polyline[0]);

  let minDist = Infinity;
  for (let i = 0; i < polyline.length - 1; i++) {
    const a = latLngToLocalENU(pos, polyline[i]);
    const b = latLngToLocalENU(pos, polyline[i + 1]);
    // pos is at (0, 0)
    const abx = b.east - a.east;
    const aby = b.north - a.north;
    const lenSq = abx * abx + aby * aby;
    let t = 0;
    if (lenSq > 0.0001) {
      t = Math.max(0, Math.min(1, -(a.east * abx + a.north * aby) / lenSq));
    }
    const cx = a.east + t * abx;
    const cy = a.north + t * aby;
    const d = Math.hypot(cx, cy);
    if (d < minDist) minDist = d;
  }
  return minDist;
}

/**
 * Fetch a pedestrian walking route through an ordered array of via points using public OSRM.
 * Automatically avoids buildings, rivers, highways by sticking to OSM walkways.
 * Falls back gracefully to direct waypoints if offline or OSRM fails.
 */
export async function fetchWalkingRoute(viaPoints) {
  if (!viaPoints || viaPoints.length < 2) {
    return { coordinates: viaPoints || [], totalDistance: 0, duration: 0, provider: 'direct' };
  }

  const coordsParam = viaPoints
    .map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`)
    .join(';');

  // Use OSM walking profile on OSRM demo server (foot profile)
  const urls = [
    `https://routing.openstreetmap.de/routed-foot/route/v1/foot/${coordsParam}?overview=full&geometries=geojson&steps=true`,
    `https://router.project-osrm.org/route/v1/foot/${coordsParam}?overview=full&geometries=geojson&steps=true`,
  ];

  for (const url of urls) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 7000);
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timeout);
      if (!res.ok) continue;

      const data = await res.json();
      if (data.code === 'Ok' && data.routes && data.routes.length > 0) {
        const route = data.routes[0];
        const coords = route.geometry.coordinates.map(([lng, lat]) => ({ lat, lng }));
        const steps = (route.legs || []).flatMap((leg) => leg.steps || []);
        return {
          ok: true,
          coordinates: coords,
          totalDistance: route.distance,
          duration: route.duration,
          steps,
          provider: 'osrm-foot',
        };
      }
    } catch {
      // Try next endpoint
    }
  }

  // Never fabricate unsafe straight-line walking directions through buildings/roads when routing fails!
  let totalDistance = 0;
  for (let i = 0; i < viaPoints.length - 1; i++) {
    totalDistance += haversineDistance(viaPoints[i], viaPoints[i + 1]);
  }
  return {
    ok: false,
    coordinates: [],
    totalDistance,
    duration: 0,
    steps: [],
    provider: 'failed',
  };
}

/**
 * Compute an obstacle detour route when the user taps "Path Blocked".
 * Creates perpendicular bypass candidates (~45m left and right of the blocked spot),
 * requests walking routes for both, and picks the shortest route that stays clear of the obstacle.
 */
export async function fetchDetourRoute(playerPos, destination, obstaclePos, existingObstacles = []) {
  const allObstacles = [...existingObstacles, obstaclePos];
  const brg = bearingDeg(playerPos, obstaclePos);
  const leftBrg = (brg - 90 + 360) % 360;
  const rightBrg = (brg + 90) % 360;

  const offsets = [45, 85]; // Try 45m detour first, then wider 85m detour
  const candidates = [];

  for (const dist of offsets) {
    for (const angle of [leftBrg, rightBrg]) {
      const rad = angle * DEG2RAD;
      const via = offsetLatLng(
        obstaclePos,
        Math.sin(rad) * dist,
        Math.cos(rad) * dist
      );
      candidates.push(via);
    }
  }

  const routes = await Promise.all(
    candidates.map((via) => fetchWalkingRoute([playerPos, via, destination]))
  );

  // Score routes: prefer routes that stay > 20m away from all marked obstacles and are shortest
  let best = null;
  let bestScore = Infinity;

  for (const r of routes) {
    if (!r.ok || !r.coordinates || r.coordinates.length < 2) continue;
    let minObsClearance = Infinity;
    for (const obs of allObstacles) {
      const d = distanceToPolyline(obs, r.coordinates);
      if (d < minObsClearance) minObsClearance = d;
    }
    const penalty = minObsClearance < 18 ? (18 - minObsClearance) * 60 : 0;
    const score = r.totalDistance + penalty;
    if (score < bestScore) {
      bestScore = score;
      best = r;
    }
  }

  return best || fetchWalkingRoute([playerPos, destination]);
}

/**
 * Convert an exact distance (meters) into a privacy-safe coarse distance band.
 * Exact player-to-player coordinates are NEVER transmitted.
 */
export function formatCoarseDistanceBand(meters) {
  if (typeof meters !== 'number' || !Number.isFinite(meters)) return 'NEARBY';
  if (meters <= 25) return 'AT BEACON';
  if (meters <= 75) return '< 75 m';
  if (meters <= 150) return '75–150 m';
  if (meters <= 300) return '150–300 m';
  if (meters <= 600) return '300–600 m';
  if (meters <= 1200) return '600 m–1.2 km';
  if (meters <= 2500) return '1.2–2.5 km';
  return '2.5–5 km';
}

/**
 * Convert a compass bearing (0..360 deg) into a general 8-point cardinal direction.
 */
export function bearingToGeneralDirection(deg) {
  if (typeof deg !== 'number' || !Number.isFinite(deg)) return '';
  const dirs = ['North', 'Northeast', 'East', 'Southeast', 'South', 'Southwest', 'West', 'Northwest'];
  const idx = Math.round((((deg % 360) + 360) % 360) / 45) % 8;
  return dirs[idx];
}

/**
 * Pick a neutral PUBLIC Golden Beacon landmark near the coarse midpoint between two explorers.
 * Neither player's exact GPS is ever used or shared — only coarse neighborhood cells (~2km grid).
 * Queries public OSM landmarks (parks, plazas, cafés, libraries, transit) and falls back to the
 * nearest public pedestrian road intersection via OSRM /nearest.
 */
export async function findPublicGoldenBeacon(coarseA, coarseB) {
  const midLat = (coarseA.lat + coarseB.lat) * 0.5;
  const midLng = (coarseA.lng + coarseB.lng) * 0.5;

  // 1) Try to snap to a real public landmark near the coarse midpoint via Nominatim
  const queries = ['park', 'plaza', 'cafe', 'square', 'library', 'station'];
  const pad = 0.015; // ~1.5 km search box around coarse midpoint
  const viewbox = `${(midLng - pad).toFixed(4)},${(midLat + pad).toFixed(4)},${(midLng + pad).toFixed(4)},${(midLat - pad).toFixed(4)}`;

  for (const q of queries.slice(0, 3)) {
    try {
      const params = new URLSearchParams({
        q,
        format: 'json',
        limit: '3',
        bounded: '1',
        viewbox,
      });
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 4500);
      const res = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      clearTimeout(timeout);
      if (!res.ok) continue;
      const items = await res.json();
      if (Array.isArray(items) && items.length > 0) {
        const best = items[0];
        const lat = parseFloat(best.lat);
        const lng = parseFloat(best.lon);
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
          const shortName = (best.name || best.display_name?.split(',')[0] || 'Public Plaza').slice(0, 36);
          return {
            name: shortName,
            kind: q,
            lat: Number(lat.toFixed(5)),
            lng: Number(lng.toFixed(5)),
          };
        }
      }
    } catch {
      // Fall through to next landmark query or OSRM nearest public walkway
    }
  }

  // 2) Fallback: snap coarse midpoint to nearest public pedestrian street via OSRM /nearest
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4500);
    const res = await fetch(
      `https://routing.openstreetmap.de/routed-foot/nearest/v1/foot/${midLng.toFixed(4)},${midLat.toFixed(4)}?number=1`,
      { signal: controller.signal }
    );
    clearTimeout(timeout);
    if (res.ok) {
      const data = await res.json();
      const wp = data?.waypoints?.[0];
      if (wp && Array.isArray(wp.location) && wp.location.length === 2) {
        return {
          name: wp.name ? `${wp.name} Beacon` : 'Golden Trail Crossing',
          kind: 'walkway',
          lat: Number(wp.location[1].toFixed(5)),
          lng: Number(wp.location[0].toFixed(5)),
        };
      }
    }
  } catch {
    // ignore
  }

  // 3) Last-resort neutral coarse grid beacon (still NEVER either player's exact GPS!)
  return {
    name: 'Golden Beacon Plaza',
    kind: 'beacon',
    lat: Number(midLat.toFixed(4)),
    lng: Number(midLng.toFixed(4)),
  };
}

/**
 * Geocode a place search query via OpenStreetMap Nominatim.
 */
export async function searchPlace(query, nearPos = null) {
  const params = new URLSearchParams({
    q: query,
    format: 'json',
    limit: '5',
  });
  if (nearPos) {
    const pad = 0.08;
    params.set(
      'viewbox',
      `${nearPos.lng - pad},${nearPos.lat + pad},${nearPos.lng + pad},${nearPos.lat - pad}`
    );
  }
  const res = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) return [];
  const items = await res.json();
  return items.map((item) => ({
    name: item.display_name,
    shortName: item.name || item.display_name.split(',')[0],
    lat: parseFloat(item.lat),
    lng: parseFloat(item.lon),
  }));
}

export const SOLO_CHAPTERS = [
  {
    name: 'SUNLIT MEADOW LOOP',
    beaconNum: 1,
    offsets: [
      { east: 8, north: 20, label: 'Start Gate' },
      { east: 24, north: 42, label: 'Sunlit Bend' },
      { east: 50, north: 44, label: 'Golden Orb' },
      { east: 62, north: 18, label: 'Hidden Cache' },
      { east: 38, north: -6, label: 'Final Stretch' },
      { east: 14, north: -12, label: 'Meadow Beacon' },
    ],
  },
  {
    name: 'HARBOR MIST CIRCUIT',
    beaconNum: 2,
    offsets: [
      { east: -10, north: 18, label: 'Pier Steps' },
      { east: -34, north: 34, label: 'Sea Lantern' },
      { east: -46, north: 6, label: 'Mist Marker' },
      { east: -28, north: -22, label: 'Tide Pool' },
      { east: 4, north: -26, label: 'Harbor Turn' },
      { east: 16, north: -4, label: 'Harbor Beacon' },
    ],
  },
  {
    name: 'BAMBOO MAZE SPRINT',
    beaconNum: 3,
    offsets: [
      { east: 14, north: 16, label: 'Bamboo Gate' },
      { east: -12, north: 34, label: 'Whispering Turn' },
      { east: 20, north: 52, label: 'Moss Marker' },
      { east: -6, north: 70, label: 'Emerald Orb' },
      { east: 24, north: 84, label: 'Grove Crossing' },
      { east: 10, north: 58, label: 'Bamboo Beacon' },
    ],
  },
  {
    name: 'KITSUNE LANTERN WALK',
    beaconNum: 4,
    offsets: [
      { east: 18, north: 12, label: 'Torii Lantern' },
      { east: 36, north: 30, label: 'Fox Shrine' },
      { east: 14, north: 46, label: 'Spirit Bridge' },
      { east: -18, north: 32, label: 'Twilight Bend' },
      { east: -10, north: 6, label: 'Lantern Glow' },
      { east: 8, north: 24, label: 'Kitsune Beacon' },
    ],
  },
  {
    name: 'SUNRISE CLUB STROLL',
    beaconNum: 5,
    offsets: [
      { east: 0, north: 22, label: '6:30 AM Start' },
      { east: 26, north: 28, label: 'Morning Ridge' },
      { east: 40, north: 4, label: 'Coffee Corner' },
      { east: 22, north: -20, label: 'Sunny Overlook' },
      { east: -8, north: -18, label: 'Park Bench' },
      { east: -14, north: 8, label: 'Sunrise Beacon' },
    ],
  },
  {
    name: 'SUMMIT CROWN LOOP',
    beaconNum: 6,
    offsets: [
      { east: 10, north: 24, label: 'Base Camp' },
      { east: 34, north: 48, label: 'Skyline Step' },
      { east: 12, north: 72, label: 'Cloud Crest' },
      { east: -20, north: 60, label: 'Wind Chime' },
      { east: -28, north: 28, label: 'Golden Ridge' },
      { east: -4, north: 10, label: 'Summit Beacon' },
    ],
  },
];

/**
 * Generate a themed solo discovery trail loop around a starting point so playing alone
 * in an empty city feels fresh, varied, and rewarding from step one!
 */
export function buildDemoTrail(origin, chapterIdx = 0) {
  const chapter = SOLO_CHAPTERS[Math.abs(chapterIdx) % SOLO_CHAPTERS.length];
  return chapter.offsets.map((o, idx) => ({
    ...offsetLatLng(origin, o.east, o.north),
    label: o.label,
    chapterName: chapter.name,
    isMilestone: true,
    id: idx + 1,
  }));
}

function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToUtf8(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

/**
 * Encode a trail (mode + checkpoints) into a compact UTF-8-safe URL hash for sharing
 * (supports Hindi, Japanese, Arabic, emoji & all Unicode place names!).
 */
export function encodeTrailToHash(mode, checkpoints) {
  const payload = {
    m: mode === 'custom' ? 'c' : 'r',
    p: checkpoints.map((pt) => [
      Number(pt.lat.toFixed(5)),
      Number(pt.lng.toFixed(5)),
      pt.label || '',
    ]),
  };
  return `#trail=${encodeURIComponent(utf8ToBase64(JSON.stringify(payload)))}`;
}

/**
 * Decode a shared trail from window.location.hash, if present.
 */
export function decodeTrailFromHash(hash) {
  if (!hash || !hash.startsWith('#trail=')) return null;
  try {
    const encoded = decodeURIComponent(hash.slice('#trail='.length));
    let raw;
    try {
      raw = base64ToUtf8(encoded);
    } catch {
      raw = atob(encoded);
    }
    const data = JSON.parse(raw);
    if (!Array.isArray(data.p) || data.p.length === 0) return null;
    return {
      mode: data.m === 'c' ? 'custom' : 'route',
      checkpoints: data.p.map(([lat, lng, label]) => ({
        lat,
        lng,
        label: label || null,
        isMilestone: true,
      })),
    };
  } catch {
    return null;
  }
}
