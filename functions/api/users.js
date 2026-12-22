import { enforceRateLimit } from './_lib/ratelimit.js';
import { getUser, json } from './_lib/auth.js';
import { safe } from './_lib/safe.js';

// There's no separate friend graph in this app — everyone with an account
// shares the one invite-gated circle, so "friends" is just every registered
// user. Ordered by most recently active first (last post, falling back to
// account creation) so people who are actually posting surface at the top.
export const onRequestGet = safe(async ({ request, env }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const limited = await enforceRateLimit(request, env, { name: 'users', limit: 60, windowSeconds: 60 });
  if (limited) return limited;

  const { results } = await env.DB.prepare(`
    SELECT u.username,
           u.created_at,
           COUNT(m.id) AS post_count,
           MAX(m.created_at) AS last_post_at
    FROM users u
    LEFT JOIN media m ON m.username = u.username AND m.status = 'complete' AND m.thumbnail_of IS NULL
    GROUP BY u.username
    ORDER BY COALESCE(MAX(m.created_at), u.created_at) DESC
  `).all();

  return json({
    users: results.map((r) => ({
      user: r.username,
      postCount: r.post_count,
      isMe: r.username === user,
    })),
  });
});
