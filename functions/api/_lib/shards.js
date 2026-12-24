// --- Multi-D1 sharding for media_chunks storage ---
//
// D1's Free plan caps each individual database at 500MB and gives each
// database its own separate daily read/write quota (see
// https://developers.cloudflare.com/d1/platform/limits/ — "Maximum database
// size: 500 MB (Free)"; "Maximum storage per account: 5 GB (Free)" across up
// to 10 databases). A single database can only ever hold 500MB no matter how
// many are configured on the account, so the way to actually use more of
// that 5GB ceiling — and to stop one database's daily quota from capping the
// whole site's upload throughput — is to spread the actual photo/video BYTES
// across more than one database.
//
// Only `media_chunks` (the real storage — see schema.js) is sharded. Every
// other table (users, media, reactions, comments) still only lives for real
// in the primary `DB` binding; `media.shard` just records which bound D1
// database holds a given post's chunk rows, chosen once at upload time.
// `ensureSchema` still creates the FULL schema (not just media_chunks) in
// every shard binding, purely so the existing self-healing logic can run
// against each one uniformly — the extra empty tables in a secondary shard
// are harmless.
//
// `media_chunks.media_id REFERENCES media(id)` is unaffected by this in
// practice: D1/SQLite never enforces foreign keys unless `PRAGMA
// foreign_keys` is turned on, which this app never does, so that reference
// was already just documentation, not an enforced constraint, before
// sharding existed.
//
// Add a shard by (1) binding a new D1 database in wrangler.toml under a new
// name, and (2) adding that name to SHARD_BINDINGS below. Existing posts are
// never moved between shards; this only affects where NEW posts' chunks go.
export const SHARD_BINDINGS = ['DB', 'DB2'];

// The binding every pre-sharding post's chunks live in, and the fallback
// whenever a `media.shard` value doesn't resolve to a currently-bound shard
// (e.g. a shard binding was removed from wrangler.toml after being used).
export const PRIMARY_SHARD = 'DB';

const SHARD_COUNTER_KEY = '__shard_rr__';

// Shards actually bound in this environment, in a stable order. A shard
// listed in SHARD_BINDINGS but not present in env (not yet added to
// wrangler.toml, or removed) is simply skipped rather than erroring — this
// makes rolling a new shard in or out purely additive.
export function availableShards(env) {
  return SHARD_BINDINGS.filter((name) => env[name]);
}

// Resolve a shard name (from `media.shard`) to its D1 binding, falling back
// to the primary if that binding isn't configured in this environment.
export function dbFor(env, shardName) {
  return env[shardName] || env.DB;
}

// Round-robin shard selection for new uploads, KV-backed so the counter is
// shared across the many separate Worker isolates that handle concurrent
// uploads (a plain in-memory counter would reset per-isolate and barely
// balance anything). Fails open to the primary shard if KV is unavailable
// or only one shard is configured — never blocks an upload over this.
export async function pickShard(env) {
  const shards = availableShards(env);
  if (shards.length <= 1) return shards[0] || PRIMARY_SHARD;

  const kv = env.RATE_LIMIT;
  let index = 0;
  if (kv) {
    try {
      const raw = await kv.get(SHARD_COUNTER_KEY);
      index = raw ? (Number(raw) + 1) % shards.length : 0;
      await kv.put(SHARD_COUNTER_KEY, String(index));
    } catch {
      index = 0; // fail open — worst case this one pick isn't perfectly balanced
    }
  }
  return shards[index];
}
