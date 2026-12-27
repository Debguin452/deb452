import { enforceRateLimit } from '../_lib/ratelimit.js';
import { getUser, json } from '../_lib/auth.js';
import { safe } from '../_lib/safe.js';
import { getOrCreateFavorites } from '../_lib/collections.js';

// Quick one-tap save/unsave, separate from the full collections picker —
// toggles membership in the user's reserved Favorites collection.
export const onRequestPost = safe(async ({ request, env }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const limited = await enforceRateLimit(request, env, { name: 'favorites-toggle', limit: 300, windowSeconds: 3600 });
  if (limited) return limited;

  let body;
  try { body = await request.json(); } catch { return json({ error: 'bad request' }, { status: 400 }); }
  const id = Number(body && body.mediaId);
  if (!Number.isInteger(id)) return json({ error: 'bad media id' }, { status: 400 });

  const media = await env.DB.prepare("SELECT 1 FROM media WHERE id = ? AND status = 'complete'").bind(id).first();
  if (!media) return json({ error: 'post not found' }, { status: 404 });

  const collectionId = await getOrCreateFavorites(env, user);
  const exists = await env.DB.prepare('SELECT 1 FROM collection_items WHERE collection_id = ? AND media_id = ?')
    .bind(collectionId, id).first();

  if (exists) {
    await env.DB.prepare('DELETE FROM collection_items WHERE collection_id = ? AND media_id = ?').bind(collectionId, id).run();
  } else {
    await env.DB.prepare('INSERT INTO collection_items (collection_id, media_id, added_at) VALUES (?, ?, ?)')
      .bind(collectionId, id, Date.now()).run();
  }

  return json({ saved: !exists });
});
