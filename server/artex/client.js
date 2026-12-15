// NEXA - ARTEX client (external self-hosted pentest platform). CLIENT ONLY.
//
// This module only talks to ARTEX over HTTP(S): it lists/creates tasks, reads
// status/findings/coverage/outcome and requests retests. It contains no
// exploitation logic and no local ARTEX code. Responses are treated as
// untrusted input: only known fields are read and everything is bounded.
import { config } from '../config.js';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export class ArtExError extends Error {
  constructor(userMessage, { code, status, requestId, detail } = {}) {
    super(userMessage);
    this.name = 'ArtExError';
    this.userMessage = userMessage;
    this.code = code || 'ARTEX_ERROR';
    this.status = status || 0;
    this.requestId = requestId || null;
    this.detail = detail ? String(detail).slice(0, 300) : null;
  }
}

// ---- configuration parsing / validation --------------------------------
export function parseArtexConfig(env = process.env) {
  const timeout = Number(env.ARTEX_TIMEOUT_SECONDS);
  const flag = String(env.ARTEX_ALLOW_INSECURE_LOCALHOST || '').toLowerCase();
  return {
    baseUrl: String(env.ARTEX_BASE_URL || '').trim(),
    apiToken: String(env.ARTEX_API_TOKEN || '').trim(),
    timeoutSeconds: Number.isFinite(timeout) && timeout > 0 && timeout <= 300 ? timeout : 30,
    allowInsecureLocalhost: ['1', 'true', 'yes', 'on'].includes(flag),
  };
}

export function validateBaseUrl(baseUrl, allowInsecureLocalhost = false) {
  if (!baseUrl) throw new ArtExError('ARTEX base URL is not configured.', { code: 'ARTEX_NO_URL' });
  let u;
  try { u = new URL(baseUrl); } catch { throw new ArtExError('ARTEX base URL is invalid.', { code: 'ARTEX_BAD_URL' }); }
  if (!['https:', 'http:'].includes(u.protocol)) {
    throw new ArtExError('ARTEX base URL must use https.', { code: 'ARTEX_BAD_SCHEME' });
  }
  const local = LOCAL_HOSTS.has(u.hostname.toLowerCase());
  if (u.protocol === 'http:' && !(local && allowInsecureLocalhost)) {
    throw new ArtExError('ARTEX must use HTTPS (plain HTTP is allowed only for localhost development).', { code: 'ARTEX_INSECURE' });
  }
  return u;
}

// ---- error mapping ------------------------------------------------------
export function mapErrorStatus(status, { requestId, detail } = {}) {
  switch (true) {
    case status === 401: return new ArtExError('ARTEX session expired — update the API token in Settings.', { code: 'ARTEX_UNAUTHORIZED', status, requestId, detail });
    case status === 403: return new ArtExError('ARTEX denied this action (permission or scope).', { code: 'ARTEX_FORBIDDEN', status, requestId, detail });
    case status === 404: return new ArtExError('The task or finding no longer exists on ARTEX.', { code: 'ARTEX_NOT_FOUND', status, requestId, detail });
    case status === 409: return new ArtExError('ARTEX rejected the request: the task is in a conflicting state.', { code: 'ARTEX_CONFLICT', status, requestId, detail });
    case status >= 500: return new ArtExError('ARTEX is temporarily unavailable.', { code: 'ARTEX_SERVER_ERROR', status, requestId, detail });
    default: return new ArtExError(`ARTEX request failed (HTTP ${status}).`, { code: 'ARTEX_HTTP_ERROR', status, requestId, detail });
  }
}

function requestIdFrom(res, json) {
  return (res && (res.headers.get('x-request-id') || res.headers.get('request-id') || res.headers.get('cf-ray'))) || (json && (json.requestId || json.request_id)) || null;
}

