-- deb452 — D1 schema. Apply once with:
--   npx wrangler d1 execute deb452 --remote --file=./schema.sql
--
-- Upgrading from the old single-blob schema (media.bytes)? That column is gone —
-- files now live in media_chunks instead (see functions/api/_lib/storage.js for
-- why). Drop the old table first so this one can take its place:
--   npx wrangler d1 execute deb452 --remote --command="DROP TABLE IF EXISTS media;"
-- then re-run this file. That drops any media uploaded under the old schema —
-- there's no automatic converter from one-blob-per-row to chunked rows.

CREATE TABLE IF NOT EXISTS users (
  username      TEXT PRIMARY KEY,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  created_at    INTEGER NOT NULL
);

-- One row per uploaded file. The file's bytes live in media_chunks, split into
-- pieces small enough for a single D1 row and a single query — see
-- functions/api/_lib/storage.js for the exact limits this is built around.
-- status starts 'pending' at /api/upload/init and only flips to 'complete'
-- once every chunk is verified in /api/upload/:id/complete — the gallery and
-- downloads only ever see 'complete' rows.
CREATE TABLE IF NOT EXISTS media (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL REFERENCES users(username),
  kind          TEXT NOT NULL CHECK (kind IN ('image', 'video')),
  mime          TEXT NOT NULL,
  size          INTEGER NOT NULL DEFAULT 0,   -- total gzip'd bytes, sum of all chunks
  chunk_count   INTEGER NOT NULL DEFAULT 0,
  caption       TEXT NOT NULL DEFAULT '',
  manifest_hash TEXT,                         -- sha256 over the ordered chunk hashes
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'complete')),
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS media_chunks (
  media_id   INTEGER NOT NULL REFERENCES media(id),
  idx        INTEGER NOT NULL,
  sha256     TEXT NOT NULL,
  bytes      BLOB NOT NULL,
  size       INTEGER NOT NULL,
  PRIMARY KEY (media_id, idx)
);

-- Friend-to-friend invite links. Anyone already on the wall can generate one
-- from inside the app (functions/api/invites.js); each is single-use and
-- tied to whoever created it, so the wall grows one friend at a time instead
-- of spreading however a link gets passed around. The static INVITE_CODE
-- secret still works too, as a standing "master" code.
CREATE TABLE IF NOT EXISTS invites (
  code        TEXT PRIMARY KEY,
  created_by  TEXT NOT NULL REFERENCES users(username),
  created_at  INTEGER NOT NULL,
  used_by     TEXT,
  used_at     INTEGER
);

CREATE INDEX IF NOT EXISTS idx_media_created ON media (id DESC);
CREATE INDEX IF NOT EXISTS idx_media_user ON media (username);
CREATE INDEX IF NOT EXISTS idx_media_status ON media (status);
CREATE INDEX IF NOT EXISTS idx_chunks_media ON media_chunks (media_id, idx);
CREATE INDEX IF NOT EXISTS idx_invites_creator ON invites (created_by);

CREATE TABLE IF NOT EXISTS reactions (
  media_id   INTEGER NOT NULL REFERENCES media(id),
  username   TEXT NOT NULL REFERENCES users(username),
  emoji      TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (media_id, username)
);

CREATE TABLE IF NOT EXISTS comments (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  media_id   INTEGER NOT NULL REFERENCES media(id),
  username   TEXT NOT NULL REFERENCES users(username),
  body       TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_comments_media ON comments (media_id, id);
CREATE INDEX IF NOT EXISTS idx_reactions_media ON reactions (media_id);
