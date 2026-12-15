// Master agent tests - planning, REAL delegation with tools, aggregation, events.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

process.env.NEXA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nexa-master-'));
process.env.GROQ_API_KEY = 'test-key-not-real';
process.env.NEXA_ALLOW_UNVERIFIED_FREE = '0';

// Mock provider: planner JSON, step answers (one uses a tool), aggregator text.
globalThis.fetch = async (url, opts = {}) => {
  const body = opts.body ? JSON.parse(opts.body) : {};
  const msgs = body.messages || [];
  const sys = String((msgs.find((m) => m.role === 'system') || {}).content || '');
  const user = String((msgs.filter((m) => m.role === 'user').pop() || {}).content || '');
  const hasTool = msgs.some((m) => String(m.content).includes('TOOL_RESULT'));
  let content = 'done';
  if (sys.includes('MASTER ORCHESTRATOR') && user.includes('Specialists:')) {
    content = JSON.stringify({ steps: [{ agent: 'researcher', task: 'research the topic' }, { agent: 'developer', task: 'compute something' }], summary: 'research then compute' });
  } else if (sys.includes('MASTER ORCHESTRATOR') && user.includes('Specialist results')) {
    content = 'Plan\n1. research\n2. compute\n\nUnified answer.';
  } else if (hasTool) {
    content = 'The result is 42.';
  } else if (user.includes('compute something')) {
    content = 'TOOL_CALL {"tool":"calc","args":{"expression":"6*7"}}';
  } else if (user.includes('research the topic')) {
    content = 'Findings: grounded summary.';
  }
  return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 5, completion_tokens: 5 } }), headers: new Map() };
};

const { deterministicPlan, chooseAgent, createMasterTask } = await import('../server/master/index.js');
const { store } = await import('../server/store.js');
const { subscribe } = await import('../server/orchestrator.js');

const user = { id: 'usr_master', username: 'admin', role: 'admin', status: 'active', createdAt: new Date().toISOString() };
store.addUser(user);

const waitFor = async (id, states, ms = 6000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const t = store.findByIdAny('tasks', id);
    if (t && states.includes(t.state)) return t;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error('timeout waiting for ' + states.join('/'));
};

test('agent selection heuristics', () => {
  assert.equal(chooseAgent('write a function to parse json'), 'developer');
  assert.equal(chooseAgent('research the market and find sources'), 'researcher');
  assert.equal(chooseAgent('schedule a nightly job'), 'automation');
  assert.equal(chooseAgent('review this for security risks'), 'reviewer');
  assert.equal(chooseAgent('draft a landing page and pricing'), 'business');
  assert.equal(chooseAgent('hello there'), 'general');
});

test('deterministic planner splits multi-part requests', () => {
  const p = deterministicPlan('research the topic and then compute something');
  assert.equal(p.usedLLM, false);
  assert.ok(p.steps.length >= 2);
  assert.equal(p.steps[0].agent, 'researcher');
});

test('master task plans, delegates, runs a tool and aggregates', async () => {
  const events = [];
  const unsub = subscribe(user.id, (e) => events.push(e));
  const task = createMasterTask(user.id, { prompt: 'research the topic and compute something' });
  const done = await waitFor(task.id, ['succeeded', 'failed']);
  unsub();
  assert.equal(done.state, 'succeeded', JSON.stringify(done.error));
  assert.equal(done.plan.length, 2);
  assert.equal(done.plan[0].agent, 'researcher');
  assert.equal(done.plan[1].agent, 'developer');
  assert.ok(done.plan[1].tools.includes('calc'), 'developer executed the calc tool');
  assert.match(done.plan[1].result, /42/);
  assert.match(done.result.text, /Unified answer/);
  assert.ok(events.some((e) => e.type === 'plan'), 'plan event emitted');
  assert.ok(events.some((e) => e.type === 'step_result'), 'step_result event emitted');
  assert.ok(events.some((e) => e.type === 'result'), 'result event emitted');
});