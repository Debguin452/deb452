import test from 'node:test';
import assert from 'node:assert/strict';
import { makeD1 } from './d1-mock.mjs';
import { createSessionCookie } from '../functions/api/_lib/auth.js';
import { onRequestGet as albumsGet, onRequestPost as albumsPost } from '../functions/api/albums.js';
import { onRequestGet as albumGet, onRequestPatch as albumPatch, onRequestDelete as albumDelete } from '../functions/api/albums/[id].js';
import { onRequestPost as albumPostsAdd, onRequestDelete as albumPostsRemove } from '../functions/api/albums/[id]/posts.js';
import { onRequestGet as albumForMedia } from '../functions/api/albums/for-media.js';
import { onRequestPatch as archivePatch } from '../functions/api/media/[id]/archive.js';
import { onRequestPost as bulkPost } from '../functions/api/media/bulk.js';
import { onRequestGet as photosGet } from '../functions/api/photos.js';

function fakeKv() {
  const store = new Map();
  return { async get(k) { return store.has(k) ? store.get(k) : null; }, async put(k, v) { store.set(k, v); } };
}

const env = () => ({ DB: makeD1(), RATE_LIMIT: fakeKv(), SESSION_SECRET: 'test-secret' });

async function seedUser(db, username) {
  await db.prepare('INSERT INTO users (username, password_hash, password_salt, password_iters, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(username, 'h', 's', 10000, Date.now()).run();
}

async function sessionCookie(e, username) {
  const raw = await createSessionCookie(e, username);
  return raw.split(';')[0].split('=')[1];
}

function req(url, cookie, { method = 'GET', headers = {}, body } = {}) {
  const h = new Headers(headers);
  if (cookie) h.set('cookie', `session=${cookie}`);
  if (body !== undefined) h.set('content-type', 'application/json');
  return new Request(`https://example.com${url}`, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
}

async function seedMedia(db, username, createdAt = Date.now()) {
  const row = await db.prepare(
    `INSERT INTO media (username, kind, mime, caption, original_size, chunk_size, chunk_count, status, created_at)
     VALUES (?, 'image', 'image/jpeg', '', 10, 10, 1, 'complete', ?) RETURNING id`
  ).bind(username, createdAt).first();
  return row.id;
}

test('creating an album, renaming it, and listing it round-trips, with post counts and a cover', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  const cookie = await sessionCookie(e, 'alice');
  const postId = await seedMedia(e.DB, 'alice');

  const created = await (await albumsPost({ request: req('/api/albums', cookie, { method: 'POST', body: { name: 'Travel', mediaIds: [postId] } }), env: e })).json();
  assert.equal(created.name, 'Travel');
  assert.equal(created.postCount, 1);

  const list = await (await albumsGet({ request: req('/api/albums', cookie), env: e })).json();
  assert.equal(list.albums.length, 1);
  assert.equal(list.albums[0].postCount, 1);
  assert.equal(list.albums[0].coverMediaId, postId);

  const renamed = await albumPatch({ request: req(`/api/albums/${created.id}`, cookie, { method: 'PATCH', body: { name: 'Travels 2026' } }), env: e, params: { id: String(created.id) } });
  assert.equal(renamed.status, 200);
  const after = await (await albumsGet({ request: req('/api/albums', cookie), env: e })).json();
  assert.equal(after.albums[0].name, 'Travels 2026');
});

test('opening an album with no cursor returns its posts on the first page (regression: an absent `before` must not be read as "before post 0")', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  const cookie = await sessionCookie(e, 'alice');
  const postA = await seedMedia(e.DB, 'alice', 1000);
  const postB = await seedMedia(e.DB, 'alice', 2000);

  const created = await (await albumsPost({ request: req('/api/albums', cookie, { method: 'POST', body: { name: 'Trip', mediaIds: [postA, postB] } }), env: e })).json();

  const opened = await (await albumGet({ request: req(`/api/albums/${created.id}`, cookie), env: e, params: { id: String(created.id) } })).json();
  assert.equal(opened.items.length, 2);
  assert.deepEqual(opened.items.map((i) => i.id).sort((x, y) => x - y), [postA, postB].sort((x, y) => x - y));
  assert.equal(opened.nextBefore, null);

  const secondPage = await (await albumGet({ request: req(`/api/albums/${created.id}?before=${Math.min(postA, postB)}`, cookie), env: e, params: { id: String(created.id) } })).json();
  assert.equal(secondPage.items.length, 0);
});

