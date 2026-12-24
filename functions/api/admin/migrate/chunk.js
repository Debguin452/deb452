import { enforceRateLimit } from '../../_lib/ratelimit.js';
import { getUser, isAdmin, json } from '../../_lib/auth.js';
import { safe } from '../../_lib/safe.js';
import { isStorageOwner } from '../../_lib/dedup.js';

const STAGING_INSERT =
  'INSERT INTO media_migration_staging (media_id, idx, sha256, bytes, size) VALUES (?, ?, ?, ?, ?) ON CONFLICT (media_id, idx) DO UPDATE SET sha256 = excluded.sha256, bytes = excluded.bytes, size = excluded.size';

async function sha256Hex(buf) {
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Writes one piece of a re-encoded (WebP) replacement into staging — never
// into the live media_chunks table. The original keeps serving unaffected
// until admin/migrate/apply.js verifies the whole thing and swaps it in.
export const onRequestPost = safe(async ({ request, env }) => {
  const user = await getUser(request, env);
  if (!user || !isAdmin(env, user)) return json({ error: 'admin only' }, { status: 403 });

  const limited = await enforceRateLimit(request, env, { name: 'admin-migrate-chunk', limit: 2000, windowSeconds: 3600 });
  if (limited) return limited;

  const mediaId = Number(request.headers.get('x-media-id'));
  const idx = Number(request.headers.get('x-chunk-index'));
  const claimedHash = request.headers.get('x-chunk-hash') || '';
  if (!Number.isInteger(mediaId) || !Number.isInteger(idx) || idx < 0) {
    return json({ error: 'bad chunk headers' }, { status: 400 });
  }

  const media = await env.DB.prepare('SELECT kind, mime, status, storage_media_id FROM media WHERE id = ?').bind(mediaId).first();
  if (!media) return json({ error: 'unknown media' }, { status: 404 });
  if (media.kind !== 'image') return json({ error: 'only images are migrated' }, { status: 400 });
  if (media.status !== 'complete') return json({ error: 'media not complete' }, { status: 409 });
  if (!isStorageOwner(media)) return json({ error: 'this post has no storage of its own to migrate (it is a duplicate)' }, { status: 409 });
  if (media.mime === 'image/webp') return json({ error: 'already migrated' }, { status: 409 });

  const bytes = await request.arrayBuffer();
  if (!bytes.byteLength) return json({ error: 'empty chunk' }, { status: 400 });
  if (bytes.byteLength > 2_000_000) return json({ error: 'chunk exceeds D1 row limit' }, { status: 413 });

  const actualHash = await sha256Hex(bytes);
  if (claimedHash && claimedHash !== actualHash) return json({ error: 'chunk integrity mismatch — retry' }, { status: 409 });

  await env.DB.prepare(STAGING_INSERT).bind(mediaId, idx, actualHash, bytes, bytes.byteLength).run();

  return json({ ok: true, idx, sha256: actualHash });
});
