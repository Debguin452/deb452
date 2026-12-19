import { enforceRateLimit } from '../../_lib/ratelimit.js';
import { getUser, configError, json } from '../../_lib/auth.js';
import { MAX_CHUNKS, manifestHashOf } from '../../_lib/storage.js';

export async function onRequestPost({ request, env, params, ctx }) {
  const cfgErr = configError(env, { secrets: ['SESSION_SECRET'], bindings: ['DB', 'RATE_LIMIT'] });
  if (cfgErr) return cfgErr;

  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  // Was missing a rate limit entirely before — one complete call per upload
  // normally, but give retries room the same way the chunk endpoint does.
  const limited = await enforceRateLimit(request, env, { name: 'upload-complete', limit: 60, windowSeconds: 3600 });
  if (limited) return limited;

  const mediaId = Number(params.id);
  const media = await env.DB.prepare(
    "SELECT id, kind FROM media WHERE id = ? AND username = ? AND status = 'pending'"
  ).bind(mediaId, user).first();
  if (!media) return json({ error: 'no such pending upload' }, { status: 404 });

  const body = await request.json().catch(() => null);
  const claimedCount = Number(body?.chunkCount);
  const claimedManifest = (body?.manifestHash || '').toLowerCase();
  if (!Number.isInteger(claimedCount) || claimedCount < 1 || claimedCount > MAX_CHUNKS) {
    return json({ error: 'bad chunk count' }, { status: 400 });
  }

  const { results } = await env.DB.prepare(
    'SELECT idx, sha256, size FROM media_chunks WHERE media_id = ? ORDER BY idx'
  ).bind(mediaId).all();

  // Fails closed: every index 0..chunkCount-1 must be present exactly once,
  // and the manifest hash recomputed from what's actually stored must match
  // what the client claims — not just a count, the actual ordered hash chain.
  const ok = results.length === claimedCount
    && results.every((row, i) => row.idx === i)
    && claimedManifest === (await manifestHashOf(results.map((r) => r.sha256)));

  if (!ok) {
    // Never leave a half- or wrongly-verified file marked complete. Clean up
    // immediately so the quota doesn't carry orphaned chunks around.
    await env.DB.prepare('DELETE FROM media_chunks WHERE media_id = ?').bind(mediaId).run();
    await env.DB.prepare('DELETE FROM media WHERE id = ?').bind(mediaId).run();
    return json({ error: 'upload failed verification — please try again' }, { status: 409 });
  }

  const totalSize = results.reduce((sum, r) => sum + r.size, 0);
  const createdAt = Date.now();
  await env.DB.prepare(
    "UPDATE media SET size = ?, chunk_count = ?, manifest_hash = ?, status = 'complete', created_at = ? WHERE id = ?"
  ).bind(totalSize, claimedCount, claimedManifest, createdAt, mediaId).run();

  // Fire-and-forget notification via ntfy.sh — free, no account, no server to run.
  if (env.NTFY_TOPIC) {
    ctx.waitUntil(
      fetch(`https://ntfy.sh/${env.NTFY_TOPIC}`, {
        method: 'POST',
        body: `${user} just posted a ${media.kind}`,
        headers: { Title: 'deb452', Tags: 'camera_flash' },
      }).catch(() => {})
    );
  }

  return json({ id: mediaId, kind: media.kind, user, createdAt });
}