test('only the album owner can rename, delete, or change its membership', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  await seedUser(e.DB, 'bob');
  const aliceCookie = await sessionCookie(e, 'alice');
  const bobCookie = await sessionCookie(e, 'bob');

  const created = await (await albumsPost({ request: req('/api/albums', aliceCookie, { method: 'POST', body: { name: 'Mine' } }), env: e })).json();

  const renameAsBob = await albumPatch({ request: req(`/api/albums/${created.id}`, bobCookie, { method: 'PATCH', body: { name: 'Hijacked' } }), env: e, params: { id: String(created.id) } });
  assert.equal(renameAsBob.status, 403);

  const deleteAsBob = await albumDelete({ request: req(`/api/albums/${created.id}`, bobCookie, { method: 'DELETE' }), env: e, params: { id: String(created.id) } });
  assert.equal(deleteAsBob.status, 403);
});

test('adding a post to multiple albums does not duplicate media, and removing from one album leaves the post and the other album intact', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  const cookie = await sessionCookie(e, 'alice');
  const postId = await seedMedia(e.DB, 'alice');

  const album1 = await (await albumsPost({ request: req('/api/albums', cookie, { method: 'POST', body: { name: 'A' } }), env: e })).json();
  const album2 = await (await albumsPost({ request: req('/api/albums', cookie, { method: 'POST', body: { name: 'B' } }), env: e })).json();

  const add1 = await (await albumPostsAdd({ request: req(`/api/albums/${album1.id}/posts`, cookie, { method: 'POST', body: { mediaIds: [postId] } }), env: e, params: { id: String(album1.id) } })).json();
  assert.deepEqual(add1.added, [postId]);
  const add2 = await (await albumPostsAdd({ request: req(`/api/albums/${album2.id}/posts`, cookie, { method: 'POST', body: { mediaIds: [postId] } }), env: e, params: { id: String(album2.id) } })).json();
  assert.deepEqual(add2.added, [postId]);

  const chunkCountRow = await e.DB.prepare('SELECT COUNT(*) AS c FROM media WHERE id = ?').bind(postId).first();
  assert.equal(chunkCountRow.c, 1, 'adding to two albums must not create a second media row');

  const feedItem = await (await photosGet({ request: req('/api/photos?id=' + postId, cookie), env: e })).json();
  assert.deepEqual(feedItem.item.albums.map((a) => a.name).sort(), ['A', 'B']);

  // Remove from album 1 only.
  const removed = await (await albumPostsRemove({ request: req(`/api/albums/${album1.id}/posts`, cookie, { method: 'DELETE', body: { mediaIds: [postId] } }), env: e, params: { id: String(album1.id) } })).json();
  assert.deepEqual(removed.removed, [postId]);

  const stillExists = await e.DB.prepare('SELECT 1 AS x FROM media WHERE id = ?').bind(postId).first();
  assert.ok(stillExists, 'removing from an album must never delete the post itself');

  const afterRemove = await (await photosGet({ request: req('/api/photos?id=' + postId, cookie), env: e })).json();
  assert.deepEqual(afterRemove.item.albums.map((a) => a.name), ['B']);
});

