// NEXA - 3CX admin routes. Thin HTTP surface over the 3CX client.
import { config, saveThreeCxSecrets } from '../config.js';
import { store, uid } from '../store.js';
import { HttpError, str } from '../security.js';
import { isAdmin } from '../rbac.js';
import { clientIp } from '../auth.js';
import { createClient, validateBaseUrl, isConfigured, ThreeCxError } from './client.js';

function json(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function readRaw(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new HttpError(413, 'payload too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJson(req) { const raw = await readRaw(req); if (!raw.length) return {}; try { return JSON.parse(raw.toString('utf8')); } catch { throw new HttpError(400, 'invalid JSON body'); } }
function requireAdmin(ctx) { if (!isAdmin(ctx.user)) throw new HttpError(403, 'administrator only', 'FORBIDDEN'); }
function requireCsrf(ctx) {
  const hdr = ctx.req.headers['x-csrf-token'];
  if (!hdr || hdr !== ctx.session?.csrf) throw new HttpError(403, 'invalid or missing CSRF token', 'CSRF');
}
function audit(userId, action, detail, req) { store.audit({ id: uid('aud_'), ts: new Date().toISOString(), userId, action, detail, ip: req ? clientIp(req) : 'system' }); }
function publicConfig() {
  const t = config.threecx;
  return {
    baseUrl: t.baseUrl, department: t.department, timeoutSeconds: t.timeoutSeconds,
    allowInsecureLocalhost: t.allowInsecureLocalhost,
    hasApiToken: !!t.apiToken, hasClientCredentials: !!(t.clientId && t.clientSecret),
    configured: isConfigured(t),
  };
}
function sendErr(res, e) {
  const status = e.status >= 400 && e.status < 600 ? e.status : 502;
  return json(res, status, { error: { message: e.userMessage, code: e.code, status: e.status || null, requestId: e.requestId || null } });
}

export async function handleApi(req, res, url, ctx) {
  requireAdmin(ctx);
  const userId = ctx.user.id;
  const method = req.method;
  const p = url.pathname.replace(/^\/api\/threecx/, '') || '/';
  const client = createClient();
  try {
    if (p === '/config' && method === 'GET') return json(res, 200, { config: publicConfig() });

    if (p === '/config' && method === 'POST') {
      requireCsrf(ctx);
      const body = await readJson(req);
      if (body.baseUrl !== undefined) {
        const bu = str(body.baseUrl, { max: 300, name: 'baseUrl' }).trim();
        if (bu) validateBaseUrl(bu, body.allowInsecureLocalhost === true || config.threecx.allowInsecureLocalhost);
        config.threecx.baseUrl = bu;
      }
      if (body.apiToken !== undefined) config.threecx.apiToken = str(body.apiToken, { max: 600, name: 'apiToken' }).trim();
      if (body.clientId !== undefined) config.threecx.clientId = str(body.clientId, { max: 200, name: 'clientId' }).trim();
      if (body.clientSecret !== undefined) config.threecx.clientSecret = str(body.clientSecret, { max: 600, name: 'clientSecret' }).trim();
      if (body.department !== undefined) config.threecx.department = str(body.department, { max: 120, name: 'department' }).trim();
      if (body.timeoutSeconds !== undefined) {
        const n = Number(body.timeoutSeconds);
        if (!Number.isFinite(n) || n < 1 || n > 300) throw new HttpError(400, 'timeoutSeconds must be 1..300', 'BAD_TIMEOUT');
        config.threecx.timeoutSeconds = Math.round(n);
      }
      if (body.allowInsecureLocalhost !== undefined) config.threecx.allowInsecureLocalhost = !!body.allowInsecureLocalhost;
      if (config.threecx.baseUrl) validateBaseUrl(config.threecx.baseUrl, config.threecx.allowInsecureLocalhost);
      saveThreeCxSecrets();
      audit(userId, 'threecx.config.update', { baseUrlSet: !!config.threecx.baseUrl, auth: config.threecx.apiToken ? 'bearer' : (config.threecx.clientId ? 'client-credentials' : 'none') }, req);
      return json(res, 200, { config: publicConfig() });
    }

    if (p === '/test' && method === 'POST') {
      requireCsrf(ctx);
      const r = await client.testConnection();
      audit(userId, 'threecx.test', { ok: true, requestId: r.requestId }, req);
      return json(res, 200, { result: r });
    }
    if (p === '/users' && method === 'GET') return json(res, 200, { users: await client.listUsers() });
    if (p === '/calls' && method === 'GET') return json(res, 200, { calls: await client.getCallLog() });
    if (p === '/call' && method === 'POST') {
      requireCsrf(ctx);
      const body = await readJson(req);
      const extension = str(body.extension || '', { min: 1, max: 40, name: 'extension' });
      const r = await client.makeCall(extension, body.destination ? String(body.destination).slice(0, 60) : undefined);
      audit(userId, 'threecx.call.make', { extension }, req);
      return json(res, 200, { result: r });
    }

    throw new HttpError(404, '3CX route not found');
  } catch (e) {
    if (e instanceof ThreeCxError) return sendErr(res, e);
    throw e;
  }
}