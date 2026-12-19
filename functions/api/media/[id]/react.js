import { guard, json } from '../../_lib/guard.js';

const EMOJI = ['❤️', '😂', '😮', '😢', '👍'];

export async function onRequestPost(ctx) {
  const { user, res } = await guard(ctx, 'react', 120);
  if (res) return res;
  const id = Number(ctx.params.id);
  const body = await ctx.request.json().catch(() => null);
  const emoji = body?.emoji ?? null;
  if (emoji !== null && !EMOJI.includes(emoji)) return json({ error: 'Unknown reaction.' }, { status: 400 });

  const { DB } = ctx.env;
  if (!(await DB.prepare("SELECT 1 FROM media WHERE id = ? AND status = 'complete'").bind(id).first())) {
    return json({ error: 'This post no longer exists.' }, { status: 404 });
  }
  if (emoji === null) {
    await DB.prepare('DELETE FROM reactions WHERE media_id = ? AND username = ?').bind(id, user).run();
  } else {
    await DB.prepare(
      `INSERT INTO reactions (media_id, username, emoji, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (media_id, username) DO UPDATE SET emoji = excluded.emoji`
    ).bind(id, user, emoji, Date.now()).run();
  }
  return json({ ok: true });
}
