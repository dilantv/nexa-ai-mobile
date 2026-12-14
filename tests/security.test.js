// Security primitives tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

process.env.NEXA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nexa-test-'));

const { hashPassword, verifyPassword, rateLimit, assertSafeUrl, HttpError } = await import('../server/security.js');

test('password hashing verifies correctly and rejects wrong password', () => {
  const h = hashPassword('s3cret-pw');
  assert.ok(h.startsWith('scrypt$'));
  assert.equal(verifyPassword('s3cret-pw', h), true);
  assert.equal(verifyPassword('wrong', h), false);
  assert.equal(verifyPassword('s3cret-pw', 'garbage'), false);
});

test('rate limiter blocks beyond the window limit', () => {
  const key = 'test-' + Math.random();
  for (let i = 0; i < 3; i++) assert.equal(rateLimit(key, { limit: 3, windowMs: 1000 }).allowed, true);
  assert.equal(rateLimit(key, { limit: 3, windowMs: 1000 }).allowed, false);
});

test('SSRF guard blocks internal hosts and non-http schemes', () => {
  assert.throws(() => assertSafeUrl('http://127.0.0.1/x'), /blocked host/);
  assert.throws(() => assertSafeUrl('http://169.254.169.254/latest/meta-data'), /blocked host/);
  assert.throws(() => assertSafeUrl('file:///etc/passwd'), /only http/);
  assert.throws(() => assertSafeUrl('https://evil.example.com', ['api.github.com']), /not in allowlist/);
  assert.ok(assertSafeUrl('https://api.github.com/repos', ['api.github.com']));
});
