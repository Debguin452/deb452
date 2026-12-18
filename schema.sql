-- deb452 — D1 schema. Apply once with:
--   npx wrangler d1 execute deb452 --remote --file=./schema.sql

CREATE TABLE IF NOT EXISTS users (
  username      TEXT PRIMARY KEY,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS media (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  username    TEXT NOT NULL REFERENCES users(username),
  kind        TEXT NOT NULL CHECK (kind IN ('image', 'video')),
  mime        TEXT NOT NULL,
  bytes       BLOB NOT NULL,
  created_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_media_created ON media (id DESC);
CREATE INDEX IF NOT EXISTS idx_media_user ON media (username);
