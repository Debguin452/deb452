import test from 'node:test';
import assert from 'node:assert/strict';
import { makeD1 } from './d1-mock.mjs';
import { createSessionCookie } from '../functions/api/_lib/auth.js';
import { onRequestPost as initPost } from '../functions/api/upload/init.js';
import { onRequestPost as chunkPost } from '../functions/api/upload/chunk.js';
import { onRequestPost as completePost } from '../functions/api/upload/complete.js';
import { onRequestGet as mediaGet } from '../functions/api/media/[id].js';

function fakeKv() {
  const store = new Map();
  return {
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, value); },
  };
}

const env = () => ({ DB: makeD1(), RATE_LIMIT: fakeKv(), SESSION_SECRET: 'test-secret' });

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

// Mirrors app.js's losslessChunks(): the client always gzips the file
// stream before splitting it into chunks, and the download side (media/[id].js)
// always gunzips the reassembled chunk stream back — so a test chunking raw,
// uncompressed bytes would fail on download for reasons that have nothing to
// do with the upload pipeline itself. Compress first, like the real client.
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

test('a multi-chunk upload goes init -> chunk -> complete -> downloads back byte-identical', async () => {
  const e = env();
  await seedUser(e.DB, 'vlad');
  const cookie = await sessionCookie(e, 'vlad');

  // Mirrors app.js's real order: gzip the raw file FIRST, then tell the
  // server the real (post-gzip) byte count — not the pre-compression file
  // size. Chunking anything other than the actual compressed byte count
  // here would reproduce the chunk-count-mismatch bug this test guards
  // against (see the comment above compressedSize in app.js).
  const rawSize = 3_000_000;
  const raw = new Uint8Array(rawSize).fill(7);
  const compressed = await gzip(raw);
  const originalSize = compressed.byteLength;

  const initRes = await initPost({
    request: req('/api/upload/init', cookie, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'image', mime: 'image/webp', originalSize, caption: 'hi' }),
    }),
    env: e,
  });
  assert.equal(initRes.status, 200);
  const { mediaId, chunkSize, chunkCount } = await initRes.json();
  assert.equal(chunkCount, Math.ceil(originalSize / chunkSize), 'server chunk count must match what the client will actually send');

  const chunks = [];
  for (let i = 0; i < chunkCount; i++) {
    const size = Math.min(chunkSize, originalSize - i * chunkSize);
    chunks.push(compressed.subarray(i * chunkSize, i * chunkSize + size));
  }

  for (let i = 0; i < chunkCount; i++) {
    const hash = await sha256Hex(chunks[i]);
    const chunkRes = await chunkPost({
      request: req('/api/upload/chunk', cookie, {
        method: 'POST',
        headers: {
          'content-type': 'application/octet-stream',
          'x-media-id': String(mediaId),
          'x-chunk-index': String(i),
          'x-chunk-hash': hash,
        },
        body: chunks[i],
      }),
      env: e,
    });
    assert.equal(chunkRes.status, 200, `chunk ${i} should accept`);
  }

  const completeRes = await completePost({
    request: req('/api/upload/complete', cookie, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mediaId }),
    }),
    env: e,
  });
  assert.equal(completeRes.status, 200, 'completing the upload should succeed');

  const row = await e.DB.prepare('SELECT status FROM media WHERE id = ?').bind(mediaId).first();
  assert.equal(row.status, 'complete');

  const downloadRes = await mediaGet({
    request: req(`/api/media/${mediaId}`, cookie),
    env: e,
    params: { id: String(mediaId) },
  });
  assert.equal(downloadRes.status, 200);
  // The server streams the stored (gzip'd) chunks back through a gunzip, so
  // what comes out should be the original, pre-compression bytes.
  const downloaded = new Uint8Array(await downloadRes.arrayBuffer());
  assert.deepEqual(downloaded, raw, 'downloaded bytes should match the original file, byte for byte');
});

