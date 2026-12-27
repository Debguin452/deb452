import { getUser, isAdmin, json } from '../_lib/auth.js';
import { safe } from '../_lib/safe.js';
import { availableShards, dbFor } from '../_lib/shards.js';
import { ensureSchema, schemaReport } from '../_lib/schema.js';

// Emergency escape hatch: the normal path (functions/_middleware.js calling
// ensureSchema on every request) skips re-healing for up to an hour once a
// shard is marked "healthy" in KV, keyed by SCHEMA_VERSION (see schema.js).
// That's the right trade-off for D1's free-tier read/write quota, and
// bumping SCHEMA_VERSION on every schema change is supposed to make this
// endpoint unnecessary — but it exists so a stuck deploy can be recovered
// from immediately, by an admin, without waiting on a new deploy or the TTL.
export const onRequestPost = safe(async ({ request, env }) => {
  const user = await getUser(request, env);
  if (!user || !isAdmin(env, user)) return json({ error: 'admin only' }, { status: 403 });

  const reports = [];
  for (const shardName of availableShards(env)) {
    const db = dbFor(env, shardName);
    await ensureSchema(db, env.RATE_LIMIT, shardName, { force: true });
    reports.push({ shard: shardName, report: schemaReport() });
  }
  return json({ reheal: reports });
});
