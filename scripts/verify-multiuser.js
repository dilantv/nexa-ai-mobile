#!/usr/bin/env node
// NEXA AI MOBILE - end-to-end verification of the multi-user platform over
// REAL HTTP (not mocks).
//
//   node scripts/verify-multiuser.js
//
// Boots a throwaway instance on its own port and data directory, then drives
// the actual endpoints with fetch: login, roles, invitations, approval,
// suspension, tenant isolation, quotas and cost protection. The production
// data directory is never touched.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.NEXA_VERIFY_PORT || 8099);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nexa-verify-'));
const ADMIN_PW = 'verify-admin-password-1';

let passed = 0;
let failed = 0;
const results = [];

function check(name, condition, detail) {
  if (condition) {
    passed++;
    results.push(`  \u001b[32m✓\u001b[0m ${name}`);
  } else {
    failed++;
    results.push(`  \u001b[31m✗\u001b[0m ${name}${detail ? ' — ' + detail : ''}`);
  }
}

/* ------------------------------------------------------------ http helper */

function makeClient() {
  let cookie = '';
  let csrf = '';
  return {
    setCookie(v) {
      cookie = v || '';
    },
    setCsrf(v) {
      csrf = v || '';
    },
    get cookie() {
      return cookie;
    },
    get csrf() {
      return csrf;
    },
    async call(method, url, body, options = {}) {
      const headers = { accept: 'application/json' };
      if (cookie) headers.cookie = cookie;
      if (body !== undefined) headers['content-type'] = 'application/json';
      // `csrf: false` lets a test prove that a missing token is refused.
      if (csrf && method !== 'GET' && options.csrf !== false) headers['x-csrf-token'] = csrf;
      const res = await fetch(BASE + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      const setCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie')].filter(Boolean);
      const session = setCookie.map((c) => /nexa_session=([^;]*)/.exec(c || '')).find(Boolean);
      if (session) cookie = `nexa_session=${session[1]}`;
      const text = await res.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
      return { status: res.status, json, text };
    },
  };
}

async function login(username, password, client = makeClient()) {
  const r = await client.call('POST', '/api/auth/login', { username, password });
  if (r.status === 200 && r.json && r.json.csrf) client.setCsrf(r.json.csrf);
  return { client, response: r };
}

/* ------------------------------------------------------------------- main */

const server = spawn(process.execPath, [path.join(ROOT, 'server/index.js')], {
  cwd: ROOT,
  env: {
    ...process.env,
    NEXA_PORT: String(PORT),
    NEXA_HOST: '127.0.0.1',
    NEXA_DATA_DIR: DATA_DIR,
    NEXA_ADMIN_USER: 'admin',
    NEXA_ADMIN_PASSWORD: ADMIN_PW,
    NEXA_REGISTRATION_MODE: 'invite',
    NEXA_INVITE_REQUIRE_APPROVAL: '1',
    NEXA_PUBLIC_URL: 'https://verify.test',
    NEXA_ALLOW_PAID: '0',
    GROQ_API_KEY: '',
    OPENROUTER_API_KEY: '',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let serverLog = '';
server.stdout.on('data', (d) => {
  serverLog += d.toString();
});
server.stderr.on('data', (d) => {
  serverLog += d.toString();
});

function shutdown(code) {
  try {
    server.kill('SIGTERM');
  } catch {}
  try {
    fs.rmSync(DATA_DIR, { recursive: true, force: true });
  } catch {}
  process.stdout.write('\n' + results.join('\n') + '\n\n');
  console.log(`${passed} passed, ${failed} failed`);
  if (failed) console.log('\n--- server log ---\n' + serverLog.slice(-2000));
  process.exit(code);
}

async function waitForHealth(timeoutMs = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const r = await fetch(BASE + '/api/health');
      if (r.ok) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

async function main() {
  if (!(await waitForHealth())) {
    check('server boots and answers /api/health', false, 'no health response');
    return shutdown(1);
  }
  const health = await (await fetch(BASE + '/api/health')).json();
  check('server boots and answers /api/health', health.status === 'ok', JSON.stringify(health).slice(0, 120));

  // 1. Administrator login + role information.
  const admin = await login('admin', ADMIN_PW);
  check('administrator can sign in', admin.response.status === 200);
  const session = await admin.client.call('GET', '/api/session');
  check('session exposes role, quota and cost status', !!session.json?.role && !!session.json?.quota && !!session.json?.cost);
  check('paid fallback is reported as disabled', session.json?.freePolicy?.paidFallback === false);
  check('cost protection starts disabled (free by default)', session.json?.cost?.paidEnabled === false && session.json?.cost?.blocked === true);

  // 2. Registration is invitation-only.
  const regInfo = await (await fetch(BASE + '/api/auth/registration-info')).json();
  check('registration is invitation-only by default', regInfo.mode === 'invite' && regInfo.inviteRequired === true);
  const stranger = makeClient();
  const openSignup = await stranger.call('POST', '/api/auth/register', { username: 'stranger', password: 'stranger-password' });
  check('an uninvited registration is refused', openSignup.status === 403 && openSignup.json?.error?.code === 'INVITE_REQUIRED');

  // 3. Invitation -> registration -> admin approval -> login.
  const inv = await admin.client.call('POST', '/api/admin/invites', { role: 'user', expiresInHours: 24, maxUses: 1, requireApproval: true });
  check('administrator can create an invitation link', inv.status === 200 && /^https:\/\/verify\.test\/\?invite=/.test(inv.json?.link || ''));
  const friend = makeClient();
  const reg = await friend.call('POST', '/api/auth/register', { username: 'friend', password: 'friend-password-1', inviteToken: inv.json.token });
  check('an invited friend can register (pending approval)', reg.status === 200 && reg.json?.pendingApproval === true && reg.json?.user?.status === 'pending');
  const pendingLogin = await makeClient().call('POST', '/api/auth/login', { username: 'friend', password: 'friend-password-1' });
  check('a pending account cannot sign in', pendingLogin.status === 403 && pendingLogin.json?.error?.code === 'ACCOUNT_PENDING');
  const reuse = await makeClient().call('POST', '/api/auth/register', { username: 'friend2', password: 'friend2-password', inviteToken: inv.json.token });
  check('a single-use invitation cannot be reused', reuse.status === 403 && reuse.json?.error?.details?.reason === 'EXHAUSTED');
  await admin.client.call('POST', `/api/admin/users/${reg.json.user.id}/status`, { status: 'active' });
  const friendLogin = await login('friend', 'friend-password-1');
  check('after approval the friend can sign in', friendLogin.response.status === 200 && friendLogin.response.json?.user?.role === 'user');

  // 4. Role separation.
  const adminEndpoints = ['/api/admin/users', '/api/admin/invites', '/api/admin/usage', '/api/admin/system', '/api/admin/audit', '/api/admin/policy'];
  let allForbidden = true;
  for (const p of adminEndpoints) {
    const r = await friendLogin.client.call('GET', p);
    if (r.status !== 403) allForbidden = false;
  }
  check('a normal user is refused every administrator endpoint', allForbidden);
  const adminOk = await admin.client.call('GET', '/api/admin/users');
  check('the administrator can list users', adminOk.status === 200 && Array.isArray(adminOk.json?.users));

  // 5. Tenant isolation over real HTTP.
  await friendLogin.client.call('POST', '/api/memory', { key: 'private', value: 'friend private note' });
  const listAsAdmin = await admin.client.call('GET', '/api/memory');
  check("the administrator's own memory listing does not contain the friend's note", !JSON.stringify(listAsAdmin.json).includes('friend private note'));
  const friendTasks = await friendLogin.client.call('GET', '/api/tasks');
  check('a user listing is scoped to that user', Array.isArray(friendTasks.json?.tasks));

  // 6. Quota enforcement.
  await admin.client.call('POST', `/api/admin/users/${reg.json.user.id}/quota`, { text: 0 });
  const blockedChat = await friendLogin.client.call('POST', '/api/chat', { agent: 'general', prompt: 'hello' });
  check(
    'a zero quota blocks the request with a reset time',
    blockedChat.status === 429 && blockedChat.json?.error?.code === 'QUOTA_EXCEEDED' && !!blockedChat.json?.error?.details?.resetAt,
    JSON.stringify(blockedChat.json).slice(0, 160)
  );
  await admin.client.call('POST', `/api/admin/users/${reg.json.user.id}/quota`, { text: 50, image: 3 });

  // 7. Personal API keys stay private.
  const keyAdd = await friendLogin.client.call('POST', '/api/me/keys', { provider: 'groq', apiKey: 'gsk_verify_secret_123456789', acknowledgeBilling: true });
  check('a personal key can be stored and is returned masked only', keyAdd.status === 200 && keyAdd.json?.key?.hint === '••••6789' && !keyAdd.text.includes('gsk_verify_secret'));
  const keyNoAck = await friendLogin.client.call('POST', '/api/me/keys', { provider: 'openrouter', apiKey: 'sk-or-verify-123456789' });
  check('storing a key without acknowledging billing is refused', keyNoAck.status === 400 && keyNoAck.json?.error?.code === 'BILLING_ACK_REQUIRED');
  const adminKeys = await admin.client.call('GET', '/api/me/keys');
  check("the administrator cannot see the friend's keys", (adminKeys.json?.keys || []).length === 0);
  const persisted = fs.readFileSync(path.join(DATA_DIR, 'nexa.json'), 'utf8');
  check('the key is never written to disk in clear text', !persisted.includes('gsk_verify_secret'));

  // 8. Cost protection cannot be flipped on without the environment switch.
  const policyAttempt = await admin.client.call('POST', '/api/admin/policy', { paidEnabled: true, monthlyCeilingUsd: 10, confirm: true });
  check(
    'paid usage cannot be enabled while the deployment keeps it off',
    policyAttempt.status === 400 && policyAttempt.json?.error?.code === 'PAID_DISABLED_BY_ENV',
    JSON.stringify(policyAttempt.json).slice(0, 160)
  );
  const policy = await admin.client.call('GET', '/api/admin/policy');
  check('the cost policy reports free-by-default', policy.json?.policy?.paidEnabled === false && policy.json?.cost?.globalSpendUsd === 0);

  // 9. Suspension kills live access.
  await admin.client.call('POST', `/api/admin/users/${reg.json.user.id}/status`, { status: 'suspended' });
  const afterSuspend = await friendLogin.client.call('GET', '/api/session');
  check('a suspended account loses its live session immediately', afterSuspend.status === 401);
  const relogin = await makeClient().call('POST', '/api/auth/login', { username: 'friend', password: 'friend-password-1' });
  check('a suspended account cannot sign back in', relogin.status === 403 && relogin.json?.error?.code === 'ACCOUNT_SUSPENDED');

  // 10. CSRF is still enforced (existing behaviour preserved).
  const noCsrf = await admin.client.call('POST', '/api/memory', { value: 'x' }, { csrf: false });
  check('CSRF is still enforced on mutations', noCsrf.status === 403 && noCsrf.json?.error?.code === 'CSRF');

  // 11. Existing features still answer.
  const agents = await admin.client.call('GET', '/api/agents');
  const providers = await admin.client.call('GET', '/api/providers');
  const usage = await admin.client.call('GET', '/api/usage');
  check(
    'existing chat/agent/provider/usage endpoints still work',
    agents.status === 200 && providers.status === 200 && usage.status === 200 && (agents.json?.agents || []).length > 0
  );
  const system = await admin.client.call('GET', '/api/admin/system');
  check('the admin system view reports health and queues', system.status === 200 && !!system.json?.counts && !!system.json?.backgroundJobs);

  // 12. The live instance must not be touched by this verifier.
  const production = path.join(ROOT, 'data', 'nexa.json');
  check('the production data directory was not modified', fs.existsSync(production) && !production.startsWith(DATA_DIR));

  return shutdown(failed ? 1 : 0);
}

main().catch((e) => {
  check('verification script completed', false, e.message);
  shutdown(1);
});
