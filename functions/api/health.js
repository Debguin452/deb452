import { getUser, json } from './_lib/auth.js';
import { safe } from './_lib/safe.js';
import { schemaReport } from './_lib/schema.js';

export const onRequestGet = safe(async ({ request, env }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const [cols, statuses, broken, chunks] = await Promise.all([
    env.DB.prepare('PRAGMA table_info(media)').all(),
    env.DB.prepare('SELECT status, COUNT(*) AS n FROM media GROUP BY status').all(),
    env.DB.prepare(
      "SELECT m.id, m.chunk_count, (SELECT COUNT(*) FROM media_chunks c WHERE c.media_id = m.id) AS have FROM media m WHERE m.status = 'complete' AND have != m.chunk_count LIMIT 20"
    ).all(),
    env.DB.prepare('SELECT COUNT(*) AS n FROM media_chunks').first(),
  ]);

  return json({
    user,
    schema: schemaReport(),
    mediaColumns: cols.results.map((c) => c.name),
    statuses: Object.fromEntries(statuses.results.map((r) => [r.status, r.n])),
    chunkRows: chunks.n,
    readyButIncomplete: broken.results,
  });
});
