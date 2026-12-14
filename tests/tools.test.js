// Tool registry + permission tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

process.env.NEXA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nexa-test-'));

const { runTool, TOOLS } = await import('../server/tools.js');
const { store, uid } = await import('../server/store.js');

const ctx = (allowedTools) => ({ userId: 'u1', taskId: 't1', allowedTools });

test('calc evaluates arithmetic without eval', async () => {
  const r = await runTool('calc', { expression: '2*(3+4)' }, ctx(['calc']));
  assert.equal(r.value, 14);
});

test('calc rejects unsafe input', async () => {
  await assert.rejects(() => runTool('calc', { expression: 'process.exit(1)' }, ctx(['calc'])), /unsafe/);
});

test('agent tool allowlist is enforced', async () => {
  await assert.rejects(() => runTool('memory.read', {}, ctx(['calc'])), /not permitted/);
});

test('disabled tools are refused', async () => {
  await assert.rejects(() => runTool('code.run', {}, ctx(['code.run'])), /disabled/);
});

test('memory write then search is namespaced per user', async () => {
  await runTool('memory.write', { key: 'k', value: 'v-mine' }, ctx(['memory.write']));
  const mine = await runTool('memory.read', { query: 'v-mine' }, ctx(['memory.read']));
  assert.equal(mine.count, 1);
  const other = store.searchMemory('someone-else', 'v-mine');
  assert.equal(other.length, 0);
});

test('destructive memory.delete is flagged for approval', () => {
  assert.equal(TOOLS['memory.delete'].requiresApproval, true);
  assert.ok(TOOLS['memory.delete'].permissions.includes('destructive'));
});
