-- deb452 — D1 schema. Apply with:
--   npx wrangler d1 execute deb452 --remote --file=./schema.sql
--
-- Design note: D1 caps a single BLOB/row at 2,000,000 bytes and a single query
-- result at 50MB, so large media is split across many rows (media_chunks) and
-- reassembled in batches at read time — see functions/api/media/[id].js.

CREATE TABLE IF NOT EXISTS users (
  username      TEXT PRIMARY KEY,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  created_at    INTEGER NOT NULL
);

-- One row per uploaded photo/video. The actual bytes live in media_chunks.
CREATE TABLE IF NOT EXISTS media (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  username        TEXT NOT NULL REFERENCES users(username),
  kind            TEXT NOT NULL CHECK (kind IN ('image', 'video')),
  mime            TEXT NOT NULL,
  caption         TEXT NOT NULL DEFAULT '',
  original_size   INTEGER NOT NULL,       -- exact byte size after decompression
  chunk_size      INTEGER NOT NULL,
  chunk_count     INTEGER NOT NULL,
  manifest_sha256 TEXT,                   -- hash of the ordered per-chunk hashes; set on complete
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready', 'failed')),
  created_at      INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_media_ready_id ON media (id DESC);
CREATE INDEX IF NOT EXISTS idx_media_user ON media (username);

-- Compressed (gzip) pieces of one media item's bytes, in order. Concatenating
-- bytes by idx ASC and running the result through one continuous gzip
-- DecompressionStream reproduces the original file exactly — lossless.
CREATE TABLE IF NOT EXISTS media_chunks (
  media_id INTEGER NOT NULL REFERENCES media(id),
  idx      INTEGER NOT NULL,
  sha256   TEXT NOT NULL,
  bytes    BLOB NOT NULL,
  PRIMARY KEY (media_id, idx)
);

CREATE TABLE IF NOT EXISTS reactions (
  media_id   INTEGER NOT NULL REFERENCES media(id),
  username   TEXT NOT NULL REFERENCES users(username),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (media_id, username)
);

CREATE TABLE IF NOT EXISTS comments (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  media_id   INTEGER NOT NULL REFERENCES media(id),
  username   TEXT NOT NULL REFERENCES users(username),
  text       TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_comments_media ON comments (media_id, id);

-- ---------------- public (no login) layer ----------------
CREATE TABLE IF NOT EXISTS guestbook (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  message    TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_guestbook_created ON guestbook (id DESC);
