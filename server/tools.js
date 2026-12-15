// NEXA AI MOBILE - tool registry with explicit permissions and LEVELS.
//   LEVEL 1 read-only        - research/analyse/summarise
//   LEVEL 2 reversible       - drafts, notes, organise, notify
//   LEVEL 3 sensitive        - writes, system actions -> REQUIRES user approval
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { store, uid } from './store.js';
import { config } from './config.js';
import { assertSafeUrl, HttpError, str } from './security.js';
import * as crm from './crm/index.js';

const PREFIX = process.env.PREFIX || '/data/data/com.termux/files/usr';
const WORKDIR = path.join(config.dataDir, 'workspace');
fs.mkdirSync(WORKDIR, { recursive: true, mode: 0o700 });

function hasBin(name) { try { return fs.existsSync(path.join(PREFIX, 'bin', name)); } catch { return false; } }
function runCmd(cmd, args, { timeout = 20000 } = {}) {
  return new Promise((resolve) => {
    let out = '', err = '', p;
    try { p = spawn(cmd, args); } catch (e) { return resolve({ ok: false, error: e.message }); }
    const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch {} }, timeout);
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', (e) => { clearTimeout(t); resolve({ ok: false, error: e.message }); });
    p.on('close', (code) => { clearTimeout(t); resolve({ ok: code === 0, code, stdout: out.trim(), stderr: err.trim() }); });
  });
}
function safePath(rel) {
  const p = path.resolve(WORKDIR, String(rel || '').replace(/^\/+/, ''));
  if (!p.startsWith(WORKDIR)) throw new HttpError(403, 'path outside workspace', 'PATH_DENIED');
  return p;
}

export const ALLOWED_FETCH_DOMAINS = [
  'wikipedia.org', 'api.github.com', 'raw.githubusercontent.com', 'openrouter.ai',
  'api.groq.com', 'tokenharbor.ai', 'opencode.ai', 'omniroute.online',
];

