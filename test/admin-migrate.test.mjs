import test from 'node:test';
import assert from 'node:assert/strict';
import { makeD1 } from './d1-mock.mjs';
import { createSessionCookie, isAdmin } from '../functions/api/_lib/auth.js';
import { onRequestGet as pendingGet } from '../functions/api/admin/migrate/pending.js';
import { onRequestPost as migrateChunkPost } from '../functions/api/admin/migrate/chunk.js';
import { onRequestPost as migrateApplyPost } from '../functions/api/admin/migrate/apply.js';
import { onRequestGet as reportGet } from '../functions/api/admin/migrate/report.js';
import { onRequestGet as mediaGet } from '../functions/api/media/[id].js';

function fakeKv() {
  const store = new Map();
  return { async get(k) { return store.has(k) ? store.get(k) : null; }, async put(k, v) { store.set(k, v); } };
}

const env = (extra = {}) => ({ DB: makeD1(), RATE_LIMIT: fakeKv(), SESSION_SECRET: 'test-secret', ADMIN_USERS: 'root', ...extra });

async function seedUser(db, username) {
  await db.prepare('INSERT INTO users (username, password_hash, password_salt, password_iters, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(username, 'h', 's', 10000, Date.now()).run();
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

async function gzip(bytes) {
  const parts = await new Response(new Response(bytes).body.pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
  return new Uint8Array(parts);
}

// Seeds a "legacy" (pre-WebP) image post, owning its own media_chunks row,
// as if it had been uploaded before this migration tooling existed — real
// legacy rows are always compression='gzip' (schema.js's documented
// default), so the stored bytes must actually be gzip-wrapped here too.
async function seedLegacyImage(db, username, bytes) {
  const gzipped = await gzip(bytes);
  const id = (await db.prepare(
    `INSERT INTO media (username, kind, mime, caption, original_size, chunk_size, chunk_count, status, created_at)
     VALUES (?, 'image', 'image/jpeg', '', ?, 1500000, 1, 'complete', ?) RETURNING id`
  ).bind(username, gzipped.byteLength, Date.now()).first()).id;
  await db.prepare('INSERT INTO media_chunks (media_id, idx, sha256, bytes, size) VALUES (?, 0, ?, ?, ?)')
    .bind(id, await sha256Hex(gzipped), gzipped, gzipped.byteLength).run();
  return id;
}

async function migrateOne(e, adminCookie, mediaId, webpBytes, { width = 100, height = 80, trueOriginalSize } = {}) {
  const hash = await sha256Hex(webpBytes);
  const chunkRes = await migrateChunkPost({
    request: req('/api/admin/migrate/chunk', adminCookie, {
      method: 'POST',
      headers: { 'x-media-id': String(mediaId), 'x-chunk-index': '0', 'x-chunk-hash': hash },
      body: webpBytes,
    }),
    env: e,
  });
  assert.equal(chunkRes.status, 200, await chunkRes.text());
  const contentSha256 = await sha256Hex(webpBytes);
  const manifestSha256 = await sha256Hex(new TextEncoder().encode(hash));
  const applyRes = await migrateApplyPost({
    request: req('/api/admin/migrate/apply', adminCookie, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mediaId, contentSha256, manifestSha256, compression: 'none', width, height, trueOriginalSize }),
    }),
    env: e,
  });
  return applyRes;
}

test('ADMIN_USERS matching is case-insensitive both ways — registration always lowercases the stored username, but the dashboard value is easy to type in a different case', () => {
  const e = env({ ADMIN_USERS: 'DebGuin, Someone' });
  assert.equal(isAdmin(e, 'debguin'), true);
  assert.equal(isAdmin(e, 'DEBGUIN'), true);
  assert.equal(isAdmin(e, 'someone'), true);
  assert.equal(isAdmin(e, 'nobody'), false);
  assert.equal(isAdmin(e, ''), false);
  assert.equal(isAdmin(e, null), false);
});

