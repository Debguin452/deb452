import { enforceRateLimit } from '../_lib/ratelimit.js';
import { getUser, json } from '../_lib/auth.js';
import { safe } from '../_lib/safe.js';
import { loadEngagementStats, toFeedItem } from '../photos.js';

const MAX_NAME = 80;
const PAGE_SIZE = 24;

export const onRequestGet = safe(async ({ request, env, params }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const limited = await enforceRateLimit(request, env, { name: 'albums-read', limit: 300, windowSeconds: 60 });
  if (limited) return limited;

  const id = Number(params.id);
  if (!Number.isInteger(id)) return json({ error: 'bad id' }, { status: 400 });

  const album = await env.DB.prepare('SELECT id, username, name, created_at, updated_at FROM albums WHERE id = ?').bind(id).first();
  if (!album) return json({ error: 'album not found' }, { status: 404 });

  const url = new URL(request.url);
  // Number(null) is 0, not NaN — so a naive `Number(searchParams.get(...))`
  // treats "no cursor given" (the very first page) as "before post 0",
  // which matches nothing and made every freshly-opened album look empty.
  // `|| 0` then `|| null` collapses both "absent" and "0" to null, which
  // the query below reads as "no upper bound".
  const cursor = Number(url.searchParams.get('before') || 0) || null;

  // Archived posts stay out of an album's visible contents (same rule as
  // the feed/profile) but keep their row in album_posts — unarchiving
  // brings them straight back without needing to re-add them.
  const clauses = ["p.album_id = ?", "m.status = 'complete'", 'm.archived_at IS NULL'];
  const args = [id];
  if (cursor) { clauses.push('m.id < ?'); args.push(cursor); }
  const { results } = await env.DB.prepare(
    `SELECT m.id, m.username, m.kind, m.caption, m.created_at, m.width, m.height, m.original_size, m.true_original_size
       FROM album_posts p JOIN media m ON m.id = p.media_id
      WHERE ${clauses.join(' AND ')}
      ORDER BY m.id DESC LIMIT ?`
  ).bind(...args, PAGE_SIZE).all();

  let items = [];
  if (results.length) {
    const stats = await loadEngagementStats(env, user, results.map((r) => r.id));
    items = results.map((r) => toFeedItem(r, stats));
  }

  return json({
    album: { id: album.id, owner: album.username, name: album.name, createdAt: album.created_at, updatedAt: album.updated_at },
    items,
    nextBefore: results.length === PAGE_SIZE ? results[results.length - 1].id : null,
  });
});

export const onRequestPatch = safe(async ({ request, env, params }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const limited = await enforceRateLimit(request, env, { name: 'albums-write', limit: 40, windowSeconds: 3600 });
  if (limited) return limited;

  const id = Number(params.id);
  if (!Number.isInteger(id)) return json({ error: 'bad id' }, { status: 400 });

  const album = await env.DB.prepare('SELECT username FROM albums WHERE id = ?').bind(id).first();
  if (!album) return json({ error: 'album not found' }, { status: 404 });
  if (album.username !== user) return json({ error: 'not your album' }, { status: 403 });

  const body = await request.json().catch(() => null);
  const name = typeof body?.name === 'string' ? body.name.trim().slice(0, MAX_NAME) : '';
  if (!name) return json({ error: 'album name required' }, { status: 400 });

  const now = Date.now();
  await env.DB.prepare('UPDATE albums SET name = ?, updated_at = ? WHERE id = ?').bind(name, now, id).run();
  return json({ id, name, updatedAt: now });
});

export const onRequestDelete = safe(async ({ request, env, params }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const limited = await enforceRateLimit(request, env, { name: 'albums-write', limit: 40, windowSeconds: 3600 });
  if (limited) return limited;

  const id = Number(params.id);
  if (!Number.isInteger(id)) return json({ error: 'bad id' }, { status: 400 });

  const album = await env.DB.prepare('SELECT username FROM albums WHERE id = ?').bind(id).first();
  if (!album) return json({ error: 'album not found' }, { status: 404 });
  if (album.username !== user) return json({ error: 'not your album' }, { status: 403 });

  // Deletes the album and its membership rows only — never the posts or
  // their media, which is the whole point of a pure join table.
  await env.DB.batch([
    env.DB.prepare('DELETE FROM album_posts WHERE album_id = ?').bind(id),
    env.DB.prepare('DELETE FROM albums WHERE id = ?').bind(id),
  ]);
  return json({ deleted: id });
});
