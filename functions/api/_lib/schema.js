import { insertChunk } from './chunks.js';

const MEDIA_CREATE_SQL = `CREATE TABLE IF NOT EXISTS media (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL REFERENCES users(username),
    kind TEXT NOT NULL CHECK (kind IN ('image', 'video')),
    mime TEXT NOT NULL,
    caption TEXT NOT NULL DEFAULT '',
    original_size INTEGER NOT NULL,
    chunk_size INTEGER NOT NULL,
    chunk_count INTEGER NOT NULL,
    manifest_sha256 TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'complete', 'failed')),
    created_at INTEGER NOT NULL,
    content_sha256 TEXT,
    storage_media_id INTEGER REFERENCES media(id),
    compression TEXT NOT NULL DEFAULT 'gzip' CHECK (compression IN ('gzip', 'none')),
    width INTEGER,
    height INTEGER,
    true_original_size INTEGER,
    thumb_bytes BLOB,
    thumb_mime TEXT,
    shard TEXT NOT NULL DEFAULT 'DB',
    archived_at INTEGER
  )`;

const CREATE = [
  `CREATE TABLE IF NOT EXISTS users (
    username TEXT PRIMARY KEY,
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    password_iters INTEGER NOT NULL DEFAULT 10000,
    created_at INTEGER NOT NULL
  )`,
  MEDIA_CREATE_SQL,
  `CREATE TABLE IF NOT EXISTS media_chunks (
    media_id INTEGER NOT NULL REFERENCES media(id),
    idx INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    bytes BLOB NOT NULL,
    PRIMARY KEY (media_id, idx)
  )`,
  `CREATE TABLE IF NOT EXISTS reactions (
    media_id INTEGER NOT NULL REFERENCES media(id),
    username TEXT NOT NULL REFERENCES users(username),
    created_at INTEGER NOT NULL,
    PRIMARY KEY (media_id, username)
  )`,
  `CREATE TABLE IF NOT EXISTS comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    media_id INTEGER NOT NULL REFERENCES media(id),
    username TEXT NOT NULL REFERENCES users(username),
    text TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS media_migration_staging (
    media_id INTEGER NOT NULL REFERENCES media(id),
    idx INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    bytes BLOB NOT NULL,
    size INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (media_id, idx)
  )`,
  `CREATE TABLE IF NOT EXISTS guestbook (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    message TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  // Collections/albums: everyone in this single-group app can see every
  // album, but only its creator can rename/delete it or change its
  // contents. album_posts is a pure join table — removing a post from an
  // album only deletes a row here, never the post or its media.
  `CREATE TABLE IF NOT EXISTS albums (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL REFERENCES users(username),
    name TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS album_posts (
    album_id INTEGER NOT NULL REFERENCES albums(id),
    media_id INTEGER NOT NULL REFERENCES media(id),
    added_at INTEGER NOT NULL,
    PRIMARY KEY (album_id, media_id)
  )`,
  // A user's own private saved-posts lists — unlike albums (shared,
  // visible to everyone), a collection is only ever visible to the user
  // who made it. "Favorites" is just a reserved collection (is_favorites
  // = 1), auto-created on first save, rather than a separate table — see
  // _lib/collections.js.
  `CREATE TABLE IF NOT EXISTS collections (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL REFERENCES users(username),
    name TEXT NOT NULL,
    is_favorites INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    UNIQUE(username, name)
  )`,
  `CREATE TABLE IF NOT EXISTS collection_items (
    collection_id INTEGER NOT NULL REFERENCES collections(id),
    media_id INTEGER NOT NULL REFERENCES media(id),
    added_at INTEGER NOT NULL,
    PRIMARY KEY (collection_id, media_id)
  )`,
  'CREATE INDEX IF NOT EXISTS idx_media_ready_id ON media (id DESC)',
  'CREATE INDEX IF NOT EXISTS idx_media_user ON media (username)',
  'CREATE INDEX IF NOT EXISTS idx_comments_media ON comments (media_id, id)',
  'CREATE INDEX IF NOT EXISTS idx_guestbook_created ON guestbook (id DESC)',
  'CREATE INDEX IF NOT EXISTS idx_albums_user ON albums (username)',
  'CREATE INDEX IF NOT EXISTS idx_album_posts_media ON album_posts (media_id)',
  'CREATE INDEX IF NOT EXISTS idx_collections_user ON collections (username)',
  'CREATE INDEX IF NOT EXISTS idx_collection_items_media ON collection_items (media_id)',
];

// Columns that a media row might be missing depending on which historical
// schema generation created it. Defaults here only need to hold until the
// more specific migration steps below (blob migration, size/hash copy,
// chunk recount) overwrite them with real values.
const MEDIA_COLUMNS = {
  kind: "TEXT NOT NULL DEFAULT 'image'",
  mime: "TEXT NOT NULL DEFAULT 'image/jpeg'",
  caption: "TEXT NOT NULL DEFAULT ''",
  original_size: 'INTEGER NOT NULL DEFAULT 0',
  chunk_size: 'INTEGER NOT NULL DEFAULT 1500000',
  chunk_count: 'INTEGER NOT NULL DEFAULT 0',
  manifest_sha256: 'TEXT',
  status: "TEXT NOT NULL DEFAULT 'complete'",
  created_at: 'INTEGER NOT NULL DEFAULT 0',
  // Single consolidated storage/compression mechanism (see schema.sql):
  content_sha256: 'TEXT',
  storage_media_id: 'INTEGER',
  // Every row that predates this column was always gzip-wrapped (that was
  // the only mechanism that ever existed) — 'gzip' is the correct default
  // for existing data, not a guess.
  compression: "TEXT NOT NULL DEFAULT 'gzip'",
  width: 'INTEGER',
  height: 'INTEGER',
  true_original_size: 'INTEGER',
  thumb_bytes: 'BLOB',
  thumb_mime: 'TEXT',
  // Which bound D1 database (see _lib/shards.js) this post's media_chunks
  // rows live in. Every pre-sharding post's chunks are in the primary `DB`
  // binding, so that's the correct default for any row that predates this
  // column, not just a placeholder.
  shard: "TEXT NOT NULL DEFAULT 'DB'",
  // NULL (the correct default for every existing row) = not archived.
  archived_at: 'INTEGER',
};

const MEDIA_INDEXES = [
  'CREATE INDEX IF NOT EXISTS idx_media_content_hash ON media (content_sha256)',
  'CREATE INDEX IF NOT EXISTS idx_media_storage_ref ON media (storage_media_id)',
  'CREATE INDEX IF NOT EXISTS idx_media_archived ON media (archived_at)',
];

const LEGACY_STATUS_VALUES = ['ready', 'completed', 'done', 'uploaded'];

// Keyed by DB instance rather than a single global, so a different D1
// binding (as happens across separate test runs, or local dev vs. prod)
// always gets its own heal pass instead of silently inheriting whatever
// the first-ever binding resolved to.
const pendingByDb = new WeakMap();
let report = { ok: true, actions: [], errors: [] };

async function columnsOf(db, table) {
  const { results } = await db.prepare(`PRAGMA table_info(${table})`).all();
  return new Set(results.map((r) => r.name));
}

async function tableSql(db, table) {
  const row = await db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").bind(table).first();
  return row ? row.sql : null;
}

async function tableExists(db, table) {
  const row = await db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").bind(table).first();
  return !!row;
}

async function step(label, fn) {
  try {
    await fn();
    report.actions.push(label);
  } catch (err) {
    report.ok = false;
    report.errors.push(`${label}: ${String((err && err.message) || err)}`);
  }
}

function toUint8(value) {
  return value instanceof Uint8Array ? value : new Uint8Array(value);
}

async function gzip(bytes) {
  const cs = new CompressionStream('gzip');
  const writer = cs.writable.getWriter();
  writer.write(bytes);
  writer.close();
  const reader = cs.readable.getReader();
  const parts = [];
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    parts.push(value);
    total += value.byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// --- generation 1: single uncompressed `bytes` BLOB column, no chunks at
// all (the very first version of this app, before media_chunks existed).
// Each such row is gzip-compressed and split into the current chunk format
// in place, so existing uploads keep working under the new storage model
// instead of silently 404ing once the old `bytes` column goes away.
async function migrateLegacyBlobMedia(db) {
  const cols = await columnsOf(db, 'media').catch(() => new Set());
  if (!cols.has('bytes')) return;

  const { results: rows } = await db.prepare('SELECT id, bytes FROM media WHERE bytes IS NOT NULL').all();
  let allMigrated = true;

  for (const row of rows) {
    const already = await db.prepare('SELECT COUNT(*) AS c FROM media_chunks WHERE media_id = ?').bind(row.id).first();
    if (already.c > 0) continue; // already migrated in an earlier run

    try {
      const raw = toUint8(row.bytes);
      const originalSize = raw.byteLength;
      const compressed = await gzip(raw);
      const chunkSize = 1_500_000;
      const hashes = [];
      let idx = 0;
      for (let offset = 0; offset < compressed.byteLength; offset += chunkSize) {
        const piece = compressed.subarray(offset, Math.min(offset + chunkSize, compressed.byteLength));
        const hash = await sha256Hex(piece);
        await insertChunk(db, row.id, idx, hash, piece);
        hashes.push(hash);
        idx++;
      }
      if (idx === 0) {
        // zero-byte original — still needs one empty chunk so chunk_count > 0 reads cleanly
        const hash = await sha256Hex(new Uint8Array(0));
        await insertChunk(db, row.id, 0, hash, new Uint8Array(0));
        hashes.push(hash);
        idx = 1;
      }
      const manifest = await sha256Hex(new TextEncoder().encode(hashes.join(',')));
      await db.prepare(
        "UPDATE media SET original_size = ?, chunk_size = ?, chunk_count = ?, manifest_sha256 = ?, status = 'complete' WHERE id = ?"
      ).bind(originalSize, chunkSize, idx, manifest, row.id).run();
    } catch (err) {
      allMigrated = false;
      report.errors.push(`blob migration for media ${row.id}: ${String((err && err.message) || err)}`);
    }
  }

  if (allMigrated) {
    await db.prepare('ALTER TABLE media DROP COLUMN bytes').run().catch((err) => {
      report.errors.push(`drop media.bytes: ${String((err && err.message) || err)}`);
    });
  }
}

// --- the `media` table's status CHECK constraint is baked in at CREATE
// time and SQLite can't ALTER a CHECK clause, so a table that was created
// under an older (or buggy) schema.sql keeps rejecting 'complete' forever
// unless the table itself is rebuilt. Detected by checking whether the
// recorded CREATE statement still mentions 'complete' at all.
async function mediaCheckIsStale(db) {
  const sql = await tableSql(db, 'media');
  return !!sql && !sql.includes("'complete'");
}

async function rebuildMediaTable(db) {
  if (await tableExists(db, 'media__rebuild_old')) {
    // A previous rebuild attempt was interrupted after renaming but before
    // finishing — don't guess, leave both tables in place for a human to
    // reconcile rather than risk dropping data.
    throw new Error('media__rebuild_old already exists from an interrupted rebuild — not auto-resolving, check manually');
  }

  await db.prepare('ALTER TABLE media RENAME TO media__rebuild_old').run();
  await db.prepare(MEDIA_CREATE_SQL).run();

  // Every column referenced below (content_sha256 and on) was already
  // ALTERed onto the old table earlier in this same heal() pass — see the
  // MEDIA_COLUMNS loop above, which always runs first — so this rebuild
  // never has to guess at or drop that data.
  const statusCase = `CASE WHEN old.status IN (${LEGACY_STATUS_VALUES.map((v) => `'${v}'`).join(', ')}) THEN 'complete' ELSE old.status END`;
  await db.prepare(`
    INSERT INTO media (id, username, kind, mime, caption, original_size, chunk_size, chunk_count, manifest_sha256, status, created_at,
                        content_sha256, storage_media_id, compression, width, height, true_original_size, thumb_bytes, thumb_mime, shard,
                        archived_at)
    SELECT old.id, old.username, old.kind, old.mime,
           COALESCE(old.caption, ''),
           COALESCE(old.original_size, 0),
           COALESCE(old.chunk_size, 1500000),
           COALESCE(old.chunk_count, (SELECT COUNT(*) FROM media_chunks c WHERE c.media_id = old.id)),
           old.manifest_sha256,
           ${statusCase},
           old.created_at,
           old.content_sha256, old.storage_media_id, COALESCE(old.compression, 'gzip'),
           old.width, old.height, old.true_original_size, old.thumb_bytes, old.thumb_mime,
           COALESCE(old.shard, 'DB'),
           old.archived_at
    FROM media__rebuild_old AS old
  `).run();

  await db.prepare('DROP TABLE media__rebuild_old').run();
}

async function heal(db) {
  report = { ok: true, actions: [], errors: [] };

  await step('create tables', () => db.batch(CREATE.map((sql) => db.prepare(sql))));

  const userCols = await columnsOf(db, 'users').catch(() => new Set());
  if (userCols.size && !userCols.has('password_iters')) {
    await step('users.password_iters', () => db.prepare('ALTER TABLE users ADD COLUMN password_iters INTEGER NOT NULL DEFAULT 10000').run());
  }

  const cols = await columnsOf(db, 'media').catch(() => new Set());
  const added = new Set();
  for (const [name, def] of Object.entries(MEDIA_COLUMNS)) {
    if (cols.has(name)) continue;
    await step(`media.${name}`, async () => {
      await db.prepare(`ALTER TABLE media ADD COLUMN ${name} ${def}`).run();
      added.add(name);
    });
  }

  // media_chunks.size: the one column chunks.js now always writes (see its
  // header comment — no more dual INSERT paths). A table created before
  // this column existed gets it added with a safe default, then backfilled
  // from the actual stored bytes, so every row is correct, not just new ones.
  const chunkCols = await columnsOf(db, 'media_chunks').catch(() => new Set());
  if (chunkCols.size && !chunkCols.has('size')) {
    await step('media_chunks.size', () => db.prepare('ALTER TABLE media_chunks ADD COLUMN size INTEGER NOT NULL DEFAULT 0').run());
    await step('backfill media_chunks.size', () => db.prepare('UPDATE media_chunks SET size = length(bytes) WHERE size = 0').run());
  }

  await step('media indexes', () => db.batch(MEDIA_INDEXES.map((sql) => db.prepare(sql))));

  const commentCols = await columnsOf(db, 'comments').catch(() => new Set());
  if (commentCols.has('body') && !commentCols.has('text')) {
    await step('comments.body -> text', () => db.prepare('ALTER TABLE comments RENAME COLUMN body TO text').run());
  }

  const reactionCols = await columnsOf(db, 'reactions').catch(() => new Set());
  if (reactionCols.has('emoji')) {
    await step('reactions: drop legacy emoji column', () => db.prepare('ALTER TABLE reactions DROP COLUMN emoji').run());
  }

  await step('migrate legacy single-blob media (generation 1)', () => migrateLegacyBlobMedia(db));

  if (added.has('original_size') && cols.has('size')) {
    await step('copy size -> original_size', () => db.prepare('UPDATE media SET original_size = size WHERE original_size = 0').run());
  }
  if (added.has('manifest_sha256') && cols.has('manifest_hash')) {
    await step('copy manifest_hash', () => db.prepare('UPDATE media SET manifest_sha256 = manifest_hash WHERE manifest_sha256 IS NULL').run());
  }

  // Dead/duplicate legacy media columns: `size` and `manifest_hash` were
  // superseded by `original_size`/`manifest_sha256` (the app has written
  // only the new columns for a long time now — the copy steps above only
  // ever covered genuinely stale rows), and `thumbnail_of` was an unused
  // column from a design that never shipped (thumbnails live inline via
  // thumb_bytes/thumb_mime). Safe to drop once their replacements exist —
  // guarded by `cols` (the snapshot from before this pass) so a shard that
  // never had them (no legacy history) is a true no-op, never an error.
  if (cols.has('size') && cols.has('original_size')) {
    await step('copy any remaining size -> original_size', () => db.prepare(
      "UPDATE media SET original_size = size WHERE (original_size IS NULL OR original_size = 0) AND size IS NOT NULL"
    ).run());
    await step('drop media.size (legacy, superseded by original_size)', () => db.prepare('ALTER TABLE media DROP COLUMN size').run());
  }
  if (cols.has('manifest_hash') && cols.has('manifest_sha256')) {
    await step('copy any remaining manifest_hash -> manifest_sha256', () => db.prepare(
      'UPDATE media SET manifest_sha256 = manifest_hash WHERE manifest_sha256 IS NULL AND manifest_hash IS NOT NULL'
    ).run());
    await step('drop media.manifest_hash (legacy, superseded by manifest_sha256)', () => db.prepare('ALTER TABLE media DROP COLUMN manifest_hash').run());
  }
  if (cols.has('thumbnail_of')) {
    await step('drop media.thumbnail_of (dead column, never used)', () => db.prepare('ALTER TABLE media DROP COLUMN thumbnail_of').run());
  }

  if (added.has('chunk_count')) {
    await step('recount chunks', () => db.prepare('UPDATE media SET chunk_count = (SELECT COUNT(*) FROM media_chunks c WHERE c.media_id = media.id) WHERE chunk_count = 0').run());
  }
  if (added.has('created_at')) {
    await step('backfill created_at', () => db.prepare('UPDATE media SET created_at = CAST(strftime(\'%s\', \'now\') AS INTEGER) * 1000 WHERE created_at = 0').run());
  }

  if (await mediaCheckIsStale(db).catch(() => false)) {
    await step('rebuild media table (stale status CHECK)', () => rebuildMediaTable(db));
  }

  await step('normalise status', () => db.prepare(
    `UPDATE media SET status = 'complete' WHERE status IN (${LEGACY_STATUS_VALUES.map((v) => `'${v}'`).join(', ')})`
  ).run());
}

// heal() above runs a real batch of PRAGMA/SELECT/ALTER/UPDATE statements —
// cheap once, but Cloudflare Workers typically hands each request a fresh
// `env.DB` object, so the WeakMap below only ever catches repeat calls
// within the SAME request (several handlers in one invocation), never
// across requests. Without the KV gate below, every single request to the
// whole site — every feed load, every chunk of every upload — reran the
// full heal() pass, including a table scan in migrateLegacyBlobMedia(). On
// D1's free tier that burns through the daily row read/write quota fast
// (Cloudflare began enforcing that quota in September 2026 — queries past
// it fail outright, which is exactly the opaque "chunk N: server error"
// symptom a quota breach produces here, caught by safe()'s catch-all).
// Once a heal pass finishes clean, the KV flag lets every other isolate
// skip straight past heal() — zero D1 queries — for the TTL window. Only a
// genuinely new deploy (new columns, etc.) needs re-healing, and that can
// wait up to the TTL rather than re-running on literally every request.
const SCHEMA_HEALTHY_KEY = '__schema_healthy__';
const SCHEMA_HEALTHY_TTL_SECONDS = 3600; // 1 hour

// Bump this whenever heal() changes in a way that shouldn't wait out the
// TTL above (a new column a handler starts relying on immediately, a
// column drop like the one just below). It's folded into the cache key,
// so a new version is simply a different key — a "healthy" flag cached
// under the OLD version can never mask the new heal pass, which is
// exactly the incident the schema-version-cache tests guard against.
const SCHEMA_VERSION = 2;

// Scoped per shard binding name so healing one D1 database (e.g. the
// primary `DB`) can never mark a *different* shard database (e.g. `DB2`) as
// already healthy — each physical database needs its own heal pass and its
// own cache entry, even though they share the same schema and the same KV
// namespace to cache in.
function healthyKeyFor(shardName) {
  const base = `${SCHEMA_HEALTHY_KEY}:v${SCHEMA_VERSION}`;
  return shardName ? `${base}:${shardName}` : base;
}

async function kvGet(kv, key) {
  if (!kv) return null;
  try {
    return await kv.get(key);
  } catch {
    return null; // fail open — treat as "not cached", never as a reason to error
  }
}

async function kvPut(kv, key, value, opts) {
  if (!kv) return;
  try {
    await kv.put(key, value, opts);
  } catch { /* best-effort cache — a miss here just means next request re-heals */ }
}

export async function ensureSchema(db, kv, shardName, { force = false } = {}) {
  // Emergency escape hatch (see admin/reheal.js): force bypasses both the
  // in-isolate memoisation below and the KV "healthy" flag, so an admin can
  // recover a stuck shard immediately instead of waiting on the TTL.
  if (force) pendingByDb.delete(db);

  if (!pendingByDb.has(db)) {
    const healthyKey = healthyKeyFor(shardName);
    pendingByDb.set(db, (async () => {
      if (!force && await kvGet(kv, healthyKey)) {
        report = { ok: true, actions: ['skipped — healed recently (cached)'], errors: [] };
        return;
      }
      try {
        await heal(db);
      } catch (err) {
        report.ok = false;
        report.errors.push(String((err && err.message) || err));
      }
      if (report.ok && !report.errors.length) {
        await kvPut(kv, healthyKey, '1', { expirationTtl: SCHEMA_HEALTHY_TTL_SECONDS });
      }
    })());
  }
  return pendingByDb.get(db);
}

export function schemaReport() {
  return report;
}
