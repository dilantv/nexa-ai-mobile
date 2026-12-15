// NEXA - Local CRM (contacts / leads) + 3CX contact-lookup endpoint.
// Free, self-hosted, per-user. Agents can read (level 1) and upsert (level 2);
// deletion requires approval (level 3). 3CX can call the lookup endpoint during
// an inbound call to show the caller's name (token-protected).
import { store, uid } from '../store.js';
import { config, getOrCreateSecret } from '../config.js';
import { HttpError, str, idStr, oneOf, safeEqual } from '../security.js';
import { clientIp } from '../auth.js';
import { isAdmin } from '../rbac.js';

const STAGES = ['lead', 'contact', 'customer', 'partner', 'other'];

export function lookupToken() { return config.crm.token || getOrCreateSecret('crm-token'); }

export function normPhone(p) {
  const d = String(p || '').replace(/[^\d+]/g, '');
  return d.length >= 9 ? d.slice(-9) : d;
}

function clean(body) {
  const out = {};
  if (body.name !== undefined) out.name = str(body.name, { min: 1, max: 160, name: 'name' });
  if (body.company !== undefined) out.company = String(body.company).slice(0, 160);
  if (body.phone !== undefined) out.phone = String(body.phone).slice(0, 40);
  if (body.email !== undefined) out.email = String(body.email).slice(0, 160);
  if (body.stage !== undefined) out.stage = oneOf(body.stage, STAGES, 'stage');
  if (body.tags !== undefined) out.tags = Array.isArray(body.tags) ? body.tags.slice(0, 12).map((t) => String(t).slice(0, 40)) : [];
  return out;
}

export function listContacts(userId, { q = '', stage = '', tag = '', limit = 200 } = {}) {
  const needle = String(q).toLowerCase();
  return store.list('contacts', userId)
    .filter((c) => (!stage || c.stage === stage) && (!tag || (c.tags || []).includes(tag)))
    .filter((c) => !needle || (`${c.name} ${c.company} ${c.phone} ${c.email} ${(c.tags || []).join(' ')}`).toLowerCase().includes(needle))
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
    .slice(0, Math.max(1, Math.min(500, Number(limit) || 200)));
}
export function getContact(userId, id) { return store.get('contacts', userId, id); }

export function createContact(userId, body) {
  const row = { id: uid('crm_'), userId, name: '', company: '', phone: '', email: '', stage: 'lead', tags: [], notes: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ...clean(body) };
  store.insert('contacts', row);
  return row;
}
export function updateContact(userId, id, body) {
  const patch = clean(body);
  if (body.addNote) patch.notes = null; // handled separately
  const row = store.update('contacts', userId, id, patch);
  if (!row) throw new HttpError(404, 'contact not found');
  return row;
}
export function addNote(userId, id, text) {
  const c = getContact(userId, id);
  if (!c) throw new HttpError(404, 'contact not found');
  const notes = (c.notes || []).concat([{ text: str(text, { min: 1, max: 2000, name: 'note' }), at: new Date().toISOString() }]).slice(-100);
  return store.update('contacts', userId, id, { notes });
}
export function removeContact(userId, id) { return store.remove('contacts', userId, id); }

// Upsert by normalized phone (used by agents).
export function upsertByPhone(userId, body, ctx = {}) {
  const norm = normPhone(body.phone || '');
  const existing = norm ? store.list('contacts', userId).find((c) => normPhone(c.phone) === norm) : null;
  if (existing) return { contact: store.update('contacts', userId, existing.id, clean(body)), created: false };
  return { contact: createContact(userId, body), created: true };
}

// System-wide lookup for 3CX (matches across contacts, best-effort).
export function findByPhone(phone) {
  const norm = normPhone(phone);
  if (!norm) return null;
  return store.all('contacts').find((c) => normPhone(c.phone) === norm) || null;
}
function publicContact(c) {
  return c ? { name: c.name || '', company: c.company || '', email: c.email || '', phone: c.phone || '', stage: c.stage || '', tags: c.tags || [] } : null;
}

/* ------------------------------- routes -------------------------------- */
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
function requireAuth(ctx) { if (!ctx.user) throw new HttpError(401, 'authentication required', 'UNAUTHENTICATED'); }
function requireCsrf(ctx) { if (ctx.req.headers['x-csrf-token'] !== ctx.session?.csrf) throw new HttpError(403, 'invalid or missing CSRF token', 'CSRF'); }
function audit(userId, action, detail, req) { store.audit({ id: uid('aud_'), ts: new Date().toISOString(), userId, action, detail, ip: req ? clientIp(req) : 'system' }); }

