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
  // Cloudflare D1 enforces foreign keys, so the mock does too. (An earlier
  // version turned this off to make a sharding test pass, which hid a real
  // production failure: chunk inserts on the second database were rejected.)
  db.exec('PRAGMA foreign_keys = ON');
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
