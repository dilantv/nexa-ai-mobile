// NEXA AI MOBILE - security primitives: password hashing, sessions, CSRF,
// rate limiting, input validation, audit logging. Zero external deps.
import crypto from 'node:crypto';
import { config, getOrCreateSecret } from './config.js';

const SESSION_SECRET = config.sessionSecret || getOrCreateSecret('session-secret');

// ---- password hashing (scrypt) -------------------------------------------
export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$8$1$${salt.toString('base64')}$${key.toString('base64')}`;
}

export function verifyPassword(password, stored) {
  try {
    const [, N, r, p, saltB64, keyB64] = stored.split('$');
    const salt = Buffer.from(saltB64, 'base64');
    const expected = Buffer.from(keyB64, 'base64');
    const actual = crypto.scryptSync(password, salt, expected.length, { N: Number(N), r: Number(r), p: Number(p) });
    return crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

// ---- opaque session tokens (stored hashed) -------------------------------
export function newSessionToken() {
  return crypto.randomBytes(32).toString('base64url');
}
export function hashToken(token) {
  return crypto.createHmac('sha256', SESSION_SECRET).update(token).digest('hex');
}
export function newCsrfToken() {
  return crypto.randomBytes(24).toString('base64url');
}

// ---- timing-safe string compare ------------------------------------------
export function safeEqual(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

// ---- in-memory rate limiter (sliding window, per key) --------------------
const buckets = new Map();
export function rateLimit(key, { limit, windowMs }) {
  const now = Date.now();
  let arr = buckets.get(key);
  if (!arr) { arr = []; buckets.set(key, arr); }
  while (arr.length && now - arr[0] > windowMs) arr.shift();
  if (arr.length >= limit) {
    return { allowed: false, retryAfterMs: windowMs - (now - arr[0]) };
  }
  arr.push(now);
  return { allowed: true };
}
// periodic cleanup
setInterval(() => {
  const now = Date.now();
  for (const [k, arr] of buckets) {
    while (arr.length && now - arr[0] > 3_600_000) arr.shift();
    if (!arr.length) buckets.delete(k);
  }
}, 600_000).unref?.();

// ---- input validation helpers --------------------------------------------
export function str(v, { max = 10000, min = 0, name = 'value' } = {}) {
  if (typeof v !== 'string') throw new HttpError(400, `${name} must be a string`);
  if (v.length < min) throw new HttpError(400, `${name} too short`);
  if (v.length > max) throw new HttpError(400, `${name} too long (max ${max})`);
  return v;
}
export function oneOf(v, allowed, name = 'value') {
  if (!allowed.includes(v)) throw new HttpError(400, `${name} must be one of: ${allowed.join(', ')}`);
  return v;
}
export function idStr(v, name = 'id') {
  if (typeof v !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(v)) throw new HttpError(400, `invalid ${name}`);
  return v;
}

export class HttpError extends Error {
  constructor(status, message, code, details) {
    super(message);
    this.status = status;
    this.code = code || undefined;
    // Machine-readable extras (e.g. quota reset time). Never contains secrets.
    this.details = details || undefined;
  }
}

// ---- secret storage at rest (AES-256-GCM) --------------------------------
// Used for personal API keys. The key is derived from the persisted data key,
// never from the user's password, so an admin password change does not orphan
// stored credentials.
let dataKey = null;
function getDataKey() {
  if (!dataKey) dataKey = crypto.createHash('sha256').update('nexa-data:' + getOrCreateSecret('data-key')).digest();
  return dataKey;
}
export function encryptSecret(plaintext) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', getDataKey(), iv);
  const enc = Buffer.concat([c.update(String(plaintext), 'utf8'), c.final()]);
  return { cipher: enc.toString('base64'), iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64') };
}
export function decryptSecret({ cipher, iv, tag }) {
  const d = crypto.createDecipheriv('aes-256-gcm', getDataKey(), Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(cipher, 'base64')), d.final()]).toString('utf8');
}
/** Redacted identifier for display: never the full secret. */
export function maskSecret(value) {
  const s = String(value || '');
  return s.length <= 4 ? '••••' : '••••' + s.slice(-4);
}

// ---- SSRF guard for outbound fetches -------------------------------------
const BLOCKED_HOST = /^(localhost|127\.|0\.|10\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?|metadata\.google\.internal)/i;
export function assertSafeUrl(rawUrl, allowlist) {
  let u;
  try { u = new URL(rawUrl); } catch { throw new HttpError(400, 'invalid url'); }
  if (!['http:', 'https:'].includes(u.protocol)) throw new HttpError(400, 'only http(s) urls allowed');
  if (BLOCKED_HOST.test(u.hostname)) throw new HttpError(403, 'blocked host');
  if (allowlist && allowlist.length && !allowlist.some((d) => u.hostname === d || u.hostname.endsWith('.' + d))) {
    throw new HttpError(403, `host not in allowlist: ${u.hostname}`);
  }
  return u;
}
