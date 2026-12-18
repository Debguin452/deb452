import { getUser, json } from '../_lib/auth.js';

export async function onRequestGet({ request, env }) {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'not signed in' }, { status: 401 });
  return json({ user });
}
