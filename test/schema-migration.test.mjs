import test from 'node:test';
import assert from 'node:assert/strict';
import { makeD1 } from './d1-mock.mjs';
import { ensureSchema } from '../functions/api/_lib/schema.js';
import { onRequestGet as getMedia } from '../functions/api/media/[id].js';
import { onRequestPost as postComment } from '../functions/api/media/[id]/comments.js';
import { onRequestPost as postLove } from '../functions/api/media/[id]/love.js';

function fakeKv() {
  const store = new Map();
  return {
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, value); },
  };
}

async function cookieFor(env_, username) {
  const { createSessionCookie } = await import('../functions/api/_lib/auth.js');
  const setCookie = await createSessionCookie(env_, username);
  return setCookie.split(';')[0];
}

async function cols(db, table) {
  const r = await db.prepare(`PRAGMA table_info(${table})`).all();
  return new Set(r.results.map((c) => c.name));
}

// --- Generation 1: the very first schema (commits 9f2d39a / 02baf78) —
// one uncompressed BLOB per row, no media_chunks table, no status column.
const GEN1_SQL = `
  CREATE TABLE IF NOT EXISTS users (
    username TEXT PRIMARY KEY,
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS media (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL REFERENCES users(username),
    kind TEXT NOT NULL CHECK (kind IN ('image', 'video')),
    mime TEXT NOT NULL,
    bytes BLOB NOT NULL,
    created_at INTEGER NOT NULL
  );
`;

// --- Generation 3 with the "look backup" regression (commits 30e67f4 /
// 0b74a5a / 55ab284, and the un-patched root schema.sql): status CHECK
// allows 'ready' instead of 'complete', which every handler actually writes.
const GEN3_BUGGY_SQL = `
  CREATE TABLE IF NOT EXISTS users (
    username TEXT PRIMARY KEY,
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    password_iters INTEGER NOT NULL DEFAULT 10000,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS media (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL REFERENCES users(username),
    kind TEXT NOT NULL CHECK (kind IN ('image', 'video')),
    mime TEXT NOT NULL,
    caption TEXT NOT NULL DEFAULT '',
    original_size INTEGER NOT NULL,
    chunk_size INTEGER NOT NULL,
    chunk_count INTEGER NOT NULL,
    manifest_sha256 TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready', 'failed')),
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS media_chunks (
    media_id INTEGER NOT NULL REFERENCES media(id),
    idx INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    bytes BLOB NOT NULL,
    PRIMARY KEY (media_id, idx)
  );
`;

// --- Generation 2 (commit ef3c55f): comments.body instead of .text,
// reactions.emoji required (the app only ever supports one reaction type now).
const GEN2_SQL = `
  CREATE TABLE IF NOT EXISTS users (
    username TEXT PRIMARY KEY,
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    password_iters INTEGER NOT NULL DEFAULT 10000,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS media (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL REFERENCES users(username),
    kind TEXT NOT NULL CHECK (kind IN ('image', 'video')),
    mime TEXT NOT NULL,
    caption TEXT NOT NULL DEFAULT '',
    size INTEGER NOT NULL DEFAULT 0,
    chunk_count INTEGER NOT NULL DEFAULT 0,
    manifest_hash TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'complete')),
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS media_chunks (
    media_id INTEGER NOT NULL REFERENCES media(id),
    idx INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    bytes BLOB NOT NULL,
    size INTEGER NOT NULL,
    PRIMARY KEY (media_id, idx)
  );
  CREATE TABLE IF NOT EXISTS reactions (
    media_id INTEGER NOT NULL REFERENCES media(id),
    username TEXT NOT NULL REFERENCES users(username),
    emoji TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (media_id, username)
  );
  CREATE TABLE IF NOT EXISTS comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    media_id INTEGER NOT NULL REFERENCES media(id),
    username TEXT NOT NULL REFERENCES users(username),
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
`;

