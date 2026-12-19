// Site-wide guard. Cloudflare Pages routes EVERY request — static files
// included — through functions/_middleware.js first when one exists, so this
// is the one place that can actually ban an IP from the whole site, not just
// one API route.
//
// Two triggers, both instant and both written to the same free RATE_LIMIT KV
// namespace the rest of the app already uses (key ban:<ip>, long TTL — no new
// binding needed):
//   1. a request for a path with zero legitimate reason to exist here —
//      .env, .git/config, wp-login.php, id_rsa, etc. Banned on the first hit.
//   2. an IP racking up a lot of 404s in a short window — banned after a
//      threshold, to catch anything not on the explicit list below (a
//      scanner trying hundreds of random paths, for instance).
//
// Every response to a banned (or newly-banned) IP is a bare 404 — same as a
// path that was never there — so a scanner gets no signal it's been singled
// out, just a site that looks entirely empty to it from here on.

const BAN_TTL_SECONDS = 30 * 24 * 3600;     // 30 days — long, but self-heals rather than being forever
const NOTFOUND_WINDOW_SECONDS = 300;        // 5 minutes
const NOTFOUND_BAN_THRESHOLD = 15;          // this many 404s from one IP inside the window -> ban

// No legitimate reason for any real visitor or this app itself to ever
// request these. Deliberately does NOT include generic User-Agent sniffing —
// that risks banning legitimate crawlers or tools on a false positive; a
// request for one of these specific paths is an unambiguous signal instead.
const SUSPICIOUS_PATTERNS = [
  /\.env(\.|$)/i,
  /\.git\//i,
  /\.aws\//i,
  /\.ssh\//i,
  /id_rsa/i,
  /\.htpasswd/i,
  /\.htaccess/i,
  /wp-login\.php/i,
  /wp-admin/i,
  /wp-content/i,
  /xmlrpc\.php/i,
  /phpmyadmin/i,
  /\.docker/i,
  /docker-compose\.ya?ml/i,
  /\.npmrc/i,
  /\.vscode\/sftp\.json/i,
  /\.idea\//i,
  /config\.(php|ya?ml|json)$/i,
  /credentials(\.json)?$/i,
  /secrets?\.(json|ya?ml)$/i,
  /\.sql$/i,
  /\.bak$/i,
  /vendor\/phpunit/i,
  /actuator\/health/i,
];

function isSuspicious(pathname) {
  return SUSPICIOUS_PATTERNS.some((re) => re.test(pathname));
}

async function isBanned(env, ip) {
  if (!env.RATE_LIMIT) return false; // fail open — the real API endpoints already surface a clear error if this binding is missing
  return !!(await env.RATE_LIMIT.get(`ban:${ip}`));
}

async function ban(env, ip) {
  if (!env.RATE_LIMIT) return;
  await env.RATE_LIMIT.put(`ban:${ip}`, String(Date.now()), { expirationTtl: BAN_TTL_SECONDS });
}

async function recordNotFound(env, ip) {
  if (!env.RATE_LIMIT) return;
  const bucket = Math.floor(Date.now() / 1000 / NOTFOUND_WINDOW_SECONDS);
  const key = `nf:${ip}:${bucket}`;
  const current = parseInt((await env.RATE_LIMIT.get(key)) || '0', 10) + 1;
  await env.RATE_LIMIT.put(key, String(current), { expirationTtl: NOTFOUND_WINDOW_SECONDS + 5 });
  if (current >= NOTFOUND_BAN_THRESHOLD) await ban(env, ip);
}

export async function onRequest({ request, env, next }) {
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';

  if (await isBanned(env, ip)) {
    return new Response('not found', { status: 404 });
  }

  const { pathname } = new URL(request.url);
  if (isSuspicious(pathname)) {
    await ban(env, ip);
    return new Response('not found', { status: 404 });
  }

  const response = await next();
  if (response.status === 404) await recordNotFound(env, ip);
  return response;
}
