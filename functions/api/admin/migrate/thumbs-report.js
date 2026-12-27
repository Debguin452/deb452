import { getUser, isAdmin, json } from '../../_lib/auth.js';
import { safe } from '../../_lib/safe.js';
import { THUMB_WORTH_IT_BYTES, THUMB_MAX_DIM } from '../../_lib/thumbPolicy.js';

// Reports how many *existing* posts have a stored thumbnail that today's
// upload-time policy would no longer bother generating — small/low-res
// images where the dedicated thumbnail only ever cost storage.
export const onRequestGet = safe(async ({ request, env }) => {
  const user = await getUser(request, env);
  if (!user || !isAdmin(env, user)) return json({ error: 'admin only' }, { status: 403 });

  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS c, COALESCE(SUM(LENGTH(thumb_bytes)), 0) AS bytes
       FROM media
      WHERE kind = 'image' AND thumb_bytes IS NOT NULL AND original_size <= ?
        AND (width IS NULL OR height IS NULL OR (width <= ? AND height <= ?))`
  ).bind(THUMB_WORTH_IT_BYTES, THUMB_MAX_DIM, THUMB_MAX_DIM).first();

  return json({ notWorthItCount: row.c || 0, bytesToFree: row.bytes || 0 });
});
