-- Run once on an existing database (fresh installs already have the column):
--   npx wrangler d1 execute deb452 --remote --file=./migrations/002_caption.sql
ALTER TABLE media ADD COLUMN caption TEXT NOT NULL DEFAULT '';
