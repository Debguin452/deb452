function b64urlToBytes(s) {
  const pad = '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const sameKey = (a, b) => {
  if (!a || !b || a.byteLength !== b.byteLength) return false;
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  return x.every((v, i) => v === y[i]);
};

function isIos() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function isStandalone() {
  return window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
}

export function pushSupport() {
  if (!('serviceWorker' in navigator)) return { supported: false, reason: 'This browser has no service worker support.' };
  if (!window.isSecureContext) return { supported: false, reason: 'Notifications need a secure (https) connection.' };
  if (isIos() && !isStandalone()) return { supported: false, reason: 'On iPhone and iPad, add OurPhoto to your Home Screen first, then open it from there to turn notifications on.', ios: true };
  if (!('PushManager' in window) || !('Notification' in window)) return { supported: false, reason: 'This browser does not support push notifications.' };
  return { supported: true, reason: '' };
}

async function json(res) {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `request failed (${res.status})`);
  return body;
}

async function registration() {
  return navigator.serviceWorker.ready;
}

export async function pushState() {
  const support = pushSupport();
  if (!support.supported) return { ...support, permission: 'unsupported', subscribed: false, prefs: null };
  const reg = await registration();
  const sub = await reg.pushManager.getSubscription();
  const query = sub ? `?endpoint=${encodeURIComponent(sub.endpoint)}` : '';
  const server = await json(await fetch(`/api/push${query}`));
  return {
    ...support,
    permission: Notification.permission,
    subscribed: !!sub && server.thisDevice,
    devices: server.devices,
    prefs: server.prefs,
    publicKey: server.publicKey,
  };
}

export async function enablePush() {
  const support = pushSupport();
  if (!support.supported) throw new Error(support.reason);
  const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error(permission === 'denied'
      ? 'Notifications are blocked for this site. Allow them in your browser or phone settings, then try again.'
      : 'Notifications were not allowed.');
  }
  const reg = await registration();
  const { publicKey } = await json(await fetch('/api/push'));
  const key = b64urlToBytes(publicKey);
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub.options?.applicationServerKey, key.buffer)) {
    await sub.unsubscribe();
    sub = null;
  }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await json(await fetch('/api/push', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ subscription: sub.toJSON(), ua: navigator.userAgent.slice(0, 160) }),
  }));
  return true;
}

export async function disablePush() {
  const reg = await registration();
  const sub = await reg.pushManager.getSubscription();
  if (!sub) return true;
  await fetch('/api/push', {
    method: 'DELETE',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ endpoint: sub.endpoint }),
  }).catch(() => {});
  await sub.unsubscribe();
  return true;
}

export async function savePrefs(prefs) {
  return (await json(await fetch('/api/push', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prefs }),
  }))).prefs;
}

export async function sendTest() {
  return json(await fetch('/api/push/test', { method: 'POST' }));
}

export function listenToServiceWorker({ onPush, onNavigate }) {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.addEventListener('message', (event) => {
    const msg = event.data || {};
    if (msg.type === 'push' && onPush) onPush(msg.payload || {});
    if (msg.type === 'navigate' && onNavigate) onNavigate(msg.url);
  });
}
