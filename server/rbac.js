// NEXA AI MOBILE - role based access control.
//
// Two roles exist:
//   admin - the application owner; every permission.
//   user  - an invited friend; only the features the owner has authorised.
//
// Every permission check happens on the server. The frontend may hide buttons
// for cosmetics, but hiding a button is never treated as security.
import { HttpError } from './security.js';

export const ROLES = { ADMIN: 'admin', USER: 'user' };
export const ROLE_LIST = [ROLES.ADMIN, ROLES.USER];

// Permission catalogue. `admin.*` permissions are never granted to `user`.
export const PERMISSIONS = [
  // ordinary features
  'chat.use',
  'agents.use',
  'tasks.own',
  'memory.own',
  'usage.own',
  'keys.own',
  'apihub.browse',
  'sharing.own',
  // administration
  'admin.users.read',
  'admin.users.manage',
  'admin.invites.manage',
  'admin.providers.manage',
  'admin.quotas.manage',
  'admin.policy.manage',
  'admin.apihub.review',
  'admin.audit.read',
  'admin.system.read',
];

const USER_PERMISSIONS = [
  'chat.use',
  'agents.use',
  'tasks.own',
  'memory.own',
  'usage.own',
  'keys.own',
  'apihub.browse',
  'sharing.own',
];

const GRANTS = {
  [ROLES.ADMIN]: ['*'],
  [ROLES.USER]: USER_PERMISSIONS,
};

export const USER_STATUS = { PENDING: 'pending', ACTIVE: 'active', SUSPENDED: 'suspended' };

export function normaliseRole(role) {
  return String(role || '').toLowerCase() === ROLES.ADMIN ? ROLES.ADMIN : ROLES.USER;
}

export function isAdmin(user) {
  return !!user && normaliseRole(user.role) === ROLES.ADMIN;
}

export function isActive(user) {
  return !!user && (user.status || USER_STATUS.ACTIVE) === USER_STATUS.ACTIVE;
}

export function permissionsFor(role) {
  const grants = GRANTS[normaliseRole(role)] || [];
  return grants.includes('*') ? PERMISSIONS.slice() : grants.slice();
}

export function can(user, permission) {
  if (!user) return false;
  const grants = GRANTS[normaliseRole(user.role)] || [];
  if (grants.includes('*')) return true;
  return grants.includes(permission);
}

/** Throws 403 unless the user holds the permission. Never leaks role details. */
export function assertCan(user, permission) {
  if (!can(user, permission)) {
    throw new HttpError(403, 'you do not have permission for this action', 'FORBIDDEN');
  }
  return true;
}

export function publicRoleInfo(user) {
  return {
    role: normaliseRole(user.role),
    status: user.status || USER_STATUS.ACTIVE,
    permissions: permissionsFor(user.role),
  };
}
