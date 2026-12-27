import { getUser, json } from '../_lib/auth.js';
import { safe } from '../_lib/safe.js';

// Powers the "add to album" picker: which of the signed-in user's OWN
// albums already hold this post. Only a user's own albums are offered
// here — anyone can add any post to an album they own (shared-memories
// model), but only the owner can change what's in it.
export const onRequestGet = safe(async ({ request, env }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const mediaId = Number(new URL(request.url).searchParams.get('mediaId'));
  if (!Number.isInteger(mediaId)) return json({ error: 'bad media id' }, { status: 400 });

  const { results } = await env.DB.prepare(
    `SELECT a.id, a.name,
            EXISTS(SELECT 1 FROM album_posts p WHERE p.album_id = a.id AND p.media_id = ?) AS has_item
       FROM albums a WHERE a.username = ? ORDER BY a.updated_at DESC`
  ).bind(mediaId, user).all();

  return json({ albums: results.map((r) => ({ id: r.id, name: r.name, hasItem: !!r.has_item })) });
});
