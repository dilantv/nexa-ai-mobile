// End-to-end orchestrator tests with a MOCKED provider (no network, no real keys).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

process.env.NEXA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nexa-test-'));
process.env.GROQ_API_KEY = 'test-key-not-real';   // enables the free Groq adapter
process.env.NEXA_ALLOW_UNVERIFIED_FREE = '0';

// Mock the global fetch BEFORE any provider call happens.
let mockMode = 'answer';
let lastBody = null;
globalThis.fetch = async (url, opts = {}) => {
  lastBody = opts.body ? JSON.parse(opts.body) : null;
  const msgs = (lastBody && lastBody.messages) || [];
  const roleOf = (s) => String(s);
  const hasToolResult = msgs.some((m) => roleOf(m.content).includes('TOOL_RESULT'));
  let content = 'Hello from the mocked free model.';
  if (mockMode === 'tool' && !hasToolResult) content = 'TOOL_CALL {"tool":"calc","args":{"expression":"6*7"}}';
  if (mockMode === 'destructive') content = 'TOOL_CALL {"tool":"memory.delete","args":{"id":"mem_x"}}';
  if (mockMode === 'fail') return { ok: false, status: 400, text: async () => JSON.stringify({ error: { message: 'bad request' } }), headers: new Map() };
  return {
    ok: true, status: 200,
    text: async () => JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 7, completion_tokens: 3 } }),
    headers: new Map(),
  };
};

const { store, uid } = await import('../server/store.js');
const { createTask, publicTask, approveTask, pauseTask, resumeTask, recoverTasks } = await import('../server/orchestrator.js');

// seed a user
const user = { id: 'usr_test', username: 'tester', passwordHash: 'x', role: 'admin', createdAt: new Date().toISOString() };
store.addUser(user);

const waitFor = async (id, states, ms = 4000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const t = store.findByIdAny('tasks', id);
    if (t && states.includes(t.state)) return t;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('timeout waiting for ' + states.join('/'));
};

test('a general task completes via the mocked free provider', async () => {
  mockMode = 'answer';
  const task = createTask(user.id, { agent: 'general', prompt: 'say hi' });
  const done = await waitFor(task.id, ['succeeded', 'failed']);
  assert.equal(done.state, 'succeeded', JSON.stringify(done.error));
  assert.match(done.result.text, /mocked free model/);
  assert.equal(done.result.provider, 'groq');
  // usage recorded
  const usage = store.list('usage', user.id);
  assert.ok(usage.length >= 1 && usage[0].inputTokens === 7);
});

test('a tool call is executed and fed back to the model', async () => {
  mockMode = 'tool';
  const task = createTask(user.id, { agent: 'general', prompt: 'compute 6*7' });
  const done = await waitFor(task.id, ['succeeded', 'failed']);
  assert.equal(done.state, 'succeeded', JSON.stringify(done.error));
  assert.ok(done.steps.some((s) => s.type === 'tool_result' && /42/.test(JSON.stringify(s.detail))));
});

test('a destructive tool call pauses for human approval and resumes on approve', async () => {
  mockMode = 'destructive';
  const task = createTask(user.id, { agent: 'automation', prompt: 'delete memory mem_x' });
  const paused = await waitFor(task.id, ['awaiting_approval', 'failed']);
  assert.equal(paused.state, 'awaiting_approval');
  assert.equal(paused.approvals[0].tool, 'memory.delete');
  assert.equal(paused.approvals[0].status, 'pending');
  mockMode = 'answer';
  approveTask(user.id, task.id, paused.approvals[0].id, 'approve');
  const done = await waitFor(task.id, ['succeeded', 'failed']);
  assert.equal(done.state, 'succeeded', JSON.stringify(done.error));
  assert.equal(done.approvals[0].status, 'approved');
});

test('non-retryable provider errors fail the task with a clear code', async () => {
  mockMode = 'fail';
  const task = createTask(user.id, { agent: 'reviewer', prompt: 'x' });
  const done = await waitFor(task.id, ['failed', 'succeeded']);
  assert.equal(done.state, 'failed');
  assert.ok(['FREE_CAPACITY_UNAVAILABLE', 'PROVIDER_ERROR'].includes(done.error.code));
  mockMode = 'answer';
});

test('another user cannot see the first user\'s tasks (data separation)', () => {
  assert.equal(store.list('tasks', 'usr_other').length, 0);
  assert.ok(store.list('tasks', 'usr_test').length >= 4);
});

test('orchestrator emits a result event carrying the final answer', async () => {  mockMode = 'answer';
  const { subscribe } = await import('../server/orchestrator.js');
  const seen = [];
  const unsub = subscribe(user.id, (e) => seen.push(e));
  const task = createTask(user.id, { agent: 'general', prompt: 'final answer event' });
  await waitFor(task.id, ['succeeded', 'failed']);
  unsub();
  const resultEvent = seen.find((e) => e.type === 'result' && e.detail && e.detail.text);
  assert.ok(resultEvent, 'a result event with text was emitted');
  assert.match(resultEvent.detail.text, /mocked free model/);
});

test('pause then resume a task', async () => {
  mockMode = 'answer';
  const task = createTask(user.id, { agent: 'general', prompt: 'pause me' });
  pauseTask(user.id, task.id);
  const paused = await waitFor(task.id, ['paused', 'succeeded', 'failed']);
  assert.equal(paused.state, 'paused', JSON.stringify(paused.error));
  resumeTask(user.id, task.id);
  const done = await waitFor(task.id, ['succeeded', 'failed']);
  assert.equal(done.state, 'succeeded', JSON.stringify(done.error));
});

test('boot recovery parks interrupted tasks as paused', async () => {
  const row = {
    id: 'task_interrupted_1', userId: user.id, agent: 'general', agentName: 'General Assistant',
    prompt: 'was running at crash', provider: null, model: null, allowTools: true, maxSteps: 4, attempts: 1,
    state: 'running', steps: [], approvals: [], result: null, error: null,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  };
  store.insert('tasks', row);
  const r = recoverTasks();
  const after = store.findByIdAny('tasks', 'task_interrupted_1');
  assert.equal(after.state, 'paused');
  assert.ok(after.steps.some((s) => s.type === 'interrupted'));
  assert.ok(r.paused >= 1);
});
