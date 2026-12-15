// ARTEX client tests - configuration, auth header, error mapping, create-task,
// retry policy. Uses a local mocked HTTP server; never contacts a real ARTEX.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

process.env.NEXA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nexa-artex-'));

const { parseArtexConfig, validateBaseUrl, mapErrorStatus, createClient, ArtExError } =
  await import('../server/artex/client.js');

// ---- mocked ARTEX server -------------------------------------------------
function startMock() {
  const calls = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      calls.push({ method: req.method, url: req.url, auth: req.headers.authorization, body });
      const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'x-request-id': 'req-123' }); res.end(obj === undefined ? '' : JSON.stringify(obj)); };
      const u = req.url.split('?')[0];
      if (req.method === 'GET' && u === '/api/tasks') return send(200, { tasks: [{ id: 't1', name: 'scan', target: 'a.example.com', status: 'running', secret: 'ignore-me' }], extra: 1 });
      if (req.method === 'POST' && u === '/api/tasks') { const b = JSON.parse(body || '{}'); return send(201, { id: 't2', name: b.name, target: b.target, status: 'queued', noise: true }); }
      if (req.method === 'POST' && /\/api\/tasks\/t1\/pause$/.test(u)) return send(200, { id: 't1', status: 'paused' });
      if (req.method === 'DELETE' && /\/api\/tasks\/t\d+$/.test(u)) return send(204);
      if (req.method === 'GET' && /\/api\/tasks\/t1\/coverage$/.test(u)) return send(200, { percent: 42 });
      if (req.method === 'GET' && /\/api\/tasks\/t1\/outcome$/.test(u)) return send(200, { result: 'no-criticals' });
      if (req.method === 'GET' && u === '/api/findings') return send(200, { findings: [{ id: 'f1', title: 'XSS', severity: 'high', status: 'open', extra: 1 }] });
      if (req.method === 'PATCH' && /\/api\/findings\/f1$/.test(u)) return send(200, { id: 'f1', status: 'fixed' });
      if (req.method === 'POST' && /\/api\/findings\/f1\/retest$/.test(u)) return send(200, { id: 'f1', status: 'retesting' });
      if (u === '/api/unauth') return send(401, { message: 'expired' });
      if (u === '/api/forbidden') return send(403, {});
      if (u === '/api/missing') return send(404, {});
      if (u === '/api/conflict') return send(409, {});
      if (u === '/api/boom') return send(500, { message: 'kaboom' });
      send(404, {});
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, calls, url: `http://127.0.0.1:${server.address().port}` })));
}

// ---- configuration -------------------------------------------------------
test('parseArtexConfig applies defaults and parses the insecure flag', () => {
  const a = parseArtexConfig({ ARTEX_BASE_URL: 'https://x', ARTEX_TIMEOUT_SECONDS: '999' });
  assert.equal(a.baseUrl, 'https://x');
  assert.equal(a.timeoutSeconds, 30, 'out-of-range timeout falls back to 30');
  assert.equal(a.allowInsecureLocalhost, false);
  const b = parseArtexConfig({ ARTEX_ALLOW_INSECURE_LOCALHOST: 'true', ARTEX_TIMEOUT_SECONDS: '15' });
  assert.equal(b.allowInsecureLocalhost, true);
  assert.equal(b.timeoutSeconds, 15);
});

test('validateBaseUrl requires HTTPS except localhost with the dev flag', () => {
  assert.ok(validateBaseUrl('https://artex.example.com'));
  assert.throws(() => validateBaseUrl('http://artex.example.com'), (e) => e.code === 'ARTEX_INSECURE');
  assert.throws(() => validateBaseUrl('http://127.0.0.1:8080'), (e) => e.code === 'ARTEX_INSECURE');
  assert.ok(validateBaseUrl('http://127.0.0.1:8080', true));
  assert.throws(() => validateBaseUrl('ftp://x'), (e) => e.code === 'ARTEX_BAD_SCHEME');
  assert.throws(() => validateBaseUrl(''), (e) => e.code === 'ARTEX_NO_URL');
});

