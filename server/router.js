// NEXA AI MOBILE - HTTP API router (zero-dependency, node:http).
import fs from 'node:fs';
import path from 'node:path';
import { config, saveProviderSecrets } from './config.js';
import { store, uid, usageSummary, defaultSettings, SCHEMA_VERSION } from './store.js';
import { HttpError, rateLimit, str, idStr, oneOf } from './security.js';
import { authenticate, createSession, resolveSession, setSessionCookie, clearSessionCookie, isSecure, clientIp, loginRateLimit } from './auth.js';
import { listAgents, getAgent, AGENTS } from './agents.js';
import { PROVIDERS, providerPublicInfo, isFreeModel } from './providers/registry.js';
import { healthCheck, refreshProviderModels, providerModels, candidateList } from './providers/adapter.js';
import { createTask, approveTask, cancelTask, pauseTask, resumeTask, publicTask, subscribe } from './orchestrator.js';
import { TOOLS } from './tools.js';
import { assertCan, can, isAdmin, publicRoleInfo, ROLES, USER_STATUS, normaliseRole } from './rbac.js';
import * as users from './users.js';
import * as quotas from './quotas.js';
import * as userkeys from './userkeys.js';
import * as personal from './personal/index.js';
import * as artex from './artex/routes.js';
import * as threecx from './threecx/routes.js';
import * as master from './master/index.js';
import * as voice from './voice/index.js';
import * as crm from './crm/index.js';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
  '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.apk': 'application/vnd.android.package-archive', '.sha256': 'text/plain; charset=utf-8',
};

function send(res, status, obj, headers = {}) {
  const body = typeof obj === 'string' ? obj : JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(body);
}
function ok(res, obj, headers) { send(res, 200, obj, headers); }

function securityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'geolocation=(), camera=(), microphone=()');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'");
}

async function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new HttpError(413, 'payload too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new HttpError(400, 'invalid JSON body')); }
    });
    req.on('error', reject);
  });
}

function requireAuth(ctx) {
  if (!ctx.session) throw new HttpError(401, 'authentication required', 'UNAUTHENTICATED');
}
function requireCsrf(ctx) {
  const hdr = ctx.req.headers['x-csrf-token'];
  if (!hdr || hdr !== ctx.session.csrf) throw new HttpError(403, 'invalid or missing CSRF token', 'CSRF');
}
function requirePermission(ctx, permission) {
  requireAuth(ctx);
  assertCan(ctx.user, permission);
}
function publicUser(u) {
  return {
    id: u.id,
    username: u.username,
    role: normaliseRole(u.role),
    status: u.status || USER_STATUS.ACTIVE,
    displayName: (u.profile && u.profile.displayName) || u.username,
    createdAt: u.createdAt,
    lastLoginAt: u.lastLoginAt || null,
  };
}

