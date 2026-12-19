import { enforceRateLimit } from '../_lib/ratelimit.js';
import { json } from '../_lib/auth.js';
import { safe } from '../_lib/safe.js';

const MAX_NAME = 32;
const MAX_MESSAGE = 140;

// Public, no login — the one part of the site anyone can touch without an
// account, which is exactly why its own write limit is strict.
export const onRequestGet = safe(async ({ request, env }) => {
  const limited = await enforceRateLimit(request, env, { name: 'guestbook-read', limit: 60, windowSeconds: 60 });
  if (limited) return limited;

  const { results } = await env.DB.prepare(
    'SELECT name, message, created_at FROM guestbook ORDER BY id DESC LIMIT 20'
  ).all();
  return json({ entries: results });
});

export const onRequestPost = safe(async ({ request, env }) => {
  const limited = await enforceRateLimit(request, env, { name: 'guestbook-write', limit: 5, windowSeconds: 86400 });
  if (limited) return limited;

  const body = await request.json().catch(() => null);
  const name = typeof body?.name === 'string' ? body.name.trim().slice(0, MAX_NAME) : '';
  const message = typeof body?.message === 'string' ? body.message.trim().slice(0, MAX_MESSAGE) : '';
  if (!name || !message) return json({ error: 'name and message required' }, { status: 400 });

  const createdAt = Date.now();
  await env.DB.prepare('INSERT INTO guestbook (name, message, created_at) VALUES (?, ?, ?)')
    .bind(name, message, createdAt).run();

  return json({ name, message, createdAt });
});
