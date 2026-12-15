// NEXA Personal Assistant tests (3CX-only telephony).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

process.env.NEXA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nexa-pa-'));
process.env.NEXA_ALLOW_UNVERIFIED_FREE = '0';

const { sanitizePatch, publicSettings, maskPhone, DEFAULT_SETTINGS, DEST_RE } = await import('../server/personal/settings.js');
const guard = await import('../server/personal/guard.js');
const assistant = await import('../server/personal/assistant.js');
const { store, uid } = await import('../server/store.js');

const user = { id: 'usr_pa', username: 'admin', role: 'admin', status: 'active', createdAt: new Date().toISOString() };
store.addUser(user);

const baseSettings = () => ({
  ...DEFAULT_SETTINGS,
  enabled: true,
  callsEnabled: true,
  destinationNumber: '1001',
  destinationVerified: true,
  schedule: { ...DEFAULT_SETTINGS.schedule, timezone: 'UTC' },
  quietHours: { start: '00:00', end: '00:00' },
});

test('destination accepts a 3CX extension or a number', () => {
  assert.ok(DEST_RE.test('1001'));
  assert.ok(DEST_RE.test('+33612345678'));
  assert.ok(DEST_RE.test('ai-assistant'));
  assert.equal(DEST_RE.test('has space'), false);
});

test('settings validation: times, timezone, language, destination confirm', () => {
  assert.throws(() => sanitizePatch({ schedule: { briefing: '25:00' } }), /invalid time/);
  assert.throws(() => sanitizePatch({ schedule: { timezone: 'Not/AZone' } }), /invalid timezone/);
  assert.throws(() => sanitizePatch({ language: 'de-DE' }), /language/);
  assert.throws(() => sanitizePatch({ maxCallSeconds: 5 }), /maxCallSeconds/);
  const p = sanitizePatch({ destinationNumber: '1002' });
  assert.equal(p.destinationNumber, '1002');
  assert.equal(p.destinationVerified, false, 'changing destination resets confirmation');
  assert.equal(sanitizePatch({ destinationNumber: '1002', confirmDestination: true }).destinationVerified, true);
  assert.throws(() => sanitizePatch({ confirmDestination: true }), /set a destination/);
});

test('public settings mask the destination', () => {
  const s = publicSettings({ ...DEFAULT_SETTINGS, destinationNumber: '1001' });
  assert.match(s.destinationNumber, /\*/);
  assert.equal(maskPhone('1001').includes('1001'), false);
});

test('quiet hours wrap across midnight (UTC)', () => {
  const s = { ...baseSettings(), quietHours: { start: '22:00', end: '07:00' } };
  assert.equal(guard.inQuietHours(s, new Date('2026-01-01T23:30:00Z')), true);
  assert.equal(guard.inQuietHours(s, new Date('2026-01-01T06:59:00Z')), true);
  assert.equal(guard.inQuietHours(s, new Date('2026-01-01T12:00:00Z')), false);
});

test('outbound guard fails closed in order (3CX, no paid carrier)', () => {
  assert.throws(() => guard.assertOutboundAllowed(user.id, { ...baseSettings(), enabled: false }), (e) => e.code === 'ACTIVATION_REQUIRED');
  assert.throws(() => guard.assertOutboundAllowed(user.id, { ...baseSettings(), callsEnabled: false }), (e) => e.code === 'CALLS_DISABLED');
  assert.throws(() => guard.assertOutboundAllowed(user.id, { ...baseSettings(), destinationVerified: false }), (e) => e.code === 'NUMBER_NOT_VERIFIED');
  assert.throws(() => guard.assertOutboundAllowed(user.id, { ...baseSettings(), optOut: true }), (e) => e.code === 'OPT_OUT');
  assert.throws(() => guard.assertOutboundAllowed(user.id, { ...baseSettings(), quietHours: { start: '00:00', end: '23:59' } }), (e) => e.code === 'QUIET_HOURS');
  assert.doesNotThrow(() => guard.assertOutboundAllowed(user.id, baseSettings()));
});

test('deterministic briefing lists open tasks', () => {
  store.insert('assistantTasks', { id: uid('atk_'), userId: user.id, title: 'Connect 3CX', status: 'open', priority: 'high', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
  const text = assistant.fallbackBriefing(user.id, 'morning');
  assert.match(text, /Connect 3CX/);
});

test('reply interpretation marks a task done and creates tasks', () => {
  const done = assistant.fallbackInterpret(user.id, 'done');
  assert.equal(done.updatedTasks.length, 1);
  const added = assistant.fallbackInterpret(user.id, 'add configure the 3CX trunk');
  assert.equal(added.newTasks.length, 1);
});

test('buildBriefing falls back gracefully with no free provider', async () => {
  const r = await assistant.buildBriefing(user.id, 'morning');
  assert.equal(typeof r.text, 'string');
  assert.equal(r.usedLLM, false);
});

test('summary counts open/done', () => {
  const s = assistant.buildSummary(user.id, 'day');
  assert.equal(typeof s.open, 'number');
  assert.ok(s.text.includes('summary'));
});