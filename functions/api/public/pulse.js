import { enforceRateLimit } from '../_lib/ratelimit.js';
import { configError, json } from '../_lib/auth.js';

// Public, no-login "pulse" readout: counts and a total-bytes figure only.
// Never touches media_chunks or any media bytes, never returns usernames or
// filenames — just how alive the wall is.
export async function onRequestGet({ request, env }) {
  const cfgErr = configError(env, { bindings: ['DB', 'RATE_LIMIT'] });
  if (cfgErr) return cfgErr;

  const limited = await enforceRateLimit(request, env, { name: 'public-pulse', limit: 30, windowSeconds: 60 });
  if (limited) return limited;

  const row = await env.DB.prepare(
    `SELECT
       (SELECT COUNT(*) FROM users) AS users,
       (SELECT COUNT(*) FROM media WHERE status = 'complete') AS media,
       (SELECT COALESCE(SUM(size), 0) FROM media WHERE status = 'complete') AS bytes,
       (SELECT COUNT(*) FROM guestbook) AS notes`
  ).first();

  return json({ users: row.users, media: row.media, bytes: row.bytes, notes: row.notes });
}