export const TOOLS = {
  'memory.read': {
    name: 'memory.read', level: 1, permissions: ['read'], requiresApproval: false,
    description: 'Search this user\'s private memory. args: { query?: string, category?: string }',
    async run(args, ctx) {
      const q = args && args.query ? String(args.query).slice(0, 200) : '';
      const rows = store.searchMemory(ctx.userId, q).filter((r) => !args?.category || r.category === args.category).slice(0, 20);
      return { count: rows.length, items: rows.map((r) => ({ key: r.key, value: r.value, category: r.category || 'general' })) };
    },
  },
  'memory.write': {
    name: 'memory.write', level: 2, permissions: ['write'], requiresApproval: false,
    description: 'Store a private memory note. args: { key, value, category?, tags? }',
    async run(args, ctx) {
      const key = str(args?.key || 'note', { max: 120, name: 'key' });
      const value = str(args?.value || '', { max: 4000, min: 1, name: 'value' });
      const category = ['general', 'preference', 'project', 'instruction', 'knowledge', 'summary'].includes(args?.category) ? args.category : 'general';
      const row = { id: uid('mem_'), userId: ctx.userId, key, value, category, tags: Array.isArray(args?.tags) ? args.tags.slice(0, 10).map(String) : [], createdAt: new Date().toISOString() };
      store.insert('memory', row);
      return { stored: true, id: row.id, key, category };
    },
  },
  'memory.delete': {
    name: 'memory.delete', level: 3, permissions: ['write', 'destructive'], requiresApproval: true,
    description: 'Destructively delete a memory by id. args: { id }',
    async run(args, ctx) { return { deleted: store.remove('memory', ctx.userId, String(args?.id || '')) }; },
  },
  'crm.search': {
    name: 'crm.search', level: 1, permissions: ['read'], requiresApproval: false,
    description: 'Search CRM contacts. args: { query?: string, stage?: string }',
    async run(args, ctx) {
      const rows = crm.listContacts(ctx.userId, { q: args?.query || '', stage: args?.stage || '' }).slice(0, 10);
      return { count: rows.length, items: rows.map((c) => ({ id: c.id, name: c.name, company: c.company, phone: c.phone, stage: c.stage })) };
    },
  },
  'crm.upsert': {
    name: 'crm.upsert', level: 2, permissions: ['write'], requiresApproval: false,
    description: 'Create or update a CRM contact by phone. args: { name, phone, company?, email?, stage?, tags? }',
    async run(args, ctx) {
      const { contact, created } = crm.upsertByPhone(ctx.userId, {
        name: args?.name || args?.phone || 'Unknown', phone: args?.phone || '', company: args?.company || '',
        email: args?.email || '', stage: args?.stage || 'lead', tags: Array.isArray(args?.tags) ? args.tags : [],
      });
      return { created, id: contact.id, name: contact.name, phone: contact.phone };
    },
  },
  'crm.delete': {
    name: 'crm.delete', level: 3, permissions: ['write', 'destructive'], requiresApproval: true,
    description: 'Delete a CRM contact by id. args: { id }',
    async run(args, ctx) { return { deleted: crm.removeContact(ctx.userId, String(args?.id || '')) }; },
  },
  'calc': {
    name: 'calc', level: 1, permissions: ['read'], requiresApproval: false,
    description: 'Evaluate a basic arithmetic expression. args: { expression }',
    async run(args) {
      const expr = String(args?.expression || '');
      if (!/^[0-9+\-*/(). %]+$/.test(expr) || expr.length > 200) throw new HttpError(400, 'unsafe expression');
      return { expression: expr, value: safeArithmetic(expr) };
    },
  },
  'http.fetch': {
    name: 'http.fetch', level: 1, permissions: ['network', 'read'], requiresApproval: false,
    description: 'Fetch text from an allowlisted HTTPS URL (GET only). args: { url }',
    async run(args) {
      const url = assertSafeUrl(String(args?.url || ''), ALLOWED_FETCH_DOMAINS);
      const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 15000);
      try {
        const res = await fetch(url.toString(), { signal: ctrl.signal, headers: { 'User-Agent': 'NEXA-AI-MOBILE/1.0' } });
        return { status: res.status, url: url.toString(), text: (await res.text()).slice(0, 20000) };
      } finally { clearTimeout(t); }
    },
  },
  'search.web': {
    name: 'search.web', level: 1, permissions: ['network', 'read'], requiresApproval: false,
    disabled: !(config.search && config.search.baseUrl),
    description: 'Web search via the configured search provider. args: { query }',
    async run(args) {
      const q = str(args?.query || '', { min: 1, max: 300, name: 'query' });
      const u = new URL(config.search.baseUrl);
      u.searchParams.set('q', q);
      if (config.search.queryParam) { u.searchParams.delete('q'); u.searchParams.set(config.search.queryParam, q); }
      const headers = { Accept: 'application/json' };
      if (config.search.apiKey) headers[config.search.headerName || 'Authorization'] = config.search.headerPrefix ? `${config.search.headerPrefix} ${config.search.apiKey}` : config.search.apiKey;
      const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 15000);
      try {
        const res = await fetch(u, { headers, signal: ctrl.signal });
        const text = await res.text();
        let json = null; try { json = JSON.parse(text); } catch {}
        const items = (json && (json.results || json.items || json.data || json.web?.results)) || [];
        return { provider: 'search', query: q, results: (Array.isArray(items) ? items : []).slice(0, 6).map((r) => ({ title: String(r.title || r.name || '').slice(0, 200), url: String(r.url || r.link || '').slice(0, 400), snippet: String(r.snippet || r.description || r.content || '').slice(0, 400) })) };
      } finally { clearTimeout(t); }
    },
  },
  notify: {
    name: 'notify', level: 2, permissions: ['notify'], requiresApproval: false,
    disabled: !hasBin('termux-notification'),
    description: 'Show an Android notification. args: { title, content }',
    async run(args) {
      const title = String(args?.title || 'NEXA').slice(0, 120);
      const content = String(args?.content || '').slice(0, 500);
      const r = await runCmd('termux-notification', ['--title', title, '--content', content]);
      return { shown: r.ok, error: r.ok ? null : (r.stderr || r.error) };
    },
  },
  'clipboard.read': {
    name: 'clipboard.read', level: 1, permissions: ['read'], requiresApproval: false,
    disabled: !hasBin('termux-clipboard-get'),
    description: 'Read the Android clipboard.',
    async run() { const r = await runCmd('termux-clipboard-get', []); return { ok: r.ok, text: r.stdout.slice(0, 4000) }; },
  },
  'clipboard.write': {
    name: 'clipboard.write', level: 2, permissions: ['write'], requiresApproval: false,
    disabled: !hasBin('termux-clipboard-set'),
    description: 'Write text to the Android clipboard. args: { text }',
    async run(args) { const r = await runCmd('termux-clipboard-set', [String(args?.text || '').slice(0, 4000)]); return { ok: r.ok }; },
  },
  'tts.speak': {
    name: 'tts.speak', level: 1, permissions: ['speak'], requiresApproval: false,
    disabled: !hasBin('termux-tts-speak'),
    description: 'Speak text aloud on the device. args: { text, language? }',
    async run(args) {
      const a = ['-l', String(args?.language || 'en-US'), String(args?.text || '').slice(0, 1000)];
      const r = await runCmd('termux-tts-speak', a, { timeout: 60000 });
      return { spoken: r.ok };
    },
  },
  'file.list': {
    name: 'file.list', level: 1, permissions: ['read'], requiresApproval: false,
    description: 'List files in the assistant workspace. args: { dir? }',
    async run(args) {
      const d = safePath(args?.dir || '');
      const items = fs.existsSync(d) ? fs.readdirSync(d).slice(0, 200) : [];
      return { dir: path.relative(WORKDIR, d), items };
    },
  },
  'file.read': {
    name: 'file.read', level: 1, permissions: ['read'], requiresApproval: false,
    description: 'Read a file from the workspace. args: { path }',
    async run(args) {
      const p = safePath(args?.path || '');
      if (!fs.existsSync(p)) throw new HttpError(404, 'file not found');
      return { path: path.relative(WORKDIR, p), text: fs.readFileSync(p, 'utf8').slice(0, 20000) };
    },
  },
  'file.write': {
    name: 'file.write', level: 3, permissions: ['write'], requiresApproval: true,
    description: 'Write a file in the workspace (requires human approval). args: { path, text }',
    async run(args) {
      const p = safePath(args?.path || '');
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, String(args?.text || '').slice(0, 200000), { mode: 0o600 });
      return { written: true, path: path.relative(WORKDIR, p) };
    },
  },
  'code.run': {
    name: 'code.run', level: 3, permissions: ['destructive', 'network', 'write'], requiresApproval: true,
    disabled: true,
    description: 'Execute arbitrary code. DISABLED — never enabled.',
    async run() { throw new HttpError(403, 'code.run is disabled in this build', 'TOOL_DISABLED'); },
  },
};

