import { enforceRateLimit } from '../../_lib/ratelimit.js';
import { getUser, json } from '../../_lib/auth.js';
import { safe } from '../../_lib/safe.js';

async function loadOwned(env, user, id) {
  return env.DB.prepare('SELECT id FROM collections WHERE id = ? AND username = ?').bind(id, user).first();
}

export const onRequestPost = safe(async ({ request, env, params }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const limited = await enforceRateLimit(request, env, { name: 'collections-items', limit: 300, windowSeconds: 3600 });
  if (limited) return limited;

  const collectionId = Number(params.id);
  if (!Number.isInteger(collectionId)) return json({ error: 'bad id' }, { status: 400 });
  if (!(await loadOwned(env, user, collectionId))) return json({ error: 'collection not found' }, { status: 404 });

  let body;
  try { body = await request.json(); } catch { return json({ error: 'bad request' }, { status: 400 }); }
  const mediaId = Number(body && body.mediaId);
  if (!Number.isInteger(mediaId)) return json({ error: 'bad media id' }, { status: 400 });

  const media = await env.DB.prepare("SELECT 1 FROM media WHERE id = ? AND status = 'complete'").bind(mediaId).first();
  if (!media) return json({ error: 'post not found' }, { status: 404 });

  await env.DB.prepare(
    'INSERT OR IGNORE INTO collection_items (collection_id, media_id, added_at) VALUES (?, ?, ?)'
  ).bind(collectionId, mediaId, Date.now()).run();

  return json({ ok: true });
});

export const onRequestDelete = safe(async ({ request, env, params }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const collectionId = Number(params.id);
  if (!Number.isInteger(collectionId)) return json({ error: 'bad id' }, { status: 400 });
  if (!(await loadOwned(env, user, collectionId))) return json({ error: 'collection not found' }, { status: 404 });

  const mediaId = Number(new URL(request.url).searchParams.get('mediaId'));
  if (!Number.isInteger(mediaId)) return json({ error: 'bad media id' }, { status: 400 });

  await env.DB.prepare('DELETE FROM collection_items WHERE collection_id = ? AND media_id = ?').bind(collectionId, mediaId).run();

  return json({ ok: true });
});
