// NEXA AI MOBILE - JSON-backed persistence with atomic writes.
// Strict separation: each user's tasks/memory/usage are namespaced by userId.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';

const FILE = path.join(config.dataDir, 'nexa.json');

export const SCHEMA_VERSION = 2;

const empty = () => ({
  version: SCHEMA_VERSION,
  users: [],          // { id, username, passwordHash, role, status, profile, createdAt, lastLoginAt }
  sessions: [],       // { id, userId, tokenHash, csrf, createdAt, expiresAt, ua, ip }
  tasks: [],          // { id, userId, agent, prompt, state, steps[], result, error, createdAt, updatedAt, approvals[] }
  memory: [],         // { id, userId, key, value, tags[], createdAt }
  usage: [],          // { id, userId, provider, model, resource, inputTokens, outputTokens, costUsd, createdAt, ok, latencyMs, errorCode }
  audit: [],          // { id, ts, userId, action, detail, ip }
  settings: {},       // { userId: { defaultAgent, defaultProvider, maxSteps, dailyRequestCap, quota } }
  providers: {},      // { id: { enabled, verifiedFree, models[], lastHealth, lastCheckedAt, notes } }
  invites: [],        // { id, tokenHash, createdBy, createdAt, expiresAt, maxUses, uses, role, requireApproval, revoked, note, usedBy[] }
  resets: [],         // { id, userId, tokenHash, createdAt, expiresAt, usedAt, issuedBy }
  userkeys: [],       // { id, userId, provider, label, last4, cipher, iv, tag, createdAt } - personal API keys
  shares: [],         // { id, userId, kind, refId, tokenHash, createdAt, expiresAt, allowDownload, revoked, views, lastViewedAt }
  files: [],          // { id, userId, name, sizeBytes, createdAt } - storage accounting
  policy: {},         // global cost-protection policy (admin only)
  apicatalog: [],     // reserved for the NEXA API Hub (stage 9)
  // --- NEXA Personal Assistant (stage 4) ---
  assistantSettings: {},   // { userId: { enabled, callsEnabled, ... } }
  assistantTasks: [],      // { id, userId, title, status, dueAt, project, priority, ... }
  assistantCalls: [],      // { id, userId, provider, sid, status, durationSec, summary, ... }
  assistantMessages: [],   // { id, userId, channel, direction, body, status, ... }
  assistantVerifications: [], // { id, userId, number, channel, codeHash, expiresAt, ... }
  assistantNotes: [],      // { id, userId, text, tags, at }
  contacts: [],            // { id, userId, name, company, phone, email, stage, tags[], notes[], createdAt, updatedAt }
});

let db = empty();

function load() {
  try {
    if (fs.existsSync(FILE)) {
      const parsed = JSON.parse(fs.readFileSync(FILE, 'utf8'));
      db = { ...empty(), ...parsed, version: SCHEMA_VERSION };
      // v1 -> v2 migration: users had no status, usage rows had no resource.
      for (const u of db.users) {
        if (!u.status) u.status = 'active';
        if (!u.profile) u.profile = { displayName: u.username };
        if (!u.role) u.role = 'user';
      }
      for (const row of db.usage) {
        if (!row.resource) row.resource = 'text';
        if (row.costUsd === undefined) row.costUsd = 0;
      }
    }
  } catch (e) {
    console.error('[store] failed to load, starting fresh:', e.message);
    db = empty();
  }
}

let writeTimer = null;
function writeNow() {
  const tmp = FILE + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(db), { mode: 0o600 });
    fs.renameSync(tmp, FILE);
  } catch (e) {
    console.error('[store] persist failed:', e.message);
  }
}

export function persist() {
  if (writeTimer) return;
  writeTimer = setTimeout(() => {
    writeTimer = null;
    writeNow();
  }, 40);
  writeTimer.unref?.();
}

/** Write any pending change immediately (graceful shutdown, backups, tests). */
export function flush() {
  if (writeTimer) {
    clearTimeout(writeTimer);
    writeTimer = null;
  }
  writeNow();
  return FILE;
}

export const dbFile = () => FILE;

export function db_ref() { return db; }

export const uid = (p = '') => p + crypto.randomBytes(9).toString('base64url');

