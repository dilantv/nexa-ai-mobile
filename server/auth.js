// NEXA AI MOBILE - authentication & session middleware.
import crypto from 'node:crypto';
import { config } from './config.js';
import { store, uid } from './store.js';
import { hashPassword, verifyPassword, newSessionToken, hashToken, newCsrfToken, HttpError, rateLimit, safeEqual } from './security.js';

export const COOKIE = 'nexa_session';

export function parseCookies(req) {
  const out = {};
  const h = req.headers.cookie;
  if (!h) return out;
  for (const part of h.split(';')) {
    const i = part.indexOf('=');
    if (i === -1) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function isSecure(req) {
  const proto = req.headers['x-forwarded-proto'];
  return proto === 'https' || (req.socket && req.socket.encrypted === true);
}

export function setSessionCookie(res, token, secure) {
  const maxAge = Math.floor(config.sessionTtlMs / 1000);
  const parts = [`${COOKIE}=${encodeURIComponent(token)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAge}`];
  if (secure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}
export function clearSessionCookie(res, secure) {
  const parts = [`${COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (secure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

// Bootstrap the admin user on first run.
export function bootstrapAdmin() {
  if (store.countUsers() > 0) return null;
  let pw = config.adminPassword;
  let generated = false;
  if (!pw) {
    pw = crypto.randomBytes(12).toString('base64url');
    generated = true;
  }
  const user = {
    id: uid('usr_'),
    username: config.adminUser,
    passwordHash: hashPassword(pw),
    role: 'admin',
    createdAt: new Date().toISOString(),
  };
  store.addUser(user);
  store.audit({ id: uid('aud_'), ts: new Date().toISOString(), userId: user.id, action: 'admin.bootstrap', detail: { username: user.username, generated }, ip: 'system' });
  return { user, password: pw, generated };
}

export function authenticate(username, password) {
  const user = store.findUserByUsername(username);
  if (!user) { verifyPassword(password, 'scrypt$16384$8$1$AAAA$AAAA'); return null; } // constant-ish time
  if (!verifyPassword(password, user.passwordHash)) return null;
  // Status is checked here so a pending or suspended account gets a clear
  // message instead of a misleading "invalid credentials".
  const status = user.status || 'active';
  if (status === 'suspended') throw new HttpError(403, 'this account is suspended', 'ACCOUNT_SUSPENDED');
  if (status === 'pending') throw new HttpError(403, 'this account is waiting for administrator approval', 'ACCOUNT_PENDING');
  store.updateUser(user.id, { lastLoginAt: new Date().toISOString() });
  return user;
}

export function createSession(user, req) {
  const token = newSessionToken();
  const session = {
    id: uid('ses_'),
    userId: user.id,
    tokenHash: hashToken(token),
    csrf: newCsrfToken(),
    createdAt: Date.now(),
    expiresAt: Date.now() + config.sessionTtlMs,
    ua: String(req.headers['user-agent'] || '').slice(0, 200),
    ip: clientIp(req),
  };
  store.addSession(session);
  return { session, token };
}

export function clientIp(req) {
  const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return xff || req.socket?.remoteAddress || 'unknown';
}

// Resolve the current session from the cookie (or Authorization bearer).
export function resolveSession(req) {
  const cookies = parseCookies(req);
  let token = cookies[COOKIE];
  if (!token) {
    const auth = req.headers.authorization || '';
    if (auth.startsWith('Bearer ')) token = auth.slice(7);
  }
  if (!token) return null;
  const session = store.findSessionByHash(hashToken(token));
  if (!session) return null;
  if (session.expiresAt < Date.now()) { store.dropSession(session.id); return null; }
  const user = store.findUserById(session.userId);
  if (!user) return null;
  // Suspended or not-yet-approved accounts lose access immediately, even if a
  // session cookie is still floating around in a browser.
  const status = user.status || 'active';
  if (status !== 'active') {
    store.dropSession(session.id);
    return null;
  }
  return { session, user };
}

// login rate limiting
export function loginRateLimit(req) {
  const key = 'login:' + clientIp(req);
  const r = rateLimit(key, { limit: 8, windowMs: 5 * 60 * 1000 });
  if (!r.allowed) throw new HttpError(429, 'too many login attempts; try again later', 'RATE_LIMITED');
}
