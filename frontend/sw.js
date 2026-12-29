// J.A.R.V.I.S. Service Worker — Static asset caching + clean updates
const CACHE_NAME = 'jarvis-pwa-v12';
const STATIC_ASSETS = [
  '/',
  '/manifest.json',
  '/static/icon.svg',
  '/static/styles.css?v=12',
  '/static/jarvis3d.js?v=12',
  '/static/app.js?v=12',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(STATIC_ASSETS))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Never cache live API, streaming SSE, or streaming TTS endpoints
  if (url.pathname.startsWith('/api/')) return;

  // Network-first for HTML & app files so updates roll out immediately
  if (url.origin === self.location.origin) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(req))
    );
  }
});
