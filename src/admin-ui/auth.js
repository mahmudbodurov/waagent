/**
 * Admin panel sign-in without a static password.
 *
 * The owner asks the bot in WhatsApp (!bot panel); the bot sends a one-time login link.
 * Opening it swaps the link for an HttpOnly session cookie and the link stops working.
 *
 * - Login link: 192-bit random token, single use, expires after 10 minutes.
 * - Session: 256-bit random id in an HttpOnly SameSite=Strict cookie, 12 hours, in memory
 *   only (a restart signs everyone out).
 * - Failed logins are rate limited per IP and globally, so guessing is pointless even before
 *   counting the 2^192 possible tokens.
 */
const crypto = require('node:crypto');

const LINK_TTL_MS = 10 * 60 * 1000;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const FAIL_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILS_PER_IP = 10;
const MAX_FAILS_GLOBAL = 50;
const COOKIE_NAME = 'wpbot_admin';
const TOKEN_RE = /^[A-Za-z0-9_-]{20,64}$/;

function hash(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function isLoopback(address) {
  return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(String(address || ''));
}

/**
 * Real client address. Behind Cloudflare / Tailscale every request arrives from 127.0.0.1, so
 * the proxy headers are trusted only from loopback: cf-connecting-ip (set at Cloudflare's edge),
 * else the last X-Forwarded-For hop (the one the local proxy appended; earlier hops are
 * whatever the client sent).
 */
function clientIp(req) {
  const remote = req.socket?.remoteAddress || '';
  if (!isLoopback(remote)) return remote;
  const cf = req.headers?.['cf-connecting-ip'];
  if (cf) return String(cf).trim();
  const xff = String(req.headers?.['x-forwarded-for'] || '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .pop();
  return xff || remote;
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    out[part.slice(0, index).trim()] = part.slice(index + 1).trim();
  }
  return out;
}

function createAdminAuth({ now = Date.now } = {}) {
  // Only hashes are kept, so a heap dump does not hand out live links or sessions.
  const links = new Map(); // hash(token) -> expiresAt
  const sessions = new Map(); // hash(sid) -> expiresAt
  const failures = []; // { ip, at }

  function prune() {
    const t = now();
    for (const [key, expiresAt] of links) if (t > expiresAt) links.delete(key);
    for (const [key, expiresAt] of sessions) if (t > expiresAt) sessions.delete(key);
    while (failures.length && t - failures[0].at > FAIL_WINDOW_MS) failures.shift();
  }

  function isBlocked(ip) {
    prune();
    if (failures.length >= MAX_FAILS_GLOBAL) return true;
    return failures.filter((f) => f.ip === ip).length >= MAX_FAILS_PER_IP;
  }

  function recordFailure(ip) {
    failures.push({ ip, at: now() });
  }

  function issueLoginToken() {
    prune();
    const token = crypto.randomBytes(24).toString('base64url');
    const expiresAt = now() + LINK_TTL_MS;
    links.set(hash(token), expiresAt);
    return { token, expiresAt };
  }

  /** { ok, sid, status, error } — consumes the token on success. */
  function redeemLoginToken(token, ip) {
    if (isBlocked(ip)) return { ok: false, status: 429, error: 'Too many failed attempts' };
    const key = TOKEN_RE.test(String(token || '')) ? hash(token) : null;
    if (!key || !links.has(key)) {
      recordFailure(ip);
      return { ok: false, status: 410, error: 'This login link is used or expired' };
    }
    links.delete(key);
    const sid = crypto.randomBytes(32).toString('base64url');
    sessions.set(hash(sid), now() + SESSION_TTL_MS);
    return { ok: true, sid, maxAgeSeconds: SESSION_TTL_MS / 1000 };
  }

  function sessionId(req) {
    const sid = parseCookies(req.headers?.cookie)[COOKIE_NAME];
    if (!sid || !TOKEN_RE.test(sid)) return null;
    prune();
    return sessions.has(hash(sid)) ? sid : null;
  }

  function isAuthenticated(req) {
    return Boolean(sessionId(req));
  }

  function revoke(req) {
    const sid = sessionId(req);
    if (sid) sessions.delete(hash(sid));
  }

  function revokeAll() {
    links.clear();
    sessions.clear();
  }

  /** True while any login link or session is still valid (keeps the tunnel open). */
  function hasActive() {
    prune();
    return links.size > 0 || sessions.size > 0;
  }

  return {
    issueLoginToken,
    redeemLoginToken,
    isAuthenticated,
    isBlocked,
    recordFailure,
    revoke,
    revokeAll,
    hasActive
  };
}

function sessionCookie(sid, { secure, maxAgeSeconds }) {
  return [
    `${COOKIE_NAME}=${sid}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${maxAgeSeconds}`,
    secure ? 'Secure' : ''
  ]
    .filter(Boolean)
    .join('; ');
}

function clearCookie({ secure }) {
  return sessionCookie('', { secure, maxAgeSeconds: 0 });
}

module.exports = {
  createAdminAuth,
  adminAuth: createAdminAuth(),
  clientIp,
  parseCookies,
  sessionCookie,
  clearCookie,
  COOKIE_NAME,
  LINK_TTL_MS,
  SESSION_TTL_MS,
  MAX_FAILS_PER_IP,
  MAX_FAILS_GLOBAL
};
