import { enforceRateLimit } from '../_lib/ratelimit.js';
import { verifyPassword, createSessionCookie, configError, json } from '../_lib/auth.js';

export async function onRequestPost({ request, env }) {
  const cfgErr = configError(env, { secrets: ['SESSION_SECRET'], bindings: ['DB', 'RATE_LIMIT'] });
  if (cfgErr) return cfgErr;

  // Tight limit: this is the brute-force-sensitive endpoint.
  const limited = await enforceRateLimit(request, env, { name: 'login', limit: 8, windowSeconds: 300 });
  if (limited) return limited;

  const body = await request.json().catch(() => null);
  if (!body?.username || !body?.password) return json({ error: 'missing fields' }, { status: 400 });
  const username = body.username.trim().toLowerCase();

  const row = await env.DB.prepare('SELECT password_hash, password_salt, password_iters FROM users WHERE username = ?')
    .bind(username)
    .first();
  if (!row) return json({ error: 'invalid credentials' }, { status: 401 });

  const ok = await verifyPassword(body.password, row.password_hash, row.password_salt, row.password_iters);
  if (!ok) return json({ error: 'invalid credentials' }, { status: 401 });

  const cookie = await createSessionCookie(env, username);
  return json({ user: username }, { headers: { 'set-cookie': cookie } });
}
