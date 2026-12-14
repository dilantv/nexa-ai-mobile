// NEXA AI MOBILE - user lifecycle, invitations and password resets.
//
// Privacy rule for this module: nothing here ever returns a password hash, a
// raw invitation token or a raw reset token. Tokens are generated once, hashed
// for storage, and only the hash is kept.
import crypto from 'node:crypto';
import { config } from './config.js';
import { store, uid } from './store.js';
import { hashPassword, verifyPassword, hashToken, HttpError } from './security.js';
import { ROLES, USER_STATUS, normaliseRole, isAdmin } from './rbac.js';

export { USER_STATUS };

const USERNAME_RE = /^[a-zA-Z0-9._-]{3,32}$/;
const RESERVED = new Set(['admin', 'root', 'system', 'nexa', 'administrator', 'support']);
const MIN_PASSWORD = 8;

export function validateUsername(raw) {
  const username = String(raw || '').trim();
  if (!USERNAME_RE.test(username)) {
    throw new HttpError(400, 'username must be 3-32 characters: letters, numbers, dot, dash or underscore', 'BAD_USERNAME');
  }
  if (RESERVED.has(username.toLowerCase())) {
    throw new HttpError(400, 'that username is reserved', 'BAD_USERNAME');
  }
  return username;
}

export function validatePassword(raw, username = '') {
  const password = String(raw || '');
  if (password.length < MIN_PASSWORD) {
    throw new HttpError(400, `password must be at least ${MIN_PASSWORD} characters`, 'BAD_PASSWORD');
  }
  if (password.length > 200) throw new HttpError(400, 'password is too long', 'BAD_PASSWORD');
  if (username && password.toLowerCase() === String(username).toLowerCase()) {
    throw new HttpError(400, 'password must not be your username', 'BAD_PASSWORD');
  }
  return password;
}

export function publicUser(user) {
  return {
    id: user.id,
    username: user.username,
    role: normaliseRole(user.role),
    status: user.status || USER_STATUS.ACTIVE,
    displayName: (user.profile && user.profile.displayName) || user.username,
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt || null,
  };
}

function newId() {
  return uid('usr_');
}

export function createUser({ username, password, role = ROLES.USER, status = USER_STATUS.ACTIVE, createdBy = null, inviteId = null }) {
  const clean = validateUsername(username);
  if (store.findUserByUsername(clean)) {
    throw new HttpError(409, 'that username is already taken', 'USERNAME_TAKEN');
  }
  validatePassword(password, clean);
  const user = {
    id: newId(),
    username: clean,
    passwordHash: hashPassword(password),
    role: normaliseRole(role),
    status,
    profile: { displayName: clean },
    createdAt: new Date().toISOString(),
    lastLoginAt: null,
    createdBy,
    inviteId,
  };
  store.addUser(user);
  store.audit({
    id: uid('aud_'),
    ts: new Date().toISOString(),
    userId: user.id,
    action: 'user.create',
    detail: { username: user.username, role: user.role, status: user.status, createdBy },
    ip: 'system',
  });
  return user;
}

/* ------------------------------------------------------------------ admin */

export function listUsers() {
  return store.listUsers().map((u) => ({
    ...publicUser(u),
    sessions: store.list('sessions', u.id).length,
    tasks: store.count('tasks', u.id),
    usage: store.count('usage', u.id),
    invitesIssued: store.listInvites().filter((i) => i.createdBy === u.id).length,
  }));
}

export function setStatus(actor, userId, status) {
  const allowed = [USER_STATUS.ACTIVE, USER_STATUS.SUSPENDED, USER_STATUS.PENDING];
  if (!allowed.includes(status)) throw new HttpError(400, `status must be one of: ${allowed.join(', ')}`);
  const user = store.findUserById(userId);
  if (!user) throw new HttpError(404, 'user not found');
  if (actor && actor.id === user.id && status !== USER_STATUS.ACTIVE) {
    throw new HttpError(400, 'you cannot suspend your own account', 'SELF_LOCKOUT');
  }
  if (user.role === ROLES.ADMIN && status !== USER_STATUS.ACTIVE && store.countAdmins() <= 1) {
    throw new HttpError(400, 'cannot disable the last active administrator', 'LAST_ADMIN');
  }
  store.updateUser(userId, { status });
  // A suspended or pending account must lose every live session immediately.
  const dropped = status === USER_STATUS.ACTIVE ? 0 : store.dropUserSessions(userId);
  store.audit({
    id: uid('aud_'),
    ts: new Date().toISOString(),
    userId: user.id,
    action: 'user.status',
    detail: { status, by: actor ? actor.id : null, sessionsDropped: dropped },
    ip: 'admin',
  });
  return { user: publicUser(store.findUserById(userId)), sessionsDropped: dropped };
}