export async function handleApi(req, res, url, ctx) {
  requireAuth(ctx);
  const userId = ctx.user.id;
  const method = req.method;
  const p = url.pathname.replace(/^\/api\/crm/, '') || '/';

  if (p === '/' && method === 'GET') {
    return json(res, 200, { contacts: listContacts(userId, { q: url.searchParams.get('q') || '', stage: url.searchParams.get('stage') || '', tag: url.searchParams.get('tag') || '' }) });
  }
  if (p === '/meta' && method === 'GET') {
    const token = lookupToken();
    const base = (config.publicUrl || `http://127.0.0.1:${config.port}`).replace(/\/$/, '');
    return json(res, 200, { lookupUrl: `${base}/api/crm/lookup`, token, sample: `${base}/api/crm/lookup?phone=%CallerNumber%&token=${token}`, stages: STAGES, count: store.count('contacts', userId) });
  }
  if (p === '/lookups' && method === 'GET') {
    return json(res, 200, { lookups: recentLookups() });
  }
  if (p === '/' && method === 'POST') {
    requireCsrf(ctx);
    const body = await readJson(req);
    if (!body.name) throw new HttpError(400, 'name is required', 'BAD_INPUT');
    const row = createContact(userId, body);
    audit(userId, 'crm.contact.create', { id: row.id }, req);
    return json(res, 200, { contact: row });
  }

  let m;
  if ((m = p.match(/^\/([^/]+)$/)) && method === 'GET') {
    const c = getContact(userId, idStr(m[1], 'contactId'));
    if (!c) throw new HttpError(404, 'contact not found');
    return json(res, 200, { contact: c });
  }
  if ((m = p.match(/^\/([^/]+)$/)) && method === 'PATCH') {
    requireCsrf(ctx);
    const body = await readJson(req);
    const row = updateContact(userId, idStr(m[1], 'contactId'), body);
    audit(userId, 'crm.contact.update', { id: row.id }, req);
    return json(res, 200, { contact: row });
  }
  if ((m = p.match(/^\/([^/]+)$/)) && method === 'DELETE') {
    requireCsrf(ctx);
    const removed = removeContact(userId, idStr(m[1], 'contactId'));
    audit(userId, 'crm.contact.delete', { id: m[1], removed }, req);
    return json(res, 200, { removed });
  }
  if ((m = p.match(/^\/([^/]+)\/notes$/)) && method === 'POST') {
    requireCsrf(ctx);
    const body = await readJson(req);
    const row = addNote(userId, idStr(m[1], 'contactId'), body.text || '');
    return json(res, 200, { contact: row });
  }
  throw new HttpError(404, 'CRM route not found');
}

// Public (token-protected) endpoint for 3CX inbound-call contact lookup.
// Accepts GET or POST and several parameter spellings, because 3CX templates
// differ (`phone`, `CallerNumber`, `%CallerNumber%`, custom field names…).
const LOOKUPS = [];
function recordLookup(entry) { LOOKUPS.unshift(entry); if (LOOKUPS.length > 25) LOOKUPS.pop(); }
export function recentLookups() { return LOOKUPS.slice(); }

const PHONE_KEYS = ['phone', 'number', 'caller', 'callernumber', 'caller_number', 'phonenumber', 'phone_number', 'from', '%callernumber%', 'callerid', 'caller_id'];
function pickPhone(url, body) {
  for (const k of PHONE_KEYS) {
    const v = url.searchParams.get(k) || (body && body[k]);
    if (v) return String(v);
  }
  if (body && typeof body === 'object') { const first = Object.values(body).find((v) => typeof v === 'string' && /\d{6,}/.test(v)); if (first) return String(first); }
  for (const [, v] of url.searchParams) { if (/\d{6,}/.test(v) && !/^[a-f0-9]{16,}$/i.test(v)) return v; }
  return '';
}
export async function handleLookup(req, res, url, preBody) {
  let body = preBody || null;
  if (!body && req.method === 'POST') {
    try { const raw = await readRaw(req); body = raw.length ? JSON.parse(raw.toString('utf8')) : {}; } catch { body = {}; }
  }
  const token = url.searchParams.get('token') || req.headers['x-nexa-token'] || (body && body.token) || '';
  const phone = pickPhone(url, body);
  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  if (!safeEqual(token, lookupToken())) {
    recordLookup({ at: new Date().toISOString(), ok: false, reason: 'bad_token', phone: normPhone(phone), ip });
    return json(res, 403, { found: false, error: 'invalid token' });
  }
  const c = findByPhone(phone);
  recordLookup({ at: new Date().toISOString(), ok: true, found: !!c, phone: normPhone(phone), name: c ? c.name : '', ip });
  if (!req._nexaNoAudit) store.audit({ id: uid('aud_'), ts: new Date().toISOString(), userId: (c && c.userId) || null, action: 'crm.lookup', detail: { found: !!c, phone: normPhone(phone) }, ip });
  return json(res, 200, {
    found: !!c, displayName: c ? (c.name || c.company || phone) : phone,
    name: c ? c.name : '', company: c ? c.company : '', email: c ? c.email : '', stage: c ? c.stage : '',
    contact: publicContact(c), source: 'nexa',
  });
}