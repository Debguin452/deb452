import test from 'node:test';
import assert from 'node:assert/strict';
import { makeD1 } from './d1-mock.mjs';
import { onRequestPatch as changeUsername } from '../functions/api/account/username.js';

function env() {
  return { DB: makeD1(), RATE_LIMIT: fakeKv(), SESSION_SECRET: 'test-secret' };
}

function fakeKv() {
  const store = new Map();
  return {
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, value); },
  };
}

async function seedUser(db, username) {
  await db.prepare(
    'INSERT INTO users (username, password_hash, password_salt, password_iters, created_at) VALUES (?, ?, ?, ?, ?)'
  ).bind(username, 'h', 's', 10000, Date.now()).run();
}

async function seedMedia(db, username) {
  const r = await db.prepare(
    `INSERT INTO media (username, kind, mime, caption, original_size, chunk_size, chunk_count, status, created_at)
     VALUES (?, 'image', 'image/jpeg', '', 10, 10, 1, 'complete', ?) RETURNING id`
  ).bind(username, Date.now()).first();
  return r.id;
}

async function cookieFor(env_, username) {
  const { createSessionCookie } = await import('../functions/api/_lib/auth.js');
  const setCookie = await createSessionCookie(env_, username);
  return setCookie.split(';')[0];
}

async function sessionRequest(env_, username, { method = 'PATCH', body, url = 'https://x/test' } = {}) {
  const cookie = await cookieFor(env_, username);
  const headers = { cookie };
  if (body !== undefined) headers['content-type'] = 'application/json';
  return new Request(url, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
}

test('renaming a username moves media, reactions, comments, albums and collections to the new name', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  const mediaId = await seedMedia(e.DB, 'alice');
  await e.DB.prepare('INSERT INTO reactions (media_id, username, created_at) VALUES (?, ?, ?)').bind(mediaId, 'alice', Date.now()).run();
  await e.DB.prepare('INSERT INTO comments (media_id, username, text, created_at) VALUES (?, ?, ?, ?)').bind(mediaId, 'alice', 'hi', Date.now()).run();
  await e.DB.prepare('INSERT INTO albums (username, name, created_at, updated_at) VALUES (?, ?, ?, ?)').bind('alice', 'trip', Date.now(), Date.now()).run();
  await e.DB.prepare('INSERT INTO collections (username, name, is_favorites, created_at) VALUES (?, ?, 0, ?)').bind('alice', 'faves', Date.now()).run();

  const req = await sessionRequest(e, 'alice', { body: { username: 'alicia' } });
  const res = await changeUsername({ request: req, env: e });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.user, 'alicia');
  assert.ok(res.headers.get('set-cookie').includes('alicia'));

  assert.equal(await e.DB.prepare('SELECT 1 FROM users WHERE username = ?').bind('alice').first(), null);
  assert.ok(await e.DB.prepare('SELECT 1 FROM users WHERE username = ?').bind('alicia').first());
  assert.equal((await e.DB.prepare('SELECT username FROM media WHERE id = ?').bind(mediaId).first()).username, 'alicia');
  assert.equal((await e.DB.prepare('SELECT username FROM reactions WHERE media_id = ?').bind(mediaId).first()).username, 'alicia');
  assert.equal((await e.DB.prepare('SELECT username FROM comments WHERE media_id = ?').bind(mediaId).first()).username, 'alicia');
  assert.equal((await e.DB.prepare('SELECT username FROM albums WHERE name = ?').bind('trip').first()).username, 'alicia');
  assert.equal((await e.DB.prepare('SELECT username FROM collections WHERE name = ?').bind('faves').first()).username, 'alicia');
});

test('rejects a taken username, an invalid one, and picking your own current name', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  await seedUser(e.DB, 'bob');

  const takenReq = await sessionRequest(e, 'alice', { body: { username: 'bob' } });
  assert.equal((await changeUsername({ request: takenReq, env: e })).status, 409);

  const badReq = await sessionRequest(e, 'alice', { body: { username: 'a!' } });
  assert.equal((await changeUsername({ request: badReq, env: e })).status, 400);

  const sameReq = await sessionRequest(e, 'alice', { body: { username: 'alice' } });
  assert.equal((await changeUsername({ request: sameReq, env: e })).status, 400);
});

test('signed-out request is rejected', async () => {
  const e = env();
  const req = new Request('https://x/test', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'whoever' }) });
  const res = await changeUsername({ request: req, env: e });
  assert.equal(res.status, 401);
});
