// 3CX client tests - config, auth (bearer + client-credentials), error mapping,
// makeCall, retry. Uses a local mocked HTTP server; never contacts real 3CX.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

process.env.NEXA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nexa-3cx-'));

const { parseThreeCxConfig, validateBaseUrl, mapErrorStatus, createClient, isConfigured, ThreeCxError } =
  await import('../server/threecx/client.js');

function startMock() {
  const calls = [];
  const server = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => { body += c; });
    req.on('end', () => {
      calls.push({ method: req.method, url: req.url, auth: req.headers.authorization, body });
      const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'x-request-id': 'rq1' }); res.end(obj === undefined ? '' : JSON.stringify(obj)); };
      const u = req.url.split('?')[0];
      if (u === '/connect/token') return send(200, { token: 'client-token-xyz', expires_in: 3600 });
      if (u === '/xapi/v1/Users') return send(200, { value: [{ Id: 1, Number: '1001', DisplayName: 'Me' }] });
      if (u === '/xapi/v1/CallControl/MakeCall') return send(200, { ok: true });
      if (u === '/xapi/v1/CallLog') return send(200, { value: [{ Id: 'c1', Caller: '1001', Callee: '1002', Status: 'Answered' }] });
      if (u === '/xapi/v1/ActiveCalls') return send(200, []);
      if (u === '/boom') return send(500, { message: 'down' });
      if (u === '/unauth') return send(401, {});
      if (u === '/denied') return send(403, {});
      if (u === '/missing') return send(404, {});
      if (u === '/conflict') return send(409, {});
      send(404, {});
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, calls, url: `http://127.0.0.1:${server.address().port}` })));
}

test('parseThreeCxConfig defaults and flag', () => {
  const a = parseThreeCxConfig({ THREECX_BASE_URL: 'https://pbx', THREECX_TIMEOUT_SECONDS: '999' });
  assert.equal(a.baseUrl, 'https://pbx');
  assert.equal(a.timeoutSeconds, 30);
  assert.equal(a.allowInsecureLocalhost, false);
  const b = parseThreeCxConfig({ THREECX_ALLOW_INSECURE_LOCALHOST: '1', THREECX_TIMEOUT_SECONDS: '20' });
  assert.equal(b.allowInsecureLocalhost, true);
  assert.equal(b.timeoutSeconds, 20);
});

test('validateBaseUrl requires HTTPS except localhost', () => {
  assert.ok(validateBaseUrl('https://pbx.example.com'));
  assert.throws(() => validateBaseUrl('http://pbx.example.com'), (e) => e.code === 'THREECX_INSECURE');
  assert.throws(() => validateBaseUrl('http://127.0.0.1:5001'), (e) => e.code === 'THREECX_INSECURE');
  assert.ok(validateBaseUrl('http://127.0.0.1:5001', true));
  assert.throws(() => validateBaseUrl(''), (e) => e.code === 'THREECX_NO_URL');
});

test('error mapping messages', () => {
  assert.equal(mapErrorStatus(401).code, 'THREECX_UNAUTHORIZED');
  assert.match(mapErrorStatus(403).userMessage, /permission|edition/i);
  assert.equal(mapErrorStatus(404).code, 'THREECX_NOT_FOUND');
  assert.equal(mapErrorStatus(409).code, 'THREECX_CONFLICT');
  assert.equal(mapErrorStatus(500).code, 'THREECX_SERVER_ERROR');
});

test('bearer token is injected', async () => {
  const mock = await startMock();
  try {
    const c = createClient({ baseUrl: mock.url, apiToken: 'tok-123', timeoutSeconds: 5, allowInsecureLocalhost: true });
    const r = await c.testConnection();
    assert.equal(r.ok, true);
    assert.equal(mock.calls[0].auth, 'Bearer tok-123');
  } finally { mock.server.close(); }
});

test('client-credentials flow fetches a token and reuses it', async () => {
  const mock = await startMock();
  try {
    const c = createClient({ baseUrl: mock.url, clientId: 'cid', clientSecret: 'sec', timeoutSeconds: 5, allowInsecureLocalhost: true });
    await c.listUsers();
    await c.getCallLog();
    assert.equal(mock.calls.filter((x) => x.url === '/connect/token').length, 1, 'token cached');
    const users = await c.listUsers();
    assert.equal(users[0].number, '1001');
  } finally { mock.server.close(); }
});

test('makeCall posts the extension and returns ok', async () => {
  const mock = await startMock();
  try {
    const c = createClient({ baseUrl: mock.url, apiToken: 't', timeoutSeconds: 5, allowInsecureLocalhost: true });
    const r = await c.makeCall('1001');
    assert.equal(r.ok, true);
    const post = mock.calls.find((x) => x.url === '/xapi/v1/CallControl/MakeCall');
    assert.equal(JSON.parse(post.body).extension, '1001');
  } finally { mock.server.close(); }
});

test('5xx retries only idempotent GET', async () => {
  const mock = await startMock();
  try {
    const c = createClient({ baseUrl: mock.url, apiToken: 't', timeoutSeconds: 5, allowInsecureLocalhost: true });
    await assert.rejects(() => c._request('GET', '/boom', { idempotent: true }), (e) => e.code === 'THREECX_SERVER_ERROR');
    assert.equal(mock.calls.filter((x) => x.url === '/boom').length, 3);
    mock.calls.length = 0;
    await assert.rejects(() => c._request('POST', '/boom', { body: {} }), (e) => e.code === 'THREECX_SERVER_ERROR');
    assert.equal(mock.calls.filter((x) => x.url === '/boom').length, 1);
  } finally { mock.server.close(); }
});

test('isConfigured recognises bearer and client-credentials', () => {
  assert.equal(isConfigured({ baseUrl: 'https://x', apiToken: 't' }), true);
  assert.equal(isConfigured({ baseUrl: 'https://x', clientId: 'a', clientSecret: 'b' }), true);
  assert.equal(isConfigured({ baseUrl: 'https://x' }), false);
});