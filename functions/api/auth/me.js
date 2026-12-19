import { getUser, json } from '../_lib/auth.js';
import { safe } from '../_lib/safe.js';

export const onRequestGet = safe(async ({ request, env }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'not signed in' }, { status: 401 });
  return json({ user });
});
