import { guard, json } from './_lib/guard.js';

export async function onRequestGet(ctx) {
  const { res } = await guard(ctx, 'friends', 60);
  if (res) return res;
  const { results } = await ctx.env.DB.prepare(
    `SELECT u.username, u.created_at,
       (SELECT COUNT(*) FROM media m WHERE m.username = u.username AND m.status = 'complete') AS posts
     FROM users u ORDER BY u.created_at`
  ).all();
  return json({ items: results.map((r) => ({ name: r.username, joinedAt: r.created_at, posts: r.posts })) });
}
