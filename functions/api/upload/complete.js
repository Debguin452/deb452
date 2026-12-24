import { enforceRateLimit } from '../_lib/ratelimit.js';
import { getUser, json } from '../_lib/auth.js';
import { safe } from '../_lib/safe.js';
import { notifyUsers, otherMembersWithSubscriptions, runInBackground } from '../_lib/push.js';
import { dbFor } from '../_lib/shards.js';

async function sha256HexOfText(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const onRequestPost = safe(async ({ request, env, waitUntil }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const limited = await enforceRateLimit(request, env, { name: 'upload-complete', limit: 40, windowSeconds: 3600 });
  if (limited) return limited;

  const body = await request.json().catch(() => null);
  const mediaId = Number(body?.mediaId);
  const clientManifest = String(body?.manifestSha256 || '');
  // The compression actually used to produce the chunks just uploaded —
  // chosen by the client after benchmarking (see app.js): gzip only when it
  // measurably shrank the already-WebP-encoded bytes. Defaults to 'gzip'
  // for any older client that doesn't send it, matching what every chunk
  // route always did before this field existed.
  const compression = body?.compression === 'none' ? 'none' : 'gzip';
  const width = Number.isInteger(body?.width) ? body.width : null;
  const height = Number.isInteger(body?.height) ? body.height : null;
  const trueOriginalSize = Number.isInteger(body?.trueOriginalSize) ? body.trueOriginalSize : null;
  if (!Number.isInteger(mediaId)) return json({ error: 'missing mediaId' }, { status: 400 });

  const media = await env.DB.prepare('SELECT username, status, chunk_count, kind, caption, shard FROM media WHERE id = ?')
    .bind(mediaId).first();
  if (!media) return json({ error: 'unknown upload' }, { status: 404 });
  if (media.username !== user) return json({ error: 'not your upload' }, { status: 403 });
  if (media.status === 'complete') return json({ ok: true, id: mediaId }); // idempotent

  // One query, hashes only (tiny) — fine within D1's 50MB-per-query cap even
  // for the max chunk count we allow. Chunks live on whichever shard this
  // post was assigned at init time (see _lib/shards.js).
  const { results } = await dbFor(env, media.shard).prepare('SELECT idx, sha256 FROM media_chunks WHERE media_id = ? ORDER BY idx')
    .bind(mediaId).all();

  if (results.length !== media.chunk_count) {
    return json({ error: `incomplete — have ${results.length}/${media.chunk_count} chunks, retry missing ones` }, { status: 409 });
  }
  for (let i = 0; i < results.length; i++) {
    if (results[i].idx !== i) return json({ error: `chunk sequence gap at ${i}` }, { status: 409 });
  }

  const serverManifest = await sha256HexOfText(results.map((r) => r.sha256).join(','));
  if (clientManifest && clientManifest !== serverManifest) {
    return json({ error: 'manifest mismatch — upload is corrupted, please retry' }, { status: 409 });
  }

  await env.DB.prepare(
    `UPDATE media SET status = 'complete', manifest_sha256 = ?, compression = ?, width = ?, height = ?, true_original_size = ?
     WHERE id = ?`
  ).bind(serverManifest, compression, width, height, trueOriginalSize, mediaId).run();

  runInBackground(waitUntil, (async () => {
    const targets = await otherMembersWithSubscriptions(env.DB, media.username);
    await notifyUsers(env, targets, {
      title: `${media.username} shared a ${media.kind === 'video' ? 'video' : 'photo'}`,
      body: media.caption || 'Tap to take a look',
      tag: `post-${mediaId}`,
      url: `/#/p/${mediaId}`,
      mediaId,
      type: 'post',
    }, { pref: 'posts', topic: `post-${mediaId}` });
  })());

  return json({ ok: true, id: mediaId });
});
