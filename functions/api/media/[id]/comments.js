import { enforceRateLimit } from '../../_lib/ratelimit.js';
import { getUser, json } from '../../_lib/auth.js';
import { safe } from '../../_lib/safe.js';
import { notifyUsers, runInBackground } from '../../_lib/push.js';

const MAX_COMMENT = 500;

export const onRequestGet = safe(async ({ request, env, params }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const limited = await enforceRateLimit(request, env, { name: 'comments-read', limit: 300, windowSeconds: 60 });
  if (limited) return limited;

  const id = Number(params.id);
  const { results } = await env.DB.prepare(
    'SELECT id, username, text, created_at FROM comments WHERE media_id = ? ORDER BY id ASC LIMIT 200'
  ).bind(id).all();

  return json({
    comments: results.map((r) => ({ id: r.id, user: r.username, text: r.text, createdAt: r.created_at })),
  });
});

export const onRequestPost = safe(async ({ request, env, params, waitUntil }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const limited = await enforceRateLimit(request, env, { name: 'comments-write', limit: 60, windowSeconds: 3600 });
  if (limited) return limited;

  const id = Number(params.id);
  if (!Number.isInteger(id)) return json({ error: 'bad id' }, { status: 400 });

  const body = await request.json().catch(() => null);
  const text = typeof body?.text === 'string' ? body.text.trim().slice(0, MAX_COMMENT) : '';
  if (!text) return json({ error: 'empty comment' }, { status: 400 });

  const media = await env.DB.prepare("SELECT username FROM media WHERE id = ? AND status = 'complete'").bind(id).first();
  if (!media) return json({ error: 'post not found' }, { status: 404 });

  const createdAt = Date.now();
  const inserted = await env.DB.prepare(
    'INSERT INTO comments (media_id, username, text, created_at) VALUES (?, ?, ?, ?) RETURNING id'
  ).bind(id, user, text, createdAt).first();

  if (media.username !== user) {
    runInBackground(waitUntil, notifyUsers(env, [media.username], {
      title: `${user} commented`,
      body: text.length > 90 ? `${text.slice(0, 87)}…` : text,
      tag: `comment-${id}`,
      url: `/#/p/${id}`,
      mediaId: id,
      type: 'comment',
    }, { pref: 'comments', topic: `comment-${id}` }));
  }
  return json({ id: inserted.id, user, text, createdAt });
});
