import { enforceRateLimit } from '../../_lib/ratelimit.js';
import { getUser, isAdmin, json } from '../../_lib/auth.js';
import { safe } from '../../_lib/safe.js';

const BATCH_SIZE = 10;

// One batch of images that still need migrating — storage owners only
// (storage_media_id IS NULL): a dedup reference has no bytes of its own
// and is upgraded automatically the moment its root is migrated. Calling
// this repeatedly, migrating each batch, and calling it again is exactly
// how the migration resumes after an interruption of any kind.
export const onRequestGet = safe(async ({ request, env }) => {
  const user = await getUser(request, env);
  if (!user || !isAdmin(env, user)) return json({ error: 'admin only' }, { status: 403 });

  const limited = await enforceRateLimit(request, env, { name: 'admin-migrate-pending', limit: 120, windowSeconds: 60 });
  if (limited) return limited;

  const { results } = await env.DB.prepare(
    `SELECT id, username, mime, original_size, true_original_size FROM media
     WHERE kind = 'image' AND status = 'complete' AND mime != 'image/webp' AND storage_media_id IS NULL
     ORDER BY id LIMIT ?`
  ).bind(BATCH_SIZE).all();

  return json({ items: results, done: results.length === 0 });
});
