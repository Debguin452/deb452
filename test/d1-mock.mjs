import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const schemaSql = readFileSync(path.join(__dirname, '..', 'schema.sql'), 'utf8');

// Real Cloudflare D1 accepts a raw ArrayBuffer for a BLOB parameter; Node's
// built-in node:sqlite (used here to mock D1 for tests) does not — it wants
// a Buffer/Uint8Array. Normalise at bind time so tests can bind exactly what
// production code binds (request.arrayBuffer()) without every test needing
// to know about this mock-only quirk.
function normalizeBindArg(value) {
  return value instanceof ArrayBuffer ? Buffer.from(value) : value;
}

function wrapStatement(db, sql) {
  let boundArgs = [];
  const api = {
    bind(...args) {
      boundArgs = args.map(normalizeBindArg);
      return api;
    },
    async run() {
      const stmt = db.prepare(sql);
      const info = stmt.run(...boundArgs);
      return { success: true, meta: { last_row_id: Number(info.lastInsertRowid) } };
    },
    async first() {
      const stmt = db.prepare(sql);
      const row = stmt.get(...boundArgs);
      return row === undefined ? null : row;
    },
    async all() {
      const stmt = db.prepare(sql);
      const results = stmt.all(...boundArgs);
      return { results };
    },
  };
  return api;
}

export const currentSchemaSql = schemaSql;

// bootstrapSql lets a test start from an arbitrary (e.g. historical) schema
// instead of the current one, to exercise the self-healing migration logic
// in functions/api/_lib/schema.js against real past shapes.
export function makeD1(bootstrapSql = schemaSql) {
  const db = new DatabaseSync(':memory:');
  // Node's node:sqlite turns foreign_keys ON by default; real Cloudflare D1
  // does not enforce FK constraints unless a query explicitly does `PRAGMA
  // foreign_keys = ON` (this app never does). Without this, media_chunks'
  // `REFERENCES media(id)` would reject a sharded chunk row in this mock —
  // its parent media row only really exists in the primary shard's
  // database, not in a secondary shard's (mostly-empty) `media` table —
  // even though the equivalent insert is fine against real D1.
  db.exec('PRAGMA foreign_keys = OFF');
  if (bootstrapSql) db.exec(bootstrapSql);
  return {
    _raw: db,
    prepare(sql) {
      return wrapStatement(db, sql);
    },
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };
}
