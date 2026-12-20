import { enforceRateLimit } from '../../../_lib/ratelimit.js';
import { getUser, json } from '../../../_lib/auth.js';
import { safe } from '../../../_lib/safe.js';

export const onRequestDelete = safe(async ({ request, env, params }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const limited = await enforceRateLimit(request, env, { name: 'comment-delete', limit: 120, windowSeconds: 3600 });
  if (limited) return limited;

  const mediaId = Number(params.id);
  const commentId = Number(params.commentId);
  if (!Number.isInteger(mediaId) || !Number.isInteger(commentId)) {
    return json({ error: 'bad id' }, { status: 400 });
  }

  const comment = await env.DB.prepare(
    'SELECT username FROM comments WHERE id = ? AND media_id = ?'
  ).bind(commentId, mediaId).first();
  if (!comment) return json({ error: 'comment not found' }, { status: 404 });
  if (comment.username !== user) return json({ error: 'not your comment' }, { status: 403 });

  await env.DB.prepare('DELETE FROM comments WHERE id = ?').bind(commentId).run();

  return json({ deleted: commentId });
});
