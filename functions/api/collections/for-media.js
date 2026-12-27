import { getUser, json } from '../_lib/auth.js';
import { safe } from '../_lib/safe.js';
import { getOrCreateFavorites } from '../_lib/collections.js';

// Powers the "save to…" picker: which of the signed-in user's own
// collections already hold this post, so checkboxes can start pre-checked.
export const onRequestGet = safe(async ({ request, env }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const mediaId = Number(new URL(request.url).searchParams.get('mediaId'));
  if (!Number.isInteger(mediaId)) return json({ error: 'bad media id' }, { status: 400 });

  // Favorites is pinned/always shown (same as the main collections list), so
  // the picker can offer it even before the user has ever saved anything.
  await getOrCreateFavorites(env, user);

  const { results } = await env.DB.prepare(
    `SELECT c.id, c.name, c.is_favorites,
            EXISTS(SELECT 1 FROM collection_items ci WHERE ci.collection_id = c.id AND ci.media_id = ?) AS has_item
     FROM collections c WHERE c.username = ?
     ORDER BY c.is_favorites DESC, c.created_at ASC`
  ).bind(mediaId, user).all();

  return json({
    collections: results.map((r) => ({ id: r.id, name: r.name, isFavorites: !!r.is_favorites, hasItem: !!r.has_item })),
  });
});
