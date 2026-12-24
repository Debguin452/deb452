// Single, consolidated storage mechanism: every media row's bytes live in
// media_chunks under ONE media_id — either its own (storage_media_id is
// null) or another row's it was deduplicated against (storage_media_id
// points at the owner). Nothing here ever makes a second physical copy of
// identical bytes, and nothing here ever lets one user's delete remove
// media another user's post still references.

import { dbFor } from './shards.js';

const DEDUP_SELECT =
  'SELECT id, kind, mime, original_size, chunk_size, chunk_count, manifest_sha256, compression, width, height, true_original_size, storage_media_id, thumb_bytes, thumb_mime FROM media WHERE content_sha256 = ? AND status = \'complete\' ORDER BY id LIMIT 1';

// Finds an existing, fully-uploaded media row with identical content, if
// any. The caller treats a hit as "reuse this row's storage" rather than
// uploading the bytes again.
export async function findDuplicate(db, contentSha256) {
  if (!contentSha256) return null;
  return db.prepare(DEDUP_SELECT).bind(contentSha256).first();
}

// The media_id whose media_chunks rows actually hold this item's bytes.
export function storageRootId(media) {
  return media.storage_media_id || media.id;
}

// A media row is only a migration candidate (functions/api/admin/migrate)
// if it actually owns its storage — a dedup reference has no chunks of
// its own to migrate, and automatically benefits once its root is done.
export function isStorageOwner(media) {
  return !media.storage_media_id;
}

// Deletes one media row (and its reactions/comments) and, only when no
// other row still needs them, the underlying binary chunks. Safe whether
// `id` is a dedup owner (other rows may still point at it — ownership is
// handed off, not blocked) or itself just a reference to someone else's
// owner (the owner and its chunks are left untouched).
//
// Takes the full `env`, not just a single D1 binding: the chunks that back
// `id` may live on a secondary shard (see _lib/shards.js) rather than the
// primary `env.DB`, which is where `media`/`reactions`/`comments` always
// live regardless of sharding.
export async function deleteMediaCascade(env, id) {
  const db = env.DB;
  const row = await db.prepare('SELECT id, storage_media_id FROM media WHERE id = ?').bind(id).first();
  if (!row) return;
  const rootId = storageRootId(row);
  const isOwner = rootId === row.id;

  // The media_chunks rows this item's bytes actually live in are always
  // keyed by the OWNER's id and the OWNER's `shard` column — resolved once,
  // up front, whether `id` itself is the owner or just a dedup reference.
  const ownerRow = await db.prepare('SELECT shard FROM media WHERE id = ?').bind(rootId).first();
  const shardDb = dbFor(env, ownerRow ? ownerRow.shard : null);

  if (isOwner) {
    // media_chunks rows are keyed by this id — they must be either moved
    // or deleted before the media row delete, or (on the primary binding)
    // the media_chunks -> media foreign key would reject it.
    const heir = await db.prepare('SELECT id FROM media WHERE storage_media_id = ? ORDER BY id LIMIT 1').bind(id).first();
    if (heir) {
      // Another row is still borrowing this row's bytes — hand ownership
      // to it instead of deleting shared storage. The chunk bytes never
      // move between databases; the heir just records which shard they're
      // actually in, same as this row did.
      await shardDb.prepare('UPDATE media_chunks SET media_id = ? WHERE media_id = ?').bind(heir.id, id).run();
      await db.batch([
        db.prepare('UPDATE media SET storage_media_id = NULL, shard = ? WHERE id = ?').bind(ownerRow.shard, heir.id),
        db.prepare('UPDATE media SET storage_media_id = ? WHERE storage_media_id = ?').bind(heir.id, id),
        db.prepare('DELETE FROM reactions WHERE media_id = ?').bind(id),
        db.prepare('DELETE FROM comments WHERE media_id = ?').bind(id),
        db.prepare('DELETE FROM media WHERE id = ?').bind(id),
      ]);
    } else {
      await shardDb.prepare('DELETE FROM media_chunks WHERE media_id = ?').bind(id).run();
      await db.batch([
        db.prepare('DELETE FROM reactions WHERE media_id = ?').bind(id),
        db.prepare('DELETE FROM comments WHERE media_id = ?').bind(id),
        db.prepare('DELETE FROM media WHERE id = ?').bind(id),
      ]);
    }
    return;
  }

  // This row never owned any media_chunks rows of its own (only the owner
  // does), so there's nothing to reassign — just remove its own metadata.
  await db.batch([
    db.prepare('DELETE FROM reactions WHERE media_id = ?').bind(id),
    db.prepare('DELETE FROM comments WHERE media_id = ?').bind(id),
    db.prepare('DELETE FROM media WHERE id = ?').bind(id),
  ]);

  const ownerStillExists = await db.prepare('SELECT 1 FROM media WHERE id = ?').bind(rootId).first();
  const otherReferences = await db.prepare('SELECT 1 FROM media WHERE storage_media_id = ? LIMIT 1').bind(rootId).first();
  if (!ownerStillExists && !otherReferences) {
    await shardDb.prepare('DELETE FROM media_chunks WHERE media_id = ?').bind(rootId).run();
  }
}
