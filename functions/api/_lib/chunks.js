const WITH_SIZE =
  'INSERT INTO media_chunks (media_id, idx, sha256, bytes, size) VALUES (?, ?, ?, ?, ?) ON CONFLICT (media_id, idx) DO UPDATE SET sha256 = excluded.sha256, bytes = excluded.bytes, size = excluded.size';
const WITHOUT_SIZE =
  'INSERT INTO media_chunks (media_id, idx, sha256, bytes) VALUES (?, ?, ?, ?) ON CONFLICT (media_id, idx) DO UPDATE SET sha256 = excluded.sha256, bytes = excluded.bytes';

let preferSize = true;

function run(db, withSize, mediaId, idx, sha256, bytes) {
  const length = bytes.byteLength;
  return withSize
    ? db.prepare(WITH_SIZE).bind(mediaId, idx, sha256, bytes, length).run()
    : db.prepare(WITHOUT_SIZE).bind(mediaId, idx, sha256, bytes).run();
}

export async function insertChunk(db, mediaId, idx, sha256, bytes) {
  try {
    return await run(db, preferSize, mediaId, idx, sha256, bytes);
  } catch (err) {
    const message = String((err && err.message) || err);
    if (preferSize && /no column named size|no such column: size/i.test(message)) {
      preferSize = false;
      return run(db, false, mediaId, idx, sha256, bytes);
    }
    if (!preferSize && /NOT NULL constraint failed: media_chunks\.size/i.test(message)) {
      preferSize = true;
      return run(db, true, mediaId, idx, sha256, bytes);
    }
    throw err;
  }
}
