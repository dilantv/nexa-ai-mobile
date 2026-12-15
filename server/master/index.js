// NEXA - Live Master Agent: plans, delegates to specialists, aggregates results.
// Delegation is REAL: each step is executed through the specialist's own persona
// and tool allowlist using the free-only LLM router (no simulated output).
import { store, uid } from '../store.js';
import { getAgent, AGENTS, SPECIALISTS } from '../agents.js';
import { routeChat } from '../providers/adapter.js';
import { TOOLS, toolManifest, runTool, getTool } from '../tools.js';
import { emitTaskEvent, setMasterRunner } from '../orchestrator.js';

const MASTER_SYS = `You are NEXA's MASTER ORCHESTRATOR. Break the user's request into an ordered plan and
assign each step to ONE specialist. Available specialists: researcher, developer, automation,
reviewer, voice, business, general.
Return STRICT JSON only: {"steps":[{"agent":"<id>","task":"<self-contained instruction>"}],"summary":"<one line>"}
Rules: 1-5 steps; each task must be self-contained (the specialist cannot see the other steps);
use "general" only when nothing else fits; never invent specialists.`;

const AGG_SYS = `You are NEXA's MASTER ORCHESTRATOR. Unify the specialist results into ONE answer for the user.
Structure: "Plan", "What each specialist found" (bulleted by specialist), "Next steps".
Be concise, do not repeat raw logs, never invent facts not present in the results.`;

const AGENT_HINTS = [
  [/code|function|bug|refactor|script|program|api\b|test\b|debug/i, 'developer'],
  [/research|find|search|source|compare|what is|who is|explain|investigate/i, 'researcher'],
  [/schedule|automate|workflow|job|cron|remind|notify|monitor/i, 'automation'],
  [/review|audit|security|risk|check my|critique/i, 'reviewer'],
  [/speak|voice|read aloud|say it|pronounce/i, 'voice'],
  [/business|marketing|sales|pricing|customer|strategy|landing|ads?\b/i, 'business'],
];

export function chooseAgent(text) {
  for (const [re, agent] of AGENT_HINTS) if (re.test(text)) return agent;
  return 'general';
}

// Deterministic planner (used when no free LLM is available).
export function deterministicPlan(prompt) {
  const raw = String(prompt || '').trim();
  const parts = raw.split(/(?:\n+|(?:\s+(?:and then|then|also|ensuite|puis)\s+)|;\s+)/i)
    .map((s) => s.trim()).filter((s) => s.length > 3).slice(0, 5);
  const segments = parts.length ? parts : [raw || 'Answer the request'];
  const steps = segments.map((task) => ({ agent: chooseAgent(task), task: task.slice(0, 400) }));
  return { steps, summary: `Plan with ${steps.length} step(s)`, usedLLM: false };
}

export async function plan(userId, prompt) {
  const agents = SPECIALISTS.join(', ');
  try {
    const res = await routeChat([
      { role: 'system', content: MASTER_SYS },
      { role: 'user', content: `Specialists: ${agents}\nRequest: ${String(prompt).slice(0, 1500)}` },
    ], { temperature: 0.2, maxTokens: 600 });
    const m = String(res.text).match(/\{[\s\S]*\}/);
    if (m) {
      const obj = JSON.parse(m[0]);
      const steps = (Array.isArray(obj.steps) ? obj.steps : []).slice(0, 5)
        .map((s) => ({ agent: SPECIALISTS.includes(s.agent) ? s.agent : chooseAgent(String(s.task || '')), task: String(s.task || '').slice(0, 400) }))
        .filter((s) => s.task);
      if (steps.length) return { steps, summary: String(obj.summary || '').slice(0, 200), usedLLM: true, provider: res.provider, model: res.model };
    }
  } catch { /* fall back */ }
  return deterministicPlan(prompt);
}

