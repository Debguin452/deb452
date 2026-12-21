import test from 'node:test';
import assert from 'node:assert/strict';
import { makeD1 } from './d1-mock.mjs';
import { createSessionCookie } from '../functions/api/_lib/auth.js';
import { onRequestPost as initPost } from '../functions/api/upload/init.js';
import { onRequestPost as chunkPost } from '../functions/api/upload/chunk.js';
import { onRequestPost as completePost } from '../functions/api/upload/complete.js';
import { onRequestGet as mediaGet } from '../functions/api/media/[id].js';
import { onRequestPost as lovePost } from '../functions/api/media/[id]/love.js';
import { onRequestPost as commentPost } from '../functions/api/media/[id]/comments.js';

const LIVE_SQL = `
CREATE TABLE users ( username TEXT PRIMARY KEY, password_hash TEXT NOT NULL, password_salt TEXT NOT NULL, created_at INTEGER NOT NULL , password_iters INTEGER NOT NULL DEFAULT 10000);
CREATE TABLE media ( id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL REFERENCES users(username), kind TEXT NOT NULL CHECK (kind IN ('image', 'video')), mime TEXT NOT NULL, size INTEGER NOT NULL DEFAULT 0, chunk_count INTEGER NOT NULL DEFAULT 0, manifest_hash TEXT, status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'complete')), created_at INTEGER NOT NULL , caption TEXT NOT NULL DEFAULT '', original_size INTEGER NOT NULL DEFAULT 0, chunk_size INTEGER NOT NULL DEFAULT 1500000, manifest_sha256 TEXT);
CREATE TABLE media_chunks ( media_id INTEGER NOT NULL REFERENCES media(id), idx INTEGER NOT NULL, sha256 TEXT NOT NULL, bytes BLOB NOT NULL, size INTEGER NOT NULL, PRIMARY KEY (media_id, idx) );
CREATE TABLE guestbook ( id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, message TEXT NOT NULL, created_at INTEGER NOT NULL );
CREATE TABLE invites ( code TEXT PRIMARY KEY, created_by TEXT NOT NULL REFERENCES users(username), created_at INTEGER NOT NULL, used_by TEXT, used_at INTEGER );
CREATE TABLE reactions ( media_id INTEGER NOT NULL REFERENCES media(id), username TEXT NOT NULL REFERENCES users(username), emoji TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (media_id, username) );
CREATE TABLE comments ( id INTEGER PRIMARY KEY AUTOINCREMENT, media_id INTEGER NOT NULL REFERENCES media(id), username TEXT NOT NULL REFERENCES users(username), body TEXT NOT NULL, created_at INTEGER NOT NULL );
`;

function fakeKv() {
  const store = new Map();
  return { async get(k) { return store.has(k) ? store.get(k) : null; }, async put(k, v) { store.set(k, v); } };
}

async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function gzip(bytes) {
  const cs = new CompressionStream('gzip');
  const writer = cs.writable.getWriter();
  writer.write(bytes);
  writer.close();
  const parts = [];
  let total = 0;
  for (const reader = cs.readable.getReader(); ;) {
    const { value, done } = await reader.read();
    if (done) break;
    parts.push(value);
    total += value.byteLength;
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.byteLength; }
  return out;
}

function req(url, cookie, { method = 'GET', headers = {}, body } = {}) {
  const h = new Headers(headers);
  h.set('cookie', `session=${cookie}`);
  return new Request(`https://example.com${url}`, { method, headers: h, body });
}

