import { enforceRateLimit } from '../_lib/ratelimit.js';
import { json } from '../_lib/auth.js';
import { safe } from '../_lib/safe.js';

// No login required. Counts only — never exposes any media, usernames, or
// captions, so it's safe to show on the public landing screen.
export const onRequestGet = safe(async ({ request, env }) => {
  const limited = await enforceRateLimit(request, env, { name: 'public-stats', limit: 120, windowSeconds: 60 });
  if (limited) return limited;

  // thumbnail_of IS NULL — a thumbnail is a real media row (same table,
  // same storage) but isn't a "memory" in its own right, so it shouldn't
  // inflate this count or be mistaken for the latest post.
  const [{ memories }, { friends }, latest] = await Promise.all([
    env.DB.prepare("SELECT COUNT(*) AS memories FROM media WHERE status = 'complete' AND thumbnail_of IS NULL").first(),
    env.DB.prepare('SELECT COUNT(*) AS friends FROM users').first(),
    env.DB.prepare("SELECT created_at FROM media WHERE status = 'complete' AND thumbnail_of IS NULL ORDER BY id DESC LIMIT 1").first(),
  ]);

  return json({ memories, friends, latestAt: latest?.created_at || null });
});