export const store = {
  // ---- users ----
  findUserByUsername: (u) => db.users.find((x) => x.username.toLowerCase() === String(u).toLowerCase()),
  findUserById: (id) => db.users.find((x) => x.id === id),
  addUser(user) { db.users.push(user); persist(); return user; },
  countUsers: () => db.users.length,
  listUsers: () => db.users.slice().sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt))),
  updateUser(id, patch) {
    const row = db.users.find((x) => x.id === id);
    if (!row) return null;
    Object.assign(row, patch);
    persist();
    return row;
  },
  removeUser(id) {
    const before = db.users.length;
    db.users = db.users.filter((x) => x.id !== id);
    persist();
    return db.users.length !== before;
  },
  countAdmins: () => db.users.filter((u) => u.role === 'admin' && u.status !== 'suspended').length,

  /**
   * Account deletion: remove every row that belongs to the tenant.
   * The audit trail is deliberately kept (dangling userId, no personal data).
   */
  deleteUserData(userId, collections = ['tasks', 'memory', 'usage', 'userkeys', 'shares', 'files', 'sessions']) {
    const removed = {};
    for (const coll of collections) {
      if (!Array.isArray(db[coll])) continue;
      const before = db[coll].length;
      db[coll] = db[coll].filter((r) => r.userId !== userId);
      removed[coll] = before - db[coll].length;
    }
    delete db.settings[userId];
    // Invitations issued by the deleted account stay but are revoked.
    for (const inv of db.invites) if (inv.createdBy === userId) inv.revoked = true;
    persist();
    return removed;
  },

  // ---- sessions ----
  addSession(s) { db.sessions.push(s); persist(); return s; },
  findSessionByHash(h) { return db.sessions.find((s) => s.tokenHash === h); },
  dropSession(id) { db.sessions = db.sessions.filter((s) => s.id !== id); persist(); },
  dropUserSessions(userId) {
    const before = db.sessions.length;
    db.sessions = db.sessions.filter((s) => s.userId !== userId);
    persist();
    return before - db.sessions.length;
  },
  purgeExpiredSessions() {
    const now = Date.now();
    const before = db.sessions.length;
    db.sessions = db.sessions.filter((s) => s.expiresAt > now);
    if (before !== db.sessions.length) persist();
  },

  // ---- invitations ----
  addInvite(inv) { db.invites.push(inv); persist(); return inv; },
  findInviteByHash(h) { return db.invites.find((i) => i.tokenHash === h); },
  listInvites() { return db.invites.slice().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))); },
  updateInvite(id, patch) {
    const row = db.invites.find((i) => i.id === id);
    if (!row) return null;
    Object.assign(row, patch);
    persist();
    return row;
  },
  removeInvite(id) {
    const before = db.invites.length;
    db.invites = db.invites.filter((i) => i.id !== id);
    persist();
    return db.invites.length !== before;
  },

  // ---- password resets ----
  addReset(row) { db.resets.push(row); persist(); return row; },
  findResetByHash(h) { return db.resets.find((r) => r.tokenHash === h); },
  listResets() { return db.resets.slice().reverse(); },
  updateReset(id, patch) {
    const row = db.resets.find((r) => r.id === id);
    if (!row) return null;
    Object.assign(row, patch);
    persist();
    return row;
  },

  // ---- global policy (cost protection) ----
  getPolicy() { return { ...defaultPolicy(), ...(db.policy || {}) }; },
  setPolicy(patch) {
    db.policy = { ...defaultPolicy(), ...(db.policy || {}), ...patch };
    persist();
    return db.policy;
  },

  // ---- domain collections (namespaced) ----
  list: (coll, userId) => db[coll].filter((r) => r.userId === userId),
  get: (coll, userId, id) => db[coll].find((r) => r.userId === userId && r.id === id),
  // internal use only: look up a row by id across all owners (orchestrator worker)
  findByIdAny: (coll, id) => db[coll].find((r) => r.id === id),
  // internal use only: every row of a collection, regardless of owner.
  // Only used by administrator endpoints and system diagnostics - never for a
  // response that is scoped to a single user.
  allOf: (coll) => (Array.isArray(db[coll]) ? db[coll].slice() : []),
  insert(coll, row) { db[coll].push(row); persist(); return row; },
  update(coll, userId, id, patch) {
    const row = db[coll].find((r) => r.userId === userId && r.id === id);
    if (!row) return null;
    Object.assign(row, patch, { updatedAt: new Date().toISOString() });
    persist();
    return row;
  },
  remove(coll, userId, id) {
    const before = db[coll].length;
    db[coll] = db[coll].filter((r) => !(r.userId === userId && r.id === id));
    persist();
    return db[coll].length !== before;
  },
  count: (coll, userId) => db[coll].filter((r) => r.userId === userId).length,

  // ---- settings ----
  getSettings(userId) { return db.settings[userId] || defaultSettings(); },
  setSettings(userId, patch) {
    db.settings[userId] = { ...defaultSettings(), ...(db.settings[userId] || {}), ...patch };
    persist();
    return db.settings[userId];
  },

  // ---- generic documents (e.g. assistantSettings keyed by userId) ----
  getDoc(coll, key) { return db[coll] && db[coll][key]; },
  setDoc(coll, key, val) { if (!db[coll]) db[coll] = {}; db[coll][key] = val; persist(); return val; },
  all(coll) { return db[coll] || []; },

  // ---- providers (global runtime state) ----
  getProvider(id) { return db.providers[id]; },
  setProvider(id, patch) {
    db.providers[id] = { ...(db.providers[id] || {}), ...patch, updatedAt: new Date().toISOString() };
    persist();
    return db.providers[id];
  },
  allProviders: () => db.providers,

  // ---- audit ----
  audit(row) {
    db.audit.push(row);
    if (db.audit.length > 5000) db.audit = db.audit.slice(-4000);
    persist();
    // also mirror to append-only file for tamper-evident trail
    try {
      fs.appendFileSync(path.join(config.dataDir, 'audit.log'), JSON.stringify(row) + '\n', { mode: 0o600 });
    } catch {}
  },
  listAudit(userId, limit = 200) {
    return db.audit.filter((r) => r.userId === userId).slice(-limit).reverse();
  },

  // ---- memory ----
  searchMemory(userId, q) {
    const rows = db.memory.filter((r) => r.userId === userId);
    if (!q) return rows;
    const needle = String(q).toLowerCase();
    return rows.filter((r) => (r.key + ' ' + r.value + ' ' + (r.tags || []).join(' ')).toLowerCase().includes(needle));
  },
};

