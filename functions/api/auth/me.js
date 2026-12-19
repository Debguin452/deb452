import { getUser, configError, json } from '../_lib/auth.js';

export async function onRequestGet({ request, env }) {
  const cfgErr = configError(env, { secrets: ['SESSION_SECRET'] });
  if (cfgErr) return cfgErr;

  const user = await getUser(request, env);
  if (!user) return json({ error: 'not signed in' }, { status: 401 });
  return json({ user });
}
