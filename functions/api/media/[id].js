import { enforceRateLimit } from '../_lib/ratelimit.js';
import { getUser, json } from '../_lib/auth.js';

export async function onRequestGet({ request, env, params }) {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const limited = await enforceRateLimit(request, env, { name: 'media', limit: 300, windowSeconds: 60 });
  if (limited) return limited;

  const row = await env.DB.prepare('SELECT mime, bytes FROM media WHERE id = ?').bind(Number(params.id)).first();
  if (!row) return new Response('not found', { status: 404 });

  return new Response(row.bytes, {
    headers: {
      'content-type': row.mime,
      'cache-control': 'private, max-age=31536000, immutable',
    },
  });
}
