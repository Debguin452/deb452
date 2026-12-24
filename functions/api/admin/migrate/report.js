import { getUser, isAdmin, json } from '../../_lib/auth.js';
import { safe } from '../../_lib/safe.js';

// The migration-completion report the project asked for: real counts and
// real byte sums from the database at the moment it's requested — nothing
// here is estimated or remembered from an earlier run.
export const onRequestGet = safe(async ({ request, env }) => {
  const user = await getUser(request, env);
  if (!user || !isAdmin(env, user)) return json({ error: 'admin only' }, { status: 403 });

  const totals = await env.DB.prepare(
    `SELECT
       COUNT(*) AS total_images,
       SUM(CASE WHEN mime = 'image/webp' THEN 1 ELSE 0 END) AS migrated_images,
       SUM(CASE WHEN mime != 'image/webp' AND storage_media_id IS NULL THEN 1 ELSE 0 END) AS legacy_owners_remaining,
       SUM(CASE WHEN mime != 'image/webp' THEN 1 ELSE 0 END) AS legacy_rows_remaining,
       SUM(COALESCE(true_original_size, original_size)) AS original_bytes_total,
       SUM(CASE WHEN mime = 'image/webp' THEN original_size ELSE COALESCE(true_original_size, original_size) END) AS current_bytes_total
     FROM media WHERE kind = 'image' AND status = 'complete'`
  ).first();

  const staging = await env.DB.prepare('SELECT COUNT(DISTINCT media_id) AS c FROM media_migration_staging').first();

  const originalBytes = totals.original_bytes_total || 0;
  const currentBytes = totals.current_bytes_total || 0;
  const savedBytes = Math.max(0, originalBytes - currentBytes);

  return json({
    totalImages: totals.total_images || 0,
    migratedImages: totals.migrated_images || 0,
    legacyOwnersRemaining: totals.legacy_owners_remaining || 0,
    legacyRowsRemaining: totals.legacy_rows_remaining || 0,
    inProgressStaged: staging.c || 0,
    originalStorageBytes: originalBytes,
    currentStorageBytes: currentBytes,
    savedBytes,
    savedPercent: originalBytes ? Math.round((savedBytes / originalBytes) * 1000) / 10 : 0,
    complete: (totals.legacy_rows_remaining || 0) === 0,
  });
});