test('a non-admin cannot reach any migration endpoint', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  const cookie = await sessionCookie(e, 'alice');
  const id = await seedLegacyImage(e.DB, 'alice', new Uint8Array([1, 2, 3]));

  assert.equal((await pendingGet({ request: req('/api/admin/migrate/pending', cookie), env: e })).status, 403);
  assert.equal((await reportGet({ request: req('/api/admin/migrate/report', cookie), env: e })).status, 403);
  assert.equal((await migrateChunkPost({
    request: req('/api/admin/migrate/chunk', cookie, { method: 'POST', headers: { 'x-media-id': String(id), 'x-chunk-index': '0' }, body: new Uint8Array([1]) }),
    env: e,
  })).status, 403);
});

test('pending lists legacy images, migrating one removes it from the list and old chunks are replaced', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  await seedUser(e.DB, 'root');
  const adminCookie = await sessionCookie(e, 'root');

  const originalBytes = new Uint8Array(1000).fill(1); // pretend this is the original JPEG
  const id = await seedLegacyImage(e.DB, 'alice', originalBytes);

  const before = await (await pendingGet({ request: req('/api/admin/migrate/pending', adminCookie), env: e })).json();
  assert.equal(before.items.length, 1);
  assert.equal(before.items[0].id, id);

  const webpBytes = new Uint8Array(400).fill(2); // pretend this is the re-encoded WebP (smaller)
  const applyRes = await migrateOne(e, adminCookie, id, webpBytes, { trueOriginalSize: originalBytes.byteLength });
  assert.equal(applyRes.status, 200, await applyRes.text());

  const after = await (await pendingGet({ request: req('/api/admin/migrate/pending', adminCookie), env: e })).json();
  assert.equal(after.items.length, 0);
  assert.ok(after.done);

  const row = await e.DB.prepare('SELECT mime, original_size, true_original_size, chunk_count FROM media WHERE id = ?').bind(id).first();
  assert.equal(row.mime, 'image/webp');
  assert.equal(row.original_size, 400);
  assert.equal(row.true_original_size, 1000, 'the real pre-migration size should be preserved for reporting');
  assert.equal(row.chunk_count, 1);

  // The serving path must now hand back the NEW bytes, not the old ones.
  const dl = new Uint8Array(await (await mediaGet({ request: req(`/api/media/${id}`, adminCookie), env: e, params: { id: String(id) } })).arrayBuffer());
  assert.deepEqual(dl, webpBytes);

  const staged = await e.DB.prepare('SELECT COUNT(*) AS c FROM media_migration_staging WHERE media_id = ?').bind(id).first();
  assert.equal(staged.c, 0, 'staging rows should be cleared once applied');
});

test('a manifest mismatch leaves the original storage completely untouched', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  await seedUser(e.DB, 'root');
  const adminCookie = await sessionCookie(e, 'root');

  const originalBytes = new Uint8Array(50).fill(7);
  const id = await seedLegacyImage(e.DB, 'alice', originalBytes);

  const webpBytes = new Uint8Array(20).fill(8);
  const hash = await sha256Hex(webpBytes);
  await migrateChunkPost({
    request: req('/api/admin/migrate/chunk', adminCookie, {
      method: 'POST',
      headers: { 'x-media-id': String(id), 'x-chunk-index': '0', 'x-chunk-hash': hash },
      body: webpBytes,
    }),
    env: e,
  });

  const applyRes = await migrateApplyPost({
    request: req('/api/admin/migrate/apply', adminCookie, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mediaId: id, contentSha256: hash, manifestSha256: 'deliberately-wrong', compression: 'none' }),
    }),
    env: e,
  });
  assert.equal(applyRes.status, 409);

  const row = await e.DB.prepare('SELECT mime FROM media WHERE id = ?').bind(id).first();
  assert.equal(row.mime, 'image/jpeg', 'a failed verification must not touch the live mime/storage');
  const dl = new Uint8Array(await (await mediaGet({ request: req(`/api/media/${id}`, adminCookie), env: e, params: { id: String(id) } })).arrayBuffer());
  assert.deepEqual(dl, originalBytes, 'the original must still serve correctly after a failed migration attempt');
});

