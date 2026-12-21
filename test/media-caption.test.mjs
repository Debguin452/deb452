import test from 'node:test';
import assert from 'node:assert/strict';
import { makeD1 } from './d1-mock.mjs';
import { onRequestPatch } from '../functions/api/media/[id].js';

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

async function seedMedia(db, username, caption = '') {
  const r = await db.prepare(
    `INSERT INTO media (username, kind, mime, caption, original_size, chunk_size, chunk_count, status, created_at)
     VALUES (?, 'image', 'image/jpeg', ?, 10, 10, 1, 'complete', ?) RETURNING id`
  ).bind(username, caption, Date.now()).first();
  return r.id;
}

async function cookieFor(env_, username) {
  const { createSessionCookie } = await import('../functions/api/_lib/auth.js');
  const setCookie = await createSessionCookie(env_, username);
  return setCookie.split(';')[0];
}

async function patchRequest(env_, username, body) {
  const cookie = await cookieFor(env_, username);
  return new Request('https://x/test', {
    method: 'PATCH',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('owner can add a caption to a post that had none', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  const id = await seedMedia(e.DB, 'alice', '');

  const request = await patchRequest(e, 'alice', { caption: 'our trip to the lake' });
  const res = await onRequestPatch({ request, env: e, params: { id: String(id) } });
  assert.equal(res.status, 200);

  const row = await e.DB.prepare('SELECT caption FROM media WHERE id = ?').bind(id).first();
  assert.equal(row.caption, 'our trip to the lake');
});

test('owner can edit an existing caption, and it is trimmed', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  const id = await seedMedia(e.DB, 'alice', 'old caption');

  const request = await patchRequest(e, 'alice', { caption: '  new caption  ' });
  const res = await onRequestPatch({ request, env: e, params: { id: String(id) } });
  assert.equal(res.status, 200);

  const row = await e.DB.prepare('SELECT caption FROM media WHERE id = ?').bind(id).first();
  assert.equal(row.caption, 'new caption');
});

test('caption is clipped to the max length', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  const id = await seedMedia(e.DB, 'alice', '');

  const request = await patchRequest(e, 'alice', { caption: 'x'.repeat(500) });
  const res = await onRequestPatch({ request, env: e, params: { id: String(id) } });
  assert.equal(res.status, 200);
  const d = await res.json();
  assert.equal(d.caption.length, 280);
});

test('non-owner cannot edit someone else\'s caption', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  await seedUser(e.DB, 'bob');
  const id = await seedMedia(e.DB, 'alice', 'original');

  const request = await patchRequest(e, 'bob', { caption: 'hijacked' });
  const res = await onRequestPatch({ request, env: e, params: { id: String(id) } });
  assert.equal(res.status, 403);

  const row = await e.DB.prepare('SELECT caption FROM media WHERE id = ?').bind(id).first();
  assert.equal(row.caption, 'original');
});

test('missing caption field is rejected', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  const id = await seedMedia(e.DB, 'alice', 'original');

  const request = await patchRequest(e, 'alice', {});
  const res = await onRequestPatch({ request, env: e, params: { id: String(id) } });
  assert.equal(res.status, 400);
});

test('editing a non-existent post 404s', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  const request = await patchRequest(e, 'alice', { caption: 'x' });
  const res = await onRequestPatch({ request, env: e, params: { id: '999999' } });
  assert.equal(res.status, 404);
});
