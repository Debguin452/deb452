import test from 'node:test';
import assert from 'node:assert/strict';
import { makeD1 } from './d1-mock.mjs';
import { createSessionCookie } from '../functions/api/_lib/auth.js';
import { encryptPayload, b64urlToBytes, bytesToB64url, endpointAllowed } from '../functions/api/_lib/push.js';
import { onRequestGet as stateGet, onRequestPost as subscribePost, onRequestPut as prefsPut, onRequestDelete as unsubscribeDelete } from '../functions/api/push.js';
import { onRequestPost as testPost } from '../functions/api/push/test.js';
import { onRequestPost as lovePost } from '../functions/api/media/[id]/love.js';
import { onRequestPost as commentPost } from '../functions/api/media/[id]/comments.js';
import { onRequestPost as completePost } from '../functions/api/upload/complete.js';
import { resetRateLimits } from '../functions/api/_lib/ratelimit.js';
import { insertChunk } from '../functions/api/_lib/chunks.js';

const FCM = 'https://fcm.googleapis.com/fcm/send/abc123';

function newDb() {
  const db = makeD1();
  const store = new Map();
  const env = { DB: db, SESSION_SECRET: 'test-secret', RATE_LIMIT: { async get(k) { return store.get(k) ?? null; }, async put(k, v) { store.set(k, v); } } };
  return { db, env };
}

async function addUser(db, env, name) {
  await db.prepare('INSERT INTO users (username, password_hash, password_salt, password_iters, created_at) VALUES (?, ?, ?, 10000, 1)').bind(name, 'h', 's').run();
  return (await createSessionCookie(env, name)).split(';')[0].split('=')[1];
}

const call = (cookie, url, init = {}) => new Request(`https://ourphoto.pages.dev${url}`, {
  ...init,
  headers: { cookie: `session=${cookie}`, 'content-type': 'application/json', ...(init.headers || {}) },
});

async function receiver() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const publicRaw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return { pair, publicRaw, auth, keys: { p256dh: bytesToB64url(publicRaw), auth: bytesToB64url(auth) } };
}

async function decrypt(body, rx) {
  const bytes = new Uint8Array(body);
  const salt = bytes.slice(0, 16);
  const idLen = bytes[20];
  const asPublic = bytes.slice(21, 21 + idLen);
  const cipher = bytes.slice(21 + idLen);
  const asKey = await crypto.subtle.importKey('raw', asPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: asKey }, rx.pair.privateKey, 256));
  const hkdf = async (s, ikm, info, len) => new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: s, info }, await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), len * 8));
  const te = new TextEncoder();
  const cat = (...p) => { const o = new Uint8Array(p.reduce((n, x) => n + x.length, 0)); let k = 0; for (const x of p) { o.set(x, k); k += x.length; } return o; };
  const ikm = await hkdf(rx.auth, shared, cat(te.encode('WebPush: info\0'), rx.publicRaw, asPublic), 32);
  const cek = await hkdf(salt, ikm, te.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, te.encode('Content-Encoding: nonce\0'), 12);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']), cipher));
  let end = plain.length - 1;
  while (plain[end] === 0) end -= 1;
  assert.equal(plain[end], 2, 'padding delimiter');
  return JSON.parse(new TextDecoder().decode(plain.slice(0, end)));
}

function captureFetch(status = 201) {
  const sent = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => { sent.push({ url: String(url), init }); return new Response(null, { status: typeof status === 'function' ? status(String(url)) : status }); };
  return { sent, restore: () => { globalThis.fetch = real; } };
}

async function subscribe(env, cookie, rx, endpoint = FCM) {
  const res = await subscribePost({ request: call(cookie, '/api/push', { method: 'POST', body: JSON.stringify({ subscription: { endpoint, keys: rx.keys }, ua: 'test' }) }), env });
  assert.equal(res.status, 200, await res.clone().text());
}

async function addPost(db, username, caption = 'hello') {
  return (await db.prepare("INSERT INTO media (username, kind, mime, chunk_count, status, created_at, caption, original_size, chunk_size) VALUES (?, 'image', 'image/webp', 1, 'complete', ?, ?, 10, 1500000)").bind(username, Date.now(), caption).run()).meta.last_row_id;
}

