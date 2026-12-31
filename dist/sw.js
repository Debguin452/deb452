const BUILD = '1798696093433';
const SHELL_CACHE = `ourphoto-shell-${BUILD}`;
const ICON_CACHE = 'ourphoto-icons-v3';
const SHELL = ['/', '/style.css', '/app.js', '/manifest.json'];
const ICON = '/icons/icon-192.png';
const BADGE = '/icons/badge-96.png';

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL_CACHE).then((c) => c.addAll(SHELL)).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keep = new Set([SHELL_CACHE, ICON_CACHE]);
    for (const key of await caches.keys()) if (!keep.has(key)) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin || url.pathname.startsWith('/api/')) return;

  if (url.pathname.startsWith('/icons/') || url.pathname.startsWith('/fonts/')) {
    event.respondWith(caches.open(ICON_CACHE).then(async (cache) => {
      const hit = await cache.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) cache.put(req, res.clone());
      return res;
    }));
    return;
  }

  event.respondWith(fetch(req).then((res) => {
    if (res.ok) {
      const copy = res.clone();
      caches.open(SHELL_CACHE).then((c) => c.put(req, copy));
    }
    return res;
  }).catch(() => caches.match(req).then((hit) => hit || caches.match('/'))));
});

function parsePayload(event) {
  if (!event.data) return { title: 'OurPhoto', body: 'Something new is waiting.' };
  try { return event.data.json(); } catch { return { title: 'OurPhoto', body: event.data.text() }; }
}

function actionsFor(payload) {
  const open = { action: 'open', title: 'Open' };
  if (payload.mediaId && (payload.type === 'post' || payload.type === 'comment')) return [open, { action: 'love', title: 'Love it' }];
  return [open];
}

async function handlePush(payload) {
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const visible = windows.filter((w) => w.visibilityState === 'visible');
  if (visible.length) {
    for (const w of visible) w.postMessage({ type: 'push', payload });
    return;
  }
  await self.registration.showNotification(payload.title || 'OurPhoto', {
    body: payload.body || '',
    icon: ICON,
    badge: BADGE,
    tag: payload.tag || undefined,
    renotify: false,
    timestamp: Date.now(),
    data: { url: payload.url || '/', mediaId: payload.mediaId || null, type: payload.type || 'info' },
    actions: actionsFor(payload),
  });
}

self.addEventListener('push', (event) => {
  event.waitUntil(handlePush(parsePayload(event)));
});

async function openTarget(url) {
  const target = new URL(url, self.location.origin);
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const existing = windows.find((w) => new URL(w.url).origin === self.location.origin);
  if (existing) {
    await existing.focus();
    existing.postMessage({ type: 'navigate', url: target.pathname + target.search + target.hash });
    return;
  }
  await self.clients.openWindow(target.href);
}

self.addEventListener('notificationclick', (event) => {
  const { url, mediaId } = event.notification.data || {};
  event.notification.close();
  if (event.action === 'love' && mediaId) {
    event.waitUntil(fetch(`/api/media/${mediaId}/love?mode=add`, { method: 'POST', credentials: 'same-origin' }).catch(() => {}));
    return;
  }
  event.waitUntil(openTarget(url || '/'));
});

self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil((async () => {
    const state = await fetch('/api/push', { credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (!state?.publicKey) return;
    const pad = '='.repeat((4 - (state.publicKey.length % 4)) % 4);
    const bin = atob((state.publicKey + pad).replace(/-/g, '+').replace(/_/g, '/'));
    const key = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    const sub = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await fetch('/api/push', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ subscription: sub.toJSON(), ua: 'resubscribed' }),
    });
  })());
});
