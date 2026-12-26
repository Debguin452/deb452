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

// How often (ms) a shard's measured byte usage is trusted before
// re-querying it — keeps "pick the shard with the most free space" from
// costing an extra SUM() query per database on every single upload.
// Keyed by the actual D1 binding object (WeakMap), not the shard's name
// string: in the Workers runtime a binding is the same object for the
// isolate's whole lifetime, so this caches correctly per-isolate across
// requests, and — just as importantly for tests — two different mock D1
// instances that both happen to be called "DB" never share a cache entry.
const USAGE_CACHE_MS = 60_000;
const usageCache = new WeakMap(); // db object -> { bytes, at }

async function measuredUsage(env, shardName) {
  const db = dbFor(env, shardName);
  const cached = usageCache.get(db);
  if (cached && Date.now() - cached.at < USAGE_CACHE_MS) return cached.bytes;
  const row = await db.prepare('SELECT COALESCE(SUM(size), 0) AS used FROM media_chunks').first();
  const bytes = row?.used || 0;
  usageCache.set(db, { bytes, at: Date.now() });
  return bytes;
}

// Space-aware shard selection: new uploads go to whichever configured shard
// currently holds the fewest actual bytes, not just blind round-robin — a
// database that's already closer to D1's 500MB Free-plan cap should get
// fewer new uploads than one that's nearly empty, regardless of how many
// *files* happen to be on each. Round-robin alone can't tell the difference
// between two small files and one huge video, so it doesn't actually even
// out free space the way this does.
export async function pickShard(env) {
  const shards = availableShards(env);
  if (shards.length <= 1) return shards[0] || PRIMARY_SHARD;

  try {
    const usages = await Promise.all(shards.map((name) => measuredUsage(env, name)));
    let best = 0;
    for (let i = 1; i < shards.length; i++) if (usages[i] < usages[best]) best = i;
    return shards[best];
  } catch {
    // Fail open to plain round-robin rather than blocking an upload —
    // worst case this one pick isn't perfectly space-balanced.
    return roundRobinShard(env, shards);
  }
}

async function roundRobinShard(env, shards) {
  const kv = env.RATE_LIMIT;
  let index = 0;
  if (kv) {
    try {
      const raw = await kv.get(SHARD_COUNTER_KEY);
      index = raw ? (Number(raw) + 1) % shards.length : 0;
      await kv.put(SHARD_COUNTER_KEY, String(index));
    } catch {
      index = 0;
    }
  }
  return shards[index];
}
