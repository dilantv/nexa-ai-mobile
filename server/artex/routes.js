// NEXA - ARTEX API routes (admin-only). Thin HTTP surface over the client.
import { config, saveArtexSecrets } from '../config.js';
import { store, uid } from '../store.js';
import { HttpError, str, idStr } from '../security.js';
import { isAdmin } from '../rbac.js';
import { clientIp } from '../auth.js';
import { createClient, validateBaseUrl, ArtExError } from './client.js';

function json(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function readRaw(req, limit = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new HttpError(413, 'payload too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJson(req) {
  const raw = await readRaw(req);
  if (!raw.length) return {};
  try { return JSON.parse(raw.toString('utf8')); } catch { throw new HttpError(400, 'invalid JSON body'); }
}
function requireAdmin(ctx) { if (!isAdmin(ctx.user)) throw new HttpError(403, 'administrator only', 'FORBIDDEN'); }
function requireCsrf(ctx) {
  const hdr = ctx.req.headers['x-csrf-token'];
  if (!hdr || hdr !== ctx.session?.csrf) throw new HttpError(403, 'invalid or missing CSRF token', 'CSRF');
}
function audit(userId, action, detail, req) {
  store.audit({ id: uid('aud_'), ts: new Date().toISOString(), userId, action, detail, ip: req ? clientIp(req) : 'system' });
}
function publicConfig() {
  const a = config.artex;
  return { baseUrl: a.baseUrl, hasToken: !!a.apiToken, timeoutSeconds: a.timeoutSeconds, allowInsecureLocalhost: a.allowInsecureLocalhost, configured: !!(a.baseUrl && a.apiToken) };
}
// Map an ArtExError to an HTTP response without leaking the token.
function sendArtexError(res, e) {
  const status = e.status >= 400 && e.status < 600 ? e.status : 502;
  return json(res, status, { error: { message: e.userMessage, code: e.code, status: e.status || null, requestId: e.requestId || null } });
}

export async function handleApi(req, res, url, ctx) {
  requireAdmin(ctx);
  const userId = ctx.user.id;
  const method = req.method;
  const p = url.pathname.replace(/^\/api\/artex/, '') || '/';
  const client = createClient();

  try {
    if (p === '/config' && method === 'GET') return json(res, 200, { config: publicConfig() });

    if (p === '/config' && method === 'POST') {
      requireCsrf(ctx);
      const body = await readJson(req);
      if (body.baseUrl !== undefined) {
        const bu = str(body.baseUrl, { max: 300, name: 'baseUrl' }).trim();
        if (bu) validateBaseUrl(bu, body.allowInsecureLocalhost === true || config.artex.allowInsecureLocalhost);
        config.artex.baseUrl = bu;
      }
      if (body.apiToken !== undefined) config.artex.apiToken = str(body.apiToken, { max: 500, name: 'apiToken' }).trim();
      if (body.timeoutSeconds !== undefined) {
        const n = Number(body.timeoutSeconds);
        if (!Number.isFinite(n) || n < 1 || n > 300) throw new HttpError(400, 'timeoutSeconds must be 1..300', 'BAD_TIMEOUT');
        config.artex.timeoutSeconds = Math.round(n);
      }
      if (body.allowInsecureLocalhost !== undefined) config.artex.allowInsecureLocalhost = !!body.allowInsecureLocalhost;
      // Re-validate the effective combination.
      if (config.artex.baseUrl) validateBaseUrl(config.artex.baseUrl, config.artex.allowInsecureLocalhost);
      saveArtexSecrets();
      audit(userId, 'artex.config.update', { baseUrlSet: !!config.artex.baseUrl, tokenSet: !!config.artex.apiToken }, req);
      return json(res, 200, { config: publicConfig() });
    }

    if (p === '/test' && method === 'POST') {
      requireCsrf(ctx);
      const r = await client.testConnection();
      audit(userId, 'artex.test', { ok: true, requestId: r.requestId }, req);
      return json(res, 200, { result: r });
    }

    if (p === '/login' && method === 'POST') {
      requireCsrf(ctx);
      const body = await readJson(req);
      const r = await client.login(str(body.username || '', { min: 1, max: 200, name: 'username' }), str(body.password || '', { min: 1, max: 500, name: 'password' }));
      audit(userId, 'artex.login', { ok: true }, req);
      return json(res, 200, { token: r.token, note: 'Not stored. Paste it into Settings to persist.' });
    }

    if (p === '/tasks' && method === 'GET') return json(res, 200, { tasks: await client.listTasks() });
    if (p === '/tasks' && method === 'POST') {
      requireCsrf(ctx);
      const body = await readJson(req);
      if (body.authorized !== true) throw new HttpError(400, 'confirm the target is owned by you or covered by written authorization', 'CONFIRM_REQUIRED');
      const name = str(body.name || '', { min: 1, max: 200, name: 'name' });
      const target = str(body.target || '', { min: 1, max: 300, name: 'target' });
      const task = await client.createTask(name, target);
      audit(userId, 'artex.task.create', { name, target }, req);
      return json(res, 200, { task });
    }

    let m;
    if ((m = p.match(/^\/tasks\/([^/]+)\/pause$/)) && method === 'POST') {
      requireCsrf(ctx);
      const task = await client.pauseTask(idStr(m[1], 'taskId'));
      audit(userId, 'artex.task.pause', { taskId: m[1] }, req);
      return json(res, 200, { task });
    }
    if ((m = p.match(/^\/tasks\/([^/]+)\/coverage$/)) && method === 'GET') {
      return json(res, 200, { coverage: await client.getCoverage(idStr(m[1], 'taskId')) });
    }
    if ((m = p.match(/^\/tasks\/([^/]+)\/outcome$/)) && method === 'GET') {
      return json(res, 200, { outcome: await client.getOutcome(idStr(m[1], 'taskId')) });
    }
    if ((m = p.match(/^\/tasks\/([^/]+)$/)) && method === 'DELETE') {
      requireCsrf(ctx);
      const r = await client.deleteTask(idStr(m[1], 'taskId'));
      audit(userId, 'artex.task.delete', { taskId: m[1] }, req);
      return json(res, 200, r);
    }

    if (p === '/findings' && method === 'GET') return json(res, 200, { findings: await client.listFindings() });
    if ((m = p.match(/^\/findings\/([^/]+)\/retest$/)) && method === 'POST') {
      requireCsrf(ctx);
      const finding = await client.retestFinding(idStr(m[1], 'findingId'));
      audit(userId, 'artex.finding.retest', { findingId: m[1] }, req);
      return json(res, 200, { finding });
    }
    if ((m = p.match(/^\/findings\/([^/]+)$/)) && method === 'PATCH') {
      requireCsrf(ctx);
      const body = await readJson(req);
      const finding = await client.updateFinding(idStr(m[1], 'findingId'), body.fields || body);
      audit(userId, 'artex.finding.update', { findingId: m[1] }, req);
      return json(res, 200, { finding });
    }

    throw new HttpError(404, 'ARTEX route not found');
  } catch (e) {
    if (e instanceof ArtExError) return sendArtexError(res, e);
    throw e;
  }
}