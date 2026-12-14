// NEXA AI MOBILE - multi-user, permissions, quotas, cost protection and
// personal API key tests.
//
// These tests drive the REAL HTTP router (server/router.js) through a mock
// request/response pair, so what is asserted is the actual endpoint behaviour:
// authentication, CSRF, role checks, tenant isolation and quota enforcement.
//
// No network access, no real provider keys.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { EventEmitter } from 'node:events';

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nexa-multiuser-'));
process.env.NEXA_DATA_DIR = DATA_DIR;
process.env.NEXA_ADMIN_USER = 'admin';
process.env.NEXA_ADMIN_PASSWORD = 'admin-test-password-123';
process.env.NEXA_PUBLIC_URL = 'https://nexa.test';
process.env.NEXA_REGISTRATION_MODE = 'invite';
process.env.NEXA_INVITE_REQUIRE_APPROVAL = '1';
process.env.NEXA_ALLOW_UNVERIFIED_FREE = '0';

const { config } = await import('../server/config.js');
const { store, uid, db_ref, usageCount, flush } = await import('../server/store.js');
const { handleApi } = await import('../server/router.js');
const { bootstrapAdmin } = await import('../server/auth.js');
const { HttpError } = await import('../server/security.js');
const rbac = await import('../server/rbac.js');
const users = await import('../server/users.js');
const quotas = await import('../server/quotas.js');
const userkeys = await import('../server/userkeys.js');

bootstrapAdmin();

/* ------------------------------------------------------------- HTTP harness */

let ipCounter = 0;
const nextIp = () => `10.9.${Math.floor(ipCounter / 250) % 250}.${(ipCounter++ % 250) + 1}`;

function mockReq({ method, url, headers = {}, body = null, ip }) {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = headers;
  req.socket = { remoteAddress: ip || nextIp(), encrypted: false };
  req.destroy = () => {};
  queueMicrotask(() => {
    if (body !== null && body !== undefined) req.emit('data', Buffer.from(JSON.stringify(body)));
    req.emit('end');
  });
  return req;
}

function mockRes() {
  return {
    statusCode: 200,
    headers: {},
    chunks: [],
    headersSent: false,
    setHeader(k, v) {
      this.headers[String(k).toLowerCase()] = v;
    },
    writeHead(status, h) {
      this.statusCode = status;
      this.headersSent = true;
      if (h) for (const [k, v] of Object.entries(h)) this.headers[String(k).toLowerCase()] = v;
      return this;
    },
    write(chunk) {
      this.chunks.push(String(chunk));
      return true;
    },
    end(chunk) {
      if (chunk) this.chunks.push(String(chunk));
      this.ended = true;
      return this;
    },
  };
}

/**
 * Call the real router the way server/index.js does, including its error
 * translation, and return a convenient result object.
 */
async function api(method, path, { body, cookie, csrf, ip } = {}) {
  const headers = {};
  if (body !== undefined && body !== null) headers['content-type'] = 'application/json';
  if (cookie) headers.cookie = cookie;
  if (csrf) headers['x-csrf-token'] = csrf;
  const req = mockReq({ method, url: path, headers, body: body ?? null, ip });
  const res = mockRes();
  try {
    await handleApi(req, res, new URL(path, 'http://localhost'));
  } catch (e) {
    const status = e && (e.status || 400);
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: e.message, code: e.code, details: e.details } }));
  }
  const raw = res.chunks.join('');
  let json = null;
  try {
    json = JSON.parse(raw);
  } catch {
    json = null;
  }
  const setCookie = res.headers['set-cookie'] || '';
  const token = /nexa_session=([^;]+)/.exec(setCookie);
  return { status: res.statusCode, json, raw, cookie: token ? `nexa_session=${token[1]}` : null };
}

/** Log in and return a ready-to-use session handle. */
async function login(username, password) {
  const r = await api('POST', '/api/auth/login', { body: { username, password } });
  assert.equal(r.status, 200, `login failed for ${username}: ${r.raw}`);
  return { cookie: r.cookie, csrf: r.json.csrf, user: r.json.user };
}

