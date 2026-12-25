// Zero-dependency auth: PBKDF2 password hashing + signed session cookies.
// Needs one secret in the Pages project env: SESSION_SECRET (any long random string).

const enc = new TextEncoder();

function toHex(buf) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function fromHex(hex) {
  const arr = new Uint8Array(hex.length / 2);
  for (let i = 0; i < arr.length; i++) arr[i] = parseInt(hex.substr(i * 2, 2), 16);
  return arr;
}

// Cloudflare Workers caps PBKDF2 at 10,000 iterations (crypto.subtle.deriveBits
// throws past that on this runtime) — this is the actual cause of "could not
// create account" / login failures, not a KV or D1 problem. The count is also
// stored per-user (see schema.sql's password_iters column) so it can change
// again later without breaking verification for existing accounts.
export const PBKDF2_ITERATIONS = 10_000;

export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function hashPassword(password, saltHex, iterations = PBKDF2_ITERATIONS) {
  const salt = saltHex ? fromHex(saltHex) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    key,
    256
  );
  return { hash: toHex(bits), salt: toHex(salt), iterations };
}

export async function verifyPassword(password, hashHex, saltHex, iterations = PBKDF2_ITERATIONS) {
  const { hash } = await hashPassword(password, saltHex, iterations);
  // constant-time-ish compare
  if (hash.length !== hashHex.length) return false;
  let diff = 0;
  for (let i = 0; i < hash.length; i++) diff |= hash.charCodeAt(i) ^ hashHex.charCodeAt(i);
  return diff === 0;
}

async function hmac(secret, data) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(data));
  return toHex(sig);
}

export async function createSessionCookie(env, username, days = 30) {
  const expires = Date.now() + days * 86400_000;
  const payload = `${username}.${expires}`;
  const sig = await hmac(env.SESSION_SECRET, payload);
  const value = `${payload}.${sig}`;
  const secure = 'Secure; ';
  return `session=${encodeURIComponent(value)}; ${secure}HttpOnly; SameSite=Lax; Path=/; Max-Age=${days * 86400}`;
}

// The invite "code" people actually share is never the literal INVITE_CODE
// env var — it's a long HMAC-SHA256 token derived from it (keyed with
// SESSION_SECRET, another secret only this server knows). A shared invite
// link therefore never carries the configured secret itself: anyone who
// sees the link only ever sees this derived token, which can't be reversed
// back into INVITE_CODE. Rotating either SESSION_SECRET or INVITE_CODE
// naturally invalidates every previously-shared link/token, which is the
// desired behavior, not a bug.
export async function inviteToken(env) {
  return hmac(env.SESSION_SECRET, `invite:${env.INVITE_CODE}`);
}

export function clearSessionCookie() {
  return 'session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0';
}

function getCookie(request, name) {
  const header = request.headers.get('cookie') || '';
  const match = header.match(new RegExp(`(?:^|; )${name}=([^;]+)`));
  return match ? decodeURIComponent(match[1]) : null;
}

export async function getUser(request, env) {
  const raw = getCookie(request, 'session');
  if (!raw) return null;
  const parts = raw.split('.');
  if (parts.length !== 3) return null;
  const [username, expires, sig] = parts;
  const expected = await hmac(env.SESSION_SECRET, `${username}.${expires}`);
  if (!safeEqual(expected, sig)) return null;
  if (Date.now() > Number(expires)) return null;
  return username;
}

// Documented in wrangler.toml's setup comment but, until now, never
// actually implemented anywhere: ADMIN_USERS is a comma-separated list of
// usernames allowed to manage any post — used here to gate the one-time
// legacy-image migration tooling (functions/api/admin/migrate/*.js), which
// has to act on media owned by other users.
export function isAdmin(env, username) {
  if (!username) return false;
  // Case-insensitive: registration always lowercases the stored username
  // (see auth/register.js), but it's easy to type ADMIN_USERS in the
  // Cloudflare dashboard matching how you *write* your name instead —
  // matching case-insensitively means that mismatch can't lock you out.
  const target = username.toLowerCase();
  return (env.ADMIN_USERS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
    .includes(target);
}

// A flat 403 "admin only" gives no way to tell "not signed in" from "signed
// in as the wrong account" from "ADMIN_USERS isn't actually set" apart —
// three completely different fixes. This returns the exact one that applies,
// including the account the server sees you as, so a username mismatch
// (which is the most common cause — ADMIN_USERS is matched as a full,
// case-insensitive username, not a substring, and registration forces every
// username to lowercase a-z0-9_- — a nickname or a GitHub handle typed into
// ADMIN_USERS instead of the real account name will never match) is visible
// immediately instead of guessed at. Usage, right after each endpoint's own
// `const user = await getUser(request, env)`:
//   const denied = requireAdminUser(env, user);
//   if (denied) return denied;
export function requireAdminUser(env, user) {
  if (!user) return json({ error: 'sign in required' }, { status: 401 });
  if (!(env.ADMIN_USERS || '').trim()) {
    return json({ error: 'ADMIN_USERS is not set for this environment', signedInAs: user }, { status: 403 });
  }
  if (!isAdmin(env, user)) {
    return json({
      error: 'admin only',
      signedInAs: user,
      hint: 'ADMIN_USERS must contain this exact username (case-insensitive), not a nickname or your GitHub handle',
    }, { status: 403 });
  }
  return null;
}

export function json(data, init = {}) {
  return new Response(JSON.stringify(data), {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers || {}) },
  });
}