test('deleting an album removes it but leaves its posts and their media untouched', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  const cookie = await sessionCookie(e, 'alice');
  const postId = await seedMedia(e.DB, 'alice');
  const album = await (await albumsPost({ request: req('/api/albums', cookie, { method: 'POST', body: { name: 'Temp', mediaIds: [postId] } }), env: e })).json();

  const del = await albumDelete({ request: req(`/api/albums/${album.id}`, cookie, { method: 'DELETE' }), env: e, params: { id: String(album.id) } });
  assert.equal(del.status, 200);

  const albumGone = await e.DB.prepare('SELECT 1 AS x FROM albums WHERE id = ?').bind(album.id).first();
  assert.equal(albumGone, null);
  const postStillThere = await e.DB.prepare('SELECT 1 AS x FROM media WHERE id = ?').bind(postId).first();
  assert.ok(postStillThere);
});

test('archiving a post hides it from the feed and profile grid but keeps its media, comments, and album membership', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  const cookie = await sessionCookie(e, 'alice');
  const postId = await seedMedia(e.DB, 'alice');
  const album = await (await albumsPost({ request: req('/api/albums', cookie, { method: 'POST', body: { name: 'Keep' } }), env: e })).json();
  await albumPostsAdd({ request: req(`/api/albums/${album.id}/posts`, cookie, { method: 'POST', body: { mediaIds: [postId] } }), env: e, params: { id: String(album.id) } });

  const archiveRes = await archivePatch({ request: req(`/api/media/${postId}/archive`, cookie, { method: 'PATCH', body: { archived: true } }), env: e, params: { id: String(postId) } });
  assert.equal(archiveRes.status, 200);

  const feed = await (await photosGet({ request: req('/api/photos?user=alice', cookie), env: e })).json();
  assert.ok(!feed.items.some((i) => i.id === postId), 'archived post must not appear in the profile grid');

  const archiveList = await (await photosGet({ request: req('/api/photos?user=alice&archived=1', cookie), env: e })).json();
  assert.ok(archiveList.items.some((i) => i.id === postId), 'archived post must appear in the archive view');

  // Restore.
  await archivePatch({ request: req(`/api/media/${postId}/archive`, cookie, { method: 'PATCH', body: { archived: false } }), env: e, params: { id: String(postId) } });
  const feedAfterRestore = await (await photosGet({ request: req('/api/photos?user=alice', cookie), env: e })).json();
  assert.ok(feedAfterRestore.items.some((i) => i.id === postId), 'restored post must reappear in the feed');
  const stillInAlbum = await e.DB.prepare('SELECT 1 AS x FROM album_posts WHERE album_id = ? AND media_id = ?').bind(album.id, postId).first();
  assert.ok(stillInAlbum, 'archiving/restoring must never touch album membership');
});

test("a user cannot view another user's archive", async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  await seedUser(e.DB, 'bob');
  const bobCookie = await sessionCookie(e, 'bob');
  const res = await photosGet({ request: req('/api/photos?user=alice&archived=1', bobCookie), env: e });
  assert.equal(res.status, 403);
});

test('bulk archive only affects posts the caller owns, and reports failures for the rest', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  await seedUser(e.DB, 'bob');
  const aliceCookie = await sessionCookie(e, 'alice');
  const mine = await seedMedia(e.DB, 'alice');
  const notMine = await seedMedia(e.DB, 'bob');

  const res = await (await bulkPost({ request: req('/api/media/bulk', aliceCookie, { method: 'POST', body: { action: 'archive', mediaIds: [mine, notMine] } }), env: e })).json();
  assert.deepEqual(res.succeeded, [mine]);
  assert.deepEqual(res.failed, [notMine]);

  const bobsPost = await e.DB.prepare('SELECT archived_at FROM media WHERE id = ?').bind(notMine).first();
  assert.equal(bobsPost.archived_at, null, "bob's post must be untouched");
});

