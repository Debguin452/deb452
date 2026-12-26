import test from 'node:test';
import assert from 'node:assert/strict';
import { makeD1 } from './d1-mock.mjs';
import { createSessionCookie } from '../functions/api/_lib/auth.js';
import { onRequestPost as initPost } from '../functions/api/upload/init.js';
import { onRequestPost as chunkPost } from '../functions/api/upload/chunk.js';
import { onRequestPost as completePost } from '../functions/api/upload/complete.js';
import { onRequestGet as mediaGet, onRequestDelete as mediaDelete } from '../functions/api/media/[id].js';
import { pickShard, dbFor, availableShards } from '../functions/api/_lib/shards.js';

function fakeKv() {
  const store = new Map();
  return {
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, value); },
  };
}

function shardedEnv() {
  return { DB: makeD1(), DB2: makeD1(), RATE_LIMIT: fakeKv(), SESSION_SECRET: 'test-secret' };
}

async function seedUser(db, username) {
  await db.prepare(
    'INSERT INTO users (username, password_hash, password_salt, password_iters, created_at) VALUES (?, ?, ?, ?, ?)'
  ).bind(username, 'h', 's', 10000, Date.now()).run();
}

async function sessionCookie(e, username) {
  const raw = await createSessionCookie(e, username);
  return raw.split(';')[0].split('=')[1];
}

function req(url, cookie, { method = 'GET', headers = {}, body } = {}) {
  const h = new Headers(headers);
  h.set('cookie', `session=${cookie}`);
  return new Request(`https://example.com${url}`, { method, headers: h, body });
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
  const chunks = [];
  let total = 0;
  for (const reader = cs.readable.getReader(); ;) {
    const { value, done } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) { out.set(c, offset); offset += c.byteLength; }
  return out;
}

async function uploadSmallFile(e, cookie, byte = 7) {
  const raw = new Uint8Array(50).fill(byte);
  const compressed = await gzip(raw);
  const initRes = await initPost({
    request: req('/api/upload/init', cookie, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'image', mime: 'image/webp', originalSize: compressed.byteLength }),
    }),
    env: e,
  });
  assert.equal(initRes.status, 200);
  const { mediaId, chunkCount } = await initRes.json();
  assert.equal(chunkCount, 1);

  const hash = await sha256Hex(compressed);
  const chunkRes = await chunkPost({
    request: req('/api/upload/chunk', cookie, {
      method: 'POST',
      headers: {
        'content-type': 'application/octet-stream',
        'x-media-id': String(mediaId),
        'x-chunk-index': '0',
        'x-chunk-hash': hash,
      },
      body: compressed,
    }),
    env: e,
  });
  assert.equal(chunkRes.status, 200);

  const completeRes = await completePost({
    request: req('/api/upload/complete', cookie, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mediaId }),
    }),
    env: e,
  });
  assert.equal(completeRes.status, 200);

  return { mediaId, raw };
}

test('availableShards/dbFor: only bindings actually present in env are usable, with a primary fallback', () => {
  const e = shardedEnv();
  assert.deepEqual(availableShards(e), ['DB', 'DB2']);
  assert.equal(dbFor(e, 'DB2'), e.DB2);
  assert.equal(dbFor(e, 'DB'), e.DB);
  // An unknown/removed shard name falls back to the primary rather than throwing.
  assert.equal(dbFor(e, 'DB7'), e.DB);
  assert.equal(dbFor(e, null), e.DB);

  const singleDbEnv = { DB: makeD1(), RATE_LIMIT: fakeKv() };
  assert.deepEqual(availableShards(singleDbEnv), ['DB']);
});

test('pickShard chooses whichever shard currently holds fewer actual bytes, not just alternating files', async () => {
  // Both empty — ties resolve to the first configured shard.
  assert.equal(await pickShard(shardedEnv()), 'DB');

  // Seed DB with far more stored bytes than DB2 (one huge "file" vs none) —
  // plain round-robin couldn't see this, since it only counts uploads, not
  // their size, but space-aware selection must route new uploads to DB2.
  // (A fresh env here, not the one just measured above: its usage was just
  // cached at 0 for both shards, and that cache is intentionally honored
  // for a while — see the dedicated caching test below.)
  const e2 = shardedEnv();
  await e2.DB.prepare("INSERT INTO media_chunks (media_id, idx, sha256, bytes, size) VALUES (1, 0, 'h', x'00', 400000000)").run();
  assert.equal(await pickShard(e2), 'DB2');

  // With only one shard bound, it's always picked — no usage query needed.
  const single = { DB: makeD1(), RATE_LIMIT: fakeKv() };
  assert.equal(await pickShard(single), 'DB');
});