export function toolManifest(agentToolNames) {
  return agentToolNames
    .map((n) => TOOLS[n])
    .filter((t) => t && !t.disabled)
    .map((t) => `- ${t.name} (L${t.level}): ${t.description}${t.requiresApproval ? ' [needs approval]' : ''}`)
    .join('\n');
}
export function getTool(name) {
  const t = TOOLS[name];
  if (!t) throw new HttpError(400, `unknown tool: ${name}`, 'UNKNOWN_TOOL');
  if (t.disabled) throw new HttpError(403, `tool disabled: ${name}`, 'TOOL_DISABLED');
  return t;
}
export async function runTool(name, args, ctx) {
  const t = getTool(name);
  if (!ctx.allowedTools.includes(name)) throw new HttpError(403, `agent is not permitted to use ${name}`, 'TOOL_NOT_PERMITTED');
  return t.run(args, ctx);
}
export function toolCatalog() {
  return Object.values(TOOLS).map((t) => ({ name: t.name, level: t.level, description: t.description, permissions: t.permissions, requiresApproval: !!t.requiresApproval, disabled: !!t.disabled }));
}

function safeArithmetic(expr) {
  const tokens = expr.match(/\d+\.?\d*|[+\-*/()%]/g) || [];
  const prec = { '+': 1, '-': 1, '*': 2, '/': 2, '%': 2 };
  const out = [], ops = [];
  for (const tk of tokens) {
    if (/^\d/.test(tk)) out.push(Number(tk));
    else if (tk === '(') ops.push(tk);
    else if (tk === ')') { while (ops.length && ops[ops.length - 1] !== '(') out.push(ops.pop()); ops.pop(); }
    else { while (ops.length && prec[ops[ops.length - 1]] >= prec[tk]) out.push(ops.pop()); ops.push(tk); }
  }
  while (ops.length) out.push(ops.pop());
  const st = [];
  for (const tk of out) {
    if (typeof tk === 'number') st.push(tk);
    else { const b = st.pop(), a = st.pop(); if (a === undefined || b === undefined) throw new HttpError(400, 'bad expression'); st.push(tk === '+' ? a + b : tk === '-' ? a - b : tk === '*' ? a * b : tk === '/' ? a / b : a % b); }
  }
  if (st.length !== 1 || !Number.isFinite(st[0])) throw new HttpError(400, 'bad expression');
  return st[0];
}