export function setRole(actor, userId, role) {
  const next = normaliseRole(role);
  const user = store.findUserById(userId);
  if (!user) throw new HttpError(404, 'user not found');
  if (user.role === ROLES.ADMIN && next !== ROLES.ADMIN && store.countAdmins() <= 1) {
    throw new HttpError(400, 'cannot demote the last active administrator', 'LAST_ADMIN');
  }
  store.updateUser(userId, { role: next });
  store.audit({
    id: uid('aud_'),
    ts: new Date().toISOString(),
    userId: user.id,
    action: 'user.role',
    detail: { role: next, by: actor ? actor.id : null },
    ip: 'admin',
  });
  return publicUser(store.findUserById(userId));
}

export function deleteUser(actor, userId) {
  const user = store.findUserById(userId);
  if (!user) throw new HttpError(404, 'user not found');
  if (actor && actor.id === user.id) throw new HttpError(400, 'use account deletion for your own account', 'SELF_DELETE');
  if (user.role === ROLES.ADMIN && store.countAdmins() <= 1) {
    throw new HttpError(400, 'cannot delete the last active administrator', 'LAST_ADMIN');
  }
  // Audit first (the trail must survive the deletion), then purge the tenant.
  store.audit({
    id: uid('aud_'),
    ts: new Date().toISOString(),
    userId: user.id,
    action: 'user.delete',
    detail: { username: user.username, role: user.role, by: actor ? actor.id : null },
    ip: 'admin',
  });
  const removed = store.deleteUserData(user.id);
  store.removeUser(user.id);
  return { deleted: true, removed };
}

export function setPassword(actor, userId, newPassword) {
  const user = store.findUserById(userId);
  if (!user) throw new HttpError(404, 'user not found');
  validatePassword(newPassword, user.username);
  store.updateUser(userId, { passwordHash: hashPassword(newPassword) });
  const dropped = store.dropUserSessions(userId);
  store.audit({
    id: uid('aud_'),
    ts: new Date().toISOString(),
    userId: user.id,
    action: 'user.password.set',
    detail: { by: actor ? actor.id : null, sessionsDropped: dropped },
    ip: 'admin',
  });
  return { ok: true, sessionsDropped: dropped };
}

/* ------------------------------------------------------------ invitations */

function inviteToken() {
  return crypto.randomBytes(24).toString('base64url');
}

export function publicInvite(inv) {
  const now = Date.now();
  const expired = inv.expiresAt < now;
  return {
    id: inv.id,
    role: normaliseRole(inv.role),
    createdAt: inv.createdAt,
    expiresAt: new Date(inv.expiresAt).toISOString(),
    maxUses: inv.maxUses,
    uses: inv.uses,
    remainingUses: Math.max(0, inv.maxUses - inv.uses),
    requireApproval: !!inv.requireApproval,
    revoked: !!inv.revoked,
    expired,
    usable: !inv.revoked && !expired && inv.uses < inv.maxUses,
    note: inv.note || '',
    usedBy: (inv.usedBy || []).slice(),
  };
}

/**
 * Create an invitation. The raw token is returned ONCE and never stored.
 * @returns {{invite: object, token: string, link: string}}
 */
export function createInvite(actor, opts = {}) {
  const hours = clampNumber(opts.expiresInHours, 1, 24 * 365, config.inviteTtlHours);
  const maxUses = clampNumber(opts.maxUses, 1, 100, config.inviteMaxUses);
  const token = inviteToken();
  const invite = {
    id: uid('inv_'),
    tokenHash: hashToken(token),
    createdBy: actor.id,
    createdAt: new Date().toISOString(),
    expiresAt: Date.now() + hours * 3600 * 1000,
    maxUses,
    uses: 0,
    role: normaliseRole(opts.role || ROLES.USER),
    requireApproval: opts.requireApproval === undefined ? config.inviteRequiresApproval : !!opts.requireApproval,
    revoked: false,
    note: String(opts.note || '').slice(0, 200),
    usedBy: [],
  };
  store.addInvite(invite);
  store.audit({
    id: uid('aud_'),
    ts: new Date().toISOString(),
    userId: actor.id,
    action: 'invite.create',
    detail: { inviteId: invite.id, role: invite.role, maxUses, hours, requireApproval: invite.requireApproval },
    ip: 'admin',
  });
  return { invite: publicInvite(invite), token, link: inviteLink(token) };
}

