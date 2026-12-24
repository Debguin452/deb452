import test from 'node:test';
import assert from 'node:assert/strict';
import { makeD1 } from './d1-mock.mjs';
import { createSessionCookie } from '../functions/api/_lib/auth.js';
import { onRequestPost as initPost } from '../functions/api/upload/init.js';
import { onRequestPost as chunkPost } from '../functions/api/upload/chunk.js';
import { onRequestPost as completePost } from '../functions/api/upload/complete.js';
import { onRequestGet as mediaGet } from '../functions/api/media/[id].js';
import { onRequestDelete as mediaDelete } from '../functions/api/media/[id].js';
import { onRequestGet as thumbGet } from '../functions/api/media/[id]/thumb.js';
import { onRequestPost as thumbPost } from '../functions/api/upload/thumb.js';
import { insertChunk } from '../functions/api/_lib/chunks.js';
import { findDuplicate, storageRootId, deleteMediaCascade } from '../functions/api/_lib/dedup.js';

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
  if (cookie) h.set('cookie', `session=${cookie}`);
  return new Request(`https://example.com${url}`, { method, headers: h, body });
}

async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Mirrors app.js: uploads 'none'-compression bytes directly, one chunk.
async function uploadWholeFile(e, cookie, { bytes, contentSha256, kind = 'image', mime = 'image/webp', width = 10, height = 10 }) {
  const initRes = await initPost({
    request: req('/api/upload/init', cookie, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind, mime, originalSize: bytes.byteLength, contentSha256, width, height, trueOriginalSize: bytes.byteLength }),
    }),
    env: e,
  });
  const initBody = await initRes.json();
  assert.equal(initRes.status, 200);
  if (initBody.deduped) return { mediaId: initBody.mediaId, deduped: true };

  const hash = await sha256Hex(bytes);
  const chunkRes = await chunkPost({
    request: req('/api/upload/chunk', cookie, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream', 'x-media-id': String(initBody.mediaId), 'x-chunk-index': '0', 'x-chunk-hash': hash },
      body: bytes,
    }),
    env: e,
  });
  assert.equal(chunkRes.status, 200);

  const manifestSha256 = await sha256Hex(new TextEncoder().encode(hash));
  const completeRes = await completePost({
    request: req('/api/upload/complete', cookie, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mediaId: initBody.mediaId, manifestSha256, compression: 'none', width, height, trueOriginalSize: bytes.byteLength }),
    }),
    env: e,
  });
  assert.equal(completeRes.status, 200);
  return { mediaId: initBody.mediaId, deduped: false };
}

test('chunks.js writes size via the single INSERT shape, no probing', async () => {
  const e = env();
  await seedUser(e.DB, 'x');
  await e.DB.prepare(
    `INSERT INTO media (username, kind, mime, caption, original_size, chunk_size, chunk_count, status, created_at)
     VALUES ('x', 'image', 'image/webp', '', 3, 3, 1, 'complete', 0)`
  ).run();
  await insertChunk(e.DB, 1, 0, 'h', new Uint8Array([1, 2, 3]));
  const row = await e.DB.prepare('SELECT size FROM media_chunks WHERE media_id = 1 AND idx = 0').first();
  assert.equal(row.size, 3, 'size column should be set from the actual byte length, every time');
});

test('a second upload with identical content bytes is deduplicated: no new chunk rows, storage_media_id set', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  await seedUser(e.DB, 'bob');
  const aliceCookie = await sessionCookie(e, 'alice');
  const bobCookie = await sessionCookie(e, 'bob');

  const bytes = new Uint8Array(500).fill(42);
  const contentSha256 = await sha256Hex(bytes);

  const first = await uploadWholeFile(e, aliceCookie, { bytes, contentSha256 });
  assert.equal(first.deduped, false);

  const chunkCountBefore = (await e.DB.prepare('SELECT COUNT(*) AS c FROM media_chunks').first()).c;

  const second = await uploadWholeFile(e, bobCookie, { bytes, contentSha256 });
  assert.equal(second.deduped, true, 'identical content should be detected as a duplicate');

  const chunkCountAfter = (await e.DB.prepare('SELECT COUNT(*) AS c FROM media_chunks').first()).c;
  assert.equal(chunkCountAfter, chunkCountBefore, 'deduplication must not store a second copy of the bytes');

  const secondRow = await e.DB.prepare('SELECT storage_media_id, status FROM media WHERE id = ?').bind(second.mediaId).first();
  assert.equal(secondRow.status, 'complete', 'a deduplicated post is immediately complete — no chunks left to send');
  assert.equal(secondRow.storage_media_id, first.mediaId);

  // Both posts must still serve the identical bytes back.
  const dl1 = new Uint8Array(await (await mediaGet({ request: req(`/api/media/${first.mediaId}`, aliceCookie), env: e, params: { id: String(first.mediaId) } })).arrayBuffer());
  const dl2 = new Uint8Array(await (await mediaGet({ request: req(`/api/media/${second.mediaId}`, bobCookie), env: e, params: { id: String(second.mediaId) } })).arrayBuffer());
  assert.deepEqual(dl1, bytes);
  assert.deepEqual(dl2, bytes);
});

