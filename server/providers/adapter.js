// NEXA AI MOBILE - provider adapter + free-only router.
import { PROVIDERS, providerCredential, providerEnabledByConfig, isFreeModel, assertFreeModel } from './registry.js';
import { store } from '../store.js';

const FETCH_TIMEOUT = 45_000;

async function httpJson(url, { method = 'GET', headers = {}, body, timeout = FETCH_TIMEOUT } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeout);
  const started = Date.now();
  try {
    const res = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: ctrl.signal });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text.slice(0, 2000) }; }
    return { ok: res.ok, status: res.status, json, headers: res.headers, latencyMs: Date.now() - started };
  } finally {
    clearTimeout(t);
  }
}

export function authHeaders(id) {
  const p = PROVIDERS[id];
  const key = providerCredential(id);
  const h = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (key) {
    h[p.authType === 'x-api-key' ? 'x-api-key' : 'Authorization'] = p.authType === 'x-api-key' ? key : `Bearer ${key}`;
  }
  if (p.extraHeaders) Object.assign(h, p.extraHeaders);
  return h;
}

// --- dynamic free-model discovery ----------------------------------------
export async function discoverFreeModels(id) {
  const p = PROVIDERS[id];
  if (!p) return [];
  if (p.discoveryMode === 'static' || id === 'opencode_zen') {
    return p.freeModels ? Object.keys(p.freeModels) : [];
  }
  if (p.discoveryMode === 'allowlist') {
    const st = store.getProvider(id);
    return (st && st.models) || [];
  }
  if (p.discoveryMode === 'openrouter-free') {
    const r = await httpJson(`${p.baseUrl}${p.modelsPath}`);
    if (!r.ok || !r.json || !Array.isArray(r.json.data)) return [];
    return r.json.data
      .filter((m) => m && m.pricing && m.pricing.prompt === '0' && m.pricing.completion === '0')
      .map((m) => m.id);
  }
  if (p.discoveryMode === 'openai-free-suffix') {
    // Ask the provider for its catalog and keep ONLY IDs ending in the free suffix.
    try {
      const r = await httpJson(`${p.baseUrl}${p.modelsPath}`, { headers: authHeaders(id) });
      if (r.ok && r.json && Array.isArray(r.json.data)) {
        const suffixes = p.freeSuffix || ['-free'];
        const free = r.json.data.map((m) => m && m.id).filter((mid) => typeof mid === 'string' && suffixes.some((s) => mid.endsWith(s)));
        if (free.length) return Array.from(new Set(free));
      }
    } catch { /* fall back to the static allowlist */ }
    return p.freeModels ? Object.keys(p.freeModels) : [];
  }
  return [];
}

export async function refreshProviderModels(id) {
  const models = await discoverFreeModels(id);
  store.setProvider(id, { models, lastCheckedAt: new Date().toISOString() });
  return models;
}

export function providerModels(id) {
  const p = PROVIDERS[id];
  if (p.discoveryMode === 'static' || id === 'opencode_zen') return p.freeModels ? Object.keys(p.freeModels) : [];
  if (p.discoveryMode === 'openai-free-suffix') {
    const st = store.getProvider(id);
    const list = (st && st.models) || [];
    return list.length ? list : (p.freeModels ? Object.keys(p.freeModels) : []);
  }
  const st = store.getProvider(id);
  return (st && st.models) || [];
}

// --- health check ---------------------------------------------------------
export async function healthCheck(id) {
  const p = PROVIDERS[id];
  const started = Date.now();
  if (!p) return { ok: false, error: 'unknown provider' };
  if (!providerEnabledByConfig(id)) {
    const res = { ok: false, error: 'not_configured', latencyMs: 0, note: 'no credential present' };
    store.setProvider(id, { lastHealth: res, lastCheckedAt: new Date().toISOString() });
    return res;
  }
  try {
    let res;
    if (p.modelsPath) {
      res = await httpJson(`${p.baseUrl}${p.modelsPath}`, { headers: authHeaders(id), timeout: 15000 });
    } else {
      // No models endpoint -> do a tiny chat probe on the default free model
      res = await httpJson(`${p.baseUrl}${p.chatPath}`, {
        method: 'POST', headers: authHeaders(id), timeout: 20000,
        body: { model: p.defaultModel, messages: [{ role: 'user', content: 'ping' }], max_tokens: 1 },
      });
    }
    const ok = res.status === 200 || res.status === 201;
    const out = { ok, status: res.status, latencyMs: res.latencyMs || Date.now() - started, error: ok ? null : shortErr(res.json) };
    store.setProvider(id, { lastHealth: out, lastCheckedAt: new Date().toISOString() });
    return out;
  } catch (e) {
    const out = { ok: false, error: e.name === 'AbortError' ? 'timeout' : e.message, latencyMs: Date.now() - started };
    store.setProvider(id, { lastHealth: out, lastCheckedAt: new Date().toISOString() });
    return out;
  }
}

