import { guard, json } from '../../_lib/guard.js';

export async function onRequestGet(ctx) {
  const { res } = await guard(ctx, 'comments-read', 120);
  if (res) return res;
  const { results } = await ctx.env.DB.prepare(
    'SELECT id, username, body, created_at FROM comments WHERE media_id = ? ORDER BY id LIMIT 200'
  ).bind(Number(ctx.params.id)).all();
  return json({ items: results.map((r) => ({ id: r.id, user: r.username, body: r.body, createdAt: r.created_at })) });
}

export async function onRequestPost(ctx) {
  const { user, res } = await guard(ctx, 'comments-write', 30);
  if (res) return res;
  const id = Number(ctx.params.id);
  const body = ((await ctx.request.json().catch(() => null))?.body || '').trim().slice(0, 500);
  if (!body) return json({ error: 'Write something first.' }, { status: 400 });
  const post = await ctx.env.DB.prepare("SELECT username FROM media WHERE id = ? AND status = 'complete'").bind(id).first();
  if (!post) return json({ error: 'This post no longer exists.' }, { status: 404 });
  const createdAt = Date.now();
  const r = await ctx.env.DB.prepare('INSERT INTO comments (media_id, username, body, created_at) VALUES (?, ?, ?, ?)')
    .bind(id, user, body, createdAt).run();
  if (ctx.env.NTFY_TOPIC && post.username !== user) {
    ctx.waitUntil(fetch(`https://ntfy.sh/${ctx.env.NTFY_TOPIC}`, { method: 'POST', body: `${user} commented on ${post.username}'s post`, headers: { Title: 'deb452', Tags: 'speech_balloon' } }).catch(() => {}));
  }
  return json({ id: r.meta.last_row_id, user, body, createdAt });
}

export async function onRequestDelete(ctx) {
  const { user, res } = await guard(ctx, 'comments-delete', 60);
  if (res) return res;
  const cid = Number(new URL(ctx.request.url).searchParams.get('comment'));
  const row = await ctx.env.DB.prepare(
    `SELECT c.username, m.username AS owner FROM comments c JOIN media m ON m.id = c.media_id
     WHERE c.id = ? AND c.media_id = ?`
  ).bind(cid, Number(ctx.params.id)).first();
  if (!row) return json({ ok: true });
  if (row.username !== user && row.owner !== user) return json({ error: 'You can only delete your own comments.' }, { status: 403 });
  await ctx.env.DB.prepare('DELETE FROM comments WHERE id = ?').bind(cid).run();
  return json({ ok: true });
}