test('deleting the dedup owner promotes a remaining referencer instead of breaking it', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  await seedUser(e.DB, 'bob');
  const aliceCookie = await sessionCookie(e, 'alice');
  const bobCookie = await sessionCookie(e, 'bob');

  const bytes = new Uint8Array(200).fill(9);
  const contentSha256 = await sha256Hex(bytes);
  const first = await uploadWholeFile(e, aliceCookie, { bytes, contentSha256 });
  const second = await uploadWholeFile(e, bobCookie, { bytes, contentSha256 });
  assert.equal(second.deduped, true);

  // Alice (the original owner) deletes her post — bob's post must survive
  // and keep serving the same bytes.
  const delRes = await mediaDelete({ request: req(`/api/media/${first.mediaId}`, aliceCookie, { method: 'DELETE' }), env: e, params: { id: String(first.mediaId) } });
  assert.equal(delRes.status, 200);

  const bobRow = await e.DB.prepare('SELECT storage_media_id FROM media WHERE id = ?').bind(second.mediaId).first();
  assert.equal(bobRow.storage_media_id, null, 'bob\'s post should have been promoted to own the storage directly');

  const dl = new Uint8Array(await (await mediaGet({ request: req(`/api/media/${second.mediaId}`, bobCookie), env: e, params: { id: String(second.mediaId) } })).arrayBuffer());
  assert.deepEqual(dl, bytes, "bob's media must still be readable after alice deleted the original");

  const aliceRow = await e.DB.prepare('SELECT * FROM media WHERE id = ?').bind(first.mediaId).first();
  assert.equal(aliceRow, null);
});

test("deleting a non-owner dedup reference never touches another user's media", async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  await seedUser(e.DB, 'bob');
  const aliceCookie = await sessionCookie(e, 'alice');
  const bobCookie = await sessionCookie(e, 'bob');

  const bytes = new Uint8Array(80).fill(3);
  const contentSha256 = await sha256Hex(bytes);
  const first = await uploadWholeFile(e, aliceCookie, { bytes, contentSha256 });
  const second = await uploadWholeFile(e, bobCookie, { bytes, contentSha256 });

  const delRes = await mediaDelete({ request: req(`/api/media/${second.mediaId}`, bobCookie, { method: 'DELETE' }), env: e, params: { id: String(second.mediaId) } });
  assert.equal(delRes.status, 200);

  const dl = new Uint8Array(await (await mediaGet({ request: req(`/api/media/${first.mediaId}`, aliceCookie), env: e, params: { id: String(first.mediaId) } })).arrayBuffer());
  assert.deepEqual(dl, bytes, "alice's media must be untouched by bob deleting his duplicate");
});

test('a chunk stored with compression=none is served back without going through gunzip', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  const cookie = await sessionCookie(e, 'alice');
  const bytes = new TextEncoder().encode('plain webp bytes, not gzip-wrapped');
  const { mediaId } = await uploadWholeFile(e, cookie, { bytes, contentSha256: await sha256Hex(bytes) });

  const row = await e.DB.prepare('SELECT compression FROM media WHERE id = ?').bind(mediaId).first();
  assert.equal(row.compression, 'none');

  const res = await mediaGet({ request: req(`/api/media/${mediaId}`, cookie), env: e, params: { id: String(mediaId) } });
  const downloaded = new Uint8Array(await res.arrayBuffer());
  assert.deepEqual(downloaded, bytes);
});

test('thumbnail upload/serve round-trips, and a deduplicated post without its own thumbnail falls back to the owner\'s', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  await seedUser(e.DB, 'bob');
  const aliceCookie = await sessionCookie(e, 'alice');
  const bobCookie = await sessionCookie(e, 'bob');

  const bytes = new Uint8Array(60).fill(5);
  const contentSha256 = await sha256Hex(bytes);
  const first = await uploadWholeFile(e, aliceCookie, { bytes, contentSha256 });

  const thumbBytes = new Uint8Array([10, 20, 30, 40]);
  const thumbUploadRes = await thumbPost({
    request: req('/api/upload/thumb', aliceCookie, {
      method: 'POST',
      headers: { 'content-type': 'image/webp', 'x-media-id': String(first.mediaId) },
      body: thumbBytes,
    }),
    env: e,
  });
  assert.equal(thumbUploadRes.status, 200);

  const thumbGetRes = await thumbGet({ request: req(`/api/media/${first.mediaId}/thumb`, aliceCookie), env: e, params: { id: String(first.mediaId) } });
  assert.equal(thumbGetRes.status, 200);
  assert.deepEqual(new Uint8Array(await thumbGetRes.arrayBuffer()), thumbBytes);

  // Bob deduplicates against alice's post and never uploads his own thumbnail.
  const second = await uploadWholeFile(e, bobCookie, { bytes, contentSha256 });
  assert.equal(second.deduped, true);
  const bobThumbRes = await thumbGet({ request: req(`/api/media/${second.mediaId}/thumb`, bobCookie), env: e, params: { id: String(second.mediaId) } });
  assert.equal(bobThumbRes.status, 200, "bob's thumbnail request should fall back to the dedup owner's thumbnail");
  assert.deepEqual(new Uint8Array(await bobThumbRes.arrayBuffer()), thumbBytes);
});

test('findDuplicate and storageRootId helpers behave as documented', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  const cookie = await sessionCookie(e, 'alice');
  const bytes = new Uint8Array([1, 1, 1]);
  const contentSha256 = await sha256Hex(bytes);
  await uploadWholeFile(e, cookie, { bytes, contentSha256 });

  const dup = await findDuplicate(e.DB, contentSha256);
  assert.ok(dup, 'should find the completed upload by content hash');
  assert.equal(storageRootId(dup), dup.id, 'a row with no storage_media_id is its own storage root');

  assert.equal(await findDuplicate(e.DB, null), null);
  assert.equal(await findDuplicate(e.DB, 'not-a-real-hash'), null);
});
