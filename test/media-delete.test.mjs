import test from 'node:test';
import assert from 'node:assert/strict';
import { makeD1 } from './d1-mock.mjs';
import { onRequestDelete } from '../functions/api/media/[id].js';

const env = () => ({ DB: makeD1(), RATE_LIMIT: fakeKv(), SESSION_SECRET: 'test-secret' });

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
  const id = r.id;
  await db.prepare('INSERT INTO media_chunks (media_id, idx, sha256, bytes) VALUES (?, 0, ?, ?)')
    .bind(id, 'hash', new Uint8Array([1, 2, 3])).run();
  await db.prepare('INSERT INTO reactions (media_id, username, created_at) VALUES (?, ?, ?)')
    .bind(id, username, Date.now()).run();
  await db.prepare('INSERT INTO comments (media_id, username, text, created_at) VALUES (?, ?, ?, ?)')
    .bind(id, username, 'nice', Date.now()).run();
  return id;
}

function sessionRequest(env_, username, extra = {}) {
  return cookieFor(env_, username).then((cookie) => new Request('https://x/test', {
    method: 'DELETE',
    headers: { cookie },
    ...extra,
  }));
}

async function cookieFor(env_, username) {
  const { createSessionCookie } = await import('../functions/api/_lib/auth.js');
  const setCookie = await createSessionCookie(env_, username);
  return setCookie.split(';')[0];
}

test('owner can delete their own post, cascading chunks/reactions/comments', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  const id = await seedMedia(e.DB, 'alice');

  const request = await sessionRequest(e, 'alice');
  const res = await onRequestDelete({ request, env: e, params: { id: String(id) } });
  assert.equal(res.status, 200);

  const media = await e.DB.prepare('SELECT * FROM media WHERE id = ?').bind(id).first();
  assert.equal(media, null);
  const chunks = await e.DB.prepare('SELECT * FROM media_chunks WHERE media_id = ?').bind(id).all();
  assert.equal(chunks.results.length, 0);
  const reactions = await e.DB.prepare('SELECT * FROM reactions WHERE media_id = ?').bind(id).all();
  assert.equal(reactions.results.length, 0);
  const comments = await e.DB.prepare('SELECT * FROM comments WHERE media_id = ?').bind(id).all();
  assert.equal(comments.results.length, 0);
});

test('non-owner cannot delete someone else\'s post', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  await seedUser(e.DB, 'bob');
  const id = await seedMedia(e.DB, 'alice');

  const request = await sessionRequest(e, 'bob');
  const res = await onRequestDelete({ request, env: e, params: { id: String(id) } });
  assert.equal(res.status, 403);

  const media = await e.DB.prepare('SELECT * FROM media WHERE id = ?').bind(id).first();
  assert.ok(media);
});

test('signed-out request is rejected', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  const id = await seedMedia(e.DB, 'alice');

  const request = new Request('https://x/test', { method: 'DELETE' });
  const res = await onRequestDelete({ request, env: e, params: { id: String(id) } });
  assert.equal(res.status, 401);
});

test('deleting a non-existent post 404s', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  const request = await sessionRequest(e, 'alice');
  const res = await onRequestDelete({ request, env: e, params: { id: '999999' } });
  assert.equal(res.status, 404);
});