test('migrates a generation-1 single-blob media row into chunked storage, and the bytes stream back identically', async () => {
  const db = makeD1(GEN1_SQL);
  const env = { DB: db, RATE_LIMIT: fakeKv(), SESSION_SECRET: 'test-secret' };

  await db.prepare('INSERT INTO users (username, password_hash, password_salt, created_at) VALUES (?, ?, ?, ?)')
    .bind('alice', 'h', 's', Date.now()).run();

  const original = new TextEncoder().encode('this is the original uncompressed photo bytes, gen1 style');
  const mediaId = (await db.prepare(
    "INSERT INTO media (username, kind, mime, bytes, created_at) VALUES (?, 'image', 'image/jpeg', ?, ?)"
  ).bind('alice', original, Date.now()).run()).meta.last_row_id;

  await ensureSchema(db);

  const mediaCols = await cols(db, 'media');
  assert.ok(!mediaCols.has('bytes'), 'legacy bytes column should be dropped once migrated');

  const row = await db.prepare('SELECT status, original_size, chunk_count, manifest_sha256 FROM media WHERE id = ?')
    .bind(mediaId).first();
  assert.equal(row.status, 'complete');
  assert.equal(row.original_size, original.byteLength);
  assert.ok(row.chunk_count >= 1);
  assert.ok(row.manifest_sha256);

  const cookie = await cookieFor(env, 'alice');
  const request = new Request('https://x/test', { headers: { cookie } });
  const res = await getMedia({ request, env, params: { id: String(mediaId) } });
  assert.equal(res.status, 200);
  const buf = new Uint8Array(await res.arrayBuffer());
  assert.deepEqual(buf, original);
});

