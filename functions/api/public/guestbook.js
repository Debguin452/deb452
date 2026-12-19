import { enforceRateLimit } from '../_lib/ratelimit.js';
import { configError, json } from '../_lib/auth.js';

const PAGE_SIZE = 20;
const MAX_NAME = 32;
const MAX_MESSAGE = 240;

// Public, no-login guestbook — reading is generously limited, posting is not:
// this is the one write endpoint open to anyone, so it gets its own small,
// strict budget, entirely separate from the authenticated-area limits.
export async function onRequestGet({ request, env }) {
  const cfgErr = configError(env, { bindings: ['DB', 'RATE_LIMIT'] });
  if (cfgErr) return cfgErr;

  const limited = await enforceRateLimit(request, env, { name: 'public-guestbook-read', limit: 60, windowSeconds: 60 });
  if (limited) return limited;

  const cursor = new URL(request.url).searchParams.get('cursor');
  const query = cursor
    ? env.DB.prepare('SELECT id, name, message, created_at FROM guestbook WHERE id < ? ORDER BY id DESC LIMIT ?').bind(Number(cursor), PAGE_SIZE)
    : env.DB.prepare('SELECT id, name, message, created_at FROM guestbook ORDER BY id DESC LIMIT ?').bind(PAGE_SIZE);

  const { results } = await query.all();
  const items = results.map((r) => ({ id: r.id, name: r.name, message: r.message, createdAt: r.created_at }));
  const nextCursor = items.length === PAGE_SIZE ? items[items.length - 1].id : null;

  return json({ items, nextCursor });
}

export async function onRequestPost({ request, env }) {
  const cfgErr = configError(env, { bindings: ['DB', 'RATE_LIMIT'] });
  if (cfgErr) return cfgErr;

  const limited = await enforceRateLimit(request, env, { name: 'public-guestbook-write', limit: 5, windowSeconds: 3600 });
  if (limited) return limited;

  const body = await request.json().catch(() => null);
  const name = (body?.name || '').trim().slice(0, MAX_NAME);
  const message = (body?.message || '').trim().slice(0, MAX_MESSAGE);
  if (!name || !message) return json({ error: 'name and message required' }, { status: 400 });

  const createdAt = Date.now();
  const result = await env.DB.prepare(
    'INSERT INTO guestbook (name, message, created_at) VALUES (?, ?, ?)'
  ).bind(name, message, createdAt).run();

  return json({ id: result.meta.last_row_id, name, message, createdAt });
}
