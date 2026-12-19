import { enforceRateLimit } from '../_lib/ratelimit.js';
import { INVITE_TTL_MS } from '../_lib/invite.js';
import { hashPassword, createSessionCookie, configError, json } from '../_lib/auth.js';

async function handle({ request, env, waitUntil }) {
  const cfgErr = configError(env, { secrets: ['SESSION_SECRET'], bindings: ['DB', 'RATE_LIMIT'] });
  if (cfgErr) return cfgErr;

  const limited = await enforceRateLimit(request, env, { name: 'register', limit: 5, windowSeconds: 3600 });
  if (limited) return limited;

  const body = await request.json().catch(() => null);
  if (!body?.username || !body?.password || !body?.invite) {
    return json({ error: 'missing fields' }, { status: 400 });
  }
  const username = body.username.trim().toLowerCase();
  if (!/^[a-z0-9_-]{3,32}$/.test(username)) {
    return json({ error: 'invalid username' }, { status: 400 });
  }
  if (body.password.length < 8) {
    return json({ error: 'password too short' }, { status: 400 });
  }

  const existing = await env.DB.prepare('SELECT 1 FROM users WHERE username = ?').bind(username).first();
  if (existing) return json({ error: 'username taken' }, { status: 409 });

  // Two ways in: the standing "master" INVITE_CODE secret (set once, shared
  // with whoever you want to invite yourself), or a one-time link a friend
  // already on the wall generated for someone specific — see
  // functions/api/invites.js. Either keeps this closed to people who were
  // actually invited, rather than an open signup form.
  const invite = body.invite.trim();
  const isMasterCode = !!env.INVITE_CODE && invite === env.INVITE_CODE;

  if (!isMasterCode) {
    const row = await env.DB.prepare('SELECT created_at, used_by FROM invites WHERE code = ?').bind(invite).first();
    if (!row) return json({ error: 'This invite code is not valid. Check it or ask your friend for a new link.' }, { status: 403 });
    if (row.used_by) return json({ error: 'This invite link was already used. Ask your friend for a new one.' }, { status: 403 });
    if (Date.now() > row.created_at + INVITE_TTL_MS) return json({ error: 'This invite link has expired. Ask your friend for a new one.' }, { status: 403 });
  }

  const { hash, salt } = await hashPassword(body.password);
  await env.DB.prepare('INSERT INTO users (username, password_hash, password_salt, created_at) VALUES (?, ?, ?, ?)')
    .bind(username, hash, salt, Date.now())
    .run();

  if (!isMasterCode) {
    await env.DB.prepare('UPDATE invites SET used_by = ?, used_at = ? WHERE code = ?')
      .bind(username, Date.now(), invite)
      .run();
  }

  if (env.NTFY_TOPIC) {
    waitUntil(fetch(`https://ntfy.sh/${env.NTFY_TOPIC}`, { method: 'POST', body: `${username} joined the wall`, headers: { Title: 'deb452', Tags: 'tada' } }).catch(() => {}));
  }

  const cookie = await createSessionCookie(env, username);
  return json({ user: username }, { headers: { 'set-cookie': cookie } });
}

export async function onRequestPost(ctx) {
  try {
    return await handle({ request: ctx.request, env: ctx.env, waitUntil: (p) => ctx.waitUntil(p) });
  } catch (e) {
    console.error('register failed:', e);
    return json({ error: `Could not create the account: ${e?.message || e}` }, { status: 500 });
  }
}
