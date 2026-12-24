// One mechanism, no runtime fallback: schema.js's heal() guarantees the
// `size` column exists (and is backfilled) before any request handler can
// reach this code, so there is exactly one INSERT shape, always.
const INSERT_SQL =
  'INSERT INTO media_chunks (media_id, idx, sha256, bytes, size) VALUES (?, ?, ?, ?, ?) ON CONFLICT (media_id, idx) DO UPDATE SET sha256 = excluded.sha256, bytes = excluded.bytes, size = excluded.size';

export async function insertChunk(db, mediaId, idx, sha256, bytes) {
  return db.prepare(INSERT_SQL).bind(mediaId, idx, sha256, bytes, bytes.byteLength).run();
}
