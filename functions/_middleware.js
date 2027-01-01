// Site-wide guard. Cloudflare Pages routes EVERY request — static files
// included — through functions/_middleware.js first when one exists, so this
// is the one place that can actually ban an IP (or a whole country) from the
// site, not just one API route.
//
// Checked first, before anything else: a country allowlist (default
// India-only, see allowedCountries() below) that rejects non-matching
// traffic before it costs a single KV read.
//
// Then, for allowed traffic, two more triggers, both instant and both
// written to the same free RATE_LIMIT KV namespace the rest of the app
// already uses (key ban:<ip>, long TTL — no new binding needed):
//   1. a request for a path with zero legitimate reason to exist here —
//      .env, .git/config, wp-login.php, id_rsa, etc. Banned on the first hit.
//   2. an IP racking up a lot of 404s in a short window — banned after a
//      threshold, to catch anything not on the explicit list below (a
//      scanner trying hundreds of random paths, for instance).
//
// Every response to a banned (or newly-banned) IP is a bare 404 — same as a
// path that was never there — so a scanner gets no signal it's been singled
// out, just a site that looks entirely empty to it from here on.

import { PUBLIC_ORIGIN } from './api/_lib/origin.js';

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const CSP = [
  "default-src 'self'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "connect-src 'self'",
  "font-src 'self'",
  "manifest-src 'self'",
  "worker-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');

const BAN_TTL_SECONDS = 30 * 24 * 3600;     // 30 days — long, but self-heals rather than being forever
const NOTFOUND_WINDOW_SECONDS = 300;        // 5 minutes
const NOTFOUND_BAN_THRESHOLD = 15;          // this many 404s from one IP inside the window -> ban

// Country allowlist. Cloudflare stamps every request with request.cf.country
// (an ISO 3166-1 alpha-2 code, e.g. "IN") for free on Pages Functions — no
// extra service or paid plan needed. Checked first, before the IP-ban lookup
// below, so traffic from outside the list never touches KV at all: cheaper,
// and it means a flood of foreign scanner traffic can't eat into the
// RATE_LIMIT namespace's free daily write/read quota.
//
// Default is India-only. Override by setting an ALLOWED_COUNTRIES env var
// (comma-separated ISO codes, e.g. "IN,AE,US") in the Pages project settings
// if a friend will be travelling and needs another country added — no code
// change or redeploy needed for that.
//
// Honest limits, worth knowing: this is a coarse attack-surface reducer, not
// a real security boundary. Cloudflare's geo-IP data is usually right but
// not infallible, and anyone (bot or friend) can trivially appear to be in
// India by using a VPN set to an Indian exit node — so a motivated attacker
// is not actually kept out by this. What it does reliably stop is the bulk
// of untargeted scanner/bot traffic that comes from everywhere *except*
// India and never bothers routing through it. A real friend who travels
// abroad without a VPN will be blocked here unless their country is added to
// ALLOWED_COUNTRIES first.
function allowedCountries(env) {
  const raw = (env.ALLOWED_COUNTRIES || 'IN').toUpperCase();
  return new Set(raw.split(',').map((c) => c.trim()).filter(Boolean));
}

// request.cf.country is "T1" for Tor exit nodes and "XX", or simply missing,
// when Cloudflare can't determine a country — both treated as not-allowed
// here, in keeping with this being a security-motivated, allowlist-style
// gate rather than a denylist of specific bad countries.
function countryAllowed(env, request) {
  const country = request.cf && request.cf.country;
  if (!country) return false;
  return allowedCountries(env).has(String(country).toUpperCase());
}

function geoBlockedResponse() {
  return new Response(
    'OurPhoto is currently unavailable in your country.\n' +
      'Travelling and need access? Ask the subdomain owner to add your country ;-) 452',
    { status: 403, headers: { 'content-type': 'text/plain; charset=utf-8' } }
  );
}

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

// Every KV call here is wrapped to fail OPEN (let the request through,
// ban/throttle logic just quietly skipped) rather than throwing. This runs on
// literally every request to the site, so a KV hiccup — including the free
// tier's daily write-quota being used up — must never turn into a site-wide
// outage; it should just mean banning/throttling pauses until KV is healthy
// again, not that nothing loads.
async function isBanned(env, ip) {
  if (!env.RATE_LIMIT) return false; // the real API endpoints already surface a clear error if this binding is missing
  try {
    return !!(await env.RATE_LIMIT.get(`ban:${ip}`));
  } catch {
    return false;
  }
}

async function ban(env, ip) {
  if (!env.RATE_LIMIT) return;
  try {
    await env.RATE_LIMIT.put(`ban:${ip}`, String(Date.now()), { expirationTtl: BAN_TTL_SECONDS });
  } catch { /* can't record the ban — nothing more to do than not crash */ }
}

async function recordNotFound(env, ip) {
  if (!env.RATE_LIMIT) return;
  try {
    const bucket = Math.floor(Date.now() / 1000 / NOTFOUND_WINDOW_SECONDS);
    const key = `nf:${ip}:${bucket}`;
    const current = parseInt((await env.RATE_LIMIT.get(key)) || '0', 10) + 1;
    await env.RATE_LIMIT.put(key, String(current), { expirationTtl: NOTFOUND_WINDOW_SECONDS + 5 });
    if (current >= NOTFOUND_BAN_THRESHOLD) await ban(env, ip);
  } catch { /* skip this round of throttle-tracking rather than crash the request */ }
}

function sameOriginRequest(request, url) {
  const origin = request.headers.get('origin');
  if (origin) return origin === url.origin || origin === PUBLIC_ORIGIN;
  const site = request.headers.get('sec-fetch-site');
  return site === 'same-origin' || site === 'none';
}

function withSecurityHeaders(response, pathname) {
  const res = new Response(response.body, response);
  res.headers.set('x-content-type-options', 'nosniff');
  res.headers.set('referrer-policy', 'same-origin');
  res.headers.set('x-frame-options', 'DENY');
  res.headers.set('permissions-policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.headers.set('strict-transport-security', 'max-age=31536000; includeSubDomains');
  if ((res.headers.get('content-type') || '').includes('text/html')) res.headers.set('content-security-policy', CSP);
  if (pathname.startsWith('/api/')) res.headers.set('cross-origin-resource-policy', 'same-origin');
  return res;
}

export async function onRequest({ request, env, next }) {
  if (!countryAllowed(env, request)) {
    return geoBlockedResponse();
  }

  const ip = request.headers.get('cf-connecting-ip') || 'unknown';

  if (await isBanned(env, ip)) {
    return new Response('not found', { status: 404 });
  }

  const url = new URL(request.url);
  const { pathname } = url;
  if (isSuspicious(pathname)) {
    await ban(env, ip);
    return new Response('not found', { status: 404 });
  }

  if (UNSAFE_METHODS.has(request.method) && pathname.startsWith('/api/') && !sameOriginRequest(request, url)) {
    return new Response(JSON.stringify({ error: 'cross-site request blocked' }), {
      status: 403,
      headers: { 'content-type': 'application/json' },
    });
  }

  const response = await next();
  if (response.status === 404 && !pathname.startsWith('/api/')) await recordNotFound(env, ip);
  return withSecurityHeaders(response, pathname);
}
