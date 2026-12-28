import { enforceRateLimit } from '../_lib/ratelimit.js';
import { getUser, createSessionCookie, json } from '../_lib/auth.js';
import { safe } from '../_lib/safe.js';

// Optional legacy tables that predate the current schema-healing setup
// (not every deployment has them) — only touched if they actually exist,
// each with the column(s) that store a username.
const OPTIONAL_USERNAME_TABLES = [
  ['invites', ['created_by', 'used_by']],
  ['push_subscriptions', ['username']],
];

export const onRequestPatch = safe(async ({ request, env }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const limited = await enforceRateLimit(request, env, { name: 'username-change', limit: 5, windowSeconds: 86400 });
  if (limited) return limited;

  const body = await request.json().catch(() => null);
  const next = typeof body?.username === 'string' ? body.username.trim().toLowerCase() : '';
  if (!/^[a-z0-9_-]{3,32}$/.test(next)) {
    return json({ error: 'usernames are 3\u201332 characters: letters, numbers, _ or -' }, { status: 400 });
  }
  if (next === user) return json({ error: 'that\u2019s already your username' }, { status: 400 });

  const existing = await env.DB.prepare('SELECT 1 FROM users WHERE username = ?').bind(next).first();
  if (existing) return json({ error: 'that username is taken' }, { status: 409 });

  // The username is the primary key, and every other table just stores the
  // same TEXT value (D1 doesn't enforce the REFERENCES constraints) — so a
  // rename means walking every one of them, in a single batch so it's all
  // applied or none of it is.
  const ops = [
    env.DB.prepare('UPDATE media SET username = ? WHERE username = ?').bind(next, user),
    env.DB.prepare('UPDATE reactions SET username = ? WHERE username = ?').bind(next, user),
    env.DB.prepare('UPDATE comments SET username = ? WHERE username = ?').bind(next, user),
    env.DB.prepare('UPDATE albums SET username = ? WHERE username = ?').bind(next, user),
    env.DB.prepare('UPDATE collections SET username = ? WHERE username = ?').bind(next, user),
  ];

  for (const [table, cols] of OPTIONAL_USERNAME_TABLES) {
    const exists = await env.DB.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").bind(table).first();
    if (!exists) continue;
    for (const col of cols) {
      ops.push(env.DB.prepare(`UPDATE ${table} SET ${col} = ? WHERE ${col} = ?`).bind(next, user));
    }
  }

  // The row the username's own primary key lives on moves last.
  ops.push(env.DB.prepare('UPDATE users SET username = ? WHERE username = ?').bind(next, user));

  await env.DB.batch(ops);

  // The old session cookie is signed for the old username — without a
  // fresh one, the very next request would look up a username that no
  // longer has a row and get signed out.
  const cookie = await createSessionCookie(env, next);
  return json({ user: next }, { headers: { 'set-cookie': cookie } });
});
