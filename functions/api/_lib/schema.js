const CREATE = [
  `CREATE TABLE IF NOT EXISTS users (
    username TEXT PRIMARY KEY,
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    password_iters INTEGER NOT NULL DEFAULT 10000,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS media (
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
    created_at INTEGER NOT NULL
  )`,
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
  `CREATE TABLE IF NOT EXISTS guestbook (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    message TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_media_ready_id ON media (id DESC)',
  'CREATE INDEX IF NOT EXISTS idx_media_user ON media (username)',
  'CREATE INDEX IF NOT EXISTS idx_comments_media ON comments (media_id, id)',
  'CREATE INDEX IF NOT EXISTS idx_guestbook_created ON guestbook (id DESC)',
];

const MEDIA_COLUMNS = {
  kind: "TEXT NOT NULL DEFAULT 'image'",
  mime: "TEXT NOT NULL DEFAULT 'image/jpeg'",
  caption: "TEXT NOT NULL DEFAULT ''",
  original_size: 'INTEGER NOT NULL DEFAULT 0',
  chunk_size: 'INTEGER NOT NULL DEFAULT 1500000',
  chunk_count: 'INTEGER NOT NULL DEFAULT 1',
  manifest_sha256: 'TEXT',
  status: "TEXT NOT NULL DEFAULT 'complete'",
  created_at: 'INTEGER NOT NULL DEFAULT 0',
};

let pending = null;
let report = { ok: true, actions: [], errors: [] };

async function columnsOf(db, table) {
  const { results } = await db.prepare(`PRAGMA table_info(${table})`).all();
  return new Set(results.map((r) => r.name));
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

  if (added.has('original_size') && cols.has('size')) {
    await step('copy size -> original_size', () => db.prepare('UPDATE media SET original_size = size').run());
  }
  if (added.has('manifest_sha256') && cols.has('manifest_hash')) {
    await step('copy manifest_hash', () => db.prepare('UPDATE media SET manifest_sha256 = manifest_hash').run());
  }
  if (added.has('chunk_count')) {
    await step('recount chunks', () => db.prepare('UPDATE media SET chunk_count = (SELECT COUNT(*) FROM media_chunks c WHERE c.media_id = media.id)').run());
  }
  if (added.has('created_at')) {
    await step('backfill created_at', () => db.prepare('UPDATE media SET created_at = CAST(strftime(\'%s\', \'now\') AS INTEGER) * 1000 WHERE created_at = 0').run());
  }

  await step('normalise status', () => db.prepare("UPDATE media SET status = 'complete' WHERE status IN ('ready', 'completed', 'done', 'uploaded')").run());
}

export function ensureSchema(db) {
  if (!pending) pending = heal(db).catch((err) => {
    report.ok = false;
    report.errors.push(String((err && err.message) || err));
  });
  return pending;
}

export function schemaReport() {
  return report;
}
