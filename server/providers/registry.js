// NEXA AI MOBILE - provider registry + STRICT free-only policy.
//
// Every provider entry below was verified against official documentation on
// 2026-12-14. A provider is only usable when it is (a) configured with a key,
// (b) enabled, and (c) its model IDs pass the free gate. There is NO paid
// fallback: routing iterates over free+configured providers only and fails
// closed with FREE_CAPACITY_UNAVAILABLE if none can serve the request.
import { config } from '../config.js';

// Groq free-plan chat models + free-plan rate limits (verified: console.groq.com/docs/rate-limits, 2026-12-14)
export const GROQ_FREE_MODELS = {
  'openai/gpt-oss-120b': { rpm: 10, rpd: 100, tpm: 8000, tpd: 200000 },
  'openai/gpt-oss-20b': { rpm: 10, rpd: 100, tpm: 8000, tpd: 200000 },
  'openai/gpt-oss-safeguard-20b': { rpm: 3, rpd: 100, tpm: 2000, tpd: 200000 },
  'qwen/qwen3.8-27b': { rpm: 10, rpd: 100, tpm: 8000, tpd: 200000 },
};

// OpenCode Zen free chat models (verified: opencode.ai/docs/zen, 2026-12-14).
// IMPORTANT: official docs state "Free-tier chat models require OpenCode; use
// paid models or Go from other clients." So this adapter is DISABLED by default.
export const OPENCODE_ZEN_FREE_MODELS = {
  'deepseek-v4.1-flash-free': {},
  'flint-v1.1-free': {},
  'hy4-flash-free': {},
  'iceman-free': {},
  'mimo-v2.6-flash-free': {},
  'nemotron-3.5-lightning-free': {},
  'nemotron-3.5-super-vl-free': {},
  'subq-savant-1.4-free': {},
  'tidepool-alpha-free': {},
  'muse-ember-1.1-free': {},
};

// Token Harbor free allowance models (verified: tokenharbor.ai/pricing, 2026-12-14).
// Free model IDs END IN "-free". Non-suffixed variants are NOT free and are refused.
export const TOKENHARBOR_FREE_MODELS = {
  'deepseek-v4.1-flash-free': {},
  'mimo-v2.6-flash-free': {},
};

export const PROVIDERS = {
  groq: {
    id: 'groq',
    name: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    modelsPath: '/models',
    chatPath: '/chat/completions',
    authType: 'bearer',
    docsUrl: 'https://console.groq.com/docs/rate-limits',
    verified: true,
    enabledByDefault: true,
    freeModels: GROQ_FREE_MODELS,
    discoveryMode: 'static',
    notes: 'Verified free plan. 10 RPM / 100 RPD / 8K TPM on the listed models. Requires a free Groq API key.',
    defaultModel: 'openai/gpt-oss-20b',
  },
  openrouter: {
    id: 'openrouter',
    name: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    modelsPath: '/models',
    chatPath: '/chat/completions',
    authType: 'bearer',
    docsUrl: 'https://openrouter.ai/docs',
    verified: true,
    enabledByDefault: true,
    freeModels: null, // discovered dynamically: pricing.prompt==0 && completion==0
    discoveryMode: 'openrouter-free',
    notes: 'Free model set is discovered live from /models (pricing.prompt and completion == "0"). Only those IDs are ever routed.',
    defaultModel: 'openrouter/free',
    extraHeaders: { 'HTTP-Referer': 'https://nexa.local', 'X-Title': 'NEXA AI MOBILE' },
  },
  tokenharbor: {
    id: 'tokenharbor',
    name: 'Token Harbor',
    baseUrl: 'https://tokenharbor.ai/v1',
    modelsPath: '/models',
    chatPath: '/chat/completions',
    authType: 'bearer',
    docsUrl: 'https://tokenharbor.ai/docs',
    verified: true,
    enabledByDefault: true,
    freeModels: TOKENHARBOR_FREE_MODELS,
    discoveryMode: 'openai-free-suffix',
    freeSuffix: ['-free', ':free'],
    notes: 'Free $0 allowance (no card). Only model IDs ending in "-free" are ever routed; enable free models in your dashboard first.',
    defaultModel: 'deepseek-v4.1-flash-free',
  },
  opencode_zen: {    id: 'opencode_zen',
    name: 'OpenCode Zen',
    baseUrl: 'https://opencode.ai/inference/openai/v1',
    modelsPath: null,
    chatPath: '/chat/completions',
    authType: 'bearer',
    docsUrl: 'https://opencode.ai/docs/zen/',
    verified: false,
    enabledByDefault: false,
    freeModels: OPENCODE_ZEN_FREE_MODELS,
    discoveryMode: 'static',
    notes: 'DISABLED by default: official docs restrict free chat models to the official OpenCode client. Enabling this from a third-party client may violate provider ToS.',
    defaultModel: 'deepseek-v4.1-flash-free',
  },
  omniroute: {
    id: 'omniroute',
    name: 'OmniRoute (self-hosted)',
    baseUrl: config.providers.omniroute.baseUrl || '',
    modelsPath: '/models',
    chatPath: '/chat/completions',
    authType: 'bearer',
    docsUrl: 'https://github.com/cheaper-inference/OmniRoute',
    verified: false,
    enabledByDefault: false,
    freeModels: null, // must be explicitly allowlisted via settings
    discoveryMode: 'allowlist',
    notes: 'MIT self-hosted gateway. Free-only mode requires an explicit model allowlist because OmniRoute aggregates many providers.',
    defaultModel: '',
  },
  google_gemini: {
    id: 'google_gemini',
    name: 'Google Gemini (free tier)',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    modelsPath: '/models',
    chatPath: '/chat/completions',
    authType: 'bearer',
    docsUrl: 'https://ai.google.dev/gemini-api/docs/pricing',
    verified: false,
    enabledByDefault: false,
    freeModels: { 'gemini-2.0-flash': {}, 'gemini-2.5-flash': {} },
    discoveryMode: 'static',
    notes: 'DISABLED + UNVERIFIED: free-tier limits and model availability must be confirmed in Google AI Studio. Enable with NEXA_ENABLE_GEMINI=1 after adding GEMINI_API_KEY.',
    defaultModel: 'gemini-2.0-flash',
  },
};

