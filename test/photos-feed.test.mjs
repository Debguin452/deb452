import test from 'node:test';
import assert from 'node:assert/strict';
import { makeD1 } from './d1-mock.mjs';
import { rankedPage } from '../functions/api/photos.js';

function fakeEnv() {
  return { DB: makeD1() };
}

async function seedUser(db, username) {
  await db.prepare(
    'INSERT INTO users (username, password_hash, password_salt, password_iters, created_at) VALUES (?, ?, ?, ?, ?)',
  ).bind(username, 'h', 's', 10000, Date.now()).run();
}

async function seedMedia(db, username, createdAt) {
  const row = await db.prepare(
    `INSERT INTO media (username, kind, mime, caption, original_size, chunk_size, chunk_count, status, created_at)
     VALUES (?, 'image', 'image/jpeg', '', 10, 10, 1, 'complete', ?) RETURNING id`,
  ).bind(username, createdAt).first();
  return row.id;
}

test('ranked feed pagination returns every post exactly once', async () => {
  const env = fakeEnv();
  await seedUser(env.DB, 'alice');
  await seedUser(env.DB, 'bob');
  const now = Date.now();
  const ids = [];
  for (let i = 0; i < 53; i++) {
    const author = i % 3 === 0 ? 'bob' : 'alice';
    ids.push(await seedMedia(env.DB, author, now - i * 3600000));
  }
  await env.DB.prepare('INSERT INTO reactions (media_id, username, created_at) VALUES (?, ?, ?)')
    .bind(ids[40], 'bob', now).run();

  const seen = [];
  let cursor;
  let guard = 0;
  do {
    const page = await rankedPage(env, 'alice', cursor);
    seen.push(...page.items.map((item) => item.id));
    cursor = page.nextCursor;
    guard++;
    assert.ok(guard < 50, 'pagination did not terminate');
  } while (cursor);

  assert.equal(seen.length, ids.length);
  assert.equal(new Set(seen).size, ids.length);
  assert.deepEqual([...seen].sort((a, b) => a - b), [...ids].sort((a, b) => a - b));
});

test('ranked feed stays bounded when posts are deleted out from under a pending cursor', async () => {
  const env = fakeEnv();
  await seedUser(env.DB, 'alice');
  const now = Date.now();
  const ids = [];
  for (let i = 0; i < 30; i++) ids.push(await seedMedia(env.DB, 'alice', now - i * 3600000));

  const first = await rankedPage(env, 'alice', undefined);
  await env.DB.prepare('DELETE FROM media WHERE id = ?').bind(ids[ids.length - 1]).run();

  let cursor = first.nextCursor;
  const seen = [...first.items.map((item) => item.id)];
  let guard = 0;
  while (cursor) {
    const page = await rankedPage(env, 'alice', cursor);
    seen.push(...page.items.map((item) => item.id));
    cursor = page.nextCursor;
    guard++;
    assert.ok(guard < 50, 'pagination did not terminate');
  }

  assert.equal(new Set(seen).size, seen.length);
  assert.ok(seen.length >= ids.length - 1);
});
