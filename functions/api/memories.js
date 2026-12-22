import { enforceRateLimit } from './_lib/ratelimit.js';
import { getUser, json } from './_lib/auth.js';
import { safe } from './_lib/safe.js';

// "On this day" — same month+day, any earlier year. Cheap: one indexed-ish
// scan over `media`, no joins, capped to a handful of results.
export const onRequestGet = safe(async ({ request, env }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const limited = await enforceRateLimit(request, env, { name: 'memories', limit: 60, windowSeconds: 60 });
  if (limited) return limited;

  const { results } = await env.DB.prepare(
    `SELECT id, username, kind, caption, created_at,
       (SELECT t.id FROM media t WHERE t.thumbnail_of = media.id AND t.status = 'complete' LIMIT 1) AS thumb_id
     FROM media
     WHERE status = 'complete'
       AND thumbnail_of IS NULL
       AND strftime('%m-%d', created_at / 1000, 'unixepoch') = strftime('%m-%d', 'now')
       AND strftime('%Y', created_at / 1000, 'unixepoch') != strftime('%Y', 'now')
     ORDER BY created_at DESC LIMIT 24`
  ).all();

  const items = results.map((r) => ({
    id: r.id,
    user: r.username,
    kind: r.kind,
    caption: r.caption,
    createdAt: r.created_at,
    thumbId: r.thumb_id || null,
    yearsAgo: new Date().getFullYear() - new Date(r.created_at).getFullYear(),
  }));

  return json({ items });
});
