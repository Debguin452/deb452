import test from 'node:test';
import assert from 'node:assert/strict';
import { makeD1 } from './d1-mock.mjs';
import { onRequestDelete } from '../functions/api/media/[id]/comments/[commentId].js';
import { onRequestPost, onRequestGet } from '../functions/api/media/[id]/comments.js';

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

async function request(env_, username, method = 'GET', body) {
  const cookie = await cookieFor(env_, username);
  return new Request('https://x/test', {
    method,
    headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
}

test('comment author can delete their own comment', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  const mediaId = await seedMedia(e.DB, 'alice');

  const postReq = await request(e, 'alice', 'POST', { text: 'hello' });
  const postRes = await onRequestPost({ request: postReq, env: e, params: { id: String(mediaId) } });
  const { id: commentId } = await postRes.json();

  const delReq = await request(e, 'alice', 'DELETE');
  const delRes = await onRequestDelete({
    request: delReq, env: e, params: { id: String(mediaId), commentId: String(commentId) },
  });
  assert.equal(delRes.status, 200);

  const getReq = await request(e, 'alice', 'GET');
  const getRes = await onRequestGet({ request: getReq, env: e, params: { id: String(mediaId) } });
  const { comments } = await getRes.json();
  assert.equal(comments.length, 0);
});

test('a different user cannot delete someone else\'s comment', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  await seedUser(e.DB, 'bob');
  const mediaId = await seedMedia(e.DB, 'alice');

  const postReq = await request(e, 'bob', 'POST', { text: 'nice pic' });
  const postRes = await onRequestPost({ request: postReq, env: e, params: { id: String(mediaId) } });
  const { id: commentId } = await postRes.json();

  const delReq = await request(e, 'alice', 'DELETE');
  const delRes = await onRequestDelete({
    request: delReq, env: e, params: { id: String(mediaId), commentId: String(commentId) },
  });
  assert.equal(delRes.status, 403);

  const getReq = await request(e, 'alice', 'GET');
  const getRes = await onRequestGet({ request: getReq, env: e, params: { id: String(mediaId) } });
  const { comments } = await getRes.json();
  assert.equal(comments.length, 1);
});

test('deleting a comment under the wrong media id 404s', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  const mediaId = await seedMedia(e.DB, 'alice');
  const otherMediaId = await seedMedia(e.DB, 'alice');

  const postReq = await request(e, 'alice', 'POST', { text: 'hi' });
  const postRes = await onRequestPost({ request: postReq, env: e, params: { id: String(mediaId) } });
  const { id: commentId } = await postRes.json();

  const delReq = await request(e, 'alice', 'DELETE');
  const delRes = await onRequestDelete({
    request: delReq, env: e, params: { id: String(otherMediaId), commentId: String(commentId) },
  });
  assert.equal(delRes.status, 404);
});
