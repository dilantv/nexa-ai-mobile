#!/usr/bin/env node
// NEXA AI MOBILE - deployment health check.
// Usage: node scripts/healthcheck.js [baseUrl]
const base = process.argv[2] || process.env.NEXA_PUBLIC_URL || `http://127.0.0.1:${process.env.NEXA_PORT || 8090}`;
const url = base.replace(/\/$/, '') + '/api/health';
(async () => {
  const started = Date.now();
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    const j = await res.json();
    const ok = res.ok && j.status === 'ok';
    console.log(JSON.stringify({ url, http: res.status, ok, latencyMs: Date.now() - started, freeProvidersAvailable: j.freeProvidersAvailable, version: j.version }, null, 2));
    process.exit(ok ? 0 : 1);
  } catch (e) {
    console.log(JSON.stringify({ url, ok: false, error: e.message }, null, 2));
    process.exit(1);
  }
})();