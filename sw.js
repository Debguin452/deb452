// deb452 service worker — offline shell + (optional) push notifications.
//
// Caching contract: this cache-first-serves the shell files below, which is
// what keeps repeat visits from re-downloading app.js/style.css on every
// load. The tradeoff is that the browser will keep serving whatever's in
// CACHE forever — it has no reason to check for anything newer — UNLESS this
// file's own bytes change, which is what makes the browser notice a new
// service worker is available and run install() again. So: bump the version
// number below (v2 -> v3 -> ...) every time you change index.html, app.js,
// style.css, or manifest.json. If you forget, friends just keep seeing the
// old version until they clear site data — nothing breaks, it just won't
// update.
const CACHE = 'deb452-shell-v2';
const SHELL = ['/', '/index.html', '/style.css', '/app.js', '/manifest.json'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
  );
  self.clients.claim();
});

// Network-first for API calls, cache-first for the static shell.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.pathname.startsWith('/api/')) return; // never cache API responses
  e.respondWith(
    caches.match(e.request).then((hit) => hit || fetch(e.request).catch(() => caches.match('/index.html')))
  );
});

// If you later add real Web Push (VAPID), this renders it — still free, no extra service needed.
self.addEventListener('push', (e) => {
  const data = e.data?.json?.() ?? { title: 'deb452', body: 'new post' };
  e.waitUntil(self.registration.showNotification(data.title || 'deb452', {
    body: data.body || '',
    icon: '/icon.svg',
    badge: '/icon.svg',
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.openWindow('/'));
});