test('on the real live schema (media_chunks.size NOT NULL, comments.body, reactions.emoji) a new upload completes, old posts still stream, loving and commenting work', async () => {
  const db = makeD1(LIVE_SQL);
  const env = { DB: db, RATE_LIMIT: fakeKv(), SESSION_SECRET: 'test-secret' };
  await db.prepare('INSERT INTO users (username, password_hash, password_salt, created_at, password_iters) VALUES (?, ?, ?, ?, ?)').bind('deb', 'h', 's', 1, 10000).run();
  const cookie = (await createSessionCookie(env, 'deb')).split(';')[0].split('=')[1];

  const oldRaw = new TextEncoder().encode('an image uploaded before any of the rewrites');
  const oldGz = await gzip(oldRaw);
  const oldId = (await db.prepare("INSERT INTO media (username, kind, mime, size, chunk_count, status, created_at, original_size, chunk_size) VALUES ('deb', 'image', 'image/jpeg', ?, 1, 'complete', ?, ?, 1500000)").bind(oldGz.length, 1700000000000, oldRaw.length).run()).meta.last_row_id;
  await db.prepare('INSERT INTO media_chunks (media_id, idx, sha256, bytes, size) VALUES (?, 0, ?, ?, ?)').bind(oldId, await sha256Hex(oldGz), oldGz, oldGz.length).run();

  const raw = new Uint8Array(2_000_000).map((_, i) => (i * 31) % 251);
  const compressed = await gzip(raw);
  const initRes = await initPost({
    request: req('/api/upload/init', cookie, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'image', mime: 'image/webp', originalSize: compressed.byteLength, caption: 'live' }) }),
    env,
  });
  assert.equal(initRes.status, 200);
  const { mediaId, chunkSize, chunkCount } = await initRes.json();

  for (let i = 0; i < chunkCount; i++) {
    const piece = compressed.subarray(i * chunkSize, Math.min(compressed.byteLength, (i + 1) * chunkSize));
    const res = await chunkPost({
      request: req('/api/upload/chunk', cookie, { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-media-id': String(mediaId), 'x-chunk-index': String(i), 'x-chunk-hash': await sha256Hex(piece) }, body: piece }),
      env,
    });
    assert.equal(res.status, 200, `chunk ${i}: ${await res.clone().text()}`);
  }

  const completeRes = await completePost({
    request: req('/api/upload/complete', cookie, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mediaId }) }),
    env,
  });
  assert.equal(completeRes.status, 200, await completeRes.clone().text());

  const fresh = await mediaGet({ request: req(`/api/media/${mediaId}`, cookie), env, params: { id: String(mediaId) } });
  assert.deepEqual(new Uint8Array(await fresh.arrayBuffer()), raw);
  const old = await mediaGet({ request: req(`/api/media/${oldId}`, cookie), env, params: { id: String(oldId) } });
  assert.deepEqual(new Uint8Array(await old.arrayBuffer()), oldRaw);

  const love = await lovePost({ request: req('/x', cookie, { method: 'POST' }), env, params: { id: String(oldId) } });
  assert.equal(love.status, 200, await love.clone().text());
  const comment = await commentPost({ request: req('/x', cookie, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'still here' }) }), env, params: { id: String(oldId) } });
  assert.equal(comment.status, 200, await comment.clone().text());

  const chunkRows = await db.prepare('SELECT COUNT(*) AS n, SUM(size) AS s FROM media_chunks WHERE media_id = ?').bind(mediaId).first();
  assert.equal(chunkRows.n, chunkCount);
  assert.equal(chunkRows.s, compressed.byteLength, 'the size column must hold the real chunk byte length');
});

test('finishing an upload with NTFY_TOPIC set notifies via context.waitUntil and does not crash', async () => {
  const db = makeD1(LIVE_SQL);
  const env = { DB: db, RATE_LIMIT: fakeKv(), SESSION_SECRET: 'test-secret', NTFY_TOPIC: 'topic-xyz' };
  await db.prepare('INSERT INTO users (username, password_hash, password_salt, created_at, password_iters) VALUES (?, ?, ?, ?, ?)').bind('deb', 'h', 's', 1, 10000).run();
  const cookie = (await createSessionCookie(env, 'deb')).split(';')[0].split('=')[1];

  const compressed = await gzip(new Uint8Array(1000).fill(3));
  const initRes = await initPost({
    request: req('/api/upload/init', cookie, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'image', mime: 'image/webp', originalSize: compressed.byteLength, caption: 'ping' }) }),
    env,
  });
  const { mediaId } = await initRes.json();
  const chunk = await chunkPost({
    request: req('/api/upload/chunk', cookie, { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-media-id': String(mediaId), 'x-chunk-index': '0', 'x-chunk-hash': await sha256Hex(compressed) }, body: compressed }),
    env,
  });
  assert.equal(chunk.status, 200);

  const pushed = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => { pushed.push(String(url)); return new Response('ok'); };
  const waits = [];
  try {
    const done = await completePost({
      request: req('/api/upload/complete', cookie, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mediaId }) }),
      env,
      waitUntil: (p) => waits.push(p),
    });
    assert.equal(done.status, 200, await done.clone().text());
    await Promise.all(waits);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.ok(pushed.some((u) => u.includes('ntfy.sh/topic-xyz')), 'a notification should have been sent');
});
