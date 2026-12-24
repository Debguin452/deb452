import { enforceRateLimit } from '../_lib/ratelimit.js';
import { getUser, json } from '../_lib/auth.js';
import { safe } from '../_lib/safe.js';
import { findDuplicate, storageRootId } from '../_lib/dedup.js';
import { notifyUsers, otherMembersWithSubscriptions, runInBackground } from '../_lib/push.js';
import { pickShard } from '../_lib/shards.js';

const SHA256_HEX = /^[0-9a-f]{64}$/i;

// 1.5MB keeps each chunk safely under D1's 2,000,000-byte row cap with room
// to spare, while keeping the chunk count (and therefore batch-query count
// on download) reasonable even for a 300MB file (~200 chunks).
const CHUNK_SIZE = 1_500_000;
const MAX_ORIGINAL_BYTES = 320 * 1024 * 1024; // 300MB target + headroom
const MAX_CAPTION = 280;

export const onRequestPost = safe(async ({ request, env, waitUntil }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const limited = await enforceRateLimit(request, env, { name: 'upload-init', limit: 40, windowSeconds: 3600 });
  if (limited) return limited;

  const body = await request.json().catch(() => null);
  const kind = body?.kind === 'video' ? 'video' : body?.kind === 'image' ? 'image' : null;
  const mime = typeof body?.mime === 'string' ? body.mime.slice(0, 100) : '';
  const originalSize = Number(body?.originalSize);
  const caption = typeof body?.caption === 'string' ? body.caption.slice(0, MAX_CAPTION) : '';
  const contentSha256 = typeof body?.contentSha256 === 'string' && SHA256_HEX.test(body.contentSha256)
    ? body.contentSha256.toLowerCase() : null;
  const width = Number.isInteger(body?.width) ? body.width : null;
  const height = Number.isInteger(body?.height) ? body.height : null;
  const trueOriginalSize = Number.isInteger(body?.trueOriginalSize) ? body.trueOriginalSize : null;

  if (!kind || !mime) return json({ error: 'missing kind/mime' }, { status: 400 });
  if (!Number.isFinite(originalSize) || originalSize <= 0) return json({ error: 'missing originalSize' }, { status: 400 });
  if (originalSize > MAX_ORIGINAL_BYTES) return json({ error: 'file too large — 300MB max' }, { status: 413 });

  const createdAt = Date.now();

  // Deduplication: identical content (by hash of the processed, pre-chunk
  // bytes) reuses the existing storage instead of uploading or storing a
  // second copy. This is checked before any chunk is sent, saving the
  // upload entirely, not just the storage.
  if (contentSha256) {
    const dup = await findDuplicate(env.DB, contentSha256);
    if (dup) {
      const result = await env.DB.prepare(
        `INSERT INTO media (username, kind, mime, caption, original_size, chunk_size, chunk_count, manifest_sha256,
                             status, created_at, content_sha256, storage_media_id, compression, width, height, true_original_size)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'complete', ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        user, dup.kind, dup.mime, caption, dup.original_size, dup.chunk_size, dup.chunk_count, dup.manifest_sha256,
        createdAt, contentSha256, storageRootId(dup), dup.compression,
        width ?? dup.width, height ?? dup.height, trueOriginalSize ?? dup.true_original_size,
      ).run();
      const mediaId = result.meta.last_row_id;

      // No /upload/complete call follows a dedup hit (there's nothing left
      // to upload), so the new-post notification fires here instead.
      runInBackground(waitUntil, (async () => {
        const targets = await otherMembersWithSubscriptions(env.DB, user);
        await notifyUsers(env, targets, {
          title: `${user} shared a ${kind === 'video' ? 'video' : 'photo'}`,
          body: caption || 'Tap to take a look',
          tag: `post-${mediaId}`,
          url: `/#/p/${mediaId}`,
          mediaId,
          type: 'post',
        }, { pref: 'posts', topic: `post-${mediaId}` });
      })());

      return json({ mediaId, chunkSize: dup.chunk_size, chunkCount: 0, deduped: true });
    }
  }

  const chunkCount = Math.max(1, Math.ceil(originalSize / CHUNK_SIZE));
  // Safety valve: keep this well under D1's 50-subrequest-per-invocation
  // ceiling on the Free plan, even when batching reads on download.
  if (chunkCount > 2000) return json({ error: 'file too fragmented, try a smaller file' }, { status: 413 });

  // Assigned once, up front, so every chunk this upload sends (and the
  // eventual download/delete) land on the same D1 binding — see
  // _lib/shards.js. Only reached for uploads that actually need storage of
  // their own (the dedup path above never gets here).
  const shard = await pickShard(env);

  const result = await env.DB.prepare(
    `INSERT INTO media (username, kind, mime, caption, original_size, chunk_size, chunk_count, status, created_at,
                         content_sha256, width, height, true_original_size, shard)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)`
  ).bind(user, kind, mime, caption, originalSize, CHUNK_SIZE, chunkCount, createdAt, contentSha256, width, height, trueOriginalSize, shard).run();

  return json({ mediaId: result.meta.last_row_id, chunkSize: CHUNK_SIZE, chunkCount, deduped: false });
});
