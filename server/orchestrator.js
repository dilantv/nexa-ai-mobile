// NEXA AI MOBILE - secure orchestrator.
// Owns the full task lifecycle: queued -> running -> (awaiting_approval) ->
// succeeded | failed | cancelled. Enforces bounded execution, retries with
// backoff, explicit tool permissions, human approval for destructive actions
// and strict per-user data separation.
import { EventEmitter } from 'node:events';
import { store, uid } from './store.js';
import { getAgent } from './agents.js';
import { routeChat } from './providers/adapter.js';
import { runTool, getTool, toolManifest } from './tools.js';

const bus = new EventEmitter();
bus.setMaxListeners(200);

export function subscribe(userId, cb) {
  const listener = (evt) => { if (evt.userId === userId) cb(evt); };
  bus.on('event', listener);
  return () => bus.off('event', listener);
}
function emit(userId, taskId, type, detail) {
  bus.emit('event', { userId, taskId, type, detail, ts: new Date().toISOString() });
}

const RETRY_BACKOFF_MS = [500, 1500];

export function createTask(userId, input) {
  const agent = getAgent(input.agent) || getAgent('general');
  const task = {
    id: uid('task_'),
    userId,
    agent: agent.id,
    agentName: agent.name,
    prompt: String(input.prompt || '').slice(0, 8000),
    provider: input.provider && input.provider !== 'auto' ? String(input.provider) : null,
    model: input.model || null,
    allowTools: input.allowTools !== false,
    maxSteps: Math.min(Number(input.maxSteps) || agent.maxSteps, agent.maxSteps + 2),
    state: 'queued',
    attempts: 0,
    steps: [],
    approvals: [],
    pending: null,
    result: null,
    error: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  store.insert('tasks', task);
  store.audit({ id: uid('aud_'), ts: new Date().toISOString(), userId, action: 'task.create', detail: { taskId: task.id, agent: task.agent }, ip: 'api' });
  emit(userId, task.id, 'state', { state: 'queued' });
  // run asynchronously
  queueMicrotask(() => runTask(task.id).catch((e) => failTask(task, e)));
  return task;
}

function log(task, step, type, detail) {
  const entry = { n: step, type, detail, at: new Date().toISOString() };
  task.steps.push(entry);
  if (task.steps.length > 200) task.steps = task.steps.slice(-150);
  store.update('tasks', task.userId, task.id, { steps: task.steps });
  emit(task.userId, task.id, type, { step, ...detail });
}

function setState(task, state, patch = {}) {
  task.state = state;
  store.update('tasks', task.userId, task.id, { state, ...patch });
  emit(task.userId, task.id, 'state', { state });
}

function failTask(task, err) {
  const code = err.code || 'ERROR';
  setState(task, 'failed', { error: { code, message: err.message } });
  store.update('tasks', task.userId, task.id, { error: { code, message: err.message } });
  log(task, task.steps.length + 1, 'error', { code, message: err.message });
}

function recordUsage(task, res, ok, extra = {}) {
  const row = {
    id: uid('use_'),
    userId: task.userId,
    provider: res?.provider || task.provider || 'none',
    model: res?.model || task.model || 'none',
    // Resource type drives the per-user quota engine (text/image/video_*).
    resource: extra.resource || res?.resource || 'text',
    inputTokens: res?.usage?.inputTokens || 0,
    outputTokens: res?.usage?.outputTokens || 0,
    costUsd: Number(res?.costUsd || 0),
    latencyMs: res?.latencyMs || 0,
    ok,
    errorCode: extra.errorCode || null,
    createdAt: new Date().toISOString(),
  };
  store.insert('usage', row);
  emit(task.userId, task.id, 'usage', { provider: row.provider, model: row.model, inputTokens: row.inputTokens, outputTokens: row.outputTokens, ok });
}

function memoryContext(userId) {
  const rows = store.searchMemory(userId, '').slice(-8);
  if (!rows.length) return '';
  return '\n\nKnown private memory for this user (use only if relevant):\n' +
    rows.map((r) => `- ${r.key}: ${r.value}`).join('\n');
}

function tryParseToolCall(text) {
  const m = String(text || '').match(/TOOL_CALL\s+(\{[\s\S]*\})/);
  if (!m) return null;
  try {
    const obj = JSON.parse(m[1]);
    if (obj && typeof obj.tool === 'string') return obj;
  } catch {}
  return null;
}

// Bounded agentic loop. `preApproved` lets an approved tool run immediately.
async function executeLoop(task, messages, startStep = 1, preApproved = null) {
  const agent = getAgent(task.agent) || getAgent('general');
  setState(task, 'running');
  let step = startStep;

  for (; step <= task.maxSteps; step++) {
    if (task.cancelled) return;

    let res = null, lastErr = null;
    for (let attempt = 0; attempt <= RETRY_BACKOFF_MS.length; attempt++) {
      task.attempts++;
      try {
        log(task, step, 'thinking', { provider: task.provider || 'auto', model: task.model || 'auto', attempt });
        res = await routeChat(messages, {
          preferredProvider: task.provider,
          preferredModel: task.model,
          temperature: agent.temperature,
          maxTokens: 1200,
        });
        recordUsage(task, res, true);
        break;
      } catch (e) {
        lastErr = e;
        recordUsage(task, { provider: task.provider, model: task.model }, false, { errorCode: e.code });
        if (e.retryable && attempt < RETRY_BACKOFF_MS.length) {
          log(task, step, 'retry', { attempt, error: e.message });
          await new Promise((r) => setTimeout(r, RETRY_BACKOFF_MS[attempt]));
          continue;
        }
        throw e;
      }
    }
    if (!res) throw lastErr || new Error('no provider response');

    log(task, step, 'output', { text: res.text.slice(0, 600), provider: res.provider, model: res.model });

    const toolCall = task.allowTools ? tryParseToolCall(res.text) : null;

    if (!toolCall) {
      task.result = { text: res.text, provider: res.provider, model: res.model };
      setState(task, 'succeeded', { result: task.result });
      emit(task.userId, task.id, 'result', { text: res.text, provider: res.provider, model: res.model });
      return;
    }

    // Tool requested. Ensure the agent is allowed to use it.
    if (!agent.tools.includes(toolCall.tool)) {
      log(task, step, 'tool_denied', { tool: toolCall.tool, reason: 'not in agent allowlist' });
      messages.push({ role: 'assistant', content: res.text });
      messages.push({ role: 'user', content: `Tool "${toolCall.tool}" is not permitted for the ${agent.name} agent. Continue without it.` });
      continue;
    }

    let tool;
    try { tool = getTool(toolCall.tool); } catch (e) {
      log(task, step, 'tool_error', { tool: toolCall.tool, error: e.message });
      messages.push({ role: 'assistant', content: res.text });
      messages.push({ role: 'user', content: `Tool error: ${e.message}. Continue without it.` });
      continue;
    }

    const approved = preApproved && preApproved.tool === toolCall.tool && preApproved.step === step;
    if (tool.requiresApproval && !approved) {
      // Pause for human approval (destructive action).
      const approval = { id: uid('apr_'), tool: toolCall.tool, args: toolCall.args || {}, status: 'pending', step, requestedAt: new Date().toISOString(), decidedAt: null };
      task.approvals.push(approval);
      task.pending = { messages, step, toolCall };
      store.update('tasks', task.userId, task.id, { approvals: task.approvals, pending: task.pending });
      setState(task, 'awaiting_approval');
      log(task, step, 'approval_required', { tool: toolCall.tool, args: toolCall.args || {}, approvalId: approval.id });
      return;
    }

    // Execute the tool.
    try {
      const out = await runTool(toolCall.tool, toolCall.args || {}, { userId: task.userId, taskId: task.id, allowedTools: agent.tools });
      log(task, step, 'tool_result', { tool: toolCall.tool, result: JSON.stringify(out).slice(0, 800) });
      messages.push({ role: 'assistant', content: res.text });
      messages.push({ role: 'user', content: `TOOL_RESULT for ${toolCall.tool}: ${JSON.stringify(out).slice(0, 4000)}` });
    } catch (e) {
      log(task, step, 'tool_error', { tool: toolCall.tool, error: e.message });
      messages.push({ role: 'assistant', content: res.text });
      messages.push({ role: 'user', content: `Tool error: ${e.message}. Continue without it.` });
    }
  }

  setState(task, 'failed', { error: { code: 'MAX_STEPS', message: `Exceeded the ${task.maxSteps}-step budget without a final answer.` } });
  log(task, step, 'error', { code: 'MAX_STEPS' });
}

async function runTask(taskId) {
  const task = store.findByIdAny('tasks', taskId);
  if (!task) return;
  const agent = getAgent(task.agent) || getAgent('general');
  const toolDocs = task.allowTools ? `\n\nAvailable tools for you:\n${toolManifest(agent.tools)}` : '\n\nTools are disabled for this task.';
  const messages = [
    { role: 'system', content: agent.system + toolDocs + (store.getSettings(task.userId).memoryEnabled ? memoryContext(task.userId) : '') },
    { role: 'user', content: task.prompt || '(empty prompt)' },
  ];
  await executeLoop(task, messages, 1);
}

export function approveTask(userId, taskId, approvalId, decision = 'approve') {
  const task = store.get('tasks', userId, taskId);
  if (!task) { const e = new Error('task not found'); e.status = 404; throw e; }
  if (task.state !== 'awaiting_approval' || !task.pending) { const e = new Error('task is not awaiting approval'); e.status = 409; throw e; }
  const approval = task.approvals.find((a) => a.id === approvalId && a.status === 'pending');
  if (!approval) { const e = new Error('approval not found'); e.status = 404; throw e; }
  approval.status = decision === 'approve' ? 'approved' : 'denied';
  approval.decidedAt = new Date().toISOString();
  store.update('tasks', userId, taskId, { approvals: task.approvals });
  store.audit({ id: uid('aud_'), ts: new Date().toISOString(), userId, action: 'task.' + approval.status, detail: { taskId, approvalId, tool: approval.tool }, ip: 'api' });
  emit(userId, taskId, 'approval_decision', { approvalId, status: approval.status });

  const { messages, step, toolCall } = task.pending;
  task.pending = null;
  if (decision === 'approve') {
    messages.push({ role: 'user', content: `Approved. Proceed with ${approval.tool}.` });
    queueMicrotask(() => executeLoop(task, messages, step, { tool: approval.tool, step }).catch((e) => failTask(task, e)));
  } else {
    messages.push({ role: 'user', content: `The human denied permission for ${approval.tool}. Do not attempt it. Continue with a safe alternative or explain.` });
    queueMicrotask(() => executeLoop(task, messages, step + 1).catch((e) => failTask(task, e)));
  }
  return task;
}

export function cancelTask(userId, taskId) {
  const task = store.get('tasks', userId, taskId);
  if (!task) { const e = new Error('task not found'); e.status = 404; throw e; }
  if (['succeeded', 'failed', 'cancelled'].includes(task.state)) return task;
  task.cancelled = true;
  setState(task, 'cancelled', { error: { code: 'CANCELLED', message: 'Cancelled by user.' } });
  return task;
}

export function publicTask(task) {
  return {
    id: task.id, agent: task.agent, agentName: task.agentName, prompt: task.prompt, state: task.state,
    provider: task.provider, model: task.model, steps: task.steps, result: task.result, error: task.error,
    approvals: task.approvals, maxSteps: task.maxSteps, attempts: task.attempts,
    createdAt: task.createdAt, updatedAt: task.updatedAt,
  };
}
