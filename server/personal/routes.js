// NEXA Personal Assistant - HTTP routes (admin-only). Telephony is 3CX only.
import { store, uid } from '../store.js';
import { HttpError, str, idStr, oneOf } from '../security.js';
import { isAdmin } from '../rbac.js';
import { clientIp } from '../auth.js';
import { getSettings, saveSettings, sanitizePatch, publicSettings, credentialStatus } from './settings.js';
import { inQuietHours, assertOutboundAllowed } from './guard.js';
import { buildBriefing, buildSummary } from './assistant.js';
import { deliverCall, runBriefing } from './workflows.js';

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
async function readJson(req) { const raw = await readRaw(req); if (!raw.length) return {}; try { return JSON.parse(raw.toString('utf8')); } catch { throw new HttpError(400, 'invalid JSON body'); } }
function requireAdmin(ctx) { if (!isAdmin(ctx.user)) throw new HttpError(403, 'administrator only', 'FORBIDDEN'); }
function requireCsrf(ctx) {
  if (ctx.req.headers['x-csrf-token'] !== ctx.session?.csrf) throw new HttpError(403, 'invalid or missing CSRF token', 'CSRF');
}
function audit(userId, action, detail, req) { store.audit({ id: uid('aud_'), ts: new Date().toISOString(), userId, action, detail, ip: req ? clientIp(req) : 'system' }); }