// Execute one delegated step with the specialist's persona + tools (levels 1-2 only;
// level-3 tools are withheld so the master never bypasses the approval gate).
export async function runStep(agentId, subPrompt, ctx) {
  const agent = getAgent(agentId) || getAgent('general');
  const allowed = agent.tools.filter((t) => TOOLS[t] && !TOOLS[t].disabled && TOOLS[t].level < 3);
  const messages = [
    { role: 'system', content: `${agent.system}\n\n(Delegated by the Master agent.)\nAvailable tools:\n${toolManifest(allowed) || '- (none)'}` },
    { role: 'user', content: String(subPrompt).slice(0, 2000) },
  ];
  const usedTools = [];
  const maxSteps = Math.min(agent.maxSteps, 4);
  for (let step = 1; step <= maxSteps; step++) {
    let res;
    try {
      res = await routeChat(messages, { temperature: agent.temperature, maxTokens: 1200 });
    } catch (e) {
      return { text: `[${agent.name}] could not run: ${e.code || e.message}`, agent: agentId, tools: usedTools, error: e.code || 'PROVIDER_ERROR' };
    }
    const cleaned = String(res.text).replace(/<\/?tool_call>/gi, '');
    const m = cleaned.match(/TOOL_CALL\s+(\{[\s\S]*\})/);
    let call = null;
    if (m) { try { call = JSON.parse(m[1]); } catch { call = null; } }
    if (!call || !call.tool) {
      return { text: cleaned.trim().slice(0, 4000), agent: agentId, agentName: agent.name, provider: res.provider, model: res.model, tools: usedTools };
    }
    if (!allowed.includes(call.tool)) {
      messages.push({ role: 'assistant', content: res.text });
      messages.push({ role: 'user', content: `Tool "${call.tool}" is not available to you. Continue without it.` });
      continue;
    }
    try {
      const out = await runTool(call.tool, call.args || {}, { userId: ctx.userId, taskId: ctx.taskId, allowedTools: allowed });
      usedTools.push(call.tool);
      messages.push({ role: 'assistant', content: res.text });
      messages.push({ role: 'user', content: `TOOL_RESULT for ${call.tool}: ${JSON.stringify(out).slice(0, 3000)}` });
    } catch (e) {
      messages.push({ role: 'assistant', content: res.text });
      messages.push({ role: 'user', content: `Tool error: ${e.message}. Continue without it.` });
    }
  }
  return { text: `[${agent.name}] reached its step budget.`, agent: agentId, agentName: agent.name, tools: usedTools, error: 'MAX_STEPS' };
}

async function aggregate(prompt, steps) {
  const digest = steps.map((s, i) => `Step ${i + 1} — ${s.agentName || s.agent}:\n${String(s.result || s.error || '').slice(0, 1500)}`).join('\n\n');
  try {
    const res = await routeChat([
      { role: 'system', content: AGG_SYS },
      { role: 'user', content: `Request: ${String(prompt).slice(0, 800)}\n\nSpecialist results:\n${digest}` },
    ], { temperature: 0.3, maxTokens: 1200 });
    return { text: String(res.text).trim(), provider: res.provider, model: res.model, usedLLM: true };
  } catch {
    const text = steps.map((s, i) => `• ${s.agentName || s.agent}: ${String(s.result || s.error || '').slice(0, 400)}`).join('\n');
    return { text: `Plan\n${steps.map((s, i) => `${i + 1}. ${s.task} (${s.agent})`).join('\n')}\n\nResults\n${text}`, usedLLM: false };
  }
}

function masterLog(task, type, detail) {
  const steps = (task.steps || []).concat([{ n: (task.steps?.length || 0) + 1, type, detail, at: new Date().toISOString() }]);
  task.steps = steps.slice(-200);
  store.update('tasks', task.userId, task.id, { steps: task.steps });
  emitTaskEvent(task.userId, task.id, type, detail);
}
function masterState(task, state, patch = {}) {
  task.state = state;
  store.update('tasks', task.userId, task.id, { state, ...patch });
  emitTaskEvent(task.userId, task.id, 'state', { state });
}

export function createMasterTask(userId, input) {
  const task = {
    id: uid('task_'), userId, agent: 'master', agentName: 'Master Agent', kind: 'master',
    prompt: String(input.prompt || '').slice(0, 8000),
    provider: input.provider && input.provider !== 'auto' ? String(input.provider) : null,
    model: input.model || null, allowTools: true, maxSteps: 6, attempts: 0,
    state: 'queued', plan: [], steps: [], approvals: [], result: null, error: null,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  };
  store.insert('tasks', task);
  masterLog(task, 'queued', { message: 'master task created' });
  queueMicrotask(() => run(task.id).catch((e) => fail(task, e)));
  return task;
}

function fail(task, err) {
  masterState(task, 'failed', { error: { code: err.code || 'ERROR', message: err.message } });
  masterLog(task, 'error', { code: err.code || 'ERROR', message: err.message });
}

