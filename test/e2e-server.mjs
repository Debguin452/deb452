import http from 'node:http';
import { readdirSync, statSync, readFileSync, existsSync } from 'node:fs';
import { join, extname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { makeD1 } from './d1-mock.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

export const LIVE_SQL = `
CREATE TABLE users ( username TEXT PRIMARY KEY, password_hash TEXT NOT NULL, password_salt TEXT NOT NULL, created_at INTEGER NOT NULL , password_iters INTEGER NOT NULL DEFAULT 10000);
CREATE TABLE media ( id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL REFERENCES users(username), kind TEXT NOT NULL CHECK (kind IN ('image', 'video')), mime TEXT NOT NULL, size INTEGER NOT NULL DEFAULT 0, chunk_count INTEGER NOT NULL DEFAULT 0, manifest_hash TEXT, status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'complete')), created_at INTEGER NOT NULL , caption TEXT NOT NULL DEFAULT '', original_size INTEGER NOT NULL DEFAULT 0, chunk_size INTEGER NOT NULL DEFAULT 1500000, manifest_sha256 TEXT);
CREATE TABLE media_chunks ( media_id INTEGER NOT NULL REFERENCES media(id), idx INTEGER NOT NULL, sha256 TEXT NOT NULL, bytes BLOB NOT NULL, size INTEGER NOT NULL, PRIMARY KEY (media_id, idx) );
CREATE TABLE guestbook ( id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, message TEXT NOT NULL, created_at INTEGER NOT NULL );
CREATE TABLE invites ( code TEXT PRIMARY KEY, created_by TEXT NOT NULL REFERENCES users(username), created_at INTEGER NOT NULL, used_by TEXT, used_at INTEGER );
CREATE TABLE reactions ( media_id INTEGER NOT NULL REFERENCES media(id), username TEXT NOT NULL REFERENCES users(username), emoji TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (media_id, username) );
CREATE TABLE comments ( id INTEGER PRIMARY KEY AUTOINCREMENT, media_id INTEGER NOT NULL REFERENCES media(id), username TEXT NOT NULL REFERENCES users(username), body TEXT NOT NULL, created_at INTEGER NOT NULL );
`;

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };

function scanRoutes(dir, base = '') {
  const routes = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) { routes.push(...scanRoutes(full, `${base}/${name}`)); continue; }
    if (!name.endsWith('.js') || name.startsWith('_')) continue;
    const pattern = `${base}/${name.slice(0, -3)}`;
    routes.push({ file: full, segments: pattern.split('/').filter(Boolean) });
  }
  return routes;
}

function match(routes, pathname) {
  const parts = pathname.split('/').filter(Boolean);
  let best = null;
  for (const r of routes) {
    if (r.segments.length !== parts.length) continue;
    const params = {};
    let score = 0;
    const ok = r.segments.every((seg, i) => {
      if (seg.startsWith('[')) { params[seg.slice(1, -1)] = decodeURIComponent(parts[i]); return true; }
      if (seg === parts[i]) { score += 1; return true; }
      return false;
    });
    if (ok && (!best || score > best.score)) best = { r, params, score };
  }
  return best;
}

export async function startServer({ port = 0, live = true, dist = join(ROOT, 'dist'), country = 'IN' } = {}) {
  const db = makeD1(live ? LIVE_SQL : undefined);
  const kvStore = new Map();
  const env = {
    DB: db,
    SESSION_SECRET: 'e2e-secret-e2e-secret',
    INVITE_CODE: 'let-me-in',
    RATE_LIMIT: { async get(k) { return kvStore.get(k) ?? null; }, async put(k, v) { kvStore.set(k, v); } },
  };
  const routes = scanRoutes(join(ROOT, 'functions'));
  const middleware = await import(pathToFileURL(join(ROOT, 'functions/_middleware.js')).href);
  const modules = new Map();
  const background = [];
  const log = { pushes: [] };
  const delays = new Map();

  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (typeof url === 'string' && /fcm\.googleapis\.com|push\.services\.mozilla\.com/.test(url)) {
      log.pushes.push({ url, init });
      return new Response(null, { status: 201 });
    }
    return realFetch(url, init);
  };

  async function route(request) {
    const url = new URL(request.url);
    if (url.pathname === '/__delay') {
      delays.set(url.searchParams.get('path'), Number(url.searchParams.get('ms')) || 0);
      return new Response('ok');
    }
    const wait = delays.get(url.pathname);
    if (wait) await new Promise((r) => setTimeout(r, wait));
    const hit = match(routes, url.pathname);
    if (hit) {
      let mod = modules.get(hit.r.file);
      if (!mod) { mod = await import(pathToFileURL(hit.r.file).href); modules.set(hit.r.file, mod); }
      const fn = mod[`onRequest${request.method[0]}${request.method.slice(1).toLowerCase()}`] || mod.onRequest;
      if (!fn) return new Response('method not allowed', { status: 405 });
      return fn({ request, env, params: hit.params, waitUntil: (p) => background.push(p), data: {} });
    }
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    const file = join(dist, p);
    if (!file.startsWith(dist) || !existsSync(file) || statSync(file).isDirectory()) return new Response('not found', { status: 404 });
    return new Response(readFileSync(file), { headers: { 'content-type': MIME[extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' } });
  }

  const server = http.createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
      headers.set('cf-connecting-ip', '1.2.3.4');
      const request = new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : body, duplex: 'half' });
      Object.defineProperty(request, 'cf', { value: { country } });
      const response = await middleware.onRequest({ request, env, next: () => route(request), waitUntil: (p) => background.push(p) });
      const out = {};
      response.headers.forEach((v, k) => { out[k] = v; });
      const setCookie = response.headers.getSetCookie?.() || [];
      if (setCookie.length) out['set-cookie'] = setCookie;
      res.writeHead(response.status, out);
      if (!response.body) { res.end(); return; }
      const reader = response.body.getReader();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!res.write(value)) await new Promise((r) => res.once('drain', r));
      }
      res.end();
    } catch (err) {
      console.error('e2e-server error:', err);
      if (!res.headersSent) res.writeHead(500);
      res.end(String(err.message));
    }
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  return {
    port: server.address().port,
    db,
    env,
    log,
    settle: () => Promise.allSettled(background.splice(0)),
    close: () => { globalThis.fetch = realFetch; server.close(); },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const s = await startServer({ port: Number(process.env.PORT || 8790) });
  console.log(`e2e server on http://127.0.0.1:${s.port}`);
}
