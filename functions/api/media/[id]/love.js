import { enforceRateLimit } from '../../_lib/ratelimit.js';
import { getUser, json } from '../../_lib/auth.js';
import { safe } from '../../_lib/safe.js';
import { notifyUsers, runInBackground } from '../../_lib/push.js';

// One reaction type, "love" — reactions kept simple on purpose (toggle + count).
export const onRequestPost = safe(async ({ request, env, params, waitUntil }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const limited = await enforceRateLimit(request, env, { name: 'love', limit: 300, windowSeconds: 3600 });
  if (limited) return limited;

  const id = Number(params.id);
  if (!Number.isInteger(id)) return json({ error: 'bad id' }, { status: 400 });

  const media = await env.DB.prepare("SELECT username FROM media WHERE id = ? AND status = 'complete'").bind(id).first();
  if (!media) return json({ error: 'post not found' }, { status: 404 });

  const exists = await env.DB.prepare('SELECT 1 FROM reactions WHERE media_id = ? AND username = ?').bind(id, user).first();
  if (exists && new URL(request.url).searchParams.get('mode') === 'add') {
    const current = await env.DB.prepare('SELECT COUNT(*) AS c FROM reactions WHERE media_id = ?').bind(id).first();
    return json({ loved: true, count: current.c });
  }
  if (exists) {
    await env.DB.prepare('DELETE FROM reactions WHERE media_id = ? AND username = ?').bind(id, user).run();
  } else {
    await env.DB.prepare('INSERT INTO reactions (media_id, username, created_at) VALUES (?, ?, ?)')
      .bind(id, user, Date.now()).run();
  }

  const row = await env.DB.prepare('SELECT COUNT(*) AS c FROM reactions WHERE media_id = ?').bind(id).first();
  if (!exists && media.username !== user) {
    runInBackground(waitUntil, notifyUsers(env, [media.username], {
      title: `${user} loved your post`,
      body: 'Tap to see it',
      tag: `love-${id}`,
      url: `/#/p/${id}`,
      mediaId: id,
      type: 'love',
    }, { pref: 'likes', topic: `love-${id}` }));
  }
  return json({ loved: !exists, count: row.c });
});
