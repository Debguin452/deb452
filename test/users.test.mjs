import test from 'node:test';
import assert from 'node:assert/strict';
import { makeD1 } from './d1-mock.mjs';
import { onRequestGet } from '../functions/api/users.js';

function fakeKv() {
  const store = new Map();
  return {
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, value); },
  };
}

const env = () => ({ DB: makeD1(), RATE_LIMIT: fakeKv(), SESSION_SECRET: 'test-secret' });

async function seedUser(db, username, createdAt = Date.now()) {
  await db.prepare(
    'INSERT INTO users (username, password_hash, password_salt, password_iters, created_at) VALUES (?, ?, ?, ?, ?)'
  ).bind(username, 'h', 's', 10000, createdAt).run();
}

async function seedMedia(db, username, createdAt = Date.now()) {
  await db.prepare(
    `INSERT INTO media (username, kind, mime, caption, original_size, chunk_size, chunk_count, status, created_at)
     VALUES (?, 'image', 'image/jpeg', '', 10, 10, 1, 'complete', ?)`
  ).bind(username, createdAt).run();
}

async function cookieFor(env_, username) {
  const { createSessionCookie } = await import('../functions/api/_lib/auth.js');
  const setCookie = await createSessionCookie(env_, username);
  return setCookie.split(';')[0];
}

test('lists every registered user with their post count', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  await seedUser(e.DB, 'bob');
  await seedMedia(e.DB, 'alice');
  await seedMedia(e.DB, 'alice');

  const cookie = await cookieFor(e, 'alice');
  const request = new Request('https://x/test', { headers: { cookie } });
  const res = await onRequestGet({ request, env: e, params: {} });
  assert.equal(res.status, 200);
  const d = await res.json();
  assert.equal(d.users.length, 2);
  const alice = d.users.find((u) => u.user === 'alice');
  const bob = d.users.find((u) => u.user === 'bob');
  assert.equal(alice.postCount, 2);
  assert.equal(bob.postCount, 0);
  assert.equal(alice.isMe, true);
  assert.equal(bob.isMe, false);
});

test('signed-out request is rejected', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  const request = new Request('https://x/test');
  const res = await onRequestGet({ request, env: e, params: {} });
  assert.equal(res.status, 401);
});
