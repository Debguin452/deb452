import { enforceRateLimit } from '../../_lib/ratelimit.js';
import { getUser } from '../../_lib/auth.js';
import { safe } from '../../_lib/safe.js';

export const onRequestGet = safe(async ({ request, env, params }) => {
  const user = await getUser(request, env);
  if (!user) return new Response('sign in required', { status: 401 });

  const limited = await enforceRateLimit(request, env, { name: 'media-thumb', limit: 1200, windowSeconds: 60 });
  if (limited) return limited;

  const id = Number(params.id);
  if (!Number.isInteger(id)) return new Response('not found', { status: 404 });

  const media = await env.DB.prepare(
    "SELECT thumb_bytes, thumb_mime, storage_media_id FROM media WHERE id = ? AND status = 'complete'"
  ).bind(id).first();
  if (!media) return new Response('not found', { status: 404 });

  // A deduplicated post may not have its own thumbnail copy — fall back to
  // the row that actually owns the storage (same bytes, so the same
  // thumbnail is correct for it too).
  let bytes = media.thumb_bytes;
  let mime = media.thumb_mime;
  if (!bytes && media.storage_media_id) {
    const source = await env.DB.prepare('SELECT thumb_bytes, thumb_mime FROM media WHERE id = ?').bind(media.storage_media_id).first();
    bytes = source?.thumb_bytes;
    mime = source?.thumb_mime;
  }
  if (!bytes) return new Response('no thumbnail', { status: 404 });

  return new Response(new Uint8Array(bytes), {
    headers: {
      'content-type': mime || 'image/webp',
      'cache-control': 'private, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
    },
  });
});
