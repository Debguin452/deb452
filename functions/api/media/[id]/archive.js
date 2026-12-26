import { enforceRateLimit } from '../../_lib/ratelimit.js';
import { getUser, json } from '../../_lib/auth.js';
import { safe } from '../../_lib/safe.js';

// Archiving only ever flips media.archived_at — media bytes, comments and
// album memberships are never touched, so restoring is always exact.
export const onRequestPatch = safe(async ({ request, env, params }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const limited = await enforceRateLimit(request, env, { name: 'archive-write', limit: 120, windowSeconds: 3600 });
  if (limited) return limited;

  const id = Number(params.id);
  if (!Number.isInteger(id)) return json({ error: 'bad id' }, { status: 400 });

  const body = await request.json().catch(() => null);
  const archived = body?.archived !== false; // default true: PATCH with no body archives

  const media = await env.DB.prepare('SELECT username FROM media WHERE id = ?').bind(id).first();
  if (!media) return json({ error: 'post not found' }, { status: 404 });
  if (media.username !== user) return json({ error: 'not your post' }, { status: 403 });

  const archivedAt = archived ? Date.now() : null;
  await env.DB.prepare('UPDATE media SET archived_at = ? WHERE id = ?').bind(archivedAt, id).run();
  return json({ id, archived, archivedAt });
});