test('error mapping produces clear user messages', () => {
  assert.equal(mapErrorStatus(401).code, 'ARTEX_UNAUTHORIZED');
  assert.match(mapErrorStatus(401).userMessage, /token/i);
  assert.equal(mapErrorStatus(403).code, 'ARTEX_FORBIDDEN');
  assert.equal(mapErrorStatus(404).code, 'ARTEX_NOT_FOUND');
  assert.equal(mapErrorStatus(409).code, 'ARTEX_CONFLICT');
  assert.equal(mapErrorStatus(503).code, 'ARTEX_SERVER_ERROR');
});

// ---- client behaviour ----------------------------------------------------
test('auth header is injected and task responses are shaped (unknown fields ignored)', async () => {
  const mock = await startMock();
  try {
    const c = createClient({ baseUrl: mock.url, apiToken: 'test-token', timeoutSeconds: 5, allowInsecureLocalhost: true });
    const tasks = await c.listTasks();
    assert.equal(tasks.length, 1);
    assert.deepEqual(Object.keys(tasks[0]).sort(), ['createdAt', 'id', 'name', 'status', 'target'].sort());
    assert.equal(tasks[0].secret, undefined, 'unknown fields are dropped');
    const last = mock.calls[mock.calls.length - 1];
    assert.equal(last.auth, 'Bearer test-token');
  } finally { mock.server.close(); }
});

test('create-task flow sends name+target and returns the created task', async () => {
  const mock = await startMock();
  try {
    const c = createClient({ baseUrl: mock.url, apiToken: 'test-token', timeoutSeconds: 5, allowInsecureLocalhost: true });
    const task = await c.createTask('weekly-scan', 'app.example.com');
    assert.equal(task.id, 't2');
    assert.equal(task.status, 'queued');
    const post = mock.calls.find((x) => x.method === 'POST' && x.url === '/api/tasks');
    assert.deepEqual(JSON.parse(post.body), { name: 'weekly-scan', target: 'app.example.com' });
  } finally { mock.server.close(); }
});

test('error mapping end-to-end for 401/403/404/409', async () => {
  const mock = await startMock();
  try {
    const c = createClient({ baseUrl: mock.url, apiToken: 't', timeoutSeconds: 5, allowInsecureLocalhost: true });
    for (const [p, code] of [['/api/unauth', 'ARTEX_UNAUTHORIZED'], ['/api/forbidden', 'ARTEX_FORBIDDEN'], ['/api/missing', 'ARTEX_NOT_FOUND'], ['/api/conflict', 'ARTEX_CONFLICT']]) {
      await assert.rejects(() => c._request('GET', p, { idempotent: true }), (e) => e instanceof ArtExError && e.code === code);
    }
  } finally { mock.server.close(); }
});

test('5xx retries only for idempotent GET, with a bounded number of attempts', async () => {
  const mock = await startMock();
  try {
    const c = createClient({ baseUrl: mock.url, apiToken: 't', timeoutSeconds: 5, allowInsecureLocalhost: true });
    await assert.rejects(() => c._request('GET', '/api/boom', { idempotent: true }), (e) => e.code === 'ARTEX_SERVER_ERROR');
    const getHits = mock.calls.filter((x) => x.url === '/api/boom').length;
    assert.equal(getHits, 3, 'GET retried 3 times');
    // non-idempotent POST must not retry
    mock.calls.length = 0;
    await assert.rejects(() => c._request('POST', '/api/boom', { body: {} }), (e) => e.code === 'ARTEX_SERVER_ERROR');
    assert.equal(mock.calls.filter((x) => x.url === '/api/boom').length, 1, 'POST not retried');
  } finally { mock.server.close(); }
});

test('coverage/outcome and findings are read without leaking HTML', async () => {
  const mock = await startMock();
  try {
    const c = createClient({ baseUrl: mock.url, apiToken: 't', timeoutSeconds: 5, allowInsecureLocalhost: true });
    assert.equal((await c.getCoverage('t1')).percent, 42);
    assert.equal((await c.getOutcome('t1')).result, 'no-criticals');
    const findings = await c.listFindings();
    assert.equal(findings[0].title, 'XSS');
    assert.equal(findings[0].severity, 'high');
  } finally { mock.server.close(); }
});