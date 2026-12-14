// NEXA AI MOBILE - tool registry with explicit permissions.
// Tools are the ONLY capability surface agents can touch. Destructive tools
// require human approval; network tools are SSRF-guarded and allowlisted.
import { store, uid } from './store.js';
import { assertSafeUrl, HttpError, str } from './security.js';

export const TOOLS = {
  'memory.read': {
    name: 'memory.read',
    description: 'Search this user\'s private memory. args: { query?: string }',
    permissions: ['read'],
    requiresApproval: false,
    async run(args, ctx) {
      const q = args && args.query ? String(args.query).slice(0, 200) : '';
      const rows = store.searchMemory(ctx.userId, q).slice(0, 20);
      return { count: rows.length, items: rows.map((r) => ({ key: r.key, value: r.value })) };
    },
  },
  'memory.write': {
    name: 'memory.write',
    description: 'Store a private memory note. args: { key: string, value: string, tags?: string[] }',
    permissions: ['write'],
    requiresApproval: false,
    async run(args, ctx) {
      const key = str(args?.key || 'note', { max: 120, name: 'key' });
      const value = str(args?.value || '', { max: 4000, min: 1, name: 'value' });
      const row = { id: uid('mem_'), userId: ctx.userId, key, value, tags: Array.isArray(args?.tags) ? args.tags.slice(0, 10).map(String) : [], createdAt: new Date().toISOString() };
      store.insert('memory', row);
      return { stored: true, id: row.id, key };
    },
  },
  'memory.delete': {
    name: 'memory.delete',
    description: 'Destructively delete a memory by id. args: { id: string }',
    permissions: ['write', 'destructive'],
    requiresApproval: true,
    async run(args, ctx) {
      const ok = store.remove('memory', ctx.userId, String(args?.id || ''));
      return { deleted: ok };
    },
  },
  'calc': {
    name: 'calc',
    description: 'Evaluate a basic arithmetic expression. args: { expression: string }',
    permissions: ['read'],
    requiresApproval: false,
    async run(args) {
      const expr = String(args?.expression || '');
      if (!/^[0-9+\-*/(). %]+$/.test(expr) || expr.length > 200) throw new HttpError(400, 'unsafe expression');
      // Safe: only digits/operators allowed; evaluate via Function is avoided.
      const value = safeArithmetic(expr);
      return { expression: expr, value };
    },
  },
  'http.fetch': {
    name: 'http.fetch',
    description: 'Fetch text from an allowlisted HTTPS URL (GET only). args: { url: string }',
    permissions: ['network', 'read'],
    requiresApproval: false,
    async run(args) {
      const url = assertSafeUrl(String(args?.url || ''), ALLOWED_FETCH_DOMAINS);
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 15000);
      try {
        const res = await fetch(url.toString(), { signal: ctrl.signal, headers: { 'User-Agent': 'NEXA-AI-MOBILE/1.0' } });
        const text = (await res.text()).slice(0, 20000);
        return { status: res.status, url: url.toString(), text };
      } finally { clearTimeout(t); }
    },
  },
  'code.run': {
    name: 'code.run',
    description: 'Execute arbitrary code. DISABLED for safety in this build.',
    permissions: ['destructive', 'network', 'write'],
    requiresApproval: true,
    disabled: true,
    async run() { throw new HttpError(403, 'code.run is disabled in this build', 'TOOL_DISABLED'); },
  },
};

export const ALLOWED_FETCH_DOMAINS = [
  'wikipedia.org', 'api.github.com', 'raw.githubusercontent.com', 'openrouter.ai',
  'api.groq.com', 'tokenharbor.ai', 'opencode.ai', 'omniroute.online',
];

function safeArithmetic(expr) {
  // Shunting-yard evaluator - no eval, no code execution.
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
    else {
      const b = st.pop(), a = st.pop();
      if (a === undefined || b === undefined) throw new HttpError(400, 'bad expression');
      st.push(tk === '+' ? a + b : tk === '-' ? a - b : tk === '*' ? a * b : tk === '/' ? a / b : a % b);
    }
  }
  if (st.length !== 1 || !Number.isFinite(st[0])) throw new HttpError(400, 'bad expression');
  return st[0];
}

export function toolManifest(agentToolNames) {
  return agentToolNames
    .map((n) => TOOLS[n])
    .filter((t) => t && !t.disabled)
    .map((t) => `- ${t.name}: ${t.description}${t.requiresApproval ? ' (requires human approval)' : ''}`)
    .join('\n');
}

export function getTool(name) {
  const t = TOOLS[name];
  if (!t) throw new HttpError(400, `unknown tool: ${name}`, 'UNKNOWN_TOOL');
  if (t.disabled) throw new HttpError(403, `tool disabled: ${name}`, 'TOOL_DISABLED');
  return t;
}

// Execute a tool with permission checks enforced by the caller (orchestrator).
export async function runTool(name, args, ctx) {
  const t = getTool(name);
  if (!ctx.allowedTools.includes(name)) throw new HttpError(403, `agent is not permitted to use ${name}`, 'TOOL_NOT_PERMITTED');
  return t.run(args, ctx);
}