test('rebuilds the media table when the status CHECK constraint is stale, so completing an upload stops failing', async () => {
  const db = makeD1(GEN3_BUGGY_SQL);
  const env = { DB: db, RATE_LIMIT: fakeKv(), SESSION_SECRET: 'test-secret' };

  await db.prepare('INSERT INTO users (username, password_hash, password_salt, password_iters, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind('alice', 'h', 's', 10000, Date.now()).run();

  // A row that somehow ended up with the literal 'ready' value historically.
  const staleId = (await db.prepare(
    `INSERT INTO media (username, kind, mime, caption, original_size, chunk_size, chunk_count, status, created_at)
     VALUES ('alice', 'image', 'image/jpeg', '', 5, 5, 1, 'ready', ?)`
  ).bind(Date.now()).run()).meta.last_row_id;

  // A row still mid-upload — this is the one that reproduces the real bug:
  // upload/complete.js tries to set it to 'complete' next.
  const pendingId = (await db.prepare(
    `INSERT INTO media (username, kind, mime, caption, original_size, chunk_size, chunk_count, status, created_at)
     VALUES ('alice', 'image', 'image/jpeg', '', 5, 5, 1, 'pending', ?)`
  ).bind(Date.now()).run()).meta.last_row_id;

  await ensureSchema(db);

  const staleRow = await db.prepare('SELECT status FROM media WHERE id = ?').bind(staleId).first();
  assert.equal(staleRow.status, 'complete');

  // Before the fix, this exact statement is what upload/complete.js runs and
  // what used to throw "CHECK constraint failed: status".
  await assert.doesNotReject(
    db.prepare("UPDATE media SET status = 'complete' WHERE id = ?").bind(pendingId).run()
  );
  const completed = await db.prepare('SELECT status FROM media WHERE id = ?').bind(pendingId).first();
  assert.equal(completed.status, 'complete');
});

test('backfills media_chunks.size on a generation without that column, and defaults media.compression to gzip for pre-existing rows', async () => {
  const db = makeD1(GEN3_BUGGY_SQL);
  await db.prepare('INSERT INTO users (username, password_hash, password_salt, password_iters, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind('alice', 'h', 's', 10000, Date.now()).run();
  const mediaId = (await db.prepare(
    `INSERT INTO media (username, kind, mime, caption, original_size, chunk_size, chunk_count, status, created_at)
     VALUES ('alice', 'image', 'image/jpeg', '', 5, 5, 1, 'ready', ?)`
  ).bind(Date.now()).run()).meta.last_row_id;
  // This generation's media_chunks table predates the `size` column —
  // every row like this is what chunks.js's old dual-INSERT fallback used
  // to exist for.
  await db.prepare('INSERT INTO media_chunks (media_id, idx, sha256, bytes) VALUES (?, 0, ?, ?)')
    .bind(mediaId, 'h', new Uint8Array([1, 2, 3, 4, 5])).run();

  await ensureSchema(db);

  const chunkCols = await cols(db, 'media_chunks');
  assert.ok(chunkCols.has('size'));
  const chunkRow = await db.prepare('SELECT size FROM media_chunks WHERE media_id = ? AND idx = 0').bind(mediaId).first();
  assert.equal(chunkRow.size, 5, 'size should be backfilled from the real stored byte length');

  const mediaCols = await cols(db, 'media');
  assert.ok(mediaCols.has('compression'));
  const mediaRow = await db.prepare('SELECT compression FROM media WHERE id = ?').bind(mediaId).first();
  assert.equal(mediaRow.compression, 'gzip', 'every pre-existing row predates WebP+dedup and was always gzip-wrapped');

  // The single INSERT shape in chunks.js (no more dual-path fallback) must
  // now work against this healed table.
  const { insertChunk } = await import('../functions/api/_lib/chunks.js');
  await assert.doesNotReject(insertChunk(db, mediaId, 1, 'h2', new Uint8Array([9, 9])));
});

test('migrates comments.body -> text and drops reactions.emoji, so commenting and loving work on a legacy install', async () => {
  const db = makeD1(GEN2_SQL);
  const env = { DB: db, RATE_LIMIT: fakeKv(), SESSION_SECRET: 'test-secret' };

  await db.prepare('INSERT INTO users (username, password_hash, password_salt, password_iters, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind('alice', 'h', 's', 10000, Date.now()).run();
  const mediaId = (await db.prepare(
    `INSERT INTO media (username, kind, mime, caption, size, chunk_count, status, created_at)
     VALUES ('alice', 'image', 'image/jpeg', '', 5, 1, 'complete', ?)`
  ).bind(Date.now()).run()).meta.last_row_id;
  await db.prepare("INSERT INTO comments (media_id, username, body, created_at) VALUES (?, 'alice', 'an old comment', ?)")
    .bind(mediaId, Date.now()).run();
  await db.prepare("INSERT INTO reactions (media_id, username, emoji, created_at) VALUES (?, 'alice', '\u2764\ufe0f', ?)")
    .bind(mediaId, Date.now()).run();

  await ensureSchema(db);

  const commentCols = await cols(db, 'comments');
  assert.ok(commentCols.has('text'));
  assert.ok(!commentCols.has('body'));
  const oldComment = await db.prepare('SELECT text FROM comments WHERE media_id = ?').bind(mediaId).first();
  assert.equal(oldComment.text, 'an old comment');

  const reactionCols = await cols(db, 'reactions');
  assert.ok(!reactionCols.has('emoji'));

  const cookie = (await cookieFor(env, 'alice')).split(';')[0];
  const commentReq = new Request('https://x/test', {
    method: 'POST', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'a brand new comment' }),
  });
  const commentRes = await postComment({ request: commentReq, env, params: { id: String(mediaId) } });
  assert.equal(commentRes.status, 200);

  const loveReq = new Request('https://x/test', { method: 'POST', headers: { cookie } });
  const loveRes = await postLove({ request: loveReq, env, params: { id: String(mediaId) } });
  assert.equal(loveRes.status, 200);
});

test('ensureSchema heals two different D1 bindings independently (no cross-instance memoisation)', async () => {
  const dbA = makeD1(GEN1_SQL);
  const dbB = makeD1(GEN1_SQL);

  await dbA.prepare('INSERT INTO users (username, password_hash, password_salt, created_at) VALUES (?, ?, ?, ?)')
    .bind('a', 'h', 's', Date.now()).run();
  await dbB.prepare('INSERT INTO users (username, password_hash, password_salt, created_at) VALUES (?, ?, ?, ?)')
    .bind('b', 'h', 's', Date.now()).run();

  await ensureSchema(dbA);
  await ensureSchema(dbB);

  const colsA = await cols(dbA, 'media');
  const colsB = await cols(dbB, 'media');
  assert.ok(colsA.has('original_size') && colsA.has('status'));
  assert.ok(colsB.has('original_size') && colsB.has('status'));
});
