import { enforceRateLimit } from './_lib/ratelimit.js';
import { getUser, json } from './_lib/auth.js';
import { safe } from './_lib/safe.js';
import { canonicalOrigin } from './_lib/origin.js';

// One shared link for the whole wall — not a unique code per friend, no new
// table, nothing to expire or track. It just carries the same INVITE_CODE
// your registration form already asks for, as a URL query param, so whoever
// you send it to gets it pre-filled instead of having to be told the code
// out of band. Any signed-in friend can fetch this and pass the link along.
export const onRequestGet = safe(async ({ request, env }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const limited = await enforceRateLimit(request, env, { name: 'invite-link', limit: 30, windowSeconds: 3600 });
  if (limited) return limited;

  if (!env.INVITE_CODE) {
    return json({ error: 'INVITE_CODE is not set for this environment — add it under Settings → Environment variables.' }, { status: 500 });
  }

  const link = `${canonicalOrigin(request)}/?invite=${encodeURIComponent(env.INVITE_CODE)}`;
  return json({ link });
});
