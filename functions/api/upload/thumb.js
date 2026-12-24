import { enforceRateLimit } from '../_lib/ratelimit.js';
import { getUser, isAdmin, json } from '../_lib/auth.js';
import { safe } from '../_lib/safe.js';

// Thumbnails/posters are small WebP images (quality 50%, capped dimension
// client-side) — they fit comfortably in one row, so unlike the main media
// they're stored directly on the media row with no chunking at all.
const MAX_THUMB_BYTES = 400_000;

export const onRequestPost = safe(async ({ request, env }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const limited = await enforceRateLimit(request, env, { name: 'upload-thumb', limit: 80, windowSeconds: 3600 });
  if (limited) return limited;

  const mediaId = Number(request.headers.get('x-media-id'));
  if (!Number.isInteger(mediaId)) return json({ error: 'bad x-media-id' }, { status: 400 });

  const media = await env.DB.prepare('SELECT username FROM media WHERE id = ?').bind(mediaId).first();
  if (!media) return json({ error: 'unknown upload' }, { status: 404 });
  // Admins can (re)set a thumbnail too — needed by the legacy-image
  // migration tooling, which re-encodes other users' existing posts.
  if (media.username !== user && !isAdmin(env, user)) return json({ error: 'not your upload' }, { status: 403 });

  const bytes = await request.arrayBuffer();
  if (!bytes.byteLength) return json({ error: 'empty thumbnail' }, { status: 400 });
  if (bytes.byteLength > MAX_THUMB_BYTES) return json({ error: 'thumbnail too large' }, { status: 413 });

  const mime = (request.headers.get('content-type') || 'image/webp').split(';')[0].trim();

  await env.DB.prepare('UPDATE media SET thumb_bytes = ?, thumb_mime = ? WHERE id = ?')
    .bind(bytes, mime, mediaId).run();

  return json({ ok: true });
});
