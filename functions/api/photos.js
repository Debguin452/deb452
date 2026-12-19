import { guard, json } from './_lib/guard.js';

const PAGE = 24;

export async function onRequestGet(ctx) {
  const { user, res } = await guard(ctx, 'photos', 120);
  if (res) return res;

  const q = new URL(ctx.request.url).searchParams;
  const cursor = Number(q.get('cursor')) || null;
  const by = q.get('user');
  const where = ["m.status = 'complete'"];
  const args = [user];
  if (cursor) { where.push('m.id < ?'); args.push(cursor); }
  if (by) { where.push('m.username = ?'); args.push(by); }

  const { results } = await ctx.env.DB.prepare(
    `SELECT m.id, m.username, m.kind, m.caption, m.created_at,
       (SELECT COUNT(*) FROM comments c WHERE c.media_id = m.id) AS comments,
       (SELECT emoji FROM reactions r WHERE r.media_id = m.id AND r.username = ?) AS mine
     FROM media m WHERE ${where.join(' AND ')} ORDER BY m.id DESC LIMIT ${PAGE}`
  ).bind(...args).all();

  const counts = {};
  if (results.length) {
    const ids = results.map((r) => r.id);
    const rc = await ctx.env.DB.prepare(
      `SELECT media_id, emoji, COUNT(*) AS n FROM reactions
       WHERE media_id IN (${ids.map(() => '?').join()}) GROUP BY media_id, emoji`
    ).bind(...ids).all();
    for (const r of rc.results) (counts[r.media_id] ??= {})[r.emoji] = r.n;
  }

  const items = results.map((r) => ({
    id: r.id, user: r.username, kind: r.kind, caption: r.caption || '', createdAt: r.created_at,
    comments: r.comments, mine: r.mine, reactions: counts[r.id] || {},
  }));
  return json({ items, nextCursor: items.length === PAGE ? items[items.length - 1].id : null });
}
