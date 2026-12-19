import { enforceRateLimit } from './_lib/ratelimit.js';
import { getUser, configError, json } from './_lib/auth.js';

const PAGE_SIZE = 24;

export async function onRequestGet({ request, env }) {
  const cfgErr = configError(env, { secrets: ['SESSION_SECRET'], bindings: ['DB', 'RATE_LIMIT'] });
  if (cfgErr) return cfgErr;

  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const limited = await enforceRateLimit(request, env, { name: 'photos', limit: 90, windowSeconds: 60 });
  if (limited) return limited;

  const cursor = new URL(request.url).searchParams.get('cursor');
  const query = cursor
    ? env.DB.prepare("SELECT id, username, kind, created_at FROM media WHERE status = 'complete' AND id < ? ORDER BY id DESC LIMIT ?").bind(Number(cursor), PAGE_SIZE)
    : env.DB.prepare("SELECT id, username, kind, created_at FROM media WHERE status = 'complete' ORDER BY id DESC LIMIT ?").bind(PAGE_SIZE);

  const { results } = await query.all();
  const items = results.map((r) => ({ id: r.id, user: r.username, kind: r.kind, createdAt: r.created_at }));
  const nextCursor = items.length === PAGE_SIZE ? items[items.length - 1].id : null;

  return json({ items, nextCursor });
}