// ---- client -------------------------------------------------------------
export function createClient(cfg = config.artex) {
  const base = () => validateBaseUrl(cfg.baseUrl, cfg.allowInsecureLocalhost);
  const timeoutMs = () => Math.max(1000, Math.min(300, Number(cfg.timeoutSeconds) || 30) * 1000);

  async function request(method, path, { body, idempotent = false, attempts = 3 } = {}) {
    const url = new URL(path.replace(/^\//, ''), base().href.replace(/\/?$/, '/'));
    let lastErr = null;
    for (let i = 0; i < (idempotent ? attempts : 1); i++) {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), timeoutMs());
      let res = null, json = null, text = '';
      try {
        const headers = { Accept: 'application/json' };
        // Never log this header. Token is read at call time, not captured in logs.
        if (cfg.apiToken) headers.Authorization = `Bearer ${cfg.apiToken}`;
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: ctrl.signal });
        text = await res.text();
        if (text) { try { json = JSON.parse(text); } catch { json = null; } }
      } catch (e) {
        clearTimeout(t);
        const err = new ArtExError(e.name === 'AbortError' ? 'ARTEX request timed out.' : 'Could not reach ARTEX.', { code: 'ARTEX_NETWORK', detail: e.message });
        lastErr = err;
      } finally { clearTimeout(t); }

      if (res) {
        const requestId = requestIdFrom(res, json);
        if (res.ok) return { data: json, status: res.status, requestId };
        const mapped = mapErrorStatus(res.status, { requestId, detail: json && (json.message || json.error || json.detail) });
        // Retry only idempotent GETs on 5xx, with bounded exponential backoff.
        if (idempotent && res.status >= 500 && i < attempts - 1) {
          await sleep(Math.min(2000, 250 * 2 ** i) + Math.floor(Math.random() * 100));
          lastErr = mapped;
          continue;
        }
        throw mapped;
      }
      if (idempotent && i < attempts - 1) { await sleep(Math.min(2000, 250 * 2 ** i)); continue; }
      if (lastErr) throw lastErr;
    }
    throw lastErr || new ArtExError('ARTEX request failed.', { code: 'ARTEX_UNKNOWN' });
  }

  return {
    // GET /api/tasks — used as a lightweight connectivity/token probe.
    async testConnection() {
      const r = await request('GET', '/api/tasks', { idempotent: true });
      const tasks = pickTasks(r.data);
      return { ok: true, status: r.status, requestId: r.requestId, taskCount: tasks.length };
    },
    async login(username, password) {
      const r = await request('POST', '/api/auth/login', { body: { username, password } });
      const d = r.data || {};
      const token = d.token || d.access_token || d.accessToken || (d.data && (d.data.token || d.data.access_token)) || null;
      if (!token) throw new ArtExError('ARTEX login did not return a token.', { code: 'ARTEX_LOGIN', requestId: r.requestId });
      return { token, requestId: r.requestId };
    },
    async listTasks() {
      const r = await request('GET', '/api/tasks', { idempotent: true });
      return pickTasks(r.data);
    },
    async createTask(name, target) {
      const r = await request('POST', '/api/tasks', { body: { name, target } });
      return pickTask(r.data);
    },
    async pauseTask(taskId) { const r = await request('POST', `/api/tasks/${encodeURIComponent(taskId)}/pause`); return pickTask(r.data) || { id: taskId, status: 'paused' }; },
    async deleteTask(taskId) { const r = await request('DELETE', `/api/tasks/${encodeURIComponent(taskId)}`); return { ok: true, status: r.status, requestId: r.requestId }; },
    async listFindings() {
      const r = await request('GET', '/api/findings', { idempotent: true });
      return pickFindings(r.data);
    },
    async updateFinding(findingId, fields = {}) {
      const allowed = {};
      for (const k of ['status', 'severity', 'comment', 'assignee']) if (fields[k] !== undefined) allowed[k] = String(fields[k]).slice(0, 500);
      const r = await request('PATCH', `/api/findings/${encodeURIComponent(findingId)}`, { body: allowed });
      return pickFinding(r.data) || { id: findingId, ...allowed };
    },
    async retestFinding(findingId) { const r = await request('POST', `/api/findings/${encodeURIComponent(findingId)}/retest`); return pickFinding(r.data) || { id: findingId, status: 'retesting' }; },
    async getCoverage(taskId) { const r = await request('GET', `/api/tasks/${encodeURIComponent(taskId)}/coverage`, { idempotent: true }); return boundedJson(r.data); },
    async getOutcome(taskId) { const r = await request('GET', `/api/tasks/${encodeURIComponent(taskId)}/outcome`, { idempotent: true }); return boundedJson(r.data); },
    _request: request,
  };
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// ---- untrusted response shaping ----------------------------------------
const s = (v, max = 300) => (v === undefined || v === null ? null : String(v).slice(0, max));
function pickTask(t) {
  if (!t || typeof t !== 'object') return null;
  const src = t.task && typeof t.task === 'object' ? t.task : t;
  const id = s(src.id ?? src.taskId ?? src.uuid, 120);
  if (!id && !src.name) return null;
  return { id, name: s(src.name, 200), target: s(src.target ?? src.host ?? src.url, 300), status: s(src.status ?? src.state, 60), createdAt: s(src.createdAt ?? src.created_at, 40) };
}
function pickTasks(data) {
  const arr = Array.isArray(data) ? data : (data && Array.isArray(data.tasks) ? data.tasks : (data && Array.isArray(data.data) ? data.data : []));
  return arr.map(pickTask).filter(Boolean).slice(0, 500);
}
function pickFinding(f) {
  if (!f || typeof f !== 'object') return null;
  const src = f.finding && typeof f.finding === 'object' ? f.finding : f;
  const id = s(src.id ?? src.findingId ?? src.uuid, 120);
  if (!id && !src.title) return null;
  return { id, title: s(src.title ?? src.name, 300), severity: s(src.severity ?? src.risk ?? src.level, 40), status: s(src.status ?? src.state, 60), taskId: s(src.taskId ?? src.task_id, 120) };
}
function pickFindings(data) {
  const arr = Array.isArray(data) ? data : (data && Array.isArray(data.findings) ? data.findings : (data && Array.isArray(data.data) ? data.data : []));
  return arr.map(pickFinding).filter(Boolean).slice(0, 1000);
}
// Coverage/outcome are free-form; keep them small and JSON-only (never HTML).
function boundedJson(v) {
  try {
    const json = JSON.stringify(v ?? null);
    if (json.length > 20000) return { truncated: true, preview: json.slice(0, 20000) };
    return JSON.parse(json);
  } catch { return null; }
}