export function defaultSettings() {
  return {
    defaultAgent: 'general',
    defaultProvider: 'auto',
    maxSteps: 4,
    dailyRequestCap: 100,   // local guard against free-quota burn
    memoryEnabled: true,
  };
}

/**
 * Global cost-protection policy. FREE BY DEFAULT: paid usage is off and the
 * ceiling is zero until the administrator explicitly changes it.
 */
export function defaultPolicy() {
  return {
    paidEnabled: false,          // paid operations are blocked
    monthlyCeilingUsd: 0,        // global spend ceiling (0 = no paid spend allowed)
    perUserCeilingUsd: 0,
    providerCeilings: {},        // { providerId: usd }
    paidApprovedBy: null,        // admin userId that enabled paid usage
    paidApprovedAt: null,
    updatedAt: null,
  };
}

/** Sum of recorded cost, optionally scoped to one user and/or one month. */
export function spendUsd({ userId = null, month = null } = {}) {
  let total = 0;
  for (const row of db.usage) {
    if (userId && row.userId !== userId) continue;
    if (month && String(row.createdAt || '').slice(0, 7) !== month) continue;
    total += Number(row.costUsd) || 0;
  }
  return Math.round(total * 1e6) / 1e6;
}

/** Counts quota-consuming usage rows for a user, resource type and ISO day (UTC). */
export function usageCount(userId, resource, day) {
  let n = 0;
  for (const row of db.usage) {
    if (row.userId !== userId) continue;
    // A request that failed on the provider side (missing free capacity, 5xx,
    // rate limit, timeout) must not eat the user's quota. Abuse is handled by
    // the rate limiter instead.
    if (row.ok === false) continue;
    if (resource && (row.resource || 'text') !== resource) continue;
    if (day && String(row.createdAt || '').slice(0, 10) !== day) continue;
    n++;
  }
  return n;
}

export function usageSummary(userId) {
  const rows = store.list('usage', userId);
  const today = new Date().toISOString().slice(0, 10);
  const byProvider = {};
  let totalIn = 0, totalOut = 0, todayCount = 0, errors = 0;
  for (const r of rows) {
    totalIn += r.inputTokens || 0;
    totalOut += r.outputTokens || 0;
    if ((r.createdAt || '').slice(0, 10) === today) todayCount++;
    if (r.ok === false) errors++;
    const p = byProvider[r.provider] || (byProvider[r.provider] = { requests: 0, inputTokens: 0, outputTokens: 0, errors: 0 });
    p.requests++; p.inputTokens += r.inputTokens || 0; p.outputTokens += r.outputTokens || 0;
    if (r.ok === false) p.errors++;
  }
  const cap = store.getSettings(userId).dailyRequestCap || 100;
  return { totalRequests: rows.length, totalInputTokens: totalIn, totalOutputTokens: totalOut, todayRequests: todayCount, errors, byProvider, dailyRequestCap: cap, dailyRemaining: Math.max(0, cap - todayCount) };
}

load();
