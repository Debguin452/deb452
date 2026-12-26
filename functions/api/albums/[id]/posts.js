import { enforceRateLimit } from '../../_lib/ratelimit.js';
import { getUser, json } from '../../_lib/auth.js';
import { safe } from '../../_lib/safe.js';

const MAX_IDS_PER_CALL = 100;

function parseMediaIds(body) {
  if (!Array.isArray(body?.mediaIds)) return [];
  return [...new Set(body.mediaIds.map(Number).filter(Number.isInteger))].slice(0, MAX_IDS_PER_CALL);
}

export const onRequestPost = safe(async ({ request, env, params }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const limited = await enforceRateLimit(request, env, { name: 'albums-write', limit: 60, windowSeconds: 3600 });
  if (limited) return limited;

  const albumId = Number(params.id);
  if (!Number.isInteger(albumId)) return json({ error: 'bad id' }, { status: 400 });

  const album = await env.DB.prepare('SELECT username FROM albums WHERE id = ?').bind(albumId).first();
  if (!album) return json({ error: 'album not found' }, { status: 404 });
  if (album.username !== user) return json({ error: 'not your album' }, { status: 403 });

  const body = await request.json().catch(() => null);
  const mediaIds = parseMediaIds(body);
  if (!mediaIds.length) return json({ error: 'mediaIds required' }, { status: 400 });

  // Only real, complete posts can be added — a bad id in the batch is
  // reported, not allowed to abort the ones that are valid.
  const placeholders = mediaIds.map(() => '?').join(',');
  const { results: valid } = await env.DB.prepare(
    `SELECT id FROM media WHERE id IN (${placeholders}) AND status = 'complete'`
  ).bind(...mediaIds).all();
  const validIds = new Set(valid.map((r) => r.id));
  const invalidIds = mediaIds.filter((id) => !validIds.has(id));

  const now = Date.now();
  if (validIds.size) {
    await env.DB.batch(
      [...validIds].map((mediaId) =>
        env.DB.prepare('INSERT OR IGNORE INTO album_posts (album_id, media_id, added_at) VALUES (?, ?, ?)').bind(albumId, mediaId, now)
      )
    );
    await env.DB.prepare('UPDATE albums SET updated_at = ? WHERE id = ?').bind(now, albumId).run();
  }

  return json({ added: [...validIds], failed: invalidIds });
});

export const onRequestDelete = safe(async ({ request, env, params }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const limited = await enforceRateLimit(request, env, { name: 'albums-write', limit: 60, windowSeconds: 3600 });
  if (limited) return limited;

  const albumId = Number(params.id);
  if (!Number.isInteger(albumId)) return json({ error: 'bad id' }, { status: 400 });

  const album = await env.DB.prepare('SELECT username FROM albums WHERE id = ?').bind(albumId).first();
  if (!album) return json({ error: 'album not found' }, { status: 404 });
  if (album.username !== user) return json({ error: 'not your album' }, { status: 403 });

  const body = await request.json().catch(() => null);
  const mediaIds = parseMediaIds(body);
  if (!mediaIds.length) return json({ error: 'mediaIds required' }, { status: 400 });

  // Removing from an album only ever deletes the join row — never the
  // post or its media.
  const placeholders = mediaIds.map(() => '?').join(',');
  await env.DB.prepare(`DELETE FROM album_posts WHERE album_id = ? AND media_id IN (${placeholders})`).bind(albumId, ...mediaIds).run();
  await env.DB.prepare('UPDATE albums SET updated_at = ? WHERE id = ?').bind(Date.now(), albumId).run();

  return json({ removed: mediaIds });
});
