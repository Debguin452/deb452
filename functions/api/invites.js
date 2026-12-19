import { enforceRateLimit } from './_lib/ratelimit.js';
import { INVITE_TTL_MS } from './_lib/invite.js';
import { getUser, configError, json } from './_lib/auth.js';

function randomCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(9));
  return [...bytes].map((b) => b.toString(36).padStart(2, '0')).join('').slice(0, 14);
}

// Lists the invite links THIS user has created, and whether each has been used.
export async function onRequestGet({ request, env }) {
  const cfgErr = configError(env, { secrets: ['SESSION_SECRET'], bindings: ['DB'] });
  if (cfgErr) return cfgErr;

  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const { results } = await env.DB.prepare(
    'SELECT code, created_at, used_by, used_at FROM invites WHERE created_by = ? ORDER BY created_at DESC LIMIT 30'
  ).bind(user).all();

  return json({
    items: results.map((r) => ({ code: r.code, createdAt: r.created_at, usedBy: r.used_by, usedAt: r.used_at, expiresAt: r.created_at + INVITE_TTL_MS })),
  });
}

// Creates a new single-use invite code, attributed to the signed-in user.
export async function onRequestPost({ request, env }) {
  const cfgErr = configError(env, { secrets: ['SESSION_SECRET'], bindings: ['DB', 'RATE_LIMIT'] });
  if (cfgErr) return cfgErr;

  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  // Friend-to-friend invites, not a public signup form — keep this tight so
  // the wall stays a small circle instead of growing by accident.
  const limited = await enforceRateLimit(request, env, { name: 'invite-create', limit: 10, windowSeconds: 86400 });
  if (limited) return limited;

  let code = null;
  for (let attempt = 0; attempt < 5 && !code; attempt++) {
    const candidate = randomCode();
    const existing = await env.DB.prepare('SELECT 1 FROM invites WHERE code = ?').bind(candidate).first();
    if (!existing) code = candidate;
  }
  if (!code) return json({ error: 'could not generate a unique code — try again' }, { status: 500 });

  await env.DB.prepare('INSERT INTO invites (code, created_by, created_at) VALUES (?, ?, ?)')
    .bind(code, user, Date.now())
    .run();

  return json({ code, createdAt: Date.now(), expiresAt: Date.now() + INVITE_TTL_MS });
}
