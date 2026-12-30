import { enforceRateLimit } from './_lib/ratelimit.js';
import { getUser, json } from './_lib/auth.js';
import { safe } from './_lib/safe.js';
import { loadFavoriteIds } from './_lib/collections.js';

const PAGE_SIZE = 12;
const TARGET_BUFFER_SIZE = PAGE_SIZE * 2;
const RECENCY_HALF_LIFE_HOURS = 30;
const MAX_CONSECUTIVE_SAME_AUTHOR = 2;

export function encodeFeedCursor(state) {
  return btoa(JSON.stringify(state)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeFeedCursor(raw) {
  if (!raw) return { before: null, pending: [], exhausted: false };
  try {
    const b64 = raw.replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64.length % 4 ? '='.repeat(4 - (b64.length % 4)) : '';
    const state = JSON.parse(atob(b64 + pad));
    return {
      before: Number.isFinite(state.b) ? state.b : null,
      pending: Array.isArray(state.p) ? state.p.filter((n) => Number.isFinite(n)) : [],
      exhausted: !!state.x,
    };
  } catch {
    const legacyBeforeId = Number(raw);
    return { before: Number.isFinite(legacyBeforeId) ? legacyBeforeId : null, pending: [], exhausted: false };
  }
}

function stableDailyJitter(id, daySalt) {
  let hash = 2166136261;
  const input = `${id}:${daySalt}`;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) / 4294967295;
}

function rankingScore(row, loveCount, commentCount, authorIsFamiliar, now, daySalt) {
  const ageHours = Math.max(0, (now - row.created_at) / 3600000);
  const recencyScore = 100 * (0.5 ** (ageHours / RECENCY_HALF_LIFE_HOURS));
  const engagementVelocityDamp = Math.sqrt(ageHours / 24 + 1);
  const engagementScore = (16 * Math.log1p(loveCount) + 24 * Math.log1p(commentCount)) / engagementVelocityDamp;
  const relationshipScore = authorIsFamiliar ? 14 : 0;
  const discoveryScore = (stableDailyJitter(row.id, daySalt) - 0.5) * 10;
  return recencyScore + engagementScore + relationshipScore + discoveryScore;
}

function diversifyByAuthor(rankedRows) {
  const remaining = rankedRows.slice();
  const ordered = [];
  while (remaining.length) {
    const lastAuthor = ordered.length ? ordered[ordered.length - 1].username : null;
    const onStreak = ordered.length >= MAX_CONSECUTIVE_SAME_AUTHOR
      && ordered.slice(-MAX_CONSECUTIVE_SAME_AUTHOR).every((row) => row.username === lastAuthor);
    let pickIndex = 0;
    if (onStreak) {
      const altIndex = remaining.findIndex((row) => row.username !== lastAuthor);
      if (altIndex !== -1) pickIndex = altIndex;
    }
    ordered.push(remaining.splice(pickIndex, 1)[0]);
  }
  return ordered;
}

async function loadEngagementStats(env, user, ids) {
  const placeholders = ids.map(() => '?').join(',');
  const [{ results: loveRows }, { results: myLoveRows }, { results: commentCountRows }, { results: albumRows }, favoriteIds] = await Promise.all([
    env.DB.prepare(`SELECT media_id, COUNT(*) AS c FROM reactions WHERE media_id IN (${placeholders}) GROUP BY media_id`).bind(...ids).all(),
    env.DB.prepare(`SELECT media_id FROM reactions WHERE username = ? AND media_id IN (${placeholders})`).bind(user, ...ids).all(),
    env.DB.prepare(`SELECT media_id, COUNT(*) AS c FROM comments WHERE media_id IN (${placeholders}) GROUP BY media_id`).bind(...ids).all(),
    env.DB.prepare(
      `SELECT p.media_id, a.id AS album_id, a.name AS album_name FROM album_posts p
         JOIN albums a ON a.id = p.album_id WHERE p.media_id IN (${placeholders})`
    ).bind(...ids).all(),
    loadFavoriteIds(env, user, ids),
  ]);
  const albums = {};
  for (const r of albumRows) (albums[r.media_id] ??= []).push({ id: r.album_id, name: r.album_name });
  return {
    loveCount: Object.fromEntries(loveRows.map((r) => [r.media_id, r.c])),
    myLove: new Set(myLoveRows.map((r) => r.media_id)),
    commentCount: Object.fromEntries(commentCountRows.map((r) => [r.media_id, r.c])),
    albums,
    favoriteIds,
  };
}

function toFeedItem(row, stats) {
  return {
    id: row.id,
    user: row.username,
    kind: row.kind,
    caption: row.caption,
    createdAt: row.created_at,
    loveCount: stats.loveCount[row.id] || 0,
    loved: stats.myLove.has(row.id),
    commentCount: stats.commentCount[row.id] || 0,
    width: row.width ?? null,
    height: row.height ?? null,
    displaySize: row.original_size ?? null,
    trueOriginalSize: row.true_original_size ?? null,
    albums: stats.albums[row.id] || [],
    saved: stats.favoriteIds ? stats.favoriteIds.has(row.id) : false,
  };
}

export { loadEngagementStats, toFeedItem };

export async function chronologicalPage(env, user, { cursor, filterUser, filterMonth, archivedOnly, excludeUser }) {
  const clauses = ["status = 'complete'", archivedOnly ? 'archived_at IS NOT NULL' : 'archived_at IS NULL'];
  const args = [];
  if (filterUser) { clauses.push('username = ?'); args.push(filterUser); }
  else if (excludeUser) { clauses.push('username != ?'); args.push(excludeUser); }
  if (filterMonth && /^\d{4}-\d{2}$/.test(filterMonth)) {
    clauses.push("strftime('%Y-%m', created_at / 1000, 'unixepoch') = ?");
    args.push(filterMonth);
  }
  if (cursor) { clauses.push('id < ?'); args.push(Number(cursor)); }

  const sql = `SELECT id, username, kind, caption, created_at, width, height, original_size, true_original_size FROM media WHERE ${clauses.join(' AND ')} ORDER BY id DESC LIMIT ?`;
  const { results } = await env.DB.prepare(sql).bind(...args, PAGE_SIZE).all();
  if (!results.length) return { items: [], nextCursor: null };

  const stats = await loadEngagementStats(env, user, results.map((r) => r.id));
  const items = results.map((r) => toFeedItem(r, stats));
  const nextCursor = items.length === PAGE_SIZE ? String(items[items.length - 1].id) : null;
  return { items, nextCursor };
}

export async function rankedPage(env, user, cursorRaw, { excludeUser, seed } = {}) {
  const { before, pending: pendingIds, exhausted: wasExhausted } = decodeFeedCursor(cursorRaw);
  const needed = wasExhausted ? 0 : Math.max(0, TARGET_BUFFER_SIZE - pendingIds.length);

  let freshRows = [];
  let nextBefore = before;
  let exhausted = wasExhausted;
  if (needed > 0) {
    const clauses = ["status = 'complete'", 'archived_at IS NULL'];
    const args = [];
    if (nextBefore !== null) { clauses.push('id < ?'); args.push(nextBefore); }
    if (excludeUser) { clauses.push('username != ?'); args.push(excludeUser); }
    const sql = `SELECT id, username, kind, caption, created_at, width, height, original_size, true_original_size FROM media WHERE ${clauses.join(' AND ')} ORDER BY id DESC LIMIT ?`;
    const { results } = await env.DB.prepare(sql).bind(...args, needed).all();
    freshRows = results;
    if (freshRows.length < needed) exhausted = true;
    if (freshRows.length) nextBefore = freshRows[freshRows.length - 1].id;
  }

  let pendingRows = [];
  if (pendingIds.length) {
    const placeholders = pendingIds.map(() => '?').join(',');
    const excludeClause = excludeUser ? ' AND username != ?' : '';
    const { results } = await env.DB.prepare(
      `SELECT id, username, kind, caption, created_at, width, height, original_size, true_original_size FROM media
       WHERE id IN (${placeholders}) AND status = 'complete' AND archived_at IS NULL${excludeClause}`,
    ).bind(...pendingIds, ...(excludeUser ? [excludeUser] : [])).all();
    pendingRows = results;
  }

  const candidates = [...pendingRows, ...freshRows];
  if (!candidates.length) return { items: [], nextCursor: null };

  const ids = candidates.map((r) => r.id);
  const stats = await loadEngagementStats(env, user, ids);

  const authors = [...new Set(candidates.map((r) => r.username))];
  let familiarAuthors = new Set();
  if (authors.length) {
    const placeholders = authors.map(() => '?').join(',');
    const { results } = await env.DB.prepare(
      `SELECT DISTINCT m.username AS author FROM media m WHERE m.username IN (${placeholders}) AND (
         EXISTS (SELECT 1 FROM reactions r WHERE r.media_id = m.id AND r.username = ?)
         OR EXISTS (SELECT 1 FROM comments c WHERE c.media_id = m.id AND c.username = ?)
       )`,
    ).bind(...authors, user, user).all();
    familiarAuthors = new Set(results.map((r) => r.author));
  }

  const now = Date.now();
  // A client-supplied seed (one generated fresh each time the app opens, see
  // app.js) reshuffles the discovery jitter for that whole session — scroll
  // as much as you like and the order stays put, but close and reopen the
  // app and it deals the deck again. Older clients (or anything hitting this
  // endpoint directly) that don't send one fall back to a once-a-day salt so
  // the feed still isn't static.
  const shuffleSalt = seed || new Date().toISOString().slice(0, 10);
  const ranked = candidates
    .map((row) => ({
      ...row,
      _score: rankingScore(
        row,
        stats.loveCount[row.id] || 0,
        stats.commentCount[row.id] || 0,
        familiarAuthors.has(row.username),
        now,
        shuffleSalt,
      ),
    }))
    .sort((a, b) => b._score - a._score);

  const diversified = diversifyByAuthor(ranked);
  const pageRows = diversified.slice(0, PAGE_SIZE);
  const leftoverIds = diversified.slice(PAGE_SIZE, PAGE_SIZE + TARGET_BUFFER_SIZE).map((row) => row.id);

  const items = pageRows.map((r) => toFeedItem(r, stats));
  const nextCursor = (leftoverIds.length === 0 && exhausted)
    ? null
    : encodeFeedCursor({ b: nextBefore, p: leftoverIds, x: exhausted });

  return { items, nextCursor };
}

export const onRequestGet = safe(async ({ request, env }) => {
  const user = await getUser(request, env);
  if (!user) return json({ error: 'sign in required' }, { status: 401 });

  const limited = await enforceRateLimit(request, env, { name: 'photos', limit: 120, windowSeconds: 60 });
  if (limited) return limited;

  const url = new URL(request.url);
  const singleId = url.searchParams.get('id');
  if (singleId !== null) {
    const id = Number(singleId);
    if (!Number.isInteger(id)) return json({ error: 'bad id' }, { status: 400 });
    const row = await env.DB.prepare("SELECT id, username, kind, caption, created_at, width, height, original_size, true_original_size FROM media WHERE id = ? AND status = 'complete'").bind(id).first();
    if (!row) return json({ error: 'post not found' }, { status: 404 });
    return json({ item: toFeedItem(row, await loadEngagementStats(env, user, [id])) });
  }
  const cursor = url.searchParams.get('cursor');
  const filterUser = url.searchParams.get('user');
  const filterMonth = url.searchParams.get('month');
  const archivedOnly = url.searchParams.get('archived') === '1';
  // Your archive is yours alone — never usable to browse someone else's.
  if (archivedOnly && filterUser !== user) return json({ error: 'can only view your own archive' }, { status: 403 });

  const page = (filterUser || filterMonth || archivedOnly)
    ? await chronologicalPage(env, user, { cursor, filterUser, filterMonth, archivedOnly })
    : await rankedPage(env, user, cursor, { seed: url.searchParams.get('seed') || null });

  return json(page);
});
