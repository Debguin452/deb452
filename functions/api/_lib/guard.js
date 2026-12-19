import { enforceRateLimit } from './ratelimit.js';
import { getUser, configError, json } from './auth.js';

export { json };

export async function guard({ request, env }, name, limit = 120, windowSeconds = 60) {
  const bad = configError(env, { secrets: ['SESSION_SECRET'], bindings: ['DB', 'RATE_LIMIT'] });
  if (bad) return { res: bad };
  const user = await getUser(request, env);
  if (!user) return { res: json({ error: 'Please sign in again.' }, { status: 401 }) };
  const limited = await enforceRateLimit(request, env, { name, limit, windowSeconds });
  return limited ? { res: limited } : { user };
}
