// NEXA AI MOBILE - server entry point.
import http from 'node:http';
import { config } from './config.js';
import { handleApi, serveStatic } from './router.js';
import { bootstrapAdmin } from './auth.js';
import { flush } from './store.js';
import { HttpError } from './security.js';
import { refreshProviderModels } from './providers/adapter.js';
import { PROVIDERS } from './providers/registry.js';
import { init as initPersonal } from './personal/index.js';
import { recoverTasks } from './orchestrator.js';

const boot = bootstrapAdmin();
initPersonal();
recoverTasks();

const server = http.createServer(async (req, res) => {
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch { res.writeHead(400); return res.end('bad request'); }

  try {
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
    } else {
      serveStatic(req, res, url);
    }
  } catch (e) {
    const status = e instanceof HttpError || e.status ? (e.status || 400) : 500;
    const payload = { error: { message: e.message || 'internal error', code: e.code || (status >= 500 ? 'INTERNAL' : 'BAD_REQUEST') } };
    // Machine-readable extras (quota reset time, ceiling reached, ...).
    if (e.details) payload.error.details = e.details;
    if (status >= 500) console.error('[error]', e);
    if (!res.headersSent) {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    }
    res.end(JSON.stringify(payload));
  }
});

server.listen(config.port, config.host, async () => {
  console.log('==========================================================');
  console.log(' NEXA AI MOBILE');
  console.log(`  listening on http://${config.host}:${config.port}`);
  console.log(`  data dir: ${config.dataDir}`);
  console.log(`  free-only policy: allowUnverified=${config.allowUnverifiedFree} paidFallback=DISABLED`);
  if (boot) {
    console.log('----------------------------------------------------------');
    console.log(' ADMIN BOOTSTRAP');
    console.log(`  username: ${boot.user.username}`);
    if (boot.generated) {
      console.log(`  FIRST-RUN PASSWORD: ${boot.password}`);
      console.log('  (shown once - save it now; change it in Settings)');
    } else {
      console.log('  password: (from NEXA_ADMIN_PASSWORD)');
    }
    console.log('----------------------------------------------------------');
  }
  // Best-effort: discover OpenRouter free models at startup.
  for (const id of Object.keys(PROVIDERS)) {
    if (PROVIDERS[id].discoveryMode === 'openrouter-free' || PROVIDERS[id].discoveryMode === 'openai-free-suffix') {
      try { const models = await refreshProviderModels(id); console.log(`[providers] ${id}: ${models.length} free models discovered`); }
      catch (e) { console.log(`[providers] ${id}: discovery skipped (${e.message})`); }
    }
  }
  console.log('==========================================================');
});

function shutdown() {
  console.log('\nshutting down...');
  // Flush any debounced write so nothing is lost, then close.
  try { flush(); } catch {}
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
