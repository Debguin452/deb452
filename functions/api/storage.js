import { enforceRateLimit } from './_lib/ratelimit.js';
import { getUser, json } from './_lib/auth.js';
import { safe } from './_lib/safe.js';
import { availableShards, dbFor } from './_lib/shards.js';

// Real, measured usage only — never an invented number. media_chunks.size
// is summed directly from each configured shard; because a deduplicated
// post never gets its own media_chunks rows (only the storage owner does —
// see dedup.js), this total is already correctly deduplicated by
// construction, with no risk of double-counting shared media.
//
// The *cap* is a different story: Cloudflare doesn't expose a Worker-callable
// "how much of my D1 allowance is left" API, so the only way this app can
// know a total is if an admin tells it one (STORAGE_CAP_BYTES_PER_SHARD).
// Without that, this reports usage only and says so plainly, rather than
// asserting a total it can't verify.
export const onRequestGet = safe(async ({ request, env }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const limited = await enforceRateLimit(request, env, { name: 'storage-usage', limit: 60, windowSeconds: 60 });
  if (limited) return limited;

  const shardNames = availableShards(env);
  const shardUsages = await Promise.all(shardNames.map(async (name) => {
    const row = await dbFor(env, name).prepare('SELECT COALESCE(SUM(size), 0) AS used FROM media_chunks').first();
    return { name, usedBytes: row?.used || 0 };
  }));
  const usedBytes = shardUsages.reduce((sum, s) => sum + s.usedBytes, 0);

  const capPerShard = Number(env.STORAGE_CAP_BYTES_PER_SHARD);
  const hasCap = Number.isFinite(capPerShard) && capPerShard > 0;
  const totalCapBytes = hasCap ? capPerShard * shardNames.length : null;

  return json({
    usedBytes,
    shards: shardUsages,
    totalCapBytes,
    remainingBytes: hasCap ? Math.max(0, totalCapBytes - usedBytes) : null,
    percentUsed: hasCap ? Math.round((usedBytes / totalCapBytes) * 1000) / 10 : null,
    // true: totalCapBytes came from an admin-configured assumption about
    // Cloudflare's current Free-tier limit, not a value this app verified
    // against the account — the UI must show it as an estimate, not a fact.
    capIsEstimate: hasCap,
  });
});
