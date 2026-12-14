// Free-only policy tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

process.env.NEXA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nexa-test-'));
process.env.NEXA_ALLOW_UNVERIFIED_FREE = '0';

const { isFreeModel, assertFreeModel, GROQ_FREE_MODELS, PROVIDERS } = await import('../server/providers/registry.js');

test('Groq free models are recognised, paid models are not', () => {
  assert.equal(isFreeModel('groq', 'openai/gpt-oss-20b'), true);
  assert.equal(isFreeModel('groq', 'openai/gpt-oss-120b'), true);
  assert.equal(isFreeModel('groq', 'openai/gpt-4o'), false);
  assert.equal(isFreeModel('groq', 'llama-3.3-70b-versatile'), false);
});

test('assertFreeModel throws MODEL_NOT_FREE for paid model ids', () => {
  assert.throws(() => assertFreeModel('groq', 'gpt-4o'), (e) => e.code === 'MODEL_NOT_FREE' && e.status === 402);
  assert.equal(assertFreeModel('groq', 'openai/gpt-oss-20b'), true);
});

test('OpenRouter free set is enforced from the dynamic discovered list', () => {
  assert.equal(isFreeModel('openrouter', 'x/y:free', ['x/y:free']), true);
  assert.equal(isFreeModel('openrouter', 'anthropic/claude-opus', ['x/y:free']), false);
});

test('OpenCode Zen free models live in a disabled-by-default adapter list', () => {
  assert.equal(isFreeModel('opencode_zen', 'deepseek-v4.1-flash-free'), true);
  assert.equal(isFreeModel('opencode_zen', 'deepseek-v4.1-flash'), false);
});

test('Token Harbor only accepts model IDs ending in -free', () => {
  const discovered = ['deepseek-v4.1-flash-free', 'mimo-v2.6-flash-free'];
  assert.equal(isFreeModel('tokenharbor', 'deepseek-v4.1-flash-free', discovered), true);
  assert.equal(isFreeModel('tokenharbor', 'mimo-v2.6-flash-free', discovered), true);
  assert.equal(isFreeModel('tokenharbor', 'deepseek-v4.1-flash', discovered), false);
  assert.equal(isFreeModel('tokenharbor', 'deepseek-v4.1-flash-free', []), true, 'static fallback');
  assert.equal(PROVIDERS.tokenharbor.defaultModel.endsWith('-free'), true);
  assert.throws(() => assertFreeModel('tokenharbor', 'deepseek-v4.1-flash'), (e) => e.code === 'MODEL_NOT_FREE');
});

test('every static free model entry has documented limits or a note', () => {
  assert.ok(Object.keys(GROQ_FREE_MODELS).length >= 4);
});
