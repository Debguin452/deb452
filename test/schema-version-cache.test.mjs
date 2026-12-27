import test from 'node:test';
import assert from 'node:assert/strict';
import { makeD1 } from './d1-mock.mjs';
import { ensureSchema } from '../functions/api/_lib/schema.js';

// A real incident this guards against: a deploy added `archived_at` (and
// photos.js started SELECTing it unconditionally) on the same day the
// "skip re-heal if KV says healthy" cache already existed. Every shard that
// had been marked healthy under the OLD, version-less key before that
// deploy kept skipping heal() for up to an hour afterward — a hard
// `D1_ERROR: no such column: archived_at` on every single request in that
// window, not a harmless delay. The fix: the cache key includes
// SCHEMA_VERSION, so a stale flag from before a schema change is simply a
// different key — it can never mask the new one.

function fakeKv() {
  const store = new Map();
  return {
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, value); },
    async delete(key) { store.delete(key); },
  };
}

async function cols(db, table) {
  const r = await db.prepare(`PRAGMA table_info(${table})`).all();
  return new Set(r.results.map((c) => c.name));
}

test('a "healthy" flag cached under an older key format never blocks healing under the current one', async () => {
  const db = makeD1();
  const kv = fakeKv();
  // Simulate exactly what an old deploy's cache would have left behind:
  // the un-versioned key this code used before SCHEMA_VERSION existed.
  await kv.put('__schema_healthy__', '1');
  await kv.put('__schema_healthy__:DB', '1');

  await ensureSchema(db, kv, 'DB');

  // Despite both of those stale flags being present, this must have been a
  // real heal pass, not a skip — so every column heal() adds is there.
  const mediaCols = await cols(db, 'media');
  assert.ok(mediaCols.has('archived_at'));
  assert.ok(mediaCols.has('storage_media_id'));
});

test('once healed under the current version, a second call is a real cache hit (no DB work)', async () => {
  const db = makeD1();
  const kv = fakeKv();
  await ensureSchema(db, kv, 'DB');

  // Break the table in a way only a fresh heal() pass would fix, then
  // confirm the (correctly) cached second call does NOT fix it — proving
  // this is actually testing the cache, not just re-healing every time.
  await db.prepare('ALTER TABLE media RENAME COLUMN archived_at TO archived_at_renamed').run();
  await ensureSchema(db, kv, 'DB');
  const mediaCols = await cols(db, 'media');
  assert.ok(!mediaCols.has('archived_at'), 'a real cache hit must not re-run heal()');
});

test('heal() drops the dead legacy media columns (size, manifest_hash, thumbnail_of) once their replacements exist, and is a no-op on a shard that never had them', async () => {
  const LIVE_SQL = `
CREATE TABLE users ( username TEXT PRIMARY KEY, password_hash TEXT NOT NULL, password_salt TEXT NOT NULL, created_at INTEGER NOT NULL , password_iters INTEGER NOT NULL DEFAULT 10000);
CREATE TABLE media ( id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL REFERENCES users(username), kind TEXT NOT NULL CHECK (kind IN ('image', 'video')), mime TEXT NOT NULL, size INTEGER NOT NULL DEFAULT 0, chunk_count INTEGER NOT NULL DEFAULT 0, manifest_hash TEXT, thumbnail_of INTEGER, status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'complete')), created_at INTEGER NOT NULL , caption TEXT NOT NULL DEFAULT '', original_size INTEGER NOT NULL DEFAULT 0, chunk_size INTEGER NOT NULL DEFAULT 1500000, manifest_sha256 TEXT);
CREATE TABLE media_chunks ( media_id INTEGER NOT NULL REFERENCES media(id), idx INTEGER NOT NULL, sha256 TEXT NOT NULL, bytes BLOB NOT NULL, size INTEGER NOT NULL, PRIMARY KEY (media_id, idx) );
CREATE TABLE reactions ( media_id INTEGER NOT NULL REFERENCES media(id), username TEXT NOT NULL REFERENCES users(username), emoji TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (media_id, username) );
CREATE TABLE comments ( id INTEGER PRIMARY KEY AUTOINCREMENT, media_id INTEGER NOT NULL REFERENCES media(id), username TEXT NOT NULL REFERENCES users(username), body TEXT NOT NULL, created_at INTEGER NOT NULL );
`;
  const db = makeD1(LIVE_SQL);
  await db.prepare(
    "INSERT INTO media (username, kind, mime, size, manifest_hash, status, created_at) VALUES ('x', 'image', 'image/jpeg', 123, 'oldhash', 'complete', 1)"
  ).run().catch(() => {}); // 'x' user doesn't exist, but FK enforcement is off in the mock — fine, we only care about columns

  await ensureSchema(db, null, 'DB');

  const mediaCols = await cols(db, 'media');
  assert.ok(!mediaCols.has('size'), 'legacy size column should be dropped');
  assert.ok(!mediaCols.has('manifest_hash'), 'legacy manifest_hash column should be dropped');
  assert.ok(!mediaCols.has('thumbnail_of'), 'legacy thumbnail_of column should be dropped');
  assert.ok(mediaCols.has('original_size'));
  assert.ok(mediaCols.has('manifest_sha256'));

  // A brand-new shard (DB2-style) never had these columns — healing it must
  // not error just because the drop steps don't apply.
  const freshDb = makeD1();
  await assert.doesNotReject(ensureSchema(freshDb, null, 'DB2'));
  const freshCols = await cols(freshDb, 'media');
  assert.ok(!freshCols.has('size'));
});

test('force: true bypasses both the KV flag and the in-isolate memoisation, for emergency recovery', async () => {
  const db = makeD1();
  const kv = fakeKv();
  await ensureSchema(db, kv, 'DB'); // marks healthy
  await db.prepare('ALTER TABLE media RENAME COLUMN archived_at TO archived_at_renamed').run();

  await ensureSchema(db, kv, 'DB', { force: true });
  const mediaCols = await cols(db, 'media');
  assert.ok(mediaCols.has('archived_at'), 'force must actually re-run heal(), not reuse the cached pass');
});
