// Voice module tests - capability detection + route guards (no real audio).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

process.env.NEXA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nexa-voice-'));

const { capabilities, PERSONALITIES, handleApi } = await import('../server/voice/index.js');

test('capabilities detect Termux:API binaries per prefix', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prefix-'));
  fs.mkdirSync(path.join(dir, 'bin'));
  const caps0 = capabilities(dir);
  assert.equal(caps0.tts, false);
  fs.writeFileSync(path.join(dir, 'bin', 'termux-tts-speak'), '#!/bin/sh\n');
  fs.writeFileSync(path.join(dir, 'bin', 'termux-speech-to-text'), '#!/bin/sh\n');
  const caps1 = capabilities(dir);
  assert.equal(caps1.tts, true);
  assert.equal(caps1.stt, true);
  assert.equal(caps1.canTalk, true);
});

test('personality presets exist', () => {
  assert.ok(PERSONALITIES['male-warm-professional']);
  assert.equal(typeof PERSONALITIES['male-warm-professional'].pitch, 'number');
});

test('voice routes require authentication and CSRF', async () => {
  const res = { writeHead() {}, end() {} };
  await assert.rejects(() => handleApi({ method: 'GET', headers: {} }, res, new URL('http://x/api/voice/status'), {}), (e) => e.code === 'UNAUTHENTICATED');
  await assert.rejects(
    () => handleApi({ method: 'POST', headers: {} }, res, new URL('http://x/api/voice/speak'), { user: { id: 'u' }, session: { csrf: 'c' }, req: { headers: {} } }),
    (e) => e.code === 'CSRF'
  );
});