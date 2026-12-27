// Shared helpers for the collections/favorites feature. A "favorites" list
// is just a collection with is_favorites = 1 — same tables, same item
// paging, same add/remove code as any named collection — so there's only
// one storage shape to keep consistent.

export async function getOrCreateFavorites(env, username) {
  const existing = await env.DB.prepare('SELECT id FROM collections WHERE username = ? AND is_favorites = 1')
    .bind(username).first();
  if (existing) return existing.id;
  const { meta } = await env.DB.prepare(
    'INSERT INTO collections (username, name, is_favorites, created_at) VALUES (?, ?, 1, ?)'
  ).bind(username, 'Favorites', Date.now()).run();
  return meta.last_row_id;
}

export async function loadFavoriteIds(env, username, ids) {
  if (!ids.length) return new Set();
  const placeholders = ids.map(() => '?').join(',');
  const { results } = await env.DB.prepare(
    `SELECT ci.media_id AS id FROM collection_items ci
     JOIN collections c ON c.id = ci.collection_id
     WHERE c.username = ? AND c.is_favorites = 1 AND ci.media_id IN (${placeholders})`
  ).bind(username, ...ids).all();
  return new Set(results.map((r) => r.id));
}

export function toCollectionSummary(row) {
  return {
    id: row.id,
    name: row.name,
    isFavorites: !!row.is_favorites,
    itemCount: row.item_count || 0,
    createdAt: row.created_at,
  };
}
