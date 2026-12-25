import { enforceRateLimit } from '../../_lib/ratelimit.js';
import { getUser, isAdmin, json } from '../../_lib/auth.js';
import { safe } from '../../_lib/safe.js';
import { isStorageOwner } from '../../_lib/dedup.js';
import { findDuplicate, storageRootId } from '../../_lib/dedup.js';

const CHUNK_SIZE = 1_500_000;

async function sha256HexOfText(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Verifies a fully-staged migration and, only then, swaps it in atomically:
// delete the old (larger, non-WebP) chunks, move the staged ones into
// media_chunks, update the row's metadata. If anything about the staged
// upload doesn't check out, NONE of that happens — the original mechanism
// (old chunks, old mime) is left completely untouched, exactly as if this
// request never ran, and the item stays queued for a retry.
export const onRequestPost = safe(async ({ request, env }) => {
  const user = await getUser(request, env);
  if (!user || !isAdmin(env, user)) return json({ error: 'admin only' }, { status: 403 });

  const limited = await enforceRateLimit(request, env, { name: 'admin-migrate-apply', limit: 200, windowSeconds: 3600 });
  if (limited) return limited;

  const body = await request.json().catch(() => null);
  const mediaId = Number(body?.mediaId);
  const contentSha256 = typeof body?.contentSha256 === 'string' ? body.contentSha256.toLowerCase() : null;
  const clientManifest = String(body?.manifestSha256 || '');
  const compression = body?.compression === 'gzip' ? 'gzip' : 'none';
  const width = Number.isInteger(body?.width) ? body.width : null;
  const height = Number.isInteger(body?.height) ? body.height : null;
  // The admin client downloads and decompresses the legacy file before
  // re-encoding it, so it's the only side that actually knows the real
  // pre-compression size — original_size on the row is the OLD gzip'd
  // byte count, not the true original.
  const trueOriginalSize = Number.isInteger(body?.trueOriginalSize) ? body.trueOriginalSize : null;
  if (!Number.isInteger(mediaId) || !contentSha256) return json({ error: 'missing mediaId/contentSha256' }, { status: 400 });

  const media = await env.DB.prepare(
    'SELECT kind, mime, status, storage_media_id, true_original_size, original_size FROM media WHERE id = ?'
  ).bind(mediaId).first();
  if (!media) return json({ error: 'unknown media' }, { status: 404 });
  if (media.kind !== 'image') return json({ error: 'only images are migrated' }, { status: 400 });
  if (!isStorageOwner(media)) return json({ error: 'this post has no storage of its own to migrate' }, { status: 409 });
  if (media.mime === 'image/webp') return json({ ok: true, mediaId, alreadyMigrated: true });

  // A different post may already have been migrated with identical content
  // (two legacy uploads of the same photo) — reuse that storage instead of
  // keeping two copies of the new WebP bytes too.
  const dup = await findDuplicate(env.DB, contentSha256);
  if (dup && dup.id !== mediaId) {
    const legacySize = media.true_original_size ?? trueOriginalSize ?? media.original_size;
    await env.DB.batch([
      env.DB.prepare('DELETE FROM media_chunks WHERE media_id = ?').bind(mediaId),
      env.DB.prepare('DELETE FROM media_migration_staging WHERE media_id = ?').bind(mediaId),
      env.DB.prepare(
        `UPDATE media SET mime = 'image/webp', storage_media_id = ?, content_sha256 = ?, compression = ?,
                           chunk_size = ?, chunk_count = ?, manifest_sha256 = ?,
                           width = COALESCE(?, width), height = COALESCE(?, height),
                           true_original_size = COALESCE(true_original_size, ?)
         WHERE id = ?`
      ).bind(storageRootId(dup), contentSha256, dup.compression, dup.chunk_size, dup.chunk_count, dup.manifest_sha256, width, height, legacySize, mediaId),
    ]);
    return json({ ok: true, mediaId, deduped: true });
  }

  const { results: staged } = await env.DB.prepare(
    'SELECT idx, sha256, size FROM media_migration_staging WHERE media_id = ? ORDER BY idx'
  ).bind(mediaId).all();
  if (!staged.length) return json({ error: 'no staged chunks — upload via admin/migrate/chunk first' }, { status: 409 });
  for (let i = 0; i < staged.length; i++) {
    if (staged[i].idx !== i) return json({ error: `staged chunk sequence gap at ${i}` }, { status: 409 });
  }
  const serverManifest = await sha256HexOfText(staged.map((r) => r.sha256).join(','));
  if (clientManifest && clientManifest !== serverManifest) {
    return json({ error: 'manifest mismatch — staged upload is corrupted, retry' }, { status: 409 });
  }

  const newSize = staged.reduce((n, r) => n + r.size, 0);
  const legacySize = media.true_original_size ?? trueOriginalSize ?? media.original_size;

  // The swap: everything here is one transaction. The old chunks are only
  // ever removed in the same breath that the verified new ones take their
  // place — there is no window where the row has neither.
  await env.DB.batch([
    env.DB.prepare('DELETE FROM media_chunks WHERE media_id = ?').bind(mediaId),
    env.DB.prepare(
      `INSERT INTO media_chunks (media_id, idx, sha256, bytes, size)
       SELECT media_id, idx, sha256, bytes, size FROM media_migration_staging WHERE media_id = ?`
    ).bind(mediaId),
    env.DB.prepare('DELETE FROM media_migration_staging WHERE media_id = ?').bind(mediaId),
    env.DB.prepare(
      `UPDATE media SET mime = 'image/webp', original_size = ?, chunk_size = ?, chunk_count = ?, manifest_sha256 = ?,
                         compression = ?, content_sha256 = ?,
                         width = COALESCE(?, width), height = COALESCE(?, height),
                         true_original_size = COALESCE(true_original_size, ?)
       WHERE id = ?`
    ).bind(newSize, CHUNK_SIZE, staged.length, serverManifest, compression, contentSha256, width, height, legacySize, mediaId),
  ]);

  return json({ ok: true, mediaId, originalSize: legacySize, newSize });
});