test('pickShard caches each shard\'s measured usage briefly rather than re-querying on every call', async () => {
  const e = shardedEnv();
  await e.DB.prepare("INSERT INTO media_chunks (media_id, idx, sha256, bytes, size) VALUES (1, 0, 'h', x'00', 400000000)").run();
  assert.equal(await pickShard(e), 'DB2'); // this call measured and cached both: DB=400MB, DB2=0

  // DB2 is now actually the fuller one — but its 0-byte reading from the
  // call above is still within the cache window, so this intentionally
  // still returns the (now stale) answer rather than re-querying. That's
  // the deliberate trade-off: at most slightly-stale balancing in exchange
  // for not running a SUM() over every shard on every single upload.
  await e.DB2.prepare("INSERT INTO media_chunks (media_id, idx, sha256, bytes, size) VALUES (1, 0, 'h', x'00', 450000000)").run();
  assert.equal(await pickShard(e), 'DB2');
});

test('an upload assigned to the DB2 shard actually stores and reads its chunk bytes from DB2, not the primary', async () => {
  const e = shardedEnv();
  await seedUser(e.DB, 'vlad');
  const cookie = await sessionCookie(e, 'vlad');

  // Make the primary look fuller than DB2 so space-aware pickShard routes
  // this upload to DB2.
  await e.DB.prepare("INSERT INTO media_chunks (media_id, idx, sha256, bytes, size) VALUES (999, 0, 'h', x'00', 400000000)").run();
  const { mediaId, raw } = await uploadSmallFile(e, cookie);

  const mediaRow = await e.DB.prepare('SELECT shard FROM media WHERE id = ?').bind(mediaId).first();
  assert.equal(mediaRow.shard, 'DB2');

  const inPrimary = await e.DB.prepare('SELECT COUNT(*) AS n FROM media_chunks WHERE media_id = ?').bind(mediaId).first();
  const inShard = await e.DB2.prepare('SELECT COUNT(*) AS n FROM media_chunks WHERE media_id = ?').bind(mediaId).first();
  assert.equal(inPrimary.n, 0, 'the primary DB should hold none of this post\'s chunk bytes');
  assert.equal(inShard.n, 1, 'DB2 should hold the actual chunk row');

  // Downloading must transparently read from DB2.
  const downloadRes = await mediaGet({
    request: req(`/api/media/${mediaId}`, cookie),
    env: e,
    params: { id: String(mediaId) },
  });
  assert.equal(downloadRes.status, 200);
  const downloaded = new Uint8Array(await downloadRes.arrayBuffer());
  assert.deepEqual(downloaded, raw);
});

test('deleting a sharded post removes its chunks from the correct shard, not the primary', async () => {
  const e = shardedEnv();
  await seedUser(e.DB, 'vlad');
  const cookie = await sessionCookie(e, 'vlad');

  await e.DB.prepare("INSERT INTO media_chunks (media_id, idx, sha256, bytes, size) VALUES (999, 0, 'h', x'00', 400000000)").run(); // lands on DB2
  const { mediaId } = await uploadSmallFile(e, cookie);

  const delRes = await mediaDelete({
    request: req(`/api/media/${mediaId}`, cookie, { method: 'DELETE' }),
    env: e,
    params: { id: String(mediaId) },
  });
  assert.equal(delRes.status, 200);

  const remaining = await e.DB2.prepare('SELECT COUNT(*) AS n FROM media_chunks WHERE media_id = ?').bind(mediaId).first();
  assert.equal(remaining.n, 0);
  const mediaRow = await e.DB.prepare('SELECT id FROM media WHERE id = ?').bind(mediaId).first();
  assert.equal(mediaRow, null);
});
