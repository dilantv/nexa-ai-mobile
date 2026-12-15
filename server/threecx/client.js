// NEXA - 3CX PBX client (control plane only).
//
// 3CX is the ONLY telephony integration. This module is a thin client for the
// 3CX call-control/configuration REST API (XAPI): it tests connectivity, lists
// users, places a call to your extension and reads the call log.
//
// IMPORTANT (honest): 3CX cannot run inside Termux/Android, and the HTTP API is
// only exposed on editions that include the Call Control/Configuration API. The
// endpoint paths below are configurable because they differ between 3CX
// versions/editions - verify them against YOUR 3CX instance. This client never
// streams call audio; see docs/THREECX.md for the voice-media limitation.
import { config } from '../config.js';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export class ThreeCxError extends Error {
  constructor(userMessage, { code, status, requestId, detail } = {}) {
    super(userMessage);
    this.name = 'ThreeCxError';
    this.userMessage = userMessage;
    this.code = code || 'THREECX_ERROR';
    this.status = status || 0;
    this.requestId = requestId || null;
    this.detail = detail ? String(detail).slice(0, 300) : null;
  }
}

export function parseThreeCxConfig(env = process.env) {
  const n = Number(env.THREECX_TIMEOUT_SECONDS);
  const flag = String(env.THREECX_ALLOW_INSECURE_LOCALHOST || '').toLowerCase();
  return {
    baseUrl: String(env.THREECX_BASE_URL || '').trim(),
    apiToken: String(env.THREECX_API_TOKEN || '').trim(),
    clientId: String(env.THREECX_CLIENT_ID || '').trim(),
    clientSecret: String(env.THREECX_CLIENT_SECRET || '').trim(),
    department: String(env.THREECX_DEPARTMENT || '').trim(),
    timeoutSeconds: Number.isFinite(n) && n > 0 && n <= 300 ? n : 30,
    allowInsecureLocalhost: ['1', 'true', 'yes', 'on'].includes(flag),
  };
}

export function validateBaseUrl(baseUrl, allowInsecureLocalhost = false) {
  if (!baseUrl) throw new ThreeCxError('3CX base URL is not configured.', { code: 'THREECX_NO_URL' });
  let u;
  try { u = new URL(baseUrl); } catch { throw new ThreeCxError('3CX base URL is invalid.', { code: 'THREECX_BAD_URL' }); }
  if (!['https:', 'http:'].includes(u.protocol)) throw new ThreeCxError('3CX base URL must use https.', { code: 'THREECX_BAD_SCHEME' });
  const local = LOCAL_HOSTS.has(u.hostname.toLowerCase());
  if (u.protocol === 'http:' && !(local && allowInsecureLocalhost)) {
    throw new ThreeCxError('3CX must use HTTPS (plain HTTP is allowed only for localhost development).', { code: 'THREECX_INSECURE' });
  }
  return u;
}

export function mapErrorStatus(status, { requestId, detail } = {}) {
  switch (true) {
    case status === 400: return new ThreeCxError('3CX rejected the request (bad parameters).', { code: 'THREECX_BAD_REQUEST', status, requestId, detail });
    case status === 401: return new ThreeCxError('3CX authentication failed — check the API token / client credentials.', { code: 'THREECX_UNAUTHORIZED', status, requestId, detail });
    case status === 403: return new ThreeCxError('3CX denied this action (role/permission or edition does not expose the API).', { code: 'THREECX_FORBIDDEN', status, requestId, detail });
    case status === 404: return new ThreeCxError('3CX endpoint not found — verify the API path for your edition.', { code: 'THREECX_NOT_FOUND', status, requestId, detail });
    case status === 409: return new ThreeCxError('3CX reports a conflicting state.', { code: 'THREECX_CONFLICT', status, requestId, detail });
    case status >= 500: return new ThreeCxError('3CX is temporarily unavailable.', { code: 'THREECX_SERVER_ERROR', status, requestId, detail });
    default: return new ThreeCxError(`3CX request failed (HTTP ${status}).`, { code: 'THREECX_HTTP_ERROR', status, requestId, detail });
  }
}

export function isConfigured(cfg = config.threecx) {
  return !!(cfg.baseUrl && (cfg.apiToken || (cfg.clientId && cfg.clientSecret)));
}

