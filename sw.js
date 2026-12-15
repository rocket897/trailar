// bibo.run — Instant-Load PWA Service Worker
// Caches core app shell + Nano Banana sprites/comics/art for fast launches outdoors,
// while bypassing live Supabase multiplayer, OSRM routing, Nominatim search & GTM.

const CACHE_VERSION = 'bibo-run-v2.0.20';
const SHELL_CACHE = `${CACHE_VERSION}-shell`;
const MEDIA_CACHE = `${CACHE_VERSION}-media`;

// Core files needed for an instant splash + AR launch even on weak trail signal
const PRECACHE_SHELL = [
  './',
  './index.html',
  './manifest.json',
  './styles.css',
  './assets/art/bibo-app-icon.jpg',
  './assets/art/bibo-sprites.jpg',
  './assets/art/bibo-partner-sprites.jpg',
  './assets/art/bibo-victory-badge.jpg',
  './assets/art/bibo-duo-meetup.jpg',
];

// Never cache live realtime multiplayer, GPS routing, geocoding, or analytics endpoints
const BYPASS_HOSTS = [
  'supabase.co',
  'router.project-osrm.org',
  'nominatim.openstreetmap.org',
  'googletagmanager.com',
  'google-analytics.com',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) =>
        Promise.allSettled(
          PRECACHE_SHELL.map((url) =>
            cache.add(new Request(url, { cache: 'reload' })).catch(() => {})
          )
        )
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith('bibo-run-') && k !== SHELL_CACHE && k !== MEDIA_CACHE)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

function shouldBypass(url) {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return true;
  return BYPASS_HOSTS.some((host) => url.hostname.endsWith(host));
}

function isMediaAsset(url) {
  return (
    url.origin === self.location.origin &&
    /\.(jpg|jpeg|png|webp|gif|svg|woff2?)(\?.*)?$/i.test(url.pathname)
  );
}

function isFontOrCdnStatic(url) {
  return (
    url.hostname === 'fonts.googleapis.com' ||
    url.hostname === 'fonts.gstatic.com' ||
    url.hostname === 'cdn.jsdelivr.net'
  );
}

async function networkFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const fresh = await fetch(request);
    if (fresh && fresh.ok && fresh.type !== 'opaque') {
      cache.put(request, fresh.clone()).catch(() => {});
    }
    return fresh;
  } catch {
    // Try exact request first, then path-without-query fallback (handles ?v= cache-busters offline!)
    const cached = await cache.match(request);
    if (cached) return cached;
    const url = new URL(request.url);
    if (url.search) {
      const noQuery = await cache.match(url.origin + url.pathname);
      if (noQuery) return noQuery;
    }
    if (request.mode === 'navigate') {
      const shellFallback = await cache.match('./index.html');
      if (shellFallback) return shellFallback;
    }
    throw new Error('Offline and not cached');
  }
}

async function staleWhileRevalidate(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);

  const networkPromise = fetch(request)
    .then((fresh) => {
      if (fresh && (fresh.ok || fresh.type === 'opaque')) {
        cache.put(request, fresh.clone()).catch(() => {});
      }
      return fresh;
    })
    .catch(() => null);

  if (cached) {
    // Serve instantly from cache while refreshing quietly in the background
    return cached;
  }
  const fresh = await networkPromise;
  if (fresh) return fresh;
  throw new Error('Asset unavailable offline');
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (shouldBypass(url)) return;

  // 1) Heavy Nano Banana art, sprites, comics & fonts -> Stale-While-Revalidate (instant load!)
  if (isMediaAsset(url) || isFontOrCdnStatic(url)) {
    event.respondWith(staleWhileRevalidate(req, MEDIA_CACHE));
    return;
  }

  // 2) Same-origin HTML, JS, CSS, JSON -> Network-First (always fresh releases, works offline!)
  if (url.origin === self.location.origin) {
    event.respondWith(networkFirst(req, SHELL_CACHE));
  }
});
