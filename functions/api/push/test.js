import { enforceRateLimit } from '../_lib/ratelimit.js';
import { getUser, json } from '../_lib/auth.js';
import { safe } from '../_lib/safe.js';
import { notifyUsers } from '../_lib/push.js';

export const onRequestPost = safe(async ({ request, env }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });
  const limited = await enforceRateLimit(request, env, { name: 'push-test', limit: 6, windowSeconds: 600 });
  if (limited) return limited;
  const result = await notifyUsers(env, [user], {
    title: 'OurPhoto notifications are on',
    body: 'You will hear about new posts, loves and comments here.',
    tag: 'test',
    url: '/',
    type: 'test',
  }, { topic: 'test', ttl: 300 });
  return json(result);
});
