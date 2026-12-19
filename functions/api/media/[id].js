import { enforceRateLimit } from '../_lib/ratelimit.js';
import { getUser, configError, json } from '../_lib/auth.js';
import { DOWNLOAD_BATCH } from '../_lib/storage.js';

export async function onRequestGet({ request, env, params }) {
  const cfgErr = configError(env, { secrets: ['SESSION_SECRET'], bindings: ['DB', 'RATE_LIMIT'] });
  if (cfgErr) return cfgErr;

  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const limited = await enforceRateLimit(request, env, { name: 'media', limit: 300, windowSeconds: 60 });
  if (limited) return limited;

  const dest = request.headers.get('sec-fetch-dest');
  const site = request.headers.get('sec-fetch-site');
  if ((dest && !['image', 'video', 'empty'].includes(dest)) || (site && site !== 'same-origin')) {
    return new Response('forbidden', { status: 403 });
  }

  const id = Number(params.id);
  const media = await env.DB.prepare(
    "SELECT mime, chunk_count FROM media WHERE id = ? AND status = 'complete'"
  ).bind(id).first();
  if (!media) return new Response('not found', { status: 404 });

  const total = media.chunk_count;
  const { readable, writable } = new TransformStream();
  const out = writable.getWriter();

  // Read chunks back in batches (DOWNLOAD_BATCH at a time, oldest-safe for
  // D1's 50MB/query cap and the 50-subrequest/invocation cap) and pipe them
  // through one continuous DecompressionStream, so the response streams out
  // instead of ever buffering the whole file in the Worker's memory.
  (async () => {
    const ds = new DecompressionStream('gzip');
    const dsWriter = ds.writable.getWriter();
    const pump = (async () => {
      const reader = ds.readable.getReader();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        await out.write(value);
      }
    })();

    for (let start = 0; start < total; start += DOWNLOAD_BATCH) {
      const end = Math.min(start + DOWNLOAD_BATCH, total);
      const { results } = await env.DB.prepare(
        'SELECT bytes FROM media_chunks WHERE media_id = ? AND idx >= ? AND idx < ? ORDER BY idx'
      ).bind(id, start, end).all();
      for (const row of results) {
        await dsWriter.write(new Uint8Array(row.bytes));
      }
    }
    await dsWriter.close();
    await pump;
    await out.close();
  })().catch((err) => out.abort(err));

  return new Response(readable, {
    headers: {
      'content-type': media.mime,
      'cache-control': 'private, max-age=86400',
    },
  });
}

export async function onRequestDelete({ request, env, params }) {
  const cfgErr = configError(env, { secrets: ['SESSION_SECRET'], bindings: ['DB'] });
  if (cfgErr) return cfgErr;
  const user = await getUser(request, env);
  if (!user) return json({ error: 'Please sign in again.' }, { status: 401 });

  const id = Number(params.id);
  const row = await env.DB.prepare('SELECT username FROM media WHERE id = ?').bind(id).first();
  if (!row) return json({ ok: true });
  if (row.username !== user) return json({ error: 'You can only delete your own posts.' }, { status: 403 });

  await env.DB.batch([
    env.DB.prepare('DELETE FROM reactions WHERE media_id = ?').bind(id),
    env.DB.prepare('DELETE FROM comments WHERE media_id = ?').bind(id),
    env.DB.prepare('DELETE FROM media_chunks WHERE media_id = ?').bind(id),
    env.DB.prepare('DELETE FROM media WHERE id = ?').bind(id),
  ]);
  return json({ ok: true });
}

export async function onRequestPatch({ request, env, params }) {
  const cfgErr = configError(env, { secrets: ['SESSION_SECRET'], bindings: ['DB'] });
  if (cfgErr) return cfgErr;
  const user = await getUser(request, env);
  if (!user) return json({ error: 'Please sign in again.' }, { status: 401 });

  const id = Number(params.id);
  const caption = String((await request.json().catch(() => null))?.caption ?? '').trim().slice(0, 300);
  const row = await env.DB.prepare('SELECT username FROM media WHERE id = ?').bind(id).first();
  if (!row) return json({ error: 'This post no longer exists.' }, { status: 404 });
  if (row.username !== user) return json({ error: 'Only the person who posted can edit the caption.' }, { status: 403 });
  await env.DB.prepare('UPDATE media SET caption = ? WHERE id = ?').bind(caption, id).run();
  return json({ caption });
}