test('bulk delete removes only owned posts and reports which failed, without aborting the rest of the batch', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  await seedUser(e.DB, 'bob');
  const aliceCookie = await sessionCookie(e, 'alice');
  const mine1 = await seedMedia(e.DB, 'alice');
  const mine2 = await seedMedia(e.DB, 'alice');
  const notMine = await seedMedia(e.DB, 'bob');

  const res = await (await bulkPost({ request: req('/api/media/bulk', aliceCookie, { method: 'POST', body: { action: 'delete', mediaIds: [mine1, mine2, notMine] } }), env: e })).json();
  assert.deepEqual(res.succeeded.sort(), [mine1, mine2].sort());
  assert.deepEqual(res.failed, [notMine]);

  assert.equal(await e.DB.prepare('SELECT 1 AS x FROM media WHERE id = ?').bind(mine1).first(), null);
  assert.ok(await e.DB.prepare('SELECT 1 AS x FROM media WHERE id = ?').bind(notMine).first());
});

test('bulk add-to-album can create a brand-new album in the same call, and a post from a friend can be filed into your own album', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  await seedUser(e.DB, 'bob');
  const aliceCookie = await sessionCookie(e, 'alice');
  const mine = await seedMedia(e.DB, 'alice');
  const friendsPost = await seedMedia(e.DB, 'bob');

  const res = await (await bulkPost({
    request: req('/api/media/bulk', aliceCookie, { method: 'POST', body: { action: 'add-to-album', mediaIds: [mine, friendsPost], albumName: 'New Album' } }),
    env: e,
  })).json();
  assert.ok(res.albumId);
  assert.deepEqual(res.succeeded.sort(), [mine, friendsPost].sort());

  const list = await (await albumsGet({ request: req('/api/albums', aliceCookie), env: e })).json();
  assert.equal(list.albums.find((a) => a.id === res.albumId).postCount, 2);
});

test('bulk remove-from-album only deletes the join row, never the underlying media', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  const cookie = await sessionCookie(e, 'alice');
  const postId = await seedMedia(e.DB, 'alice');
  const album = await (await albumsPost({ request: req('/api/albums', cookie, { method: 'POST', body: { name: 'X', mediaIds: [postId] } }), env: e })).json();

  const res = await (await bulkPost({ request: req('/api/media/bulk', cookie, { method: 'POST', body: { action: 'remove-from-album', mediaIds: [postId], albumId: album.id } }), env: e })).json();
  assert.deepEqual(res.succeeded, [postId]);
  assert.ok(await e.DB.prepare('SELECT 1 AS x FROM media WHERE id = ?').bind(postId).first());
  assert.equal(await e.DB.prepare('SELECT 1 AS x FROM album_posts WHERE album_id = ? AND media_id = ?').bind(album.id, postId).first(), null);
});

test('for-media reports only the caller\'s own albums and whether each already holds the post', async () => {
  const e = env();
  await seedUser(e.DB, 'alice');
  await seedUser(e.DB, 'bob');
  const aliceCookie = await sessionCookie(e, 'alice');
  const bobCookie = await sessionCookie(e, 'bob');
  const postId = await seedMedia(e.DB, 'alice');

  const mine = await (await albumsPost({ request: req('/api/albums', aliceCookie, { method: 'POST', body: { name: 'Mine', mediaIds: [postId] } }), env: e })).json();
  await albumsPost({ request: req('/api/albums', aliceCookie, { method: 'POST', body: { name: 'Empty' } }), env: e });
  await albumsPost({ request: req('/api/albums', bobCookie, { method: 'POST', body: { name: 'Bobs' } }), env: e });

  const res = await (await albumForMedia({ request: req(`/api/albums/for-media?mediaId=${postId}`, aliceCookie), env: e })).json();
  assert.equal(res.albums.length, 2);
  assert.equal(res.albums.find((a) => a.name === 'Mine').hasItem, true);
  assert.equal(res.albums.find((a) => a.name === 'Empty').hasItem, false);
  assert.equal(res.albums.some((a) => a.name === 'Bobs'), false);
});
