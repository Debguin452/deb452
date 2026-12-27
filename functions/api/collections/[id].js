import { getUser, json } from '../_lib/auth.js';
import { safe } from '../_lib/safe.js';
import { loadEngagementStats, toFeedItem } from '../photos.js';

const PAGE_SIZE = 24;

async function loadOwned(env, user, id) {
  return env.DB.prepare('SELECT * FROM collections WHERE id = ? AND username = ?').bind(id, user).first();
}

export const onRequestGet = safe(async ({ request, env, params }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const id = Number(params.id);
  if (!Number.isInteger(id)) return json({ error: 'bad id' }, { status: 400 });

  const collection = await loadOwned(env, user, id);
  if (!collection) return json({ error: 'collection not found' }, { status: 404 });

  const url = new URL(request.url);
  const cursor = Number(url.searchParams.get('cursor') || 0) || null;
  const clauses = ['ci.collection_id = ?'];
  const args = [id];
  if (cursor) { clauses.push('m.id < ?'); args.push(cursor); }

  const { results } = await env.DB.prepare(
    `SELECT m.id, m.username, m.kind, m.caption, m.created_at, m.width, m.height, m.original_size, m.true_original_size
     FROM collection_items ci JOIN media m ON m.id = ci.media_id
     WHERE ${clauses.join(' AND ')} AND m.status = 'complete'
     ORDER BY m.id DESC LIMIT ?`
  ).bind(...args, PAGE_SIZE).all();

  let items = [];
  if (results.length) {
    const stats = await loadEngagementStats(env, user, results.map((r) => r.id));
    items = results.map((r) => toFeedItem(r, stats));
  }
  const nextCursor = items.length === PAGE_SIZE ? String(items[items.length - 1].id) : null;

  return json({
    collection: { id: collection.id, name: collection.name, isFavorites: !!collection.is_favorites },
    items,
    nextCursor,
  });
});

export const onRequestDelete = safe(async ({ request, env, params }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const id = Number(params.id);
  if (!Number.isInteger(id)) return json({ error: 'bad id' }, { status: 400 });

  const collection = await loadOwned(env, user, id);
  if (!collection) return json({ error: 'collection not found' }, { status: 404 });
  if (collection.is_favorites) return json({ error: "can't delete Favorites" }, { status: 400 });

  await env.DB.batch([
    env.DB.prepare('DELETE FROM collection_items WHERE collection_id = ?').bind(id),
    env.DB.prepare('DELETE FROM collections WHERE id = ?').bind(id),
  ]);

  return json({ ok: true });
});
