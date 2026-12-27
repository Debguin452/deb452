import { enforceRateLimit } from '../_lib/ratelimit.js';
import { getUser, json } from '../_lib/auth.js';
import { safe } from '../_lib/safe.js';
import { getOrCreateFavorites, toCollectionSummary } from '../_lib/collections.js';

const NAME_MAX = 60;

export const onRequestGet = safe(async ({ request, env }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  // Make sure Favorites always shows up, even for a user who hasn't saved
  // anything yet — it's listed like any other collection, just pinned first.
  await getOrCreateFavorites(env, user);

  const { results } = await env.DB.prepare(
    `SELECT c.id, c.name, c.is_favorites, c.created_at, COUNT(ci.media_id) AS item_count
     FROM collections c
     LEFT JOIN collection_items ci ON ci.collection_id = c.id
     WHERE c.username = ?
     GROUP BY c.id
     ORDER BY c.is_favorites DESC, c.created_at ASC`
  ).bind(user).all();

  return json({ collections: results.map(toCollectionSummary) });
});

export const onRequestPost = safe(async ({ request, env }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const limited = await enforceRateLimit(request, env, { name: 'collections-create', limit: 60, windowSeconds: 3600 });
  if (limited) return limited;

  let body;
  try { body = await request.json(); } catch { return json({ error: 'bad request' }, { status: 400 }); }
  const name = String(body && body.name || '').trim();
  if (!name || name.length > NAME_MAX) return json({ error: 'name must be 1-60 characters' }, { status: 400 });
  if (name.toLowerCase() === 'favorites') return json({ error: 'that name is reserved' }, { status: 400 });

  try {
    const { meta } = await env.DB.prepare(
      'INSERT INTO collections (username, name, is_favorites, created_at) VALUES (?, ?, 0, ?)'
    ).bind(user, name, Date.now()).run();
    return json({ collection: { id: meta.last_row_id, name, isFavorites: false, itemCount: 0 } }, { status: 201 });
  } catch (err) {
    if (String(err && err.message).includes('UNIQUE')) return json({ error: 'you already have a collection with that name' }, { status: 409 });
    throw err;
  }
});
