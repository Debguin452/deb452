import test from 'node:test';
import assert from 'node:assert/strict';
import { makeD1 } from './d1-mock.mjs';
import { onRequestPost as toggleFavorite } from '../functions/api/favorites/toggle.js';
import { onRequestGet as listCollections, onRequestPost as createCollection } from '../functions/api/collections/index.js';
import { onRequestGet as getCollection, onRequestDelete as deleteCollection } from '../functions/api/collections/[id].js';
import { onRequestPost as addItem, onRequestDelete as removeItem } from '../functions/api/collections/[id]/items.js';
import { onRequestGet as forMedia } from '../functions/api/collections/for-media.js';
import { rankedPage } from '../functions/api/photos.js';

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

async function sessionRequest(env_, username, { method = 'GET', body, url = 'https://x/test' } = {}) {
  const cookie = await cookieFor(env_, username);
  const headers = { cookie };
  if (body !== undefined) headers['content-type'] = 'application/json';
  return new Request(url, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
}

test('toggling favorite creates a reserved Favorites collection and flips membership', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  const id = await seedMedia(e.DB, 'alice');

  const onReq = await sessionRequest(e, 'alice', { method: 'POST', body: { mediaId: id } });
  const res1 = await toggleFavorite({ request: onReq, env: e, params: {} });
  const body1 = await res1.json();
  assert.equal(body1.saved, true);

  const { items } = await rankedPage(e, 'alice');
  assert.equal(items.find((it) => it.id === id).saved, true);

  const offReq = await sessionRequest(e, 'alice', { method: 'POST', body: { mediaId: id } });
  const res2 = await toggleFavorite({ request: offReq, env: e, params: {} });
  const body2 = await res2.json();
  assert.equal(body2.saved, false);

  const { results } = await e.DB.prepare('SELECT * FROM collections WHERE username = ? AND is_favorites = 1').bind('alice').all();
  assert.equal(results.length, 1);
  assert.equal(results[0].name, 'Favorites');
});

test('listing collections always includes Favorites first, even unsaved', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  const req = await sessionRequest(e, 'alice');
  const res = await listCollections({ request: req, env: e, params: {} });
  const body = await res.json();
  assert.equal(body.collections.length, 1);
  assert.equal(body.collections[0].isFavorites, true);
  assert.equal(body.collections[0].itemCount, 0);
});

test('a user can create a named collection, add/remove posts, and list its items', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  const id1 = await seedMedia(e.DB, 'alice');
  const id2 = await seedMedia(e.DB, 'alice');

  const createReq = await sessionRequest(e, 'alice', { method: 'POST', body: { name: 'Vacation' } });
  const createRes = await createCollection({ request: createReq, env: e, params: {} });
  assert.equal(createRes.status, 201);
  const { collection } = await createRes.json();

  const addReq1 = await sessionRequest(e, 'alice', { method: 'POST', body: { mediaId: id1 } });
  await addItem({ request: addReq1, env: e, params: { id: String(collection.id) } });
  const addReq2 = await sessionRequest(e, 'alice', { method: 'POST', body: { mediaId: id2 } });
  await addItem({ request: addReq2, env: e, params: { id: String(collection.id) } });

  const listReq = await sessionRequest(e, 'alice');
  const listRes = await getCollection({ request: listReq, env: e, params: { id: String(collection.id) } });
  const listBody = await listRes.json();
  assert.equal(listBody.items.length, 2);
  assert.deepEqual(listBody.items.map((i) => i.id).sort(), [id1, id2].sort());

  const removeReq = await sessionRequest(e, 'alice', { method: 'DELETE', url: `https://x/test?mediaId=${id1}` });
  await removeItem({ request: removeReq, env: e, params: { id: String(collection.id) } });

  const listRes2 = await getCollection({ request: listReq, env: e, params: { id: String(collection.id) } });
  const listBody2 = await listRes2.json();
  assert.equal(listBody2.items.length, 1);
  assert.equal(listBody2.items[0].id, id2);
});

test('a collection cannot be created with a duplicate name, and Favorites is reserved', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');

  const req1 = await sessionRequest(e, 'alice', { method: 'POST', body: { name: 'Trip' } });
  const res1 = await createCollection({ request: req1, env: e, params: {} });
  assert.equal(res1.status, 201);

  const req2 = await sessionRequest(e, 'alice', { method: 'POST', body: { name: 'Trip' } });
  const res2 = await createCollection({ request: req2, env: e, params: {} });
  assert.equal(res2.status, 409);

  const req3 = await sessionRequest(e, 'alice', { method: 'POST', body: { name: 'Favorites' } });
  const res3 = await createCollection({ request: req3, env: e, params: {} });
  assert.equal(res3.status, 400);
});

test('a user cannot see, modify or delete another user\'s collection, and Favorites cannot be deleted', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  await seedUser(e.DB, 'bob');
  const id = await seedMedia(e.DB, 'alice');

  const createReq = await sessionRequest(e, 'alice', { method: 'POST', body: { name: 'Private' } });
  const { collection } = await (await createCollection({ request: createReq, env: e, params: {} })).json();

  const bobReq = await sessionRequest(e, 'bob');
  const bobRes = await getCollection({ request: bobReq, env: e, params: { id: String(collection.id) } });
  assert.equal(bobRes.status, 404);

  const bobAddReq = await sessionRequest(e, 'bob', { method: 'POST', body: { mediaId: id } });
  const bobAddRes = await addItem({ request: bobAddReq, env: e, params: { id: String(collection.id) } });
  assert.equal(bobAddRes.status, 404);

  const bobDelReq = await sessionRequest(e, 'bob', { method: 'DELETE' });
  const bobDelRes = await deleteCollection({ request: bobDelReq, env: e, params: { id: String(collection.id) } });
  assert.equal(bobDelRes.status, 404);

  const favReq = await sessionRequest(e, 'alice', { method: 'POST', body: { mediaId: id } });
  await toggleFavorite({ request: favReq, env: e, params: {} });
  const favListReq = await sessionRequest(e, 'alice');
  const { collections } = await (await listCollections({ request: favListReq, env: e, params: {} })).json();
  const favorites = collections.find((c) => c.isFavorites);
  const delFavReq = await sessionRequest(e, 'alice', { method: 'DELETE' });
  const delFavRes = await deleteCollection({ request: delFavReq, env: e, params: { id: String(favorites.id) } });
  assert.equal(delFavRes.status, 400);
});

test('for-media reports which collections already hold a post', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  const id = await seedMedia(e.DB, 'alice');

  const createReq = await sessionRequest(e, 'alice', { method: 'POST', body: { name: 'Keepers' } });
  const { collection } = await (await createCollection({ request: createReq, env: e, params: {} })).json();
  const addReq = await sessionRequest(e, 'alice', { method: 'POST', body: { mediaId: id } });
  await addItem({ request: addReq, env: e, params: { id: String(collection.id) } });

  const req = await sessionRequest(e, 'alice', { url: `https://x/test?mediaId=${id}` });
  const res = await forMedia({ request: req, env: e, params: {} });
  const { collections } = await res.json();
  const keepers = collections.find((c) => c.name === 'Keepers');
  const favorites = collections.find((c) => c.isFavorites);
  assert.equal(keepers.hasItem, true);
  assert.equal(favorites.hasItem, false);
});
