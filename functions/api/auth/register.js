import { enforceRateLimit } from '../_lib/ratelimit.js';
import { hashPassword, createSessionCookie, json, inviteToken, safeEqual } from '../_lib/auth.js';
import { safe } from '../_lib/safe.js';

export const onRequestPost = safe(async ({ request, env }) => {
  const limited = await enforceRateLimit(request, env, { name: 'register', limit: 5, windowSeconds: 3600 });
  if (limited) return limited;

  const body = await request.json().catch(() => null);
  if (!body?.username || !body?.password || !body?.invite) {
    return json({ error: 'missing fields' }, { status: 400 });
  }
  const username = body.username.trim().toLowerCase();
  if (!/^[a-z0-9_-]{3,32}$/.test(username)) return json({ error: 'invalid username' }, { status: 400 });
  if (body.password.length < 8) return json({ error: 'password too short' }, { status: 400 });
  // The field is still called "invite code" in the UI, but what's actually
  // compared here is the long derived token from auth.js's inviteToken —
  // the literal INVITE_CODE value is never sent over the wire by a client
  // that got the code via the invite link (see invite-link.js). Constant-
  // time compare, since this is now a real credential check.
  if (!env.INVITE_CODE || !safeEqual(String(body.invite || ''), await inviteToken(env))) {
    return json({ error: 'bad invite code' }, { status: 403 });
  }

  const existing = await env.DB.prepare('SELECT 1 FROM users WHERE username = ?').bind(username).first();
  if (existing) return json({ error: 'username taken' }, { status: 409 });

  const { hash, salt, iterations } = await hashPassword(body.password);
  await env.DB.prepare('INSERT INTO users (username, password_hash, password_salt, password_iters, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(username, hash, salt, iterations, Date.now())
    .run();

  const cookie = await createSessionCookie(env, username);
  return json({ user: username }, { headers: { 'set-cookie': cookie } });
});
