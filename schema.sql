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

-- One row per uploaded photo/video. The actual bytes live in media_chunks,
-- OR, when storage_media_id is set, in the chunks of the row it points to
-- (deduplication: identical content reuses one copy of the binary data).
CREATE TABLE IF NOT EXISTS media (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  username          TEXT NOT NULL REFERENCES users(username),
  kind              TEXT NOT NULL CHECK (kind IN ('image', 'video')),
  mime              TEXT NOT NULL,
  caption           TEXT NOT NULL DEFAULT '',
  original_size     INTEGER NOT NULL,       -- exact byte size of what was chunked (post-compression)
  chunk_size        INTEGER NOT NULL,
  chunk_count       INTEGER NOT NULL,
  manifest_sha256   TEXT,                   -- hash of the ordered per-chunk hashes; set on complete
  status            TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'complete', 'failed')),
  created_at        INTEGER NOT NULL,
  -- single storage/compression mechanism, settled at upload time:
  content_sha256    TEXT,                   -- hash of the processed (pre-chunking) bytes; dedup key
  storage_media_id  INTEGER REFERENCES media(id), -- non-null: this row's bytes live under that media_id instead
  compression       TEXT NOT NULL DEFAULT 'gzip' CHECK (compression IN ('gzip', 'none')),
  width             INTEGER,
  height            INTEGER,
  true_original_size INTEGER,               -- the real pre-compression file size, for reporting only
  thumb_bytes       BLOB,                   -- small WebP thumbnail/poster, stored inline (no chunking needed)
  thumb_mime        TEXT,
  -- Which bound D1 database (see functions/api/_lib/shards.js) this post's
  -- media_chunks rows live in — round-robin-assigned at upload time so chunk
  -- storage spreads across every configured shard instead of being capped
  -- by one database's Free-plan limits. Defaults to 'DB', the primary,
  -- which is where every pre-sharding post's chunks already live. A
  -- deduplicated row (storage_media_id set) has no chunks of its own, so
  -- its own `shard` value is never read — only the storage owner's is.
  shard             TEXT NOT NULL DEFAULT 'DB',
  -- NULL = visible in the feed and the owner's profile grid, same as
  -- always. A timestamp = archived by its owner: hidden from both, but the
  -- row, its media bytes, its comments and its album memberships are all
  -- untouched — archiving never deletes anything, it only hides it.
  archived_at       INTEGER
);

CREATE INDEX IF NOT EXISTS idx_media_ready_id ON media (id DESC);
CREATE INDEX IF NOT EXISTS idx_media_user ON media (username);
CREATE INDEX IF NOT EXISTS idx_media_content_hash ON media (content_sha256);
CREATE INDEX IF NOT EXISTS idx_media_storage_ref ON media (storage_media_id);
CREATE INDEX IF NOT EXISTS idx_media_archived ON media (archived_at);

-- Pieces of one media item's bytes, in order, compressed per the owning
-- row's `compression` column ('gzip' or 'none' — WebP rarely shrinks under
-- gzip, so it's skipped whenever it doesn't help). Concatenating bytes by
-- idx ASC (and gunzipping, if compression = 'gzip') reproduces the
-- processed file exactly — lossless relative to what was uploaded.
CREATE TABLE IF NOT EXISTS media_chunks (
  media_id INTEGER NOT NULL REFERENCES media(id),
  idx      INTEGER NOT NULL,
  sha256   TEXT NOT NULL,
  bytes    BLOB NOT NULL,
  size     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (media_id, idx)
);

-- Staging area for the legacy-image -> WebP migration (see
-- functions/api/admin/migrate/*.js). New chunks land here first; only once
-- they're fully uploaded AND hash-verified do they replace a row's real
-- media_chunks, in one transaction — so a failed or interrupted migration
-- never touches the original, still-serving storage.
CREATE TABLE IF NOT EXISTS media_migration_staging (
  media_id INTEGER NOT NULL REFERENCES media(id),
  idx      INTEGER NOT NULL,
  sha256   TEXT NOT NULL,
  bytes    BLOB NOT NULL,
  size     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (media_id, idx)
);

-- Collections/albums. Everyone in the (single-group) app can see every
-- album and whose posts are in it — same trust model as the shared feed —
-- but only its creator can rename, delete it, or change its contents.
CREATE TABLE IF NOT EXISTS albums (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  username   TEXT NOT NULL REFERENCES users(username),
  name       TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_albums_user ON albums (username);

-- Which posts belong to which albums — a pure join table. A post can be in
-- any number of albums without duplicating its media; removing a post from
-- an album only deletes the row here, never the post or its media.
CREATE TABLE IF NOT EXISTS album_posts (
  album_id INTEGER NOT NULL REFERENCES albums(id),
  media_id INTEGER NOT NULL REFERENCES media(id),
  added_at INTEGER NOT NULL,
  PRIMARY KEY (album_id, media_id)
);

CREATE INDEX IF NOT EXISTS idx_album_posts_media ON album_posts (media_id);

-- A user's own private saved-posts lists (unlike albums, never visible to
-- anyone else). "Favorites" is a reserved collection (is_favorites = 1),
-- auto-created the first time a user saves anything — see
-- functions/api/_lib/collections.js.
CREATE TABLE IF NOT EXISTS collections (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  username     TEXT NOT NULL REFERENCES users(username),
  name         TEXT NOT NULL,
  is_favorites INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  UNIQUE(username, name)
);

CREATE INDEX IF NOT EXISTS idx_collections_user ON collections (username);

CREATE TABLE IF NOT EXISTS collection_items (
  collection_id INTEGER NOT NULL REFERENCES collections(id),
  media_id      INTEGER NOT NULL REFERENCES media(id),
  added_at      INTEGER NOT NULL,
  PRIMARY KEY (collection_id, media_id)
);

CREATE INDEX IF NOT EXISTS idx_collection_items_media ON collection_items (media_id);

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