test('payload encryption matches the RFC 8291 appendix A test vector byte for byte', async () => {
  const asPrivate = b64urlToBytes('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw');
  const asPublic = b64urlToBytes('BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8');
  const jwk = { kty: 'EC', crv: 'P-256', x: bytesToB64url(asPublic.slice(1, 33)), y: bytesToB64url(asPublic.slice(33, 65)), d: bytesToB64url(asPrivate) };
  const privateKey = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const publicKey = await crypto.subtle.importKey('jwk', { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y }, { name: 'ECDH', namedCurve: 'P-256' }, true, []);
  const body = await encryptPayload('When I grow up, I want to be a watermelon', b64urlToBytes('BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4'), b64urlToBytes('BTBZMqHH6r4Tts7J_aSIgg'), { salt: b64urlToBytes('DGv6ra1nlYgDCS1FRnbzlw'), asKeyPair: { privateKey, publicKey } });
  assert.equal(bytesToB64url(body), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});

test('only genuine browser push services are accepted as endpoints', () => {
  assert.equal(endpointAllowed(FCM), true);
  assert.equal(endpointAllowed('https://updates.push.services.mozilla.com/wpush/v2/x'), true);
  assert.equal(endpointAllowed('https://web.push.apple.com/x'), true);
  assert.equal(endpointAllowed('http://fcm.googleapis.com/x'), false);
  assert.equal(endpointAllowed('https://evil.example/x'), false);
  assert.equal(endpointAllowed('https://fcm.googleapis.com.evil.example/x'), false);
  assert.equal(endpointAllowed('https://user:pw@fcm.googleapis.com/x'), false);
  assert.equal(endpointAllowed('https://169.254.169.254/latest'), false);
});

test('subscription endpoint rejects bad input, requires sign-in and caps devices per member', async () => {
  resetRateLimits();
  const { db, env } = newDb();
  const cookie = await addUser(db, env, 'deb');
  const rx = await receiver();
  const post = (sub) => subscribePost({ request: call(cookie, '/api/push', { method: 'POST', body: JSON.stringify({ subscription: sub }) }), env });
  assert.equal((await post({ endpoint: 'https://evil.example/x', keys: rx.keys })).status, 400);
  assert.equal((await post({ endpoint: FCM, keys: { p256dh: 'AAAA', auth: rx.keys.auth } })).status, 400);
  assert.equal((await post({ endpoint: FCM, keys: { p256dh: rx.keys.p256dh, auth: 'AAAA' } })).status, 400);
  const anon = await subscribePost({ request: new Request('https://ourphoto.pages.dev/api/push', { method: 'POST', body: '{}' }), env });
  assert.equal(anon.status, 401);
  for (let i = 0; i < 10; i++) assert.equal((await post({ endpoint: `${FCM}${i}`, keys: (await receiver()).keys })).status, 200);
  const count = await db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions WHERE username = ?').bind('deb').first();
  assert.equal(count.n, 8);
});

test('state endpoint exposes a stable VAPID public key and per-device status', async () => {
  resetRateLimits();
  const { db, env } = newDb();
  const cookie = await addUser(db, env, 'deb');
  const rx = await receiver();
  await subscribe(env, cookie, rx);
  const a = await (await stateGet({ request: call(cookie, `/api/push?endpoint=${encodeURIComponent(FCM)}`), env })).json();
  const b = await (await stateGet({ request: call(cookie, '/api/push'), env })).json();
  assert.equal(a.publicKey, b.publicKey);
  assert.equal(b64urlToBytes(a.publicKey).length, 65);
  assert.equal(a.thisDevice, true);
  assert.equal(b.thisDevice, false);
  assert.equal(a.devices, 1);
  assert.deepEqual(a.prefs, { posts: true, likes: true, comments: true });
});

test('loving a post pushes an encrypted, VAPID-signed notification to the owner only', async () => {
  resetRateLimits();
  const { db, env } = newDb();
  const owner = await addUser(db, env, 'owner');
  const fan = await addUser(db, env, 'fan');
  const rx = await receiver();
  await subscribe(env, owner, rx);
  const id = await addPost(db, 'owner');
  const cap = captureFetch();
  const waits = [];
  try {
    const res = await lovePost({ request: call(fan, `/api/media/${id}/love`, { method: 'POST' }), env, params: { id: String(id) }, waitUntil: (p) => waits.push(p) });
    assert.equal(res.status, 200);
    await Promise.all(waits);
    assert.equal(cap.sent.length, 1);
    const { url, init } = cap.sent[0];
    assert.equal(url, FCM);
    assert.equal(init.headers['content-encoding'], 'aes128gcm');
    assert.equal(init.headers.topic, `love-${id}`);
    const message = await decrypt(init.body, rx);
    assert.deepEqual({ title: message.title, tag: message.tag, url: message.url, type: message.type }, { title: 'fan loved your post', tag: `love-${id}`, url: `/#/p/${id}`, type: 'love' });

    const state = await (await stateGet({ request: call(owner, '/api/push'), env })).json();
    const m = /^vapid t=([^,]+), k=(.+)$/.exec(init.headers.authorization);
    assert.equal(m[2], state.publicKey);
    const [h, b, sig] = m[1].split('.');
    const claims = JSON.parse(new TextDecoder().decode(b64urlToBytes(b)));
    assert.equal(claims.aud, 'https://fcm.googleapis.com');
    assert.equal(claims.sub, 'https://ourphoto.pages.dev');
    assert.ok(claims.exp > Date.now() / 1000);
    const key = await crypto.subtle.importKey('raw', b64urlToBytes(state.publicKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    assert.equal(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, b64urlToBytes(sig), new TextEncoder().encode(`${h}.${b}`)), true);

    cap.sent.length = 0;
    await lovePost({ request: call(fan, `/api/media/${id}/love`, { method: 'POST' }), env, params: { id: String(id) }, waitUntil: (p) => waits.push(p) });
    await lovePost({ request: call(owner, `/api/media/${id}/love`, { method: 'POST' }), env, params: { id: String(id) }, waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
    assert.equal(cap.sent.length, 0, 'un-loving and loving your own post must not notify');
  } finally { cap.restore(); }
});

test('comments notify the owner with a trimmed preview, and notification preferences are honoured', async () => {
  resetRateLimits();
  const { db, env } = newDb();
  const owner = await addUser(db, env, 'owner');
  const friend = await addUser(db, env, 'friend');
  const rx = await receiver();
  await subscribe(env, owner, rx);
  const id = await addPost(db, 'owner');
  const cap = captureFetch();
  const waits = [];
  try {
    const long = 'x'.repeat(200);
    await commentPost({ request: call(friend, `/api/media/${id}/comments`, { method: 'POST', body: JSON.stringify({ text: long }) }), env, params: { id: String(id) }, waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
    const message = await decrypt(cap.sent[0].init.body, rx);
    assert.equal(message.title, 'friend commented');
    assert.equal(message.body.length, 88);

    const put = await prefsPut({ request: call(owner, '/api/push', { method: 'PUT', body: JSON.stringify({ prefs: { comments: false } }) }), env });
    assert.equal((await put.json()).prefs.comments, false);
    cap.sent.length = 0;
    await commentPost({ request: call(friend, `/api/media/${id}/comments`, { method: 'POST', body: JSON.stringify({ text: 'again' }) }), env, params: { id: String(id) }, waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
    assert.equal(cap.sent.length, 0);
  } finally { cap.restore(); }
});

test('finishing an upload notifies every other subscribed member but not the uploader', async () => {
  resetRateLimits();
  const { db, env } = newDb();
  const poster = await addUser(db, env, 'poster');
  const friend = await addUser(db, env, 'friend');
  const [rxPoster, rxFriend] = [await receiver(), await receiver()];
  await subscribe(env, poster, rxPoster, `${FCM}-poster`);
  await subscribe(env, friend, rxFriend, `${FCM}-friend`);
  const id = (await db.prepare("INSERT INTO media (username, kind, mime, chunk_count, status, created_at, caption, original_size, chunk_size) VALUES ('poster', 'video', 'video/mp4', 1, 'pending', ?, 'beach day', 5, 1500000)").bind(Date.now()).run()).meta.last_row_id;
  const bytes = new Uint8Array([1, 2, 3, 4, 5]);
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
  await insertChunk(db, id, 0, hash, bytes);
  const cap = captureFetch();
  const waits = [];
  try {
    const res = await completePost({ request: call(poster, '/api/upload/complete', { method: 'POST', body: JSON.stringify({ mediaId: id }) }), env, waitUntil: (p) => waits.push(p) });
    assert.equal(res.status, 200, await res.clone().text());
    await Promise.all(waits);
    assert.equal(cap.sent.length, 1);
    assert.equal(cap.sent[0].url, `${FCM}-friend`);
    const message = await decrypt(cap.sent[0].init.body, rxFriend);
    assert.deepEqual({ title: message.title, body: message.body, url: message.url }, { title: 'poster shared a video', body: 'beach day', url: `/#/p/${id}` });
  } finally { cap.restore(); }
});

test('expired subscriptions (404/410) are removed, flaky ones are kept, and the test endpoint reports results', async () => {
  resetRateLimits();
  const { db, env } = newDb();
  const cookie = await addUser(db, env, 'deb');
  const [gone, flaky, good] = [await receiver(), await receiver(), await receiver()];
  await subscribe(env, cookie, gone, `${FCM}-gone`);
  await subscribe(env, cookie, flaky, `${FCM}-flaky`);
  await subscribe(env, cookie, good, `${FCM}-good`);
  const cap = captureFetch((url) => (url.endsWith('gone') ? 410 : url.endsWith('flaky') ? 503 : 201));
  try {
    const res = await testPost({ request: call(cookie, '/api/push/test', { method: 'POST' }), env });
    assert.deepEqual(await res.json(), { sent: 1, removed: 1 });
  } finally { cap.restore(); }
  const left = (await db.prepare('SELECT endpoint FROM push_subscriptions ORDER BY endpoint').all()).results.map((r) => r.endpoint);
  assert.deepEqual(left, [`${FCM}-flaky`, `${FCM}-good`]);
  const del = await unsubscribeDelete({ request: call(cookie, '/api/push', { method: 'DELETE', body: JSON.stringify({ endpoint: `${FCM}-good` }) }), env });
  assert.equal(del.status, 200);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').first()).n, 1);
});