test('admin-only endpoints tell you exactly why you were denied', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  const aliceCookie = await sessionCookie(e, 'alice');

  const signedOut = await reportGet({ request: req('/api/admin/migrate/report', null), env: e });
  assert.equal(signedOut.status, 401);

  const wrongUser = await reportGet({ request: req('/api/admin/migrate/report', aliceCookie), env: e });
  assert.equal(wrongUser.status, 403);
  const wrongUserBody = await wrongUser.json();
  assert.equal(wrongUserBody.signedInAs, 'alice');
  assert.ok(wrongUserBody.hint);

  const unset = await reportGet({ request: req('/api/admin/migrate/report', aliceCookie), env: env({ ADMIN_USERS: '' }) });
  assert.equal(unset.status, 403);
  const unsetBody = await unset.json();
  assert.match(unsetBody.error, /ADMIN_USERS is not set/);

  const blankSpaces = await reportGet({ request: req('/api/admin/migrate/report', aliceCookie), env: env({ ADMIN_USERS: '   ' }) });
  assert.equal(blankSpaces.status, 403);
  assert.match((await blankSpaces.json()).error, /ADMIN_USERS is not set/);
});

test('report totals reflect real byte sums and go complete once nothing legacy remains', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  await seedUser(e.DB, 'root');
  const adminCookie = await sessionCookie(e, 'root');

  const id1 = await seedLegacyImage(e.DB, 'alice', new Uint8Array(1000).fill(1));
  const id2 = await seedLegacyImage(e.DB, 'alice', new Uint8Array(2000).fill(2));

  const r1 = await (await reportGet({ request: req('/api/admin/migrate/report', adminCookie), env: e })).json();
  assert.equal(r1.totalImages, 2);
  assert.equal(r1.migratedImages, 0);
  assert.equal(r1.legacyRowsRemaining, 2);
  assert.equal(r1.complete, false);

  await migrateOne(e, adminCookie, id1, new Uint8Array(400).fill(1), { trueOriginalSize: 1000 });
  await migrateOne(e, adminCookie, id2, new Uint8Array(800).fill(2), { trueOriginalSize: 2000 });

  const r2 = await (await reportGet({ request: req('/api/admin/migrate/report', adminCookie), env: e })).json();
  assert.equal(r2.migratedImages, 2);
  assert.equal(r2.legacyRowsRemaining, 0);
  assert.equal(r2.complete, true);
  assert.equal(r2.originalStorageBytes, 3000);
  assert.equal(r2.currentStorageBytes, 1200);
  assert.equal(r2.savedBytes, 1800);
});

test('a dedup reference row is never offered for migration — it is upgraded for free once its root migrates', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  await seedUser(e.DB, 'bob');
  await seedUser(e.DB, 'root');
  const adminCookie = await sessionCookie(e, 'root');

  const bytes = new Uint8Array(300).fill(5);
  const ownerId = await seedLegacyImage(e.DB, 'alice', bytes);
  // bob's post is a dedup reference to alice's — give it no storage of its own.
  const refId = (await e.DB.prepare(
    `INSERT INTO media (username, kind, mime, caption, original_size, chunk_size, chunk_count, status, created_at, storage_media_id, content_sha256)
     VALUES ('bob', 'image', 'image/jpeg', '', ?, 1500000, 1, 'complete', ?, ?, ?) RETURNING id`
  ).bind(bytes.byteLength, Date.now(), ownerId, await sha256Hex(bytes)).first()).id;

  const pending = await (await pendingGet({ request: req('/api/admin/migrate/pending', adminCookie), env: e })).json();
  assert.equal(pending.items.length, 1);
  assert.equal(pending.items[0].id, ownerId, "only the storage owner should be listed, never bob's reference row");

  const webpBytes = new Uint8Array(100).fill(6);
  await migrateOne(e, adminCookie, ownerId, webpBytes);

  // bob's post was never touched directly, but it reads through
  // storage_media_id, so it now serves the new WebP bytes automatically.
  const dl = new Uint8Array(await (await mediaGet({ request: req(`/api/media/${refId}`, adminCookie), env: e, params: { id: String(refId) } })).arrayBuffer());
  assert.deepEqual(dl, webpBytes);
});