export function inviteLink(token) {
  const base = config.publicUrl ? config.publicUrl.replace(/\/+$/, '') : '';
  return `${base}/?invite=${encodeURIComponent(token)}`;
}

export function listInvites() {
  return store.listInvites().map(publicInvite);
}

export function revokeInvite(actor, inviteId) {
  const invite = store.listInvites().find((i) => i.id === inviteId);
  if (!invite) throw new HttpError(404, 'invitation not found');
  store.updateInvite(inviteId, { revoked: true, revokedAt: new Date().toISOString(), revokedBy: actor.id });
  store.audit({
    id: uid('aud_'),
    ts: new Date().toISOString(),
    userId: actor.id,
    action: 'invite.revoke',
    detail: { inviteId },
    ip: 'admin',
  });
  return publicInvite(store.listInvites().find((i) => i.id === inviteId));
}

export function findInviteByToken(token) {
  if (!token) return null;
  return store.findInviteByHash(hashToken(String(token)));
}

export function inspectInvite(token) {
  const invite = findInviteByToken(token);
  if (!invite) return { valid: false, reason: 'NOT_FOUND' };
  const pub = publicInvite(invite);
  if (!pub.usable) {
    return { valid: false, reason: pub.revoked ? 'REVOKED' : pub.expired ? 'EXPIRED' : 'EXHAUSTED', invite: pub };
  }
  return { valid: true, invite: pub };
}

/* ----------------------------------------------------------- registration */

export function registrationInfo() {
  return {
    mode: config.registrationMode,
    inviteRequired: config.registrationMode === 'invite',
    open: config.registrationMode !== 'closed',
    approvalRequired: config.inviteRequiresApproval,
  };
}

/**
 * Register a new account. In `invite` mode a valid token is mandatory; in
 * `closed` mode registration is refused outright. A redeemed invitation is the
 * only way a new account can appear without an administrator creating it.
 */
export function register({ username, password, inviteToken, ip = 'api' }) {
  if (config.registrationMode === 'closed') {
    throw new HttpError(403, 'registration is closed', 'REGISTRATION_CLOSED');
  }
  let invite = null;
  if (config.registrationMode === 'invite' || inviteToken) {
    const check = inspectInvite(inviteToken);
    if (!check.valid) {
      throw new HttpError(
        403,
        'a valid invitation is required (' + String(check.reason || 'INVALID').toLowerCase() + ')',
        'INVITE_REQUIRED',
        { reason: check.reason || 'NOT_FOUND' }
      );
    }
    invite = findInviteByToken(inviteToken);
  }

  const needsApproval = invite ? !!invite.requireApproval : config.inviteRequiresApproval;
  const user = createUser({
    username,
    password,
    role: invite ? normaliseRole(invite.role) : ROLES.USER,
    status: needsApproval ? USER_STATUS.PENDING : USER_STATUS.ACTIVE,
    createdBy: invite ? invite.createdBy : null,
    inviteId: invite ? invite.id : null,
  });

  if (invite) {
    store.updateInvite(invite.id, { uses: invite.uses + 1, usedBy: [...(invite.usedBy || []), user.id] });
  }
  store.audit({
    id: uid('aud_'),
    ts: new Date().toISOString(),
    userId: user.id,
    action: 'auth.register',
    detail: { username: user.username, status: user.status, inviteId: invite ? invite.id : null, mode: config.registrationMode },
    ip,
  });
  return { user: publicUser(user), pendingApproval: needsApproval };
}

/* -------------------------------------------------------- password resets */

/**
 * Request a reset. Always succeeds from the caller's point of view so the
 * endpoint cannot be used to discover which usernames exist. There is no SMTP
 * dependency: an administrator sees the request in the dashboard and hands the
 * link over, or sets a new password directly.
 */
export function requestPasswordReset(username, ip = 'api') {
  const user = store.findUserByUsername(String(username || '').trim());
  if (user) {
    const token = crypto.randomBytes(24).toString('base64url');
    store.addReset({
      id: uid('rst_'),
      userId: user.id,
      tokenHash: hashToken(token),
      createdAt: new Date().toISOString(),
      expiresAt: Date.now() + config.resetTtlMinutes * 60 * 1000,
      usedAt: null,
      issuedBy: null,
      requested: true,
    });
    store.audit({
      id: uid('aud_'),
      ts: new Date().toISOString(),
      userId: user.id,
      action: 'password.reset.request',
      detail: { username: user.username },
      ip,
    });
  }
  return { ok: true };
}