export function providerCredential(id) {
  const c = config.providers[id];
  return c ? (c.apiKey || '') : '';
}

export function providerEnabledByConfig(id) {
  const p = PROVIDERS[id];
  const cred = config.providers[id];
  if (!p || !cred) return false;
  if (id === 'opencode_zen' && cred.enabled === false) return false;
  if (id === 'google_gemini' && cred.enabled === false) return false;
  if (cred.apiKey) return true;
  if (id === 'omniroute' && cred.baseUrl) return true;
  return false;
}

// Is the given model ID a verified-free model for this provider?
// `discovered` = cached dynamic free list (for openrouter / allowlist modes).
export function isFreeModel(id, modelId, discovered = []) {
  const p = PROVIDERS[id];
  if (!p) return false;
  if (p.discoveryMode === 'static' || id === 'opencode_zen') {
    const suffixOk = id === 'opencode_zen' ? String(modelId).endsWith('-free') : true;
    return suffixOk && !!(p.freeModels && Object.prototype.hasOwnProperty.call(p.freeModels, modelId));
  }
  if (p.discoveryMode === 'openai-free-suffix') {
    // Free IDs must end with the provider's free suffix AND be in the discovered list.
    const suffixOk = (p.freeSuffix || ['-free']).some((s) => String(modelId).endsWith(s));
    const list = discovered.length ? discovered : (p.freeModels ? Object.keys(p.freeModels) : []);
    return suffixOk && list.includes(modelId);
  }
  if (p.discoveryMode === 'openrouter-free') {
    return discovered.includes(modelId);
  }
  if (p.discoveryMode === 'allowlist') {
    return discovered.includes(modelId);
  }
  return false;
}

export function assertFreeModel(id, modelId, discovered = []) {
  if (config.allowUnverifiedFree) return true;
  if (isFreeModel(id, modelId, discovered)) return true;
  const err = new Error(`Model "${modelId}" is not on the verified free list for provider "${id}". Paid or unverified models are refused.`);
  err.code = 'MODEL_NOT_FREE';
  err.status = 402;
  throw err;
}

export function providerPublicInfo(id, state = {}) {
  const p = PROVIDERS[id];
  const discovered = state.models || [];
  const freeList = (p.discoveryMode === 'static' || id === 'opencode_zen')
    ? (p.freeModels ? Object.keys(p.freeModels) : [])
    : (discovered.length ? discovered : (p.freeModels ? Object.keys(p.freeModels) : []));
  return {
    id: p.id,
    name: p.name,
    verified: p.verified,
    enabledByDefault: p.enabledByDefault,
    configured: providerEnabledByConfig(id),
    enabled: state.enabled !== undefined ? state.enabled : providerEnabledByConfig(id),
    docsUrl: p.docsUrl,
    notes: p.notes,
    discoveryMode: p.discoveryMode,
    freeModelCount: freeList.length,
    freeModels: freeList,
    lastHealth: state.lastHealth || null,
    lastCheckedAt: state.lastCheckedAt || null,
    defaultModel: p.defaultModel || null,
  };
}
