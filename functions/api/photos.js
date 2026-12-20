import { enforceRateLimit } from './_lib/ratelimit.js';
import { getUser, json } from './_lib/auth.js';
import { safe } from './_lib/safe.js';

const PAGE_SIZE = 12; // smaller pages — this is a feed, not a grid, now

export const onRequestGet = safe(async ({ request, env }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const limited = await enforceRateLimit(request, env, { name: 'photos', limit: 120, windowSeconds: 60 });
  if (limited) return limited;

  const url = new URL(request.url);
  const cursor = url.searchParams.get('cursor');
  const filterUser = url.searchParams.get('user');
  const filterMonth = url.searchParams.get('month'); // "YYYY-MM"

  const clauses = ["status = 'complete'"];
  const args = [];
  if (filterUser) { clauses.push('username = ?'); args.push(filterUser); }
  if (filterMonth && /^\d{4}-\d{2}$/.test(filterMonth)) {
    clauses.push("strftime('%Y-%m', created_at / 1000, 'unixepoch') = ?");
    args.push(filterMonth);
  }
  if (cursor) { clauses.push('id < ?'); args.push(Number(cursor)); }

  const sql = `SELECT id, username, kind, caption, created_at FROM media WHERE ${clauses.join(' AND ')} ORDER BY id DESC LIMIT ?`;
  const { results } = await env.DB.prepare(sql).bind(...args, PAGE_SIZE).all();
  if (!results.length) return json({ items: [], nextCursor: null });

  const ids = results.map((r) => r.id);
  const placeholders = ids.map(() => '?').join(',');

  const [{ results: loveRows }, { results: myLoveRows }, { results: commentCountRows }] = await Promise.all([
    env.DB.prepare(`SELECT media_id, COUNT(*) AS c FROM reactions WHERE media_id IN (${placeholders}) GROUP BY media_id`).bind(...ids).all(),
    env.DB.prepare(`SELECT media_id FROM reactions WHERE username = ? AND media_id IN (${placeholders})`).bind(user, ...ids).all(),
    env.DB.prepare(`SELECT media_id, COUNT(*) AS c FROM comments WHERE media_id IN (${placeholders}) GROUP BY media_id`).bind(...ids).all(),
  ]);

  const loveCount = Object.fromEntries(loveRows.map((r) => [r.media_id, r.c]));
  const myLove = new Set(myLoveRows.map((r) => r.media_id));
  const commentCount = Object.fromEntries(commentCountRows.map((r) => [r.media_id, r.c]));

  const items = results.map((r) => ({
    id: r.id,
    user: r.username,
    kind: r.kind,
    caption: r.caption,
    createdAt: r.created_at,
    loveCount: loveCount[r.id] || 0,
    loved: myLove.has(r.id),
    commentCount: commentCount[r.id] || 0,
  }));

  const nextCursor = items.length === PAGE_SIZE ? items[items.length - 1].id : null;
  return json({ items, nextCursor });
});
