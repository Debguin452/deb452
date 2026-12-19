import { enforceRateLimit } from '../_lib/ratelimit.js';
import { getUser, configError, json } from '../_lib/auth.js';
import { DOWNLOAD_BATCH } from '../_lib/storage.js';

export async function onRequestGet({ request, env, params }) {
  const cfgErr = configError(env, { secrets: ['SESSION_SECRET'], bindings: ['DB', 'RATE_LIMIT'] });
  if (cfgErr) return cfgErr;

  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  // skipGlobal: the browser fires one of these per rendered thumbnail/video,
  // so a single gallery page view can mean dozens of calls — halving the KV
  // writes here matters a lot more than it does on endpoints a person
  // explicitly triggers once at a time.
  const limited = await enforceRateLimit(request, env, { name: 'media', limit: 300, windowSeconds: 60, skipGlobal: true });
  if (limited) return limited;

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
      'cache-control': 'private, max-age=31536000, immutable',
    },
  });
}