export async function run(taskId) {
  const task = store.findByIdAny('tasks', taskId);
  if (!task) return;
  const ctx = { userId: task.userId, taskId: task.id };
  if (!task.plan || !task.plan.length) {
    masterState(task, 'planning');
    masterLog(task, 'planning', { message: 'building plan' });
    const p = await plan(task.userId, task.prompt);
    task.plan = p.steps.map((s) => ({ ...s, result: null, error: null }));
    store.update('tasks', task.userId, task.id, { plan: task.plan, planSummary: p.summary, planUsedLLM: !!p.usedLLM });
    masterLog(task, 'plan', { summary: p.summary, steps: task.plan.map((s) => ({ agent: s.agent, task: s.task })), usedLLM: !!p.usedLLM });
  }
  masterState(task, 'running');
  for (let i = 0; i < task.plan.length; i++) {
    const t = store.findByIdAny('tasks', taskId);
    if (t.paused) { masterState(t, 'paused'); masterLog(t, 'paused', { message: 'paused', atStep: i }); return; }
    if (task.plan[i].result) continue;
    masterLog(task, 'step', { index: i, agent: task.plan[i].agent, task: task.plan[i].task });
    const r = await runStep(task.plan[i].agent, task.plan[i].task, ctx);
    task.plan[i].result = r.text;
    task.plan[i].error = r.error || null;
    task.plan[i].agentName = r.agentName || AGENTS[r.agent]?.name || r.agent;
    task.plan[i].tools = r.tools || [];
    store.update('tasks', task.userId, task.id, { plan: task.plan });
    masterLog(task, 'step_result', { index: i, agent: task.plan[i].agent, tools: task.plan[i].tools, text: String(r.text).slice(0, 600), error: r.error || null });
  }
  const agg = await aggregate(task.prompt, task.plan);
  task.result = { text: agg.text, provider: agg.provider || 'master', model: agg.model || 'aggregate', plan: task.plan.map((s) => ({ agent: s.agent, agentName: s.agentName, task: s.task })) };
  masterState(task, 'succeeded', { result: task.result });
  emitTaskEvent(task.userId, task.id, 'result', { text: agg.text, provider: task.result.provider, model: task.result.model });
  masterLog(task, 'done', { usedLLM: !!agg.usedLLM, steps: task.plan.length });
}

// Register as the master runner for the orchestrator (create/resume/recovery).
setMasterRunner(run);

/* ------------------------------- routes -------------------------------- */
function json(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function readRaw(req, limit = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(Object.assign(new Error('payload too large'), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJson(req) { const raw = await readRaw(req); if (!raw.length) return {}; try { return JSON.parse(raw.toString('utf8')); } catch { const e = new Error('invalid JSON body'); e.status = 400; throw e; } }
function requireCsrf(ctx) { if (ctx.req.headers['x-csrf-token'] !== ctx.session?.csrf) { const e = new Error('invalid or missing CSRF token'); e.status = 403; e.code = 'CSRF'; throw e; } }

export async function handleApi(req, res, url, ctx) {
  const method = req.method;
  const p = url.pathname.replace(/^\/api\/master/, '') || '/';
  if (p === '/status' && method === 'GET') {
    return json(res, 200, {
      master: 'online',
      specialists: SPECIALISTS,
      planPreview: deterministicPlan('Example: research X and write code for Y').steps.map((s) => s.agent),
      tools: Object.values(TOOLS).map((t) => ({ name: t.name, level: t.level, disabled: !!t.disabled })),
    });
  }
  if (p === '/plan' && method === 'POST') {
    requireCsrf(ctx);
    const body = await readJson(req);
    const prompt = String(body.prompt || '').slice(0, 2000);
    if (!prompt) { const e = new Error('prompt required'); e.status = 400; throw e; }
    return json(res, 200, await plan(ctx.user.id, prompt));
  }
  if (p === '/run' && method === 'POST') {
    requireCsrf(ctx);
    const body = await readJson(req);
    const prompt = String(body.prompt || '').slice(0, 8000);
    if (!prompt) { const e = new Error('prompt required'); e.status = 400; throw e; }
    const task = createMasterTask(ctx.user.id, { prompt, provider: body.provider, model: body.model });
    return json(res, 200, { task });
  }
  const e = new Error('master route not found'); e.status = 404; throw e;
}