// --------------------------------------------------------------------------
export async function handleApi(req, res, url) {
  const method = req.method;
  const p = url.pathname;
  const ctx = { req, res, url, session: null, user: null };
  const session = resolveSession(req);
  if (session) { ctx.session = session.session; ctx.user = session.user; }

  // --- public endpoints ---
  if (p === '/api/health' && method === 'GET') {
    const provs = {};
    for (const id of Object.keys(PROVIDERS)) provs[id] = providerPublicInfo(id, store.getProvider(id) || {});
    const anyFree = Object.keys(PROVIDERS).some((id) => candidateList().some((c) => c.id === id));
    return ok(res, { status: 'ok', service: 'nexa-ai-mobile', version: '1.0.0', time: new Date().toISOString(), freeProvidersAvailable: anyFree, providers: provs });
  }
  if (p === '/api/auth/login' && method === 'POST') {
    loginRateLimit(req);
    const body = await readBody(req);
    const username = str(body.username || '', { min: 1, max: 100, name: 'username' });
    const password = str(body.password || '', { min: 1, max: 200, name: 'password' });
    const user = authenticate(username, password);
    store.audit({ id: uid('aud_'), ts: new Date().toISOString(), userId: user ? user.id : null, action: 'auth.login', detail: { username, success: !!user }, ip: clientIp(req) });
    if (!user) throw new HttpError(401, 'invalid credentials', 'BAD_CREDENTIALS');
    const { session: ses, token } = createSession(user, req);
    setSessionCookie(res, token, isSecure(req));
    return ok(res, { user: publicUser(user), csrf: ses.csrf });
  }
  if (p === '/api/auth/logout' && method === 'POST') {
    if (ctx.session) store.dropSession(ctx.session.id);
    clearSessionCookie(res, isSecure(req));
    return ok(res, { ok: true });
  }

  // --- registration (invitation based by default) ---
  if (p === '/api/auth/registration-info' && method === 'GET') {
    return ok(res, users.registrationInfo());
  }
  if (p === '/api/auth/invite' && method === 'GET') {
    // Lets the invite page say "this link is valid / expired / revoked" before
    // the friend types anything. Reveals nothing about the invitee.
    return ok(res, users.inspectInvite(url.searchParams.get('token') || ''));
  }
  if (p === '/api/auth/register' && method === 'POST') {
    const rl = rateLimit('register:' + clientIp(req), { limit: 6, windowMs: 15 * 60 * 1000 });
    if (!rl.allowed) throw new HttpError(429, 'too many registration attempts; try again later', 'RATE_LIMITED');
    const body = await readBody(req);
    const result = users.register({
      username: body.username,
      password: body.password,
      inviteToken: body.inviteToken || url.searchParams.get('invite') || '',
      ip: clientIp(req),
    });
    // Registration never logs the new account in: an administrator may still
    // have to approve it.
    return ok(res, { user: result.user, pendingApproval: result.pendingApproval, registration: users.registrationInfo() });
  }

  // --- password reset (no SMTP dependency: the owner hands the link over) ---
  if (p === '/api/auth/reset/request' && method === 'POST') {
    const rl = rateLimit('reset:' + clientIp(req), { limit: 5, windowMs: 15 * 60 * 1000 });
    if (!rl.allowed) throw new HttpError(429, 'too many reset requests; try again later', 'RATE_LIMITED');
    const body = await readBody(req);
    return ok(res, users.requestPasswordReset(body.username, clientIp(req)));
  }
  if (p === '/api/auth/reset/confirm' && method === 'POST') {
    const rl = rateLimit('resetconfirm:' + clientIp(req), { limit: 10, windowMs: 15 * 60 * 1000 });
    if (!rl.allowed) throw new HttpError(429, 'too many attempts; try again later', 'RATE_LIMITED');
    const body = await readBody(req);
    return ok(res, users.consumeResetToken(body.token, body.password));
  }

  // --- public, token-protected: 3CX inbound-call contact lookup (GET or POST) ---
  if (p === '/api/crm/lookup' && (method === 'GET' || method === 'POST')) return crm.handleLookup(req, res, url);

  // --- everything below requires auth ---
  requireAuth(ctx);  const userId = ctx.user.id;

  // general API rate limit
  const rl = rateLimit('api:' + userId, { limit: 300, windowMs: 60_000 });
  if (!rl.allowed) throw new HttpError(429, 'rate limit exceeded', 'RATE_LIMITED');

  // --- NEXA Personal Assistant (admin-only, modular) ---
  if (p === '/api/assistant' || p.startsWith('/api/assistant/')) return personal.handleApi(req, res, url, ctx);

  // --- ARTEX external service client (admin-only, modular) ---
  if (p === '/api/artex' || p.startsWith('/api/artex/')) return artex.handleApi(req, res, url, ctx);

  // --- 3CX PBX client (admin-only, modular) ---
  if (p === '/api/threecx' || p.startsWith('/api/threecx/')) return threecx.handleApi(req, res, url, ctx);

  // --- Master agent (plan/delegate) + Voice (TTS/STT) ---
  if (p === '/api/master' || p.startsWith('/api/master/')) return master.handleApi(req, res, url, ctx);
  if (p === '/api/voice' || p.startsWith('/api/voice/')) return voice.handleApi(req, res, url, ctx);

  // --- Local CRM (contacts/leads) ---
  if (p === '/api/crm' || p.startsWith('/api/crm/')) return crm.handleApi(req, res, url, ctx);

  if (p === '/api/session' && method === 'GET') {
    return ok(res, {
      user: publicUser(ctx.user),
      role: publicRoleInfo(ctx.user),
      csrf: ctx.session.csrf,
      agents: listAgents(),
      settings: store.getSettings(userId),
      quota: quotas.quotaStatus(userId),
      cost: quotas.costStatus(userId),
      registration: users.registrationInfo(),
      freePolicy: { allowUnverifiedFree: config.allowUnverifiedFree, paidFallback: false },
    });
  }

  // --- chat / tasks ---
  if (p === '/api/chat' && method === 'POST') {
    requireCsrf(ctx);
    const body = await readBody(req);
    const agent = oneOf(body.agent || 'general', Object.keys(AGENTS), 'agent');
    const prompt = str(body.prompt || '', { min: 1, max: 8000, name: 'prompt' });
    const provider = body.provider && body.provider !== 'auto' ? idStr(body.provider, 'provider') : null;
    const model = body.model ? str(body.model, { max: 120, name: 'model' }) : null;
    if (provider && PROVIDERS[provider] && model && !isFreeModel(provider, model, providerModels(provider))) {
      throw new HttpError(402, `model "${model}" is not verified free for ${provider}`, 'MODEL_NOT_FREE');
    }
    // Server-side quota enforcement. There is no paid fallback: when the limit
    // is reached the request stops, and the client is told which limit and when
    // it resets. Provider limits are enforced separately by the adapters.
    quotas.enforceQuota(userId, quotas.RESOURCE.TEXT);
    const task = agent === 'master'
      ? master.createMasterTask(userId, { prompt, provider, model })
      : createTask(userId, { agent, prompt, provider, model, allowTools: body.allowTools });
    return ok(res, { task: publicTask(task) });
  }

  if (p === '/api/tasks' && method === 'GET') {
    return ok(res, { tasks: store.list('tasks', userId).slice(-100).reverse().map(publicTask) });
  }
  if (p === '/api/tasks' && method === 'POST') {
    requireCsrf(ctx);
    const body = await readBody(req);
    const task = createTask(userId, body);
    return ok(res, { task: publicTask(task) });
  }
  let m;
  if ((m = p.match(/^\/api\/tasks\/([^/]+)$/)) && method === 'GET') {
    const t = store.get('tasks', userId, idStr(m[1], 'taskId'));
    if (!t) throw new HttpError(404, 'task not found');
    return ok(res, { task: publicTask(t) });
  }
  if ((m = p.match(/^\/api\/tasks\/([^/]+)\/approve$/)) && method === 'POST') {
    requireCsrf(ctx);
    const body = await readBody(req);
    const t = approveTask(userId, idStr(m[1], 'taskId'), idStr(body.approvalId, 'approvalId'), oneOf(body.decision || 'approve', ['approve', 'deny'], 'decision'));
    return ok(res, { task: publicTask(t) });
  }
  if ((m = p.match(/^\/api\/tasks\/([^/]+)\/cancel$/)) && method === 'POST') {
    requireCsrf(ctx);
    const t = cancelTask(userId, idStr(m[1], 'taskId'));
    return ok(res, { task: publicTask(t) });
  }
  if ((m = p.match(/^\/api\/tasks\/([^/]+)\/pause$/)) && method === 'POST') {
    requireCsrf(ctx);
    return ok(res, { task: publicTask(pauseTask(userId, idStr(m[1], 'taskId'))) });
  }
  if ((m = p.match(/^\/api\/tasks\/([^/]+)\/resume$/)) && method === 'POST') {
    requireCsrf(ctx);
    return ok(res, { task: publicTask(resumeTask(userId, idStr(m[1], 'taskId'))) });
  }

  // --- SSE events ---
  if (p === '/api/events' && method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write(`event: hello\ndata: {"ts":"${new Date().toISOString()}"}\n\n`);
    const unsub = subscribe(userId, (evt) => { try { res.write(`event: task\ndata: ${JSON.stringify(evt)}\n\n`); } catch {} });
    const hb = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 25000);
    req.on('close', () => { clearInterval(hb); unsub(); });
    return;
  }

  // --- providers ---
  if (p === '/api/providers' && method === 'GET') {
    const out = Object.keys(PROVIDERS).map((id) => providerPublicInfo(id, store.getProvider(id) || {}));
    return ok(res, { providers: out });
  }
  if ((m = p.match(/^\/api\/providers\/([^/]+)\/(refresh|health|enable)$/)) && method === 'POST') {
    // Provider administration is an administrator action: a refresh or a health
    // probe spends shared free quota, and toggling a provider affects everyone.
    requirePermission(ctx, 'admin.providers.manage');
    requireCsrf(ctx);
    const pid = idStr(m[1], 'providerId');
    if (!PROVIDERS[pid]) throw new HttpError(404, 'unknown provider');
    if (m[2] === 'refresh') {
      const models = await refreshProviderModels(pid);
      store.audit({ id: uid('aud_'), ts: new Date().toISOString(), userId, action: 'provider.refresh', detail: { provider: pid, freeModels: models.length }, ip: clientIp(req) });
      return ok(res, { provider: providerPublicInfo(pid, store.getProvider(pid) || {}) });
    }
    if (m[2] === 'health') {
      const h = await healthCheck(pid);
      return ok(res, { health: h, provider: providerPublicInfo(pid, store.getProvider(pid) || {}) });
    }
    // enable/disable
    const body = await readBody(req);
    const enabled = !!body.enabled;
    store.setProvider(pid, { enabled });
    store.audit({ id: uid('aud_'), ts: new Date().toISOString(), userId, action: 'provider.toggle', detail: { provider: pid, enabled }, ip: clientIp(req) });
    return ok(res, { provider: providerPublicInfo(pid, store.getProvider(pid) || {}) });
  }

  if ((m = p.match(/^\/api\/admin\/providers\/([^/]+)\/secret$/)) && method === 'POST') {
    requirePermission(ctx, 'admin.providers.manage');
    requireCsrf(ctx);
    const pid = idStr(m[1], 'providerId');
    if (!PROVIDERS[pid]) throw new HttpError(404, 'unknown provider');    const body = await readBody(req);
    if (body.apiKey !== undefined) {
      const key = str(body.apiKey, { max: 400, name: 'apiKey' });
      if (key && key.length < 8) throw new HttpError(400, 'api key looks too short');
      config.providers[pid].apiKey = key;
    }
    if (body.baseUrl !== undefined && pid === 'omniroute') {
      const bu = str(body.baseUrl, { max: 300, name: 'baseUrl' });
      config.providers[pid].baseUrl = bu;
      PROVIDERS.omniroute.baseUrl = bu;
    }
    if (body.models !== undefined && pid === 'omniroute') {
      if (!Array.isArray(body.models)) throw new HttpError(400, 'models must be an array');
      const models = body.models.slice(0, 200).map((m) => str(m, { max: 120, name: 'model' }).trim()).filter(Boolean);
      store.setProvider(pid, { models, lastCheckedAt: new Date().toISOString() });
    }
    saveProviderSecrets();
    // When a key is saved, immediately discover the provider's real free models
    // (e.g. Token Harbor IDs that must end in "-free").
    if (body.apiKey && PROVIDERS[pid].discoveryMode !== 'static') {
      try { await refreshProviderModels(pid); } catch { /* keep static fallback */ }
    }
    store.audit({ id: uid('aud_'), ts: new Date().toISOString(), userId, action: 'provider.secret.set', detail: { provider: pid, hasKey: !!config.providers[pid].apiKey }, ip: clientIp(req) });
    return ok(res, { provider: providerPublicInfo(pid, store.getProvider(pid) || {}) });
  }

  // --- memory ---
  if (p === '/api/memory' && method === 'GET') {
    const q = url.searchParams.get('q') || '';
    return ok(res, { memory: store.searchMemory(userId, q).slice(-200).reverse() });
  }
  if (p === '/api/memory' && method === 'POST') {
    requireCsrf(ctx);
    const body = await readBody(req);
    const row = { id: uid('mem_'), userId, key: str(body.key || 'note', { max: 120 }), value: str(body.value || '', { min: 1, max: 4000 }), category: oneOf(body.category || 'general', ['general', 'preference', 'project', 'instruction', 'knowledge', 'summary'], 'category'), tags: Array.isArray(body.tags) ? body.tags.slice(0, 10).map(String) : [], createdAt: new Date().toISOString() };
    store.insert('memory', row);
    store.audit({ id: uid('aud_'), ts: new Date().toISOString(), userId, action: 'memory.write', detail: { id: row.id }, ip: clientIp(req) });
    return ok(res, { memory: row });
  }
  if ((m = p.match(/^\/api\/memory\/([^/]+)$/)) && method === 'DELETE') {
    requireCsrf(ctx);
    const removed = store.remove('memory', userId, idStr(m[1]));
    store.audit({ id: uid('aud_'), ts: new Date().toISOString(), userId, action: 'memory.delete', detail: { id: m[1], removed }, ip: clientIp(req) });
    return ok(res, { removed });
  }

  // --- usage / settings / audit / meta ---
  if (p === '/api/usage' && method === 'GET') {
    return ok(res, { summary: usageSummary(userId), recent: store.list('usage', userId).slice(-60).reverse() });
  }
  if (p === '/api/settings' && method === 'GET') return ok(res, { settings: store.getSettings(userId) });
  if (p === '/api/settings' && method === 'POST') {
    requireCsrf(ctx);
    const body = await readBody(req);
    const patch = {};
    if (body.defaultAgent !== undefined) patch.defaultAgent = oneOf(body.defaultAgent, Object.keys({ researcher: 1, developer: 1, automation: 1, reviewer: 1, general: 1 }), 'defaultAgent');
    if (body.defaultProvider !== undefined) patch.defaultProvider = str(body.defaultProvider, { max: 40 });
    if (body.maxSteps !== undefined) patch.maxSteps = Math.max(1, Math.min(8, Number(body.maxSteps) || 4));
    if (body.dailyRequestCap !== undefined) patch.dailyRequestCap = Math.max(1, Math.min(1000, Number(body.dailyRequestCap) || 100));
    if (body.memoryEnabled !== undefined) patch.memoryEnabled = !!body.memoryEnabled;
    return ok(res, { settings: store.setSettings(userId, patch) });
  }
  if (p === '/api/audit' && method === 'GET') return ok(res, { audit: store.listAudit(userId, 200) });

  if (p === '/api/tools' && method === 'GET') {
    return ok(res, { tools: Object.values(TOOLS).map((t) => ({ name: t.name, level: t.level, description: t.description, permissions: t.permissions, requiresApproval: !!t.requiresApproval, disabled: !!t.disabled })) });
  }
  if (p === '/api/agents' && method === 'GET') return ok(res, { agents: listAgents() });

  /* ---------------- my account (any authenticated user) ---------------- */

  if (p === '/api/me' && method === 'GET') {
    return ok(res, {
      user: publicUser(ctx.user),
      role: publicRoleInfo(ctx.user),
      quota: quotas.quotaStatus(userId),
      cost: quotas.costStatus(userId),
      sessions: store.list('sessions', userId).length,
      keys: userkeys.listKeys(userId),
      usage: usageSummary(userId),
    });
  }

  if (p === '/api/me/profile' && method === 'POST') {
    requireCsrf(ctx);
    const body = await readBody(req);
    const displayName = str(body.displayName || '', { min: 1, max: 60, name: 'displayName' });
    store.updateUser(userId, { profile: { ...(ctx.user.profile || {}), displayName } });
    store.audit({ id: uid('aud_'), ts: new Date().toISOString(), userId, action: 'profile.update', detail: { displayName }, ip: clientIp(req) });
    return ok(res, { user: publicUser(store.findUserById(userId)) });
  }

  if (p === '/api/me/password' && method === 'POST') {
    requireCsrf(ctx);
    const body = await readBody(req);
    return ok(res, users.changeOwnPassword(ctx.user, body.currentPassword, body.newPassword));
  }

  if (p === '/api/me' && method === 'DELETE') {
    requireCsrf(ctx);
    const body = await readBody(req);
    const result = users.deleteOwnAccount(ctx.user, body.password);
    clearSessionCookie(res, isSecure(req));
    return ok(res, result);
  }

  if (p === '/api/me/quota' && method === 'GET') return ok(res, quotas.quotaStatus(userId));
  if (p === '/api/me/cost' && method === 'GET') return ok(res, quotas.costStatus(userId));

  /* ---------------- personal API keys (private per user) ---------------- */

  if (p === '/api/me/keys' && method === 'GET') {
    return ok(res, { keys: userkeys.listKeys(userId), mode: 'personal', note: 'Personal keys are used only by your account; your provider may charge your own account.' });
  }
  if (p === '/api/me/keys' && method === 'POST') {
    requireCsrf(ctx);
    const body = await readBody(req);
    const key = userkeys.addKey(userId, {
      provider: str(body.provider || '', { min: 1, max: 40, name: 'provider' }),
      apiKey: str(body.apiKey || '', { min: 8, max: 400, name: 'apiKey' }),
      label: body.label ? String(body.label).slice(0, 60) : '',
      acknowledgeBilling: body.acknowledgeBilling === true,
    });
    return ok(res, { key });
  }
  if ((m = p.match(/^\/api\/me\/keys\/([^/]+)$/)) && method === 'DELETE') {
    requireCsrf(ctx);
    return ok(res, userkeys.removeKey(userId, idStr(m[1], 'keyId')));
  }

  /* ------------------------- admin: user management -------------------- */

  if (p === '/api/admin/users' && method === 'GET') {
    requirePermission(ctx, 'admin.users.read');
    return ok(res, { users: users.listUsers() });
  }
  if (p === '/api/admin/users' && method === 'POST') {
    requirePermission(ctx, 'admin.users.manage');
    requireCsrf(ctx);
    const body = await readBody(req);
    const created = users.createUser({
      username: body.username,
      password: body.password,
      role: normaliseRole(body.role || ROLES.USER),
      status: body.status === USER_STATUS.PENDING ? USER_STATUS.PENDING : USER_STATUS.ACTIVE,
      createdBy: userId,
    });
    store.audit({ id: uid('aud_'), ts: new Date().toISOString(), userId, action: 'admin.user.create', detail: { username: created.username, role: created.role }, ip: clientIp(req) });
    return ok(res, { user: users.publicUser(created) });
  }
  if ((m = p.match(/^\/api\/admin\/users\/([^/]+)\/status$/)) && method === 'POST') {
    requirePermission(ctx, 'admin.users.manage');
    requireCsrf(ctx);
    const body = await readBody(req);
    return ok(res, users.setStatus(ctx.user, idStr(m[1], 'userId'), oneOf(body.status, [USER_STATUS.ACTIVE, USER_STATUS.SUSPENDED, USER_STATUS.PENDING], 'status')));
  }
  if ((m = p.match(/^\/api\/admin\/users\/([^/]+)\/role$/)) && method === 'POST') {
    requirePermission(ctx, 'admin.users.manage');
    requireCsrf(ctx);
    const body = await readBody(req);
    return ok(res, { user: users.setRole(ctx.user, idStr(m[1], 'userId'), oneOf(body.role, [ROLES.ADMIN, ROLES.USER], 'role')) });
  }
  if ((m = p.match(/^\/api\/admin\/users\/([^/]+)\/password$/)) && method === 'POST') {
    requirePermission(ctx, 'admin.users.manage');
    requireCsrf(ctx);
    const body = await readBody(req);
    return ok(res, users.setPassword(ctx.user, idStr(m[1], 'userId'), body.password));
  }
  if ((m = p.match(/^\/api\/admin\/users\/([^/]+)\/quota$/)) && method === 'POST') {
    requirePermission(ctx, 'admin.quotas.manage');
    requireCsrf(ctx);
    const body = await readBody(req);
    const target = idStr(m[1], 'userId');
    if (!store.findUserById(target)) throw new HttpError(404, 'user not found');
    return ok(res, { quota: quotas.setQuota(target, body) });
  }
  if ((m = p.match(/^\/api\/admin\/users\/([^/]+)$/)) && method === 'DELETE') {
    requirePermission(ctx, 'admin.users.manage');
    requireCsrf(ctx);
    return ok(res, users.deleteUser(ctx.user, idStr(m[1], 'userId')));
  }

  /* ------------------------- admin: invitations ------------------------ */

  if (p === '/api/admin/invites' && method === 'GET') {
    requirePermission(ctx, 'admin.invites.manage');
    return ok(res, { invites: users.listInvites(), registration: users.registrationInfo() });
  }
  if (p === '/api/admin/invites' && method === 'POST') {
    requirePermission(ctx, 'admin.invites.manage');
    requireCsrf(ctx);
    const body = await readBody(req);
    const created = users.createInvite(ctx.user, {
      role: body.role ? normaliseRole(body.role) : ROLES.USER,
      expiresInHours: body.expiresInHours,
      maxUses: body.maxUses,
      requireApproval: body.requireApproval,
      note: body.note,
    });
    return ok(res, created); // `link` and `token` are shown once, never stored
  }
  if ((m = p.match(/^\/api\/admin\/invites\/([^/]+)\/revoke$/)) && method === 'POST') {
    requirePermission(ctx, 'admin.invites.manage');
    requireCsrf(ctx);
    return ok(res, { invite: users.revokeInvite(ctx.user, idStr(m[1], 'inviteId')) });
  }

  /* --------------------- admin: password reset queue ------------------- */

  if (p === '/api/admin/resets' && method === 'GET') {
    requirePermission(ctx, 'admin.users.read');
    return ok(res, { resets: users.listResetRequests() });
  }
  if (p === '/api/admin/resets' && method === 'POST') {
    requirePermission(ctx, 'admin.users.manage');
    requireCsrf(ctx);
    const body = await readBody(req);
    return ok(res, users.issueResetToken(ctx.user, idStr(body.userId, 'userId')));
  }

  /* --------------------- admin: usage, cost, system -------------------- */

  if (p === '/api/admin/usage' && method === 'GET') {
    requirePermission(ctx, 'admin.quotas.manage');
    return ok(res, quotas.systemUsage());
  }
  if (p === '/api/admin/policy' && method === 'GET') {
    requirePermission(ctx, 'admin.system.read');
    return ok(res, { policy: quotas.policy(), cost: quotas.costStatus(), freePolicy: { allowUnverifiedFree: config.allowUnverifiedFree, paidFallback: false } });
  }
  if (p === '/api/admin/policy' && method === 'POST') {
    requirePermission(ctx, 'admin.policy.manage');
    requireCsrf(ctx);
    const body = await readBody(req);
    return ok(res, { policy: quotas.setPolicy(ctx.user, body), cost: quotas.costStatus() });
  }
  if (p === '/api/admin/system' && method === 'GET') {
    requirePermission(ctx, 'admin.system.read');
    const tasksByState = {};
    for (const t of store.allOf('tasks')) tasksByState[t.state] = (tasksByState[t.state] || 0) + 1;
    return ok(res, {
      status: 'ok',
      version: '1.0.0',
      schemaVersion: SCHEMA_VERSION,
      uptimeSec: Math.round(process.uptime()),
      memoryMb: Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10,
      node: process.version,
      counts: {
        users: store.countUsers(),
        admins: store.countAdmins(),
        activeSessions: store.allOf('sessions').length,
        invitesActive: store
          .listInvites()
          .filter((i) => !i.revoked && i.expiresAt > Date.now() && i.uses < i.maxUses).length,
        personalKeys: store.allOf('userkeys').length,
        shares: store.allOf('shares').length,
        storageFiles: store.allOf('files').length,
      },
      backgroundJobs: { tasksByState, pendingApprovals: store.allOf('tasks').filter((t) => t.state === 'awaiting_approval').length },
      providers: Object.keys(PROVIDERS).map((id) => providerPublicInfo(id, store.getProvider(id) || {})),
      cost: quotas.costStatus(),
      registration: users.registrationInfo(),
    });
  }
  if (p === '/api/admin/audit' && method === 'GET') {
    requirePermission(ctx, 'admin.audit.read');
    const limit = Math.min(1000, Math.max(1, Number(url.searchParams.get('limit')) || 200));
    const rows = store
      .allOf('audit')
      .slice(-limit)
      .reverse()
      .map((r) => {
        const owner = r.userId ? store.findUserById(r.userId) : null;
        return { ...r, username: owner ? owner.username : null };
      });
    return ok(res, { audit: rows });
  }

  throw new HttpError(404, 'not found');
}

// --------------------------------------------------------------------------
export function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end('method not allowed'); }
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const filePath = path.join(config.publicDir, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!filePath.startsWith(config.publicDir)) { res.writeHead(403); return res.end('forbidden'); }
  fs.stat(filePath, (err, st) => {
    if (err || !st.isFile()) {
      // SPA fallback
      const index = path.join(config.publicDir, 'index.html');
      fs.readFile(index, (e2, buf) => {
        if (e2) { res.writeHead(404); return res.end('not found'); }
        securityHeaders(res);
        res.writeHead(200, { 'Content-Type': MIME['.html'] });
        res.end(buf);
      });
      return;
    }
    securityHeaders(res);
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': (ext === '.html' || path.basename(filePath) === 'sw.js') ? 'no-store' : 'public, max-age=3600' });
    fs.createReadStream(filePath).pipe(res);
  });
}