export async function handleApi(req, res, url, ctx) {
  requireAdmin(ctx);
  const userId = ctx.user.id;
  const method = req.method;
  const p = url.pathname.replace(/^\/api\/assistant/, '') || '/';

  if (p === '/' && method === 'GET') {
    const s = getSettings(userId);
    return json(res, 200, {
      settings: publicSettings(s),
      status: {
        ...credentialStatus(),
        quietHoursActive: inQuietHours(s),
        callsReady: s.enabled && s.callsEnabled && s.destinationVerified && !s.optOut,
      },
      tasks: store.list('assistantTasks', userId).slice(-200).reverse(),
      calls: store.list('assistantCalls', userId).slice(-50).reverse(),
      messages: store.list('assistantMessages', userId).slice(-50).reverse(),
      notes: store.list('assistantNotes', userId).slice(-100).reverse(),
    });
  }

  if (p === '/settings' && method === 'POST') {
    requireCsrf(ctx);
    const body = await readJson(req);
    const patch = sanitizePatch(body);
    const s = saveSettings(userId, patch);
    audit(userId, 'assistant.settings.update', { keys: Object.keys(patch) }, req);
    return json(res, 200, { settings: publicSettings(s) });
  }

  if (p === '/authorize' && method === 'POST') {
    requireCsrf(ctx);
    const body = await readJson(req);
    if (String(body.confirm || '') !== 'ACTIVATE PERSONAL ASSISTANT') {
      throw new HttpError(400, 'type the exact confirmation phrase "ACTIVATE PERSONAL ASSISTANT"', 'CONFIRM_REQUIRED');
    }
    const s = saveSettings(userId, { enabled: true, authorizedAt: new Date().toISOString() });
    audit(userId, 'assistant.authorize', {}, req);
    return json(res, 200, { settings: publicSettings(s) });
  }

  if (p === '/deactivate' && method === 'POST') {
    requireCsrf(ctx);
    const s = saveSettings(userId, { enabled: false, callsEnabled: false });
    audit(userId, 'assistant.deactivate', {}, req);
    return json(res, 200, { settings: publicSettings(s) });
  }

  if (p === '/tasks' && method === 'GET') return json(res, 200, { tasks: store.list('assistantTasks', userId).slice(-200).reverse() });
  if (p === '/tasks' && method === 'POST') {
    requireCsrf(ctx);
    const body = await readJson(req);
    const row = {
      id: uid('atk_'), userId,
      title: str(body.title || '', { min: 1, max: 200, name: 'title' }),
      project: String(body.project || '').slice(0, 120),
      priority: oneOf(body.priority || 'normal', ['low', 'normal', 'high'], 'priority'),
      status: 'open', dueAt: body.dueAt ? new Date(body.dueAt).toISOString() : null,
      notes: String(body.notes || '').slice(0, 1000), lastAskedAt: null,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    };
    store.insert('assistantTasks', row);
    audit(userId, 'assistant.task.create', { id: row.id }, req);
    return json(res, 200, { task: row });
  }

  let m;
  if ((m = p.match(/^\/tasks\/([^/]+)$/)) && method === 'PATCH') {
    requireCsrf(ctx);
    const body = await readJson(req);
    const patch = {};
    if (body.title !== undefined) patch.title = str(body.title, { min: 1, max: 200, name: 'title' });
    if (body.status !== undefined) patch.status = oneOf(body.status, ['open', 'done', 'blocked'], 'status');
    if (body.priority !== undefined) patch.priority = oneOf(body.priority, ['low', 'normal', 'high'], 'priority');
    if (body.project !== undefined) patch.project = String(body.project).slice(0, 120);
    if (body.notes !== undefined) patch.notes = String(body.notes).slice(0, 1000);
    if (body.dueAt !== undefined) patch.dueAt = body.dueAt ? new Date(body.dueAt).toISOString() : null;
    if (patch.status === 'done') patch.completedAt = new Date().toISOString();
    const row = store.update('assistantTasks', userId, idStr(m[1], 'taskId'), patch);
    if (!row) throw new HttpError(404, 'task not found');
    return json(res, 200, { task: row });
  }
  if ((m = p.match(/^\/tasks\/([^/]+)$/)) && method === 'DELETE') {
    requireCsrf(ctx);
    return json(res, 200, { removed: store.remove('assistantTasks', userId, idStr(m[1], 'taskId')) });
  }

  if (p === '/briefing' && method === 'POST') {
    requireCsrf(ctx);
    const body = await readJson(req);
    const kind = oneOf(body.kind || 'morning', ['morning', 'evening'], 'kind');
    const r = await runBriefing(userId, kind, { deliver: body.deliver === true });
    audit(userId, 'assistant.briefing', { kind, delivered: r.delivered, channel: r.channel }, req);
    return json(res, 200, r);
  }

  if (p === '/summary' && method === 'POST') {
    requireCsrf(ctx);
    const body = await readJson(req);
    return json(res, 200, { summary: buildSummary(userId, oneOf(body.period || 'day', ['day', 'week'], 'period')) });
  }

  if (p === '/call' && method === 'POST') {
    requireCsrf(ctx);
    const body = await readJson(req);
    if (body.confirm !== true) throw new HttpError(400, 'set confirm:true to place the call', 'CONFIRM_REQUIRED');
    const s = getSettings(userId);
    assertOutboundAllowed(userId, s);
    const r = await deliverCall(userId, s, body.reason || 'manual');
    audit(userId, 'assistant.call.start', { to: s.destinationNumber }, req);
    return json(res, 200, { call: r.call });
  }

  if (p === '/messages' && method === 'GET') return json(res, 200, { messages: store.list('assistantMessages', userId).slice(-100).reverse() });
  if (p === '/calls' && method === 'GET') return json(res, 200, { calls: store.list('assistantCalls', userId).slice(-100).reverse() });
  if (p === '/notes' && method === 'POST') {
    requireCsrf(ctx);
    const body = await readJson(req);
    const row = { id: uid('anote_'), userId, text: str(body.text || '', { min: 1, max: 2000, name: 'text' }), tags: Array.isArray(body.tags) ? body.tags.slice(0, 8).map(String) : [], at: new Date().toISOString() };
    store.insert('assistantNotes', row);
    return json(res, 200, { note: row });
  }

  throw new HttpError(404, 'assistant route not found');
}