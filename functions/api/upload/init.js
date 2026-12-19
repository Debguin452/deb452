import { enforceRateLimit } from '../_lib/ratelimit.js';
import { getUser, configError, json } from '../_lib/auth.js';

export async function onRequestPost({ request, env }) {
  const cfgErr = configError(env, { secrets: ['SESSION_SECRET'], bindings: ['DB', 'RATE_LIMIT'] });
  if (cfgErr) return cfgErr;

  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const limited = await enforceRateLimit(request, env, { name: 'upload-init', limit: 30, windowSeconds: 3600 });
  if (limited) return limited;

  const body = await request.json().catch(() => null);
  const kind = body?.kind === 'video' ? 'video' : body?.kind === 'image' ? 'image' : null;
  const mime = typeof body?.mime === 'string' && body.mime ? body.mime.slice(0, 100) : null;
  if (!kind || !mime) return json({ error: 'missing kind or mime' }, { status: 400 });

  // Sweep this user's own stale pending uploads (a closed tab mid-upload, a
  // failed verification that somehow didn't clean up) before starting a new
  // one, so half-finished rows don't quietly pile up against the quota.
  const staleCutoff = Date.now() - 3600_000;
  const stale = await env.DB.prepare(
    "SELECT id FROM media WHERE username = ? AND status = 'pending' AND created_at < ?"
  ).bind(user, staleCutoff).all();
  for (const row of stale.results) {
    await env.DB.prepare('DELETE FROM media_chunks WHERE media_id = ?').bind(row.id).run();
    await env.DB.prepare('DELETE FROM media WHERE id = ?').bind(row.id).run();
  }

  const result = await env.DB.prepare(
    "INSERT INTO media (username, kind, mime, status, created_at) VALUES (?, ?, ?, 'pending', ?)"
  ).bind(user, kind, mime, Date.now()).run();

  return json({ mediaId: result.meta.last_row_id });
}
