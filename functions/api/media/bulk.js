import { enforceRateLimit } from '../_lib/ratelimit.js';
import { getUser, json } from '../_lib/auth.js';
import { safe } from '../_lib/safe.js';
import { deleteMediaCascade } from '../_lib/dedup.js';

const MAX_IDS_PER_CALL = 100;
const ACTIONS = new Set(['archive', 'restore', 'delete', 'add-to-album', 'remove-from-album']);
const MAX_NAME = 80;

// One request, one batched pass over up to 100 posts — not one D1
// round-trip per post. Each id succeeds or fails independently and partial
// failure is always reported, never silently dropped or allowed to abort
// the rest of the batch.
export const onRequestPost = safe(async ({ request, env }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const limited = await enforceRateLimit(request, env, { name: 'media-bulk', limit: 30, windowSeconds: 3600 });
  if (limited) return limited;

  const body = await request.json().catch(() => null);
  const action = body?.action;
  if (!ACTIONS.has(action)) return json({ error: `action must be one of: ${[...ACTIONS].join(', ')}` }, { status: 400 });

  const ids = Array.isArray(body?.mediaIds) ? [...new Set(body.mediaIds.map(Number).filter(Number.isInteger))] : [];
  if (!ids.length) return json({ error: 'mediaIds required' }, { status: 400 });
  if (ids.length > MAX_IDS_PER_CALL) return json({ error: `at most ${MAX_IDS_PER_CALL} ids per call` }, { status: 400 });

  // Every one of these actions only ever acts on the caller's own posts —
  // ownership is checked up front, in one query, rather than per-action.
  const placeholders = ids.map(() => '?').join(',');
  const { results: owned } = await env.DB.prepare(
    `SELECT id FROM media WHERE id IN (${placeholders}) AND username = ?`
  ).bind(...ids, user).all();
  const ownedIds = owned.map((r) => r.id);
  const notOwned = ids.filter((id) => !ownedIds.includes(id));

  if (action === 'archive' || action === 'restore') {
    const archivedAt = action === 'archive' ? Date.now() : null;
    if (ownedIds.length) {
      await env.DB.batch(ownedIds.map((id) => env.DB.prepare('UPDATE media SET archived_at = ? WHERE id = ?').bind(archivedAt, id)));
    }
    return json({ succeeded: ownedIds, failed: notOwned });
  }

  if (action === 'delete') {
    const succeeded = [];
    const failed = [...notOwned];
    // Deletion is per-row internally (dedup ownership handoff touches other
    // rows too — see dedup.js), so these run sequentially rather than in
    // one blind batch; a failure on one id is reported, not fatal to the rest.
    for (const id of ownedIds) {
      try {
        await deleteMediaCascade(env, id);
        succeeded.push(id);
      } catch {
        failed.push(id);
      }
    }
    return json({ succeeded, failed });
  }

  // add-to-album / remove-from-album
  let albumId = Number.isInteger(body?.albumId) ? body.albumId : null;
  const newAlbumName = typeof body?.albumName === 'string' ? body.albumName.trim().slice(0, MAX_NAME) : '';
  const now = Date.now();

  if (action === 'add-to-album' && !albumId && newAlbumName) {
    const created = await env.DB.prepare(
      'INSERT INTO albums (username, name, created_at, updated_at) VALUES (?, ?, ?, ?) RETURNING id'
    ).bind(user, newAlbumName, now, now).first();
    albumId = created.id;
  }
  if (!albumId) return json({ error: 'albumId or albumName required' }, { status: 400 });

  const album = await env.DB.prepare('SELECT username FROM albums WHERE id = ?').bind(albumId).first();
  if (!album) return json({ error: 'album not found' }, { status: 404 });
  if (album.username !== user) return json({ error: 'not your album' }, { status: 403 });

  // Membership itself isn't ownership-gated the other way — a user can file
  // a friend's post into their own album (shared-memories model), so this
  // branch uses `ids` (every requested, existing post), not just `ownedIds`.
  const { results: existing } = await env.DB.prepare(
    `SELECT id FROM media WHERE id IN (${placeholders}) AND status = 'complete'`
  ).bind(...ids).all();
  const existingIds = existing.map((r) => r.id);
  const missingIds = ids.filter((id) => !existingIds.includes(id));

  if (action === 'add-to-album') {
    if (existingIds.length) {
      await env.DB.batch(existingIds.map((id) =>
        env.DB.prepare('INSERT OR IGNORE INTO album_posts (album_id, media_id, added_at) VALUES (?, ?, ?)').bind(albumId, id, now)
      ));
      await env.DB.prepare('UPDATE albums SET updated_at = ? WHERE id = ?').bind(now, albumId).run();
    }
    return json({ succeeded: existingIds, failed: missingIds, albumId });
  }

  // remove-from-album
  if (existingIds.length) {
    const idPlaceholders = existingIds.map(() => '?').join(',');
    await env.DB.prepare(`DELETE FROM album_posts WHERE album_id = ? AND media_id IN (${idPlaceholders})`).bind(albumId, ...existingIds).run();
    await env.DB.prepare('UPDATE albums SET updated_at = ? WHERE id = ?').bind(now, albumId).run();
  }
  return json({ succeeded: existingIds, failed: missingIds, albumId });
});