export function createClient(cfg = config.threecx, paths = {}) {
  const P = {
    tokenPath: paths.tokenPath || '/connect/token',
    healthPath: paths.healthPath || '/xapi/v1/Users',
    makeCallPath: paths.makeCallPath || '/xapi/v1/CallControl/MakeCall',
    activeCallsPath: paths.activeCallsPath || '/xapi/v1/ActiveCalls',
    callLogPath: paths.callLogPath || '/xapi/v1/CallLog',
  };
  const base = () => validateBaseUrl(cfg.baseUrl, cfg.allowInsecureLocalhost);
  const timeoutMs = () => Math.max(1000, Math.min(300, Number(cfg.timeoutSeconds) || 30) * 1000);

  let cachedToken = null, tokenExpiry = 0;
  async function getToken() {
    if (cfg.apiToken) return cfg.apiToken;
    if (!(cfg.clientId && cfg.clientSecret)) throw new ThreeCxError('3CX credentials are not configured.', { code: 'THREECX_NO_AUTH' });
    if (cachedToken && Date.now() < tokenExpiry) return cachedToken;
    const url = new URL(P.tokenPath.replace(/^\//, ''), base().href.replace(/\/?$/, '/'));
    const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), timeoutMs());
    try {
      const res = await fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({ grant_type: 'client_credentials', client_id: cfg.clientId, client_secret: cfg.clientSecret }).toString(),
        signal: ctrl.signal,
      });
      const text = await res.text();
      let json = null; try { json = JSON.parse(text); } catch {}
      if (!res.ok) throw mapErrorStatus(res.status, { detail: json && json.error });
      cachedToken = json.token || json.access_token;
      tokenExpiry = Date.now() + (Number(json.expires_in || 3600) - 60) * 1000;
      if (!cachedToken) throw new ThreeCxError('3CX token endpoint did not return a token.', { code: 'THREECX_TOKEN' });
      return cachedToken;
    } finally { clearTimeout(t); }
  }

  async function request(method, path, { body, idempotent = false, attempts = 3 } = {}) {
    const url = new URL(path.replace(/^\//, ''), base().href.replace(/\/?$/, '/'));
    let lastErr = null;
    for (let i = 0; i < (idempotent ? attempts : 1); i++) {
      const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), timeoutMs());
      let res = null, json = null, text = '';
      try {
        const token = await getToken();
        const headers = { Accept: 'application/json', Authorization: `Bearer ${token}` };
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: ctrl.signal });
        text = await res.text();
        if (text) { try { json = JSON.parse(text); } catch { json = null; } }
      } catch (e) {
        clearTimeout(t);
        if (e instanceof ThreeCxError) { lastErr = e; if (!idempotent) throw e; }
        else lastErr = new ThreeCxError(e.name === 'AbortError' ? '3CX request timed out.' : 'Could not reach 3CX.', { code: 'THREECX_NETWORK', detail: e.message });
      } finally { clearTimeout(t); }

      if (res) {
        const requestId = res.headers.get('x-request-id') || res.headers.get('request-id');
        if (res.ok) return { data: json, status: res.status, requestId };
        const mapped = mapErrorStatus(res.status, { requestId, detail: json && (json.message || json.error) });
        if (idempotent && res.status >= 500 && i < attempts - 1) { await sleep(Math.min(2000, 250 * 2 ** i)); lastErr = mapped; continue; }
        throw mapped;
      }
      if (idempotent && i < attempts - 1) { await sleep(Math.min(2000, 250 * 2 ** i)); continue; }
      if (lastErr) throw lastErr;
    }
    throw lastErr || new ThreeCxError('3CX request failed.');
  }

  return {
    paths: P,
    async testConnection() {
      const r = await request('GET', P.healthPath, { idempotent: true });
      const users = Array.isArray(r.data) ? r.data : (r.data && (r.data.value || r.data.items)) || [];
      return { ok: true, status: r.status, requestId: r.requestId, userCount: Array.isArray(users) ? users.length : null };
    },
    async listUsers() { const r = await request('GET', P.healthPath, { idempotent: true }); return pickUsers(r.data); },
    async makeCall(extension, destination) {
      // Body shape is configurable-by-server; keep it minimal and documented.
      const r = await request('POST', P.makeCallPath, { body: { extension: String(extension), destination: destination ? String(destination) : undefined } });
      return { ok: true, status: r.status, requestId: r.requestId, raw: boundedJson(r.data) };
    },
    async listActiveCalls() { const r = await request('GET', P.activeCallsPath, { idempotent: true }); return pickCalls(r.data); },
    async getCallLog() { const r = await request('GET', P.callLogPath, { idempotent: true }); return pickCalls(r.data); },
    _request: request,
  };
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
const s = (v, max = 200) => (v === undefined || v === null ? null : String(v).slice(0, max));
function listOf(data) {
  if (Array.isArray(data)) return data;
  if (data && Array.isArray(data.value)) return data.value;
  if (data && Array.isArray(data.items)) return data.items;
  if (data && Array.isArray(data.data)) return data.data;
  return [];
}
function pickUsers(data) {
  return listOf(data).map((u) => ({ id: s(u.Id ?? u.id), number: s(u.Number ?? u.number ?? u.extension), name: s(u.DisplayName ?? u.Name ?? u.name, 120) })).filter((u) => u.id || u.number).slice(0, 500);
}
function pickCalls(data) {
  return listOf(data).map((c) => ({ id: s(c.Id ?? c.id), from: s(c.Caller ?? c.from, 60), to: s(c.Callee ?? c.to, 60), status: s(c.Status ?? c.status, 40), startTime: s(c.StartTime ?? c.startTime, 40) })).slice(0, 500);
}
function boundedJson(v) {
  try { const j = JSON.stringify(v ?? null); return j.length > 8000 ? { truncated: true } : JSON.parse(j); } catch { return null; }
}