test('ensureSchema caches a healthy result in KV so a second D1 instance skips re-healing', async () => {
  const kv = fakeKv();
  const dbA = makeD1();
  const { ensureSchema, schemaReport } = await import('../functions/api/_lib/schema.js');

  await ensureSchema(dbA, kv);
  const firstPass = schemaReport();
  assert.ok(firstPass.actions.length > 0, 'first heal should actually do work');

  // A fresh db object simulates a fresh Worker isolate getting a new `env.DB`
  // reference — the in-memory WeakMap can't help here, only the KV flag can.
  const dbB = makeD1();
  await ensureSchema(dbB, kv);
  const secondPass = schemaReport();
  assert.ok(
    secondPass.actions.some((a) => a.includes('cached')),
    'second heal should be served from the KV cache, not re-run against D1'
  );
});

test('thumbnailOf links a new upload to the uploader\'s own post, but rejects someone else\'s', async () => {
  const e = env();
  await seedUser(e.DB, 'vlad');
  await seedUser(e.DB, 'mallory');
  const vladCookie = await sessionCookie(e, 'vlad');
  const malloryCookie = await sessionCookie(e, 'mallory');

  const postId = (await e.DB.prepare(
    `INSERT INTO media (username, kind, mime, caption, original_size, chunk_size, chunk_count, status, created_at)
     VALUES ('vlad', 'image', 'image/jpeg', '', 10, 10, 1, 'complete', ?) RETURNING id`,
  ).bind(Date.now()).first()).id;

  // Someone else can't attach a "thumbnail" to vlad's post.
  const forbidden = await initPost({
    request: req('/api/upload/init', malloryCookie, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'image', mime: 'image/webp', originalSize: 10, thumbnailOf: postId }),
    }),
    env: e,
  });
  assert.equal(forbidden.status, 403);

  // A nonexistent target is rejected outright.
  const missing = await initPost({
    request: req('/api/upload/init', vladCookie, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'image', mime: 'image/webp', originalSize: 10, thumbnailOf: 999999 }),
    }),
    env: e,
  });
  assert.equal(missing.status, 404);

  // The owner can link a thumbnail to their own post.
  const ok = await initPost({
    request: req('/api/upload/init', vladCookie, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'image', mime: 'image/webp', originalSize: 10, thumbnailOf: postId }),
    }),
    env: e,
  });
  assert.equal(ok.status, 200);
  const row = await e.DB.prepare('SELECT thumbnail_of FROM media WHERE id = ?').bind((await ok.json()).mediaId).first();
  assert.equal(row.thumbnail_of, postId);
});

test('deleting a post also deletes its linked thumbnail and that thumbnail\'s chunks', async () => {
  const e = env();
  await seedUser(e.DB, 'vlad');
  const cookie = await sessionCookie(e, 'vlad');

  const postId = (await e.DB.prepare(
    `INSERT INTO media (username, kind, mime, caption, original_size, chunk_size, chunk_count, status, created_at)
     VALUES ('vlad', 'image', 'image/jpeg', '', 10, 10, 1, 'complete', ?) RETURNING id`,
  ).bind(Date.now()).first()).id;
  const thumbId = (await e.DB.prepare(
    `INSERT INTO media (username, kind, mime, caption, original_size, chunk_size, chunk_count, status, created_at, thumbnail_of)
     VALUES ('vlad', 'image', 'image/webp', '', 3, 3, 1, 'complete', ?, ?) RETURNING id`,
  ).bind(Date.now(), postId).first()).id;
  await e.DB.prepare('INSERT INTO media_chunks (media_id, idx, sha256, bytes) VALUES (?, 0, ?, ?)')
    .bind(thumbId, 'deadbeef', Buffer.from('x')).run();

  const { onRequestDelete } = await import('../functions/api/media/[id].js');
  const res = await onRequestDelete({
    request: req(`/api/media/${postId}`, cookie, { method: 'DELETE' }),
    env: e,
    params: { id: String(postId) },
  });
  assert.equal(res.status, 200);

  assert.equal(await e.DB.prepare('SELECT id FROM media WHERE id = ?').bind(postId).first(), null);
  assert.equal(await e.DB.prepare('SELECT id FROM media WHERE id = ?').bind(thumbId).first(), null);
  assert.equal(await e.DB.prepare('SELECT * FROM media_chunks WHERE media_id = ?').bind(thumbId).first(), null);
});
