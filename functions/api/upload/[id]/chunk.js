import { enforceRateLimit } from '../../_lib/ratelimit.js';
import { getUser, configError, json } from '../../_lib/auth.js';
import { CHUNK_BYTES, MAX_CHUNKS, sha256Hex } from '../../_lib/storage.js';

export async function onRequestPost({ request, env, params }) {
  const cfgErr = configError(env, { secrets: ['SESSION_SECRET'], bindings: ['DB', 'RATE_LIMIT'] });
  if (cfgErr) return cfgErr;

  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  // A big upload is a few hundred chunks, plus retries — give this its own,
  // much wider budget than the other per-endpoint limits.
  const limited = await enforceRateLimit(request, env, { name: 'upload-chunk', limit: 1200, windowSeconds: 3600 });
  if (limited) return limited;

  const mediaId = Number(params.id);
  const idx = Number(request.headers.get('x-chunk-index'));
  const claimedHash = (request.headers.get('x-chunk-hash') || '').toLowerCase();
  if (!Number.isInteger(idx) || idx < 0 || idx >= MAX_CHUNKS) {
    return json({ error: 'bad chunk index' }, { status: 400 });
  }
  if (!/^[0-9a-f]{64}$/.test(claimedHash)) {
    return json({ error: 'missing or malformed chunk hash' }, { status: 400 });
  }

  const media = await env.DB.prepare(
    "SELECT id FROM media WHERE id = ? AND username = ? AND status = 'pending'"
  ).bind(mediaId, user).first();
  if (!media) return json({ error: 'no such pending upload' }, { status: 404 });

  const bytes = await request.arrayBuffer();
  if (!bytes.byteLength || bytes.byteLength > CHUNK_BYTES) {
    return json({ error: 'bad chunk size' }, { status: 400 });
  }

  // Re-hash on arrival and reject on mismatch — corruption or a dropped byte
  // in transit never gets a chance to pass as a good chunk.
  const actualHash = await sha256Hex(bytes);
  if (actualHash !== claimedHash) {
    return json({ error: 'chunk hash mismatch' }, { status: 409 });
  }

  // INSERT OR REPLACE: a client retry of the same index after a network blip
  // just overwrites, rather than erroring or duplicating.
  await env.DB.prepare(
    'INSERT OR REPLACE INTO media_chunks (media_id, idx, sha256, bytes, size) VALUES (?, ?, ?, ?, ?)'
  ).bind(mediaId, idx, actualHash, bytes, bytes.byteLength).run();

  return json({ ok: true, idx });
}
