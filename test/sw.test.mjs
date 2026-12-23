import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

function loadServiceWorker({ windows = [], fetchImpl } = {}) {
  const handlers = {};
  const shown = [];
  const opened = [];
  const fetched = [];
  const deleted = [];
  const self = {
    location: { origin: 'https://ourphoto.pages.dev' },
    addEventListener: (type, fn) => { handlers[type] = fn; },
    skipWaiting() {},
    clients: {
      matchAll: async () => windows,
      claim: async () => {},
      openWindow: async (url) => { opened.push(url); },
    },
    registration: {
      showNotification: async (title, options) => { shown.push({ title, options }); },
      pushManager: { subscribe: async () => ({ toJSON: () => ({ endpoint: 'https://fcm.googleapis.com/x', keys: {} }) }) },
    },
  };
  const sandbox = {
    self,
    location: self.location,
    URL,
    caches: {
      open: async () => ({ addAll: async () => {}, put: async () => {}, match: async () => undefined }),
      keys: async () => ['ourphoto-shell-old', 'deb452-shell-v3', 'ourphoto-icons-v1'],
      delete: async (k) => { deleted.push(k); },
      match: async () => undefined,
    },
    fetch: async (url, init) => { fetched.push({ url, init }); return fetchImpl ? fetchImpl(url, init) : new Response('{}'); },
    atob, Uint8Array, Response, console,
  };
  vm.runInNewContext(readFileSync(new URL('../sw.js', import.meta.url), 'utf8').replace('__BUILD__', 'testbuild'), sandbox);
  const fire = async (type, event) => {
    const waits = [];
    handlers[type]({ ...event, waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
  };
  return { fire, shown, opened, fetched, deleted };
}

const plain = (x) => JSON.parse(JSON.stringify(x));
const pushEvent = (payload) => ({ data: { json: () => payload, text: () => JSON.stringify(payload) } });
const windowClient = (visibility, url = 'https://ourphoto.pages.dev/') => {
  const calls = { focused: 0, messages: [] };
  return { visibilityState: visibility, url, focus: async () => { calls.focused += 1; }, postMessage: (m) => calls.messages.push(m), calls };
};

test('a background push shows a branded notification with the OurPhoto icon, badge, tag and actions', async () => {
  const sw = loadServiceWorker();
  await sw.fire('push', pushEvent({ title: 'mira shared a photo', body: 'beach day', tag: 'post-7', url: '/#/p/7', mediaId: 7, type: 'post' }));
  assert.equal(sw.shown.length, 1);
  const { title, options } = sw.shown[0];
  assert.equal(title, 'mira shared a photo');
  assert.equal(options.body, 'beach day');
  assert.equal(options.icon, '/icons/icon-192.png');
  assert.equal(options.badge, '/icons/badge-96.png');
  assert.equal(options.tag, 'post-7');
  assert.equal(options.renotify, false);
  assert.deepEqual(plain(options.data), { url: '/#/p/7', mediaId: 7, type: 'post' });
  assert.deepEqual(plain(options.actions).map((a) => a.action), ['open', 'love']);
});

test('love notifications only offer Open, and malformed payloads still produce a sensible notification', async () => {
  const sw = loadServiceWorker();
  await sw.fire('push', pushEvent({ title: 'x loved your post', tag: 'love-1', url: '/#/p/1', mediaId: 1, type: 'love' }));
  assert.deepEqual(plain(sw.shown[0].options.actions).map((a) => a.action), ['open']);
  await sw.fire('push', { data: { json: () => { throw new Error('bad'); }, text: () => 'plain text body' } });
  assert.equal(sw.shown[1].title, 'OurPhoto');
  assert.equal(sw.shown[1].options.body, 'plain text body');
  await sw.fire('push', {});
  assert.equal(sw.shown[2].title, 'OurPhoto');
});

test('when OurPhoto is open on screen the push goes to the page instead of a system notification', async () => {
  const visible = windowClient('visible');
  const hidden = windowClient('hidden');
  const sw = loadServiceWorker({ windows: [visible, hidden] });
  await sw.fire('push', pushEvent({ title: 't', body: 'b', tag: 'comment-3', type: 'comment', mediaId: 3, url: '/#/p/3' }));
  assert.equal(sw.shown.length, 0);
  assert.equal(visible.calls.messages.length, 1);
  assert.equal(visible.calls.messages[0].type, 'push');
  assert.equal(hidden.calls.messages.length, 0);
});

test('tapping a notification focuses the open app and navigates it, or opens a new window with the full URL', async () => {
  const open = windowClient('hidden');
  const withApp = loadServiceWorker({ windows: [open] });
  let closed = 0;
  await withApp.fire('notificationclick', { action: 'open', notification: { data: { url: '/#/p/9', mediaId: 9 }, close: () => { closed += 1; } } });
  assert.equal(closed, 1);
  assert.equal(open.calls.focused, 1);
  assert.deepEqual(plain(open.calls.messages[0]), { type: 'navigate', url: '/#/p/9' });
  assert.equal(withApp.opened.length, 0);

  const cold = loadServiceWorker({ windows: [] });
  await cold.fire('notificationclick', { action: '', notification: { data: { url: '/#/p/9' }, close() {} } });
  assert.deepEqual(plain(cold.opened), ['https://ourphoto.pages.dev/#/p/9']);
});

test('the Love action adds a love without ever removing one and without opening the app', async () => {
  const sw = loadServiceWorker();
  await sw.fire('notificationclick', { action: 'love', notification: { data: { url: '/#/p/5', mediaId: 5 }, close() {} } });
  assert.equal(sw.fetched.length, 1);
  assert.equal(sw.fetched[0].url, '/api/media/5/love?mode=add');
  assert.equal(sw.fetched[0].init.method, 'POST');
  assert.equal(sw.fetched[0].init.credentials, 'same-origin');
  assert.equal(sw.opened.length, 0);
});

test('activation removes stale caches from the old deb452 build but keeps the current ones', async () => {
  const sw = loadServiceWorker();
  await sw.fire('activate', {});
  assert.deepEqual(plain(sw.deleted).sort(), ['deb452-shell-v3', 'ourphoto-shell-old']);
});

test('the shipped notification assets exist and are real PNGs', () => {
  for (const [file, size] of [['icons/icon-192.png', 192], ['icons/badge-96.png', 96], ['icons/icon-512.png', 512]]) {
    const png = readFileSync(new URL(`../${file}`, import.meta.url));
    assert.equal(png.subarray(1, 4).toString(), 'PNG');
    assert.equal(png.readUInt32BE(16), size);
    assert.equal(png.readUInt32BE(20), size);
  }
});