/** Administrator-issued reset link for a specific user. */
export function issueResetToken(actor, userId) {
  const user = store.findUserById(userId);
  if (!user) throw new HttpError(404, 'user not found');
  const token = crypto.randomBytes(24).toString('base64url');
  const row = {
    id: uid('rst_'),
    userId: user.id,
    tokenHash: hashToken(token),
    createdAt: new Date().toISOString(),
    expiresAt: Date.now() + config.resetTtlMinutes * 60 * 1000,
    usedAt: null,
    issuedBy: actor.id,
    requested: false,
  };
  store.addReset(row);
  store.audit({
    id: uid('aud_'),
    ts: new Date().toISOString(),
    userId: user.id,
    action: 'password.reset.issue',
    detail: { by: actor.id },
    ip: 'admin',
  });
  const base = config.publicUrl ? config.publicUrl.replace(/\/+$/, '') : '';
  return { resetId: row.id, token, link: `${base}/?reset=${encodeURIComponent(token)}`, expiresAt: new Date(row.expiresAt).toISOString() };
}

export function listResetRequests() {
  return store.listResets().map((r) => {
    const user = store.findUserById(r.userId);
    return {
      id: r.id,
      userId: r.userId,
      username: user ? user.username : '(deleted)',
      createdAt: r.createdAt,
      expiresAt: new Date(r.expiresAt).toISOString(),
      expired: r.expiresAt < Date.now(),
      used: !!r.usedAt,
      requested: !!r.requested,
      issuedBy: r.issuedBy,
    };
  });
}

export function consumeResetToken(token, newPassword) {
  const row = store.findResetByHash(hashToken(String(token || '')));
  if (!row) throw new HttpError(400, 'that reset link is not valid', 'BAD_RESET_TOKEN');
  if (row.usedAt) throw new HttpError(400, 'that reset link has already been used', 'RESET_USED');
  if (row.expiresAt < Date.now()) throw new HttpError(400, 'that reset link has expired', 'RESET_EXPIRED');
  const user = store.findUserById(row.userId);
  if (!user) throw new HttpError(400, 'that reset link is not valid', 'BAD_RESET_TOKEN');
  validatePassword(newPassword, user.username);
  store.updateUser(user.id, { passwordHash: hashPassword(newPassword), status: user.status });
  store.updateReset(row.id, { usedAt: new Date().toISOString() });
  const dropped = store.dropUserSessions(user.id);
  store.audit({
    id: uid('aud_'),
    ts: new Date().toISOString(),
    userId: user.id,
    action: 'password.reset.complete',
    detail: { sessionsDropped: dropped },
    ip: 'api',
  });
  return { ok: true, sessionsDropped: dropped };
}

export function changeOwnPassword(user, currentPassword, newPassword) {
  if (!verifyPassword(String(currentPassword || ''), user.passwordHash)) {
    throw new HttpError(403, 'current password is incorrect', 'BAD_PASSWORD');
  }
  validatePassword(newPassword, user.username);
  store.updateUser(user.id, { passwordHash: hashPassword(newPassword) });
  const dropped = store.dropUserSessions(user.id);
  store.audit({
    id: uid('aud_'),
    ts: new Date().toISOString(),
    userId: user.id,
    action: 'password.change',
    detail: { sessionsDropped: dropped },
    ip: 'api',
  });
  return { ok: true, sessionsDropped: dropped };
}

/** Self-service account deletion (requires the current password). */
export function deleteOwnAccount(user, password) {
  if (!verifyPassword(String(password || ''), user.passwordHash)) {
    throw new HttpError(403, 'password is incorrect', 'BAD_PASSWORD');
  }
  if (isAdmin(user) && store.countAdmins() <= 1) {
    throw new HttpError(400, 'the last administrator cannot delete their own account', 'LAST_ADMIN');
  }
  store.audit({
    id: uid('aud_'),
    ts: new Date().toISOString(),
    userId: user.id,
    action: 'user.self_delete',
    detail: { username: user.username },
    ip: 'api',
  });
  const removed = store.deleteUserData(user.id);
  store.removeUser(user.id);
  return { deleted: true, removed };
}

function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}
