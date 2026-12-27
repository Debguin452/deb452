import { getUser, isAdmin, json } from '../../_lib/auth.js';
import { safe } from '../../_lib/safe.js';
import { THUMB_WORTH_IT_BYTES, THUMB_MAX_DIM } from '../../_lib/thumbPolicy.js';

const WHERE = `kind = 'image' AND thumb_bytes IS NOT NULL AND original_size <= ?
  AND (width IS NULL OR height IS NULL OR (width <= ? AND height <= ?))`;

// Clears thumb_bytes/thumb_mime on images that no longer meet the "worth
// it" bar. Only images — videos always keep their poster thumbnail,
// matching upload-time policy.
export const onRequestPost = safe(async ({ request, env }) => {
  const user = await getUser(request, env);
  if (!user || !isAdmin(env, user)) return json({ error: 'admin only' }, { status: 403 });

  const before = await env.DB.prepare(
    `SELECT COUNT(*) AS c, COALESCE(SUM(LENGTH(thumb_bytes)), 0) AS bytes FROM media WHERE ${WHERE}`
  ).bind(THUMB_WORTH_IT_BYTES, THUMB_MAX_DIM, THUMB_MAX_DIM).first();

  await env.DB.prepare(
    `UPDATE media SET thumb_bytes = NULL, thumb_mime = NULL WHERE ${WHERE}`
  ).bind(THUMB_WORTH_IT_BYTES, THUMB_MAX_DIM, THUMB_MAX_DIM).run();

  return json({ cleared: before.c || 0, bytesFreed: before.bytes || 0 });
});
