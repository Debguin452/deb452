import test from 'node:test';
import assert from 'node:assert/strict';
import { makeD1 } from './d1-mock.mjs';
import { createSessionCookie } from '../functions/api/_lib/auth.js';
import { onRequestGet as storageGet } from '../functions/api/storage.js';

function fakeKv() {
  const store = new Map();
  return { async get(k) { return store.has(k) ? store.get(k) : null; }, async put(k, v) { store.set(k, v); } };
}

async function sessionCookie(e, username) {
  await e.DB.prepare('INSERT INTO users (username, password_hash, password_salt, password_iters, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(username, 'h', 's', 10000, Date.now()).run();
  const raw = await createSessionCookie(e, username);
  return raw.split(';')[0].split('=')[1];
}

function req(cookie) {
  const h = new Headers();
  if (cookie) h.set('cookie', `session=${cookie}`);
  return new Request('https://example.com/api/storage', { headers: h });
}

test('storage usage sums real stored bytes across every configured shard, deduplicated by construction', async () => {
  const e = { DB: makeD1(), DB2: makeD1(), RATE_LIMIT: fakeKv(), SESSION_SECRET: 'test-secret' };
  const cookie = await sessionCookie(e, 'alice');
  await e.DB.prepare("INSERT INTO media_chunks (media_id, idx, sha256, bytes, size) VALUES (1, 0, 'h', x'00', 1000000)").run();
  await e.DB2.prepare("INSERT INTO media_chunks (media_id, idx, sha256, bytes, size) VALUES (2, 0, 'h', x'00', 2000000)").run();

  const res = await (await storageGet({ request: req(cookie), env: e })).json();
  assert.equal(res.usedBytes, 3000000);
  assert.equal(res.shards.length, 2);
  assert.equal(res.capIsEstimate, false, 'no cap configured — must not invent one');
  assert.equal(res.totalCapBytes, null);
  assert.equal(res.percentUsed, null);
});

test('a configured STORAGE_CAP_BYTES_PER_SHARD is reported as an explicit estimate, scaled by shard count', async () => {
  const e = { DB: makeD1(), DB2: makeD1(), RATE_LIMIT: fakeKv(), SESSION_SECRET: 'test-secret', STORAGE_CAP_BYTES_PER_SHARD: '500000000' };
  const cookie = await sessionCookie(e, 'alice');
  await e.DB.prepare("INSERT INTO media_chunks (media_id, idx, sha256, bytes, size) VALUES (1, 0, 'h', x'00', 100000000)").run();

  const res = await (await storageGet({ request: req(cookie), env: e })).json();
  assert.equal(res.totalCapBytes, 1_000_000_000);
  assert.equal(res.capIsEstimate, true);
  assert.equal(res.remainingBytes, 900_000_000);
});

test('signed-out request is rejected', async () => {
  const e = { DB: makeD1(), RATE_LIMIT: fakeKv(), SESSION_SECRET: 'test-secret' };
  const res = await storageGet({ request: req(null), env: e });
  assert.equal(res.status, 401);
});
