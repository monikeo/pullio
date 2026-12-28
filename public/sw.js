// Pullio service worker. The build replaces the two placeholders below, so every release has its
// own cache and old files are removed without editing a version number by hand.
const BUILD_ID = '__BUILD_ID__';
const BUILD_ASSETS = [/* __BUILD_ASSETS__ */];
const CACHE_PREFIX = 'pullio-static-';
const STATIC_CACHE = `${CACHE_PREFIX}${BUILD_ID}`;

const APP_SHELL = [
  '/',
  '/manifest.json',
  '/offline.html',
  '/favicon.svg',
  '/favicon.ico',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable.png',
  '/apple-touch-icon.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE).then((cache) => Promise.all([
      // "no-cache" checks with the server, so a new release never stores old copies of these files.
      cache.addAll(APP_SHELL.map((url) => new Request(url, { cache: 'no-cache' }))),
      cache.addAll(BUILD_ASSETS)
    ]))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      // Keep the previous release: a page that is still open may need one of its files.
      const releases = keys.filter((key) => key.startsWith(CACHE_PREFIX) && key !== STATIC_CACHE);
      const previous = releases[releases.length - 1];
      return Promise.all(
        keys
          .filter((key) => key.startsWith('pullio-') && key !== STATIC_CACHE && key !== previous)
          .map((key) => caches.delete(key))
      );
    }).then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

// Focus an open Pullio window (or open one) when a download/conversion notification is clicked.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || '/?tab=transfers', self.location.origin);
  if (target.origin !== self.location.origin) return;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      const existing = windows.find((client) => new URL(client.url).origin === self.location.origin);
      if (existing) {
        existing.postMessage({ type: 'OPEN_TAB', tab: target.searchParams.get('tab') });
        return existing.focus();
      }
      return self.clients.openWindow(target.href);
    })
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Strictly skip non-GET, cross-origin, and API requests. Media and job data are never cached.
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api')) return;

  // Pages: newest version first, then the saved app when the server cannot be reached.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          // Saved under "/" so shared links in the address are never kept in the cache.
          if (response.status === 200 && response.type === 'basic' && url.pathname === '/') {
            const copy = response.clone();
            event.waitUntil(caches.open(STATIC_CACHE).then((cache) => cache.put('/', copy)));
          }
          return response;
        })
        .catch(async () => (await caches.match('/')) || (await caches.match('/offline.html')) || new Response('Offline - No Network Connection', {
          status: 503,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        }))
    );
    return;
  }

  // Built files and icons: saved copy first. Their names or this worker's build ID change on release.
  if (/\.(css|js|svg|ico|png|jpg|jpeg|webp|woff2|woff|ttf)$/i.test(url.pathname) && url.pathname !== '/sw.js') {
    event.respondWith(
      caches.open(STATIC_CACHE).then(async (cache) => {
        const saved = (await cache.match(request)) || (await caches.match(request));
        if (saved) return saved;
        const response = await fetch(request);
        if (response.status === 200 && response.type === 'basic') event.waitUntil(cache.put(request, response.clone()));
        return response;
      })
    );
  }
});
