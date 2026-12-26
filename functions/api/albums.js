import { enforceRateLimit } from './_lib/ratelimit.js';
import { getUser, json } from './_lib/auth.js';
import { safe } from './_lib/safe.js';

const MAX_NAME = 80;

// Albums are visible to everyone in the group (same trust model as the
// shared feed) — only their creator can rename, delete, or change contents.
export const onRequestGet = safe(async ({ request, env }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const limited = await enforceRateLimit(request, env, { name: 'albums-read', limit: 300, windowSeconds: 60 });
  if (limited) return limited;

  const { results: albums } = await env.DB.prepare(
    `SELECT a.id, a.username, a.name, a.created_at, a.updated_at,
            (SELECT COUNT(*) FROM album_posts p
               JOIN media m ON m.id = p.media_id
              WHERE p.album_id = a.id AND m.archived_at IS NULL AND m.status = 'complete') AS post_count
       FROM albums a ORDER BY a.updated_at DESC LIMIT 200`
  ).all();
  if (!albums.length) return json({ albums: [] });

  // One extra query for cover thumbnails rather than one per album.
  const ids = albums.map((a) => a.id);
  const placeholders = ids.map(() => '?').join(',');
  const { results: covers } = await env.DB.prepare(
    `SELECT p.album_id, MIN(p.media_id) AS cover_media_id FROM album_posts p
       JOIN media m ON m.id = p.media_id
      WHERE p.album_id IN (${placeholders}) AND m.archived_at IS NULL AND m.status = 'complete'
      GROUP BY p.album_id`
  ).bind(...ids).all();
  const coverByAlbum = new Map(covers.map((c) => [c.album_id, c.cover_media_id]));

  return json({
    albums: albums.map((a) => ({
      id: a.id, owner: a.username, name: a.name, createdAt: a.created_at, updatedAt: a.updated_at,
      postCount: a.post_count, coverMediaId: coverByAlbum.get(a.id) ?? null,
    })),
  });
});

export const onRequestPost = safe(async ({ request, env }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const limited = await enforceRateLimit(request, env, { name: 'albums-write', limit: 40, windowSeconds: 3600 });
  if (limited) return limited;

  const body = await request.json().catch(() => null);
  const name = typeof body?.name === 'string' ? body.name.trim().slice(0, MAX_NAME) : '';
  if (!name) return json({ error: 'album name required' }, { status: 400 });

  const now = Date.now();
  const row = await env.DB.prepare(
    'INSERT INTO albums (username, name, created_at, updated_at) VALUES (?, ?, ?, ?) RETURNING id'
  ).bind(user, name, now, now).first();

  // Optional convenience: create the album and add posts to it in one call.
  const mediaIds = Array.isArray(body?.mediaIds) ? body.mediaIds.map(Number).filter(Number.isInteger) : [];
  if (mediaIds.length) {
    const placeholders = mediaIds.map(() => '?').join(',');
    const { results: valid } = await env.DB.prepare(`SELECT id FROM media WHERE id IN (${placeholders})`).bind(...mediaIds).all();
    const ops = valid.map((m) =>
      env.DB.prepare('INSERT OR IGNORE INTO album_posts (album_id, media_id, added_at) VALUES (?, ?, ?)').bind(row.id, m.id, now)
    );
    if (ops.length) await env.DB.batch(ops);
  }

  return json({ id: row.id, owner: user, name, createdAt: now, updatedAt: now, postCount: mediaIds.length });
});