const adminPw = 'admin-test-password-123';
const adminSession = await login('admin', adminPw);

async function createInvite(overrides = {}) {
  const r = await api('POST', '/api/admin/invites', {
    body: { role: 'user', expiresInHours: 24, maxUses: 1, requireApproval: true, ...overrides },
    cookie: adminSession.cookie,
    csrf: adminSession.csrf,
  });
  assert.equal(r.status, 200, r.raw);
  return r.json; // { invite, token, link }
}

/** Register a friend and (optionally) approve them. Returns the session. */
async function makeFriend(name, { approve = true } = {}) {
  const inv = await createInvite();
  const reg = await api('POST', '/api/auth/register', { body: { username: name, password: 'friend-password-1', inviteToken: inv.token } });
  assert.equal(reg.status, 200, reg.raw);
  const id = reg.json.user.id;
  if (approve) {
    const a = await api('POST', `/api/admin/users/${id}/status`, { body: { status: 'active' }, cookie: adminSession.cookie, csrf: adminSession.csrf });
    assert.equal(a.status, 200, a.raw);
  }
  return { id, username: name, password: 'friend-password-1' };
}

/* ------------------------------------------------------------------- tests */

test('registration is invite-only by default and refuses an uninvited signup', async () => {
  const info = await api('GET', '/api/auth/registration-info');
  assert.equal(info.json.mode, 'invite');
  assert.equal(info.json.inviteRequired, true);

  const r = await api('POST', '/api/auth/register', { body: { username: 'stranger', password: 'stranger-password-1' } });
  assert.equal(r.status, 403);
  assert.equal(r.json.error.code, 'INVITE_REQUIRED');
  assert.equal(store.findUserByUsername('stranger'), undefined);
});