function shortErr(json) {
  if (!json) return 'no response body';
  return String(json.error?.message || json.error || json.message || json.raw || 'unknown error').slice(0, 300);
}

// --- single chat call to a specific provider/model ------------------------
export async function chatOnce(id, model, messages, { temperature = 0.4, maxTokens = 1024 } = {}) {
  const p = PROVIDERS[id];
  assertFreeModel(id, model, providerModels(id));
  const r = await httpJson(`${p.baseUrl}${p.chatPath}`, {
    method: 'POST',
    headers: authHeaders(id),
    body: { model, messages, temperature, max_tokens: maxTokens, stream: false },
  });
  if (!r.ok) {
    const err = new Error(shortErr(r.json));
    err.code = 'PROVIDER_ERROR';
    err.status = r.status;
    err.retryable = r.status === 429 || r.status >= 500;
    err.provider = id; err.model = model;
    throw err;
  }
  const choice = r.json?.choices?.[0];
  const text = choice?.message?.content ?? choice?.text ?? '';
  return {
    text: typeof text === 'string' ? text : JSON.stringify(text),
    usage: {
      inputTokens: r.json?.usage?.prompt_tokens ?? r.json?.usage?.input_tokens ?? 0,
      outputTokens: r.json?.usage?.completion_tokens ?? r.json?.usage?.output_tokens ?? 0,
    },
    provider: id, model, latencyMs: r.latencyMs, raw: r.json,
  };
}

// --- free-only router -----------------------------------------------------
// Builds the ordered candidate list of FREE, CONFIGURED, ENABLED providers.
export function candidateList(preferredProvider, preferredModel) {
  const out = [];
  const ids = Object.keys(PROVIDERS);
  const ordered = preferredProvider && ids.includes(preferredProvider)
    ? [preferredProvider, ...ids.filter((x) => x !== preferredProvider)]
    : ids;
  for (const id of ordered) {
    const p = PROVIDERS[id];
    const st = store.getProvider(id) || {};
    if (!providerEnabledByConfig(id)) continue;
    if (st.enabled === false) continue;
    const models = providerModels(id);
    const free = models.filter((m) => isFreeModel(id, m, models));
    if (!free.length) continue;
    const chosen = preferredModel && free.includes(preferredModel) ? preferredModel : (free.includes(p.defaultModel) ? p.defaultModel : free[0]);
    out.push({ id, name: p.name, model: chosen, freeModels: free });
  }
  return out;
}

// Try each candidate in order. Never falls back to a paid provider (candidates
// are free-only by construction). Aggregates errors.
export async function routeChat(messages, { preferredProvider, preferredModel, temperature, maxTokens } = {}) {
  const candidates = candidateList(preferredProvider, preferredModel);
  if (!candidates.length) {
    const err = new Error('No verified-free provider is currently available. Add a free provider key in Settings. Paid fallback is intentionally disabled.');
    err.code = 'FREE_CAPACITY_UNAVAILABLE';
    err.status = 503;
    throw err;
  }
  const attempts = [];
  for (const c of candidates) {
    if (preferredProvider && c.id !== preferredProvider && attempts.length > 0 && preferredModel) {
      // when the user pinned a model, only the matching provider is eligible for that model
      if (!c.freeModels.includes(preferredModel)) continue;
    }
    try {
      const res = await chatOnce(c.id, c.model, messages, { temperature, maxTokens });
      return { ...res, attempts };
    } catch (e) {
      attempts.push({ provider: c.id, model: c.model, error: e.message, retryable: !!e.retryable });
      if (!e.retryable && e.code === 'MODEL_NOT_FREE') throw e;
      // otherwise continue to next free candidate
    }
  }
  const err = new Error('All verified-free providers failed: ' + attempts.map((a) => `${a.provider}: ${a.error}`).join('; '));
  err.code = 'FREE_CAPACITY_UNAVAILABLE';
  err.status = 503;
  err.attempts = attempts;
  throw err;
}
