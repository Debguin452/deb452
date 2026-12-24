-- OurPhoto — D1 schema (database name stays deb452). Apply with:
--   npx wrangler d1 execute deb452 --remote --file=./schema.sql
--
-- Design note: D1 caps a single BLOB/row at 2,000,000 bytes and a single query
-- result at 50MB, so large media is split across many rows (media_chunks) and
-- reassembled in batches at read time — see functions/api/media/[id].js.

CREATE TABLE IF NOT EXISTS users (
  username        TEXT PRIMARY KEY,
  password_hash   TEXT NOT NULL,
  password_salt   TEXT NOT NULL,
  -- PBKDF2 iteration count this user's hash was made with, stored per-row so
  -- the constant in auth.js can change later without breaking verification
  -- for accounts hashed under a different count.
  password_iters  INTEGER NOT NULL DEFAULT 10000,
  created_at      INTEGER NOT NULL
);
-- Already have a users table live without this column? Run this once first:
--   ALTER TABLE users ADD COLUMN password_iters INTEGER NOT NULL DEFAULT 120000;
-- (120000 matches what any already-registered account was actually hashed
-- with on this build — though if registration/login have been failing with
-- "could not create account" or "invalid credentials", that's very likely
-- because 120000 iterations exceeds Cloudflare's 10000-iteration PBKDF2 cap,
-- meaning no account ever hashed successfully — in which case it's safe to
-- just re-run this whole file fresh instead.)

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
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'complete', 'failed')),
  created_at      INTEGER NOT NULL,
  -- Which bound D1 database (see functions/api/_lib/shards.js) this post's
  -- media_chunks rows live in — round-robin-assigned at upload time so chunk
  -- storage spreads across every configured shard instead of being capped
  -- by one database's Free-plan limits. Defaults to 'DB', the primary,
  -- which is where every pre-sharding post's chunks already live.
  shard           TEXT NOT NULL DEFAULT 'DB'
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