test('an invitation link can be inspected, is single-use, and requires approval', async () => {
  const inv = await createInvite({ maxUses: 1, requireApproval: true });
  assert.match(inv.link, /^https:\/\/nexa\.test\/\?invite=/);
  assert.ok(inv.token.length > 20);
  // The token is never stored in clear text.
  assert.equal(store.listInvites().some((i) => i.tokenHash === inv.token), false);

  const check = await api('GET', `/api/auth/invite?token=${inv.token}`);
  assert.equal(check.json.valid, true);

  const reg = await api('POST', '/api/auth/register', { body: { username: 'friend1', password: 'friend1-password', inviteToken: inv.token } });
  assert.equal(reg.status, 200);
  assert.equal(reg.json.pendingApproval, true);
  assert.equal(reg.json.user.status, 'pending');
  assert.equal(reg.json.user.role, 'user');

  // Second use of a single-use invite is refused.
  const reuse = await api('POST', '/api/auth/register', { body: { username: 'friend1b', password: 'friend1b-password', inviteToken: inv.token } });
  assert.equal(reuse.status, 403);
  assert.equal(reuse.json.error.details.reason, 'EXHAUSTED');

  // A pending account cannot sign in.
  const pending = await api('POST', '/api/auth/login', { body: { username: 'friend1', password: 'friend1-password' } });
  assert.equal(pending.status, 403);
  assert.equal(pending.json.error.code, 'ACCOUNT_PENDING');

  // After approval the account works.
  const id = reg.json.user.id;
  await api('POST', `/api/admin/users/${id}/status`, { body: { status: 'active' }, cookie: adminSession.cookie, csrf: adminSession.csrf });
  const ok = await api('POST', '/api/auth/login', { body: { username: 'friend1', password: 'friend1-password' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.user.role, 'user');
});

test('invitations expire and can be revoked', async () => {
  const expiring = await createInvite({ expiresInHours: 1 });
  // Simulate the clock moving past the expiry.
  store.updateInvite(expiring.invite.id, { expiresAt: Date.now() - 1000 });
  const expiredCheck = await api('GET', `/api/auth/invite?token=${expiring.token}`);
  assert.equal(expiredCheck.json.valid, false);
  assert.equal(expiredCheck.json.reason, 'EXPIRED');
  const expiredReg = await api('POST', '/api/auth/register', { body: { username: 'latefriend', password: 'latefriend-pass' , inviteToken: expiring.token } });
  assert.equal(expiredReg.status, 403);
  assert.equal(expiredReg.json.error.details.reason, 'EXPIRED');

  const live = await createInvite();
  const revoke = await api('POST', `/api/admin/invites/${live.invite.id}/revoke`, { cookie: adminSession.cookie, csrf: adminSession.csrf });
  assert.equal(revoke.status, 200);
  assert.equal(revoke.json.invite.revoked, true);
  const revokedCheck = await api('GET', `/api/auth/invite?token=${live.token}`);
  assert.equal(revokedCheck.json.valid, false);
  assert.equal(revokedCheck.json.reason, 'REVOKED');
  const revokedReg = await api('POST', '/api/auth/register', { body: { username: 'revokedfriend', password: 'revokedfriend-pass', inviteToken: live.token } });
  assert.equal(revokedReg.status, 403);
});

test('two users cannot reach each other private data', async () => {
  const alice = await makeFriend('alice');
  const bob = await makeFriend('bob');
  const aSession = await login('alice', alice.password);
  const bSession = await login('bob', bob.password);

  // Alice writes a task row and a memory note.
  const task = store.insert('tasks', {
    id: uid('task_'),
    userId: alice.id,
    agent: 'general',
    prompt: 'alice private prompt',
    state: 'succeeded',
    steps: [],
    approvals: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  const mem = await api('POST', '/api/memory', { body: { key: 'secret', value: 'alice private note' }, cookie: aSession.cookie, csrf: aSession.csrf });
  assert.equal(mem.status, 200);
  const memId = mem.json.memory.id;

  // Direct object access by id is refused (not 200, and nothing leaks).
  const readTask = await api('GET', `/api/tasks/${task.id}`, { cookie: bSession.cookie });
  assert.equal(readTask.status, 404);
  assert.equal(readTask.raw.includes('alice private prompt'), false);

  // Listings are scoped to the caller.
  const listTasks = await api('GET', '/api/tasks', { cookie: bSession.cookie });
  assert.equal(listTasks.json.tasks.length, 0);

  // Bob cannot see or delete Alice's memory.
  const bMemory = await api('GET', '/api/memory', { cookie: bSession.cookie });
  assert.equal(bMemory.json.memory.length, 0);
  const del = await api('DELETE', `/api/memory/${memId}`, { cookie: bSession.cookie, csrf: bSession.csrf });
  assert.equal(del.status, 200);
  assert.equal(del.json.removed, false);
  assert.equal(store.list('memory', alice.id).length, 1, 'Alice keeps her note');

  // Approving / cancelling someone else's task is impossible.
  const approve = await api('POST', `/api/tasks/${task.id}/approve`, { body: { approvalId: 'x', decision: 'approve' }, cookie: bSession.cookie, csrf: bSession.csrf });
  assert.equal(approve.status, 404);
  const cancel = await api('POST', `/api/tasks/${task.id}/cancel`, { cookie: bSession.cookie, csrf: bSession.csrf });
  assert.equal(cancel.status, 404);
});

test('a suspended account loses access immediately, even with a live session', async () => {
  const carol = await makeFriend('carol');
  const session = await login('carol', carol.password);
  assert.equal((await api('GET', '/api/session', { cookie: session.cookie })).status, 200);

  const suspend = await api('POST', `/api/admin/users/${carol.id}/status`, { body: { status: 'suspended' }, cookie: adminSession.cookie, csrf: adminSession.csrf });
  assert.equal(suspend.status, 200);
  assert.ok(suspend.json.sessionsDropped >= 1);

  const after = await api('GET', '/api/session', { cookie: session.cookie });
  assert.equal(after.status, 401, 'the live session is invalidated');

  const relogin = await api('POST', '/api/auth/login', { body: { username: 'carol', password: carol.password } });
  assert.equal(relogin.status, 403);
  assert.equal(relogin.json.error.code, 'ACCOUNT_SUSPENDED');

  // Reactivating restores access.
  await api('POST', `/api/admin/users/${carol.id}/status`, { body: { status: 'active' }, cookie: adminSession.cookie, csrf: adminSession.csrf });
  const back = await api('POST', '/api/auth/login', { body: { username: 'carol', password: carol.password } });
  assert.equal(back.status, 200);
});

test('ordinary users cannot reach administrator endpoints', async () => {
  const dave = await makeFriend('dave');
  const s = await login('dave', dave.password);
  const adminOnly = [
    ['GET', '/api/admin/users'],
    ['GET', '/api/admin/invites'],
    ['POST', '/api/admin/invites'],
    ['GET', '/api/admin/usage'],
    ['GET', '/api/admin/system'],
    ['GET', '/api/admin/audit'],
    ['GET', '/api/admin/policy'],
    ['POST', '/api/admin/policy'],
    ['GET', '/api/admin/resets'],
    ['POST', '/api/admin/resets'],
  ];
  for (const [method, p] of adminOnly) {
    const r = await api(method, p, { body: method === 'POST' ? {} : undefined, cookie: s.cookie, csrf: s.csrf });
    assert.equal(r.status, 403, `${method} ${p} should be forbidden for a user (got ${r.status})`);
    assert.equal(r.json.error.code, 'FORBIDDEN');
  }
  // Provider administration is admin-only too.
  const prov = await api('POST', '/api/providers/groq/enable', { body: { enabled: false }, cookie: s.cookie, csrf: s.csrf });
  assert.equal(prov.status, 403);
  const secret = await api('POST', '/api/admin/providers/groq/secret', { body: { apiKey: 'x'.repeat(20) }, cookie: s.cookie, csrf: s.csrf });
  assert.equal(secret.status, 403);
  // And the admin does have access.
  const okAdmin = await api('GET', '/api/admin/users', { cookie: adminSession.cookie });
  assert.equal(okAdmin.status, 200);
});

test('mutations require a valid CSRF token', async () => {
  const noCsrf = await api('POST', '/api/memory', { body: { value: 'x' }, cookie: adminSession.cookie });
  assert.equal(noCsrf.status, 403);
  assert.equal(noCsrf.json.error.code, 'CSRF');
  const badCsrf = await api('POST', '/api/memory', { body: { value: 'x' }, cookie: adminSession.cookie, csrf: 'not-the-token' });
  assert.equal(badCsrf.status, 403);
});

test('per-user quotas are enforced on the server with a reset time', async () => {
  const erin = await makeFriend('erin');
  const s = await login('erin', erin.password);

  // Administrator sets a tiny text quota.
  const setQuota = await api('POST', `/api/admin/users/${erin.id}/quota`, {
    body: { text: 1, image: 0 },
    cookie: adminSession.cookie,
    csrf: adminSession.csrf,
  });
  assert.equal(setQuota.status, 200);
  assert.equal(setQuota.json.quota.text, 1);

  // First request is allowed by the quota check (it will later fail for lack of
  // provider capacity, which is a different, expected failure).
  const first = await api('POST', '/api/chat', { body: { agent: 'general', prompt: 'hello' }, cookie: s.cookie, csrf: s.csrf });
  assert.notEqual(first.json.error?.code, 'QUOTA_EXCEEDED');

  // Record one consumed text request for today, then the next is refused.
  store.insert('usage', {
    id: uid('use_'),
    userId: erin.id,
    provider: 'none',
    model: 'none',
    resource: 'text',
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    ok: true,
    createdAt: new Date().toISOString(),
  });
  const second = await api('POST', '/api/chat', { body: { agent: 'general', prompt: 'hello again' }, cookie: s.cookie, csrf: s.csrf });
  assert.equal(second.status, 429);
  assert.equal(second.json.error.code, 'QUOTA_EXCEEDED');
  assert.equal(second.json.error.details.resource, 'text');
  assert.equal(second.json.error.details.limit, 1);
  assert.equal(second.json.error.details.used, 1);
  assert.ok(second.json.error.details.resetAt, 'the reset time is reported');
  assert.match(second.json.error.message, /Daily limit reached/);
  assert.match(second.json.error.message, /not a provider guarantee/);

  // A request that failed on the provider side does not consume quota: only
  // the successful request above counted (used === 1, not 2).
  assert.equal(usageCount(erin.id, 'text', quotas.dayKey()), 1);

  // A quota of 0 blocks immediately, and image/video resources are separate.
  assert.equal(quotas.checkQuota(erin.id, 'image').allowed, false);
  assert.equal(quotas.checkQuota(erin.id, 'video_real').allowed, true);
});

test('the last administrator cannot be removed, demoted or locked out', async () => {
  const adminRow = store.findUserByUsername('admin');

  // An administrator cannot suspend themselves...
  const selfSuspend = await api('POST', `/api/admin/users/${adminRow.id}/status`, { body: { status: 'suspended' }, cookie: adminSession.cookie, csrf: adminSession.csrf });
  assert.equal(selfSuspend.status, 400);
  assert.equal(selfSuspend.json.error.code, 'SELF_LOCKOUT');

  // ...cannot demote themselves out of the last admin seat...
  const selfDemote = await api('POST', `/api/admin/users/${adminRow.id}/role`, { body: { role: 'user' }, cookie: adminSession.cookie, csrf: adminSession.csrf });
  assert.equal(selfDemote.status, 400);
  assert.equal(selfDemote.json.error.code, 'LAST_ADMIN');

  // ...and cannot delete themselves through the admin endpoint.
  const selfDelete = await api('DELETE', `/api/admin/users/${adminRow.id}`, { cookie: adminSession.cookie, csrf: adminSession.csrf });
  assert.equal(selfDelete.status, 400);
  assert.equal(selfDelete.json.error.code, 'SELF_DELETE');

  // With a second administrator, role changes between admins are allowed.
  const eve = await makeFriend('eve-admin');
  const promoted = await api('POST', `/api/admin/users/${eve.id}/role`, { body: { role: 'admin' }, cookie: adminSession.cookie, csrf: adminSession.csrf });
  assert.equal(promoted.status, 200);
  assert.equal(promoted.json.user.role, 'admin');
  assert.equal(store.countAdmins(), 2);
  const eveSession = await login('eve-admin', eve.password);
  const demoted = await api('POST', `/api/admin/users/${adminRow.id}/role`, { body: { role: 'user' }, cookie: eveSession.cookie, csrf: eveSession.csrf });
  assert.equal(demoted.status, 200);
  assert.equal(store.countAdmins(), 1);
  // The remaining admin is protected again.
  const lastDemote = await api('POST', `/api/admin/users/${eve.id}/role`, { body: { role: 'user' }, cookie: eveSession.cookie, csrf: eveSession.csrf });
  assert.equal(lastDemote.status, 400);
  assert.equal(lastDemote.json.error.code, 'LAST_ADMIN');
  // Restore the owner as administrator (audited, exactly like any other change).
  await api('POST', `/api/admin/users/${adminRow.id}/role`, { body: { role: 'admin' }, cookie: eveSession.cookie, csrf: eveSession.csrf });
  assert.equal(store.countAdmins(), 2);
});

test('personal API keys are encrypted at rest, private per user, and never returned', async () => {
  const frank = await makeFriend('frank');
  const grace = await makeFriend('grace');
  const fSession = await login('frank', frank.password);
  const gSession = await login('grace', grace.password);

  const secret = 'gsk_super_secret_frank_key_1234567890';

  // Billing acknowledgement is mandatory.
  const noAck = await api('POST', '/api/me/keys', { body: { provider: 'groq', apiKey: secret }, cookie: fSession.cookie, csrf: fSession.csrf });
  assert.equal(noAck.status, 400);
  assert.equal(noAck.json.error.code, 'BILLING_ACK_REQUIRED');

  const created = await api('POST', '/api/me/keys', {
    body: { provider: 'groq', apiKey: secret, label: 'my key', acknowledgeBilling: true },
    cookie: fSession.cookie,
    csrf: fSession.csrf,
  });
  assert.equal(created.status, 200);
  assert.equal(created.json.key.hint, '••••7890');
  assert.equal(JSON.stringify(created.json).includes(secret), false, 'the response never contains the key');

  // Unknown providers are refused.
  const bad = await api('POST', '/api/me/keys', { body: { provider: 'nope', apiKey: secret, acknowledgeBilling: true }, cookie: fSession.cookie, csrf: fSession.csrf });
  assert.equal(bad.status, 400);
  assert.equal(bad.json.error.code, 'UNKNOWN_PROVIDER');

  // At rest: ciphertext only.
  const row = store.list('userkeys', frank.id)[0];
  assert.ok(row.cipher && row.iv && row.tag);
  assert.equal(JSON.stringify(row).includes(secret), false);
  const persisted = fs.readFileSync(flush(), 'utf8');
  assert.equal(persisted.includes(secret), false, 'the key never reaches disk in clear text');
  assert.equal(JSON.stringify(db_ref()).includes(secret), false);

  // It is decryptable only through the server-side helper.
  assert.equal(userkeys.revealKey(frank.id, 'groq').key, secret);
  assert.equal(userkeys.revealKey(grace.id, 'groq'), null, 'another user has no key');

  // Grace cannot see or delete Frank's key.
  const gList = await api('GET', '/api/me/keys', { cookie: gSession.cookie });
  assert.equal(gList.json.keys.length, 0);
  assert.equal(gList.raw.includes(secret), false);
  const gDelete = await api('DELETE', `/api/me/keys/${row.id}`, { cookie: gSession.cookie, csrf: gSession.csrf });
  assert.equal(gDelete.status, 404);
  assert.equal(store.list('userkeys', frank.id).length, 1);

  // Frank can remove it, and personal usage is tracked separately.
  const removed = await api('DELETE', `/api/me/keys/${row.id}`, { cookie: fSession.cookie, csrf: fSession.csrf });
  assert.equal(removed.status, 200);
  assert.equal(store.list('userkeys', frank.id).length, 0);
  assert.equal(userkeys.USAGE_MODE.PERSONAL, 'personal');
});

test('cost protection is free by default and paid usage needs explicit approval', async () => {
  // 1. Default: nothing paid can run.
  const base = quotas.costStatus();
  assert.equal(base.paidEnabled, false);
  assert.equal(base.blocked, true);
  assert.throws(() => quotas.assertPaidAllowed('usr_x', 0.02), (e) => e.code === 'PAID_DISABLED');

  // 2. The environment master switch alone is not enough.
  config.allowPaid = true;
  assert.throws(
    () => quotas.setPolicy(adminSession.user, { paidEnabled: true, monthlyCeilingUsd: 5 }),
    (e) => e.code === 'PAID_NEEDS_CONFIRMATION'
  );
  // 3. A ceiling is mandatory.
  assert.throws(
    () => quotas.setPolicy(adminSession.user, { paidEnabled: true, monthlyCeilingUsd: 0, confirm: true }),
    (e) => e.code === 'PAID_NEEDS_CEILING'
  );

  // 4. With the switch, a ceiling and confirmation, paid usage is enabled.
  const enabled = quotas.setPolicy(adminSession.user, { paidEnabled: true, monthlyCeilingUsd: 5, perUserCeilingUsd: 2, confirm: true });
  assert.equal(enabled.paidEnabled, true);
  assert.equal(enabled.paidApprovedBy, adminSession.user.id);
  assert.equal(quotas.costStatus().blocked, false);
  // An estimate still requires an acknowledgement for the account.
  assert.throws(() => quotas.assertPaidAllowed('usr_x', 0.02), (e) => e.code === 'PAID_NOT_APPROVED');
  assert.equal(quotas.assertPaidAllowed('usr_x', 0.02, { approvedByUser: true }).estimatedCostUsd, 0.02);

  // 5. Reaching the ceiling blocks everything again.
  store.insert('usage', {
    id: uid('use_'),
    userId: 'usr_x',
    provider: 'paid-demo',
    model: 'paid-demo',
    resource: 'text',
    costUsd: 5,
    ok: true,
    createdAt: new Date().toISOString(),
  });
  const capped = quotas.costStatus();
  assert.equal(capped.blocked, true);
  assert.equal(capped.reason, 'GLOBAL_CEILING_REACHED');
  assert.throws(() => quotas.assertPaidAllowed('usr_x', 0.01, { approvedByUser: true }), (e) => e.code === 'PAID_CEILING_REACHED');

  // 6. An ordinary user cannot change the policy at all.
  const eva = await makeFriend('eva');
  const s = await login('eva', eva.password);
  const attempt = await api('POST', '/api/admin/policy', { body: { paidEnabled: true, monthlyCeilingUsd: 100, confirm: true }, cookie: s.cookie, csrf: s.csrf });
  assert.equal(attempt.status, 403);

  // 7. Back to free-only for the remaining tests.
  quotas.setPolicy(adminSession.user, { paidEnabled: false, monthlyCeilingUsd: 0, perUserCeilingUsd: 0 });
  assert.equal(quotas.costStatus().blocked, true);
  config.allowPaid = false;
});

test('registration mode can be closed by the owner, and public mode can be enabled later', async () => {
  // The mode is read from the environment at start-up; the running app exposes
  // it read-only so a user can never widen registration themselves.
  const info = users.registrationInfo();
  assert.equal(info.mode, 'invite');
  assert.equal(info.approvalRequired, true);
  const asUser = await api('GET', '/api/auth/registration-info');
  assert.equal(asUser.json.mode, 'invite');
  // A user cannot rewrite the mode through the API...
  const dave2 = await makeFriend('mode-tester');
  const s = await login('mode-tester', dave2.password);
  const userAttempt = await api('POST', '/api/admin/policy', { body: { registrationMode: 'public' }, cookie: s.cookie, csrf: s.csrf });
  assert.equal(userAttempt.status, 403);
  // ...and even the administrator cannot widen it from the API: it is an
  // explicit deployment decision (NEXA_REGISTRATION_MODE).
  const adminAttempt = await api('POST', '/api/admin/policy', { body: { registrationMode: 'public' }, cookie: adminSession.cookie, csrf: adminSession.csrf });
  assert.equal(adminAttempt.status, 200); // policy endpoint ignores unknown keys
  assert.equal(users.registrationInfo().mode, 'invite');
  // Closed mode refuses every registration, invite or not.
  const inv = await createInvite();
  const savedMode = config.registrationMode;
  config.registrationMode = 'closed';
  const closed = await api('POST', '/api/auth/register', { body: { username: 'nobody', password: 'nobody-password', inviteToken: inv.token } });
  assert.equal(closed.status, 403);
  assert.equal(closed.json.error.code, 'REGISTRATION_CLOSED');
  config.registrationMode = savedMode;
});

test('password reset can be requested, issued by the admin, and consumed once', async () => {
  const henry = await makeFriend('henry');
  const requested = await api('POST', '/api/auth/reset/request', { body: { username: 'henry' } });
  assert.equal(requested.status, 200);
  assert.equal(requested.json.ok, true);
  // Unknown usernames get the same answer (no account enumeration).
  const unknown = await api('POST', '/api/auth/reset/request', { body: { username: 'does-not-exist' } });
  assert.equal(unknown.status, 200);
  assert.deepEqual(unknown.json, requested.json);

  const queue = await api('GET', '/api/admin/resets', { cookie: adminSession.cookie });
  assert.ok(queue.json.resets.some((r) => r.username === 'henry' && r.requested));

  const issued = await api('POST', '/api/admin/resets', { body: { userId: henry.id }, cookie: adminSession.cookie, csrf: adminSession.csrf });
  assert.equal(issued.status, 200);
  assert.ok(issued.json.token);

  const before = await login('henry', henry.password);
  const consumed = await api('POST', '/api/auth/reset/confirm', { body: { token: issued.json.token, password: 'brand-new-password' } });
  assert.equal(consumed.status, 200);
  assert.ok(consumed.json.sessionsDropped >= 1, 'existing sessions are dropped');
  assert.equal((await api('GET', '/api/session', { cookie: before.cookie })).status, 401);

  const reuse = await api('POST', '/api/auth/reset/confirm', { body: { token: issued.json.token, password: 'another-password' } });
  assert.equal(reuse.status, 400);
  assert.equal(reuse.json.error.code, 'RESET_USED');

  const relogin = await api('POST', '/api/auth/login', { body: { username: 'henry', password: 'brand-new-password' } });
  assert.equal(relogin.status, 200);
});

test('account deletion purges the tenant and keeps the audit trail', async () => {
  const ivan = await makeFriend('ivan');
  const s = await login('ivan', ivan.password);
  await api('POST', '/api/memory', { body: { value: 'ivan private' }, cookie: s.cookie, csrf: s.csrf });
  store.insert('usage', { id: uid('use_'), userId: ivan.id, resource: 'text', createdAt: new Date().toISOString(), ok: true });
  assert.equal(store.list('memory', ivan.id).length, 1);

  const del = await api('DELETE', `/api/admin/users/${ivan.id}`, { cookie: adminSession.cookie, csrf: adminSession.csrf });
  assert.equal(del.status, 200);
  assert.ok(del.json.removed.memory >= 1);
  assert.equal(store.findUserById(ivan.id), undefined);
  assert.equal(store.list('memory', ivan.id).length, 0);
  assert.equal(store.list('usage', ivan.id).length, 0);
  // The audit trail survives, with no personal data.
  assert.equal(store.allOf('audit').some((a) => a.userId === ivan.id && a.action === 'user.delete'), true);
  assert.equal((await api('GET', '/api/session', { cookie: s.cookie })).status, 401);
});

test('existing functionality still works for the admin, with quota and cost surfaced', async () => {
  const s = await login('admin', adminPw);
  const session = await api('GET', '/api/session', { cookie: s.cookie });
  assert.equal(session.status, 200);
  assert.equal(session.json.user.role, 'admin');
  assert.equal(session.json.freePolicy.paidFallback, false);
  assert.ok(session.json.quota.limits.text > 0);
  assert.equal(session.json.cost.paidEnabled, false);
  assert.ok(Array.isArray(session.json.role.permissions));
  assert.equal(session.json.role.permissions.includes('admin.users.manage'), true);

  // The original endpoints still answer.
  assert.equal((await api('GET', '/api/agents', { cookie: s.cookie })).status, 200);
  assert.equal((await api('GET', '/api/tools', { cookie: s.cookie })).status, 200);
  assert.equal((await api('GET', '/api/providers', { cookie: s.cookie })).status, 200);
  assert.equal((await api('GET', '/api/usage', { cookie: s.cookie })).status, 200);
  assert.equal((await api('GET', '/api/audit', { cookie: s.cookie })).status, 200);
  assert.equal((await api('GET', '/api/settings', { cookie: s.cookie })).status, 200);
  assert.equal((await api('GET', '/api/health')).status, 200);
  // Admin-only reporting works for the admin.
  assert.equal((await api('GET', '/api/admin/system', { cookie: s.cookie })).status, 200);
  assert.equal((await api('GET', '/api/admin/usage', { cookie: s.cookie })).status, 200);
  assert.equal((await api('GET', '/api/admin/audit', { cookie: s.cookie })).status, 200);
  assert.equal((await api('GET', '/api/me', { cookie: s.cookie })).status, 200);
});

test('role helpers grant exactly the documented permissions', () => {
  assert.equal(rbac.can({ role: 'admin' }, 'admin.users.manage'), true);
  assert.equal(rbac.can({ role: 'user' }, 'admin.users.manage'), false);
  assert.equal(rbac.can({ role: 'user' }, 'chat.use'), true);
  assert.equal(rbac.can(null, 'chat.use'), false);
  assert.equal(rbac.normaliseRole('ADMIN'), 'admin');
  assert.equal(rbac.normaliseRole('weird'), 'user');
  assert.throws(() => rbac.assertCan({ role: 'user' }, 'admin.system.read'), (e) => e instanceof HttpError && e.status === 403);
});
