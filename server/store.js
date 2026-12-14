// NEXA AI MOBILE - JSON-backed persistence with atomic writes.
// Strict separation: each user's tasks/memory/usage are namespaced by userId.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';

const FILE = path.join(config.dataDir, 'nexa.json');

const empty = () => ({
  version: 1,
  users: [],          // { id, username, passwordHash, role, createdAt }
  sessions: [],       // { id, userId, tokenHash, csrf, createdAt, expiresAt, ua, ip }
  tasks: [],          // { id, userId, agent, prompt, state, steps[], result, error, createdAt, updatedAt, approvals[] }
  memory: [],         // { id, userId, key, value, tags[], createdAt }
  usage: [],          // { id, userId, provider, model, inputTokens, outputTokens, createdAt, ok, latencyMs, errorCode }
  audit: [],          // { id, ts, userId, action, detail, ip }
  settings: {},       // { userId: { defaultAgent, defaultProvider, maxSteps, dailyRequestCap } }
  providers: {},      // { id: { enabled, verifiedFree, models[], lastHealth, lastCheckedAt, notes } }
});

let db = empty();

function load() {
  try {
    if (fs.existsSync(FILE)) {
      db = { ...empty(), ...JSON.parse(fs.readFileSync(FILE, 'utf8')) };
    }
  } catch (e) {
    console.error('[store] failed to load, starting fresh:', e.message);
    db = empty();
  }
}

let writeTimer = null;
export function persist() {
  if (writeTimer) return;
  writeTimer = setTimeout(() => {
    writeTimer = null;
    const tmp = FILE + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify(db), { mode: 0o600 });
      fs.renameSync(tmp, FILE);
    } catch (e) {
      console.error('[store] persist failed:', e.message);
    }
  }, 40);
  writeTimer.unref?.();
}

export function db_ref() { return db; }

export const uid = (p = '') => p + crypto.randomBytes(9).toString('base64url');

export const store = {
  // ---- users ----
  findUserByUsername: (u) => db.users.find((x) => x.username.toLowerCase() === String(u).toLowerCase()),
  findUserById: (id) => db.users.find((x) => x.id === id),
  addUser(user) { db.users.push(user); persist(); return user; },
  countUsers: () => db.users.length,

  // ---- sessions ----
  addSession(s) { db.sessions.push(s); persist(); return s; },
  findSessionByHash(h) { return db.sessions.find((s) => s.tokenHash === h); },
  dropSession(id) { db.sessions = db.sessions.filter((s) => s.id !== id); persist(); },
  purgeExpiredSessions() {
    const now = Date.now();
    const before = db.sessions.length;
    db.sessions = db.sessions.filter((s) => s.expiresAt > now);
    if (before !== db.sessions.length) persist();
  },

  // ---- domain collections (namespaced) ----
  list: (coll, userId) => db[coll].filter((r) => r.userId === userId),
  get: (coll, userId, id) => db[coll].find((r) => r.userId === userId && r.id === id),
  // internal use only: look up a row by id across all owners (orchestrator worker)
  findByIdAny: (coll, id) => db[coll].find((r) => r.id === id),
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
