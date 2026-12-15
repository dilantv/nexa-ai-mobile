// NEXA Personal Assistant - unit/integration tests with mocks (no real calls).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';

process.env.NEXA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nexa-pa-'));
process.env.NEXA_PERSONAL_TEST_MODE = '1';
process.env.NEXA_ALLOW_UNVERIFIED_FREE = '0';

const { e164, sanitizePatch, publicSettings, DEFAULT_SETTINGS } = await import('../server/personal/settings.js');
const guard = await import('../server/personal/guard.js');
const twilio = await import('../server/personal/twilio.js');
const wa = await import('../server/personal/whatsapp.js');
const assistant = await import('../server/personal/assistant.js');
const { store, uid } = await import('../server/store.js');

const user = { id: 'usr_pa', username: 'admin', role: 'admin', status: 'active', createdAt: new Date().toISOString() };
store.addUser(user);

const baseSettings = () => ({
  ...DEFAULT_SETTINGS,
  enabled: true,
  callsEnabled: true,
  acknowledgePaid: true,
  destinationNumber: '+33612345678',
  destinationVerified: true,
  whatsappNumber: '+33612345678',
  whatsappVerified: true,
  limits: { dailyUsd: 5, monthlyUsd: 20 },
  schedule: { ...DEFAULT_SETTINGS.schedule, timezone: 'UTC' },
  quietHours: { start: '22:00', end: '07:00' },
});

test('E.164 validation', () => {
  assert.equal(e164('+33 6 12 34 56 78'), '+33612345678');
  assert.equal(e164('0612345678'), null);
  assert.equal(e164('+123'), null);
});

test('settings validation rejects bad input and resets verification on number change', () => {
  assert.throws(() => sanitizePatch({ destinationNumber: '0612' }), /E.164/);
  assert.throws(() => sanitizePatch({ schedule: { briefing: '25:00' } }), /invalid time/);
  assert.throws(() => sanitizePatch({ language: 'de-DE' }), /language/);
  const p = sanitizePatch({ destinationNumber: '+33612345678' });
  assert.equal(p.destinationVerified, false);
  assert.equal(p.destinationNumber, '+33612345678');
});

test('public settings mask phone numbers', () => {
  const s = publicSettings({ ...DEFAULT_SETTINGS, destinationNumber: '+33612345678' });
  assert.ok(!s.destinationNumber.includes('12345678'));
  assert.match(s.destinationNumber, /\*\*\*\*/);
});

test('quiet hours wrap across midnight (UTC)', () => {
  const s = baseSettings();
  assert.equal(guard.inQuietHours(s, new Date('2026-01-01T23:30:00Z')), true);
  assert.equal(guard.inQuietHours(s, new Date('2026-01-01T06:59:00Z')), true);
  assert.equal(guard.inQuietHours(s, new Date('2026-01-01T12:00:00Z')), false);
});

test('call guard fails closed in the right order', () => {
  assert.throws(() => guard.assertCallsAllowed(user.id, { ...baseSettings(), enabled: false }), (e) => e.code === 'ACTIVATION_REQUIRED');
  assert.throws(() => guard.assertCallsAllowed(user.id, { ...baseSettings(), callsEnabled: false }), (e) => e.code === 'CALLS_DISABLED');
  assert.throws(() => guard.assertCallsAllowed(user.id, { ...baseSettings(), acknowledgePaid: false }), (e) => e.code === 'PAID_NOT_ACKNOWLEDGED');
  assert.throws(() => guard.assertCallsAllowed(user.id, { ...baseSettings(), destinationVerified: false }), (e) => e.code === 'NUMBER_NOT_VERIFIED');
  assert.throws(() => guard.assertCallsAllowed(user.id, { ...baseSettings(), optOut: true }), (e) => e.code === 'OPT_OUT');
  assert.throws(() => guard.assertCallsAllowed(user.id, { ...baseSettings(), quietHours: { start: '00:00', end: '23:59' } }), (e) => e.code === 'QUIET_HOURS');
  assert.throws(() => guard.assertCallsAllowed(user.id, { ...baseSettings(), quietHours: { start: '00:00', end: '00:00' }, limits: { dailyUsd: 0, monthlyUsd: 0 } }), (e) => e.code === 'SPEND_LIMIT');
});

test('Twilio signature verification', () => {
  const authToken = 'test-token';
  const url = 'https://example.com/api/webhooks/twilio/voice?turn=0';
  const params = { CallSid: 'CA123', SpeechResult: 'hello' };
  const sig = guard.twilioSignature(authToken, url, params);
  assert.equal(guard.verifyTwilioSignature({ authToken, url, params, signature: sig }), true);
  assert.equal(guard.verifyTwilioSignature({ authToken, url, params: { ...params, SpeechResult: 'x' }, signature: sig }), false);
});

test('Meta SHA-256 signature verification', () => {
  const appSecret = 's3cret';
  const raw = Buffer.from(JSON.stringify({ hello: 'world' }));
  const header = 'sha256=' + crypto.createHmac('sha256', appSecret).update(raw).digest('hex');
  assert.equal(guard.verifyMetaSignature({ appSecret, rawBody: raw, header }), true);
  assert.equal(guard.verifyMetaSignature({ appSecret, rawBody: Buffer.from('{}'), header }), false);
});

test('TwiML has barge-in speech gather and escapes text', () => {
  const xml = twilio.gatherTwiml({ text: 'Hello <world>', actionUrl: 'https://x/y?turn=1' });
  assert.match(xml, /<Gather[^>]*input="speech"/);
  assert.match(xml, /bargeIn="true"/);
  assert.match(xml, /Hello &lt;world&gt;/);
  assert.match(xml, /<Say/);
});

test('WhatsApp webhook parsing (text + voice)', () => {
  const payload = { entry: [{ changes: [{ value: { contacts: [{ profile: { name: 'Me' } }], messages: [
    { id: 'm1', from: '33612', type: 'text', text: { body: 'done' } },
    { id: 'm2', from: '33612', type: 'audio', audio: { id: 'media1', mime_type: 'audio/ogg' } },
  ] } }] }] };
  const msgs = wa.parseWebhook(payload);
  assert.equal(msgs.length, 2);
  assert.equal(msgs[0].text, 'done');
  assert.equal(msgs[1].mediaId, 'media1');
});

test('deterministic briefing lists open tasks', () => {
  store.insert('assistantTasks', { id: uid('atk_'), userId: user.id, title: 'Test OmniRoute', status: 'open', priority: 'high', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
  const text = assistant.fallbackBriefing(user.id, 'morning');
  assert.match(text, /Test OmniRoute/);
  assert.match(text, /open task/);
});

test('fallback reply interpretation marks a task done', () => {
  const before = assistant.openTasks(user.id).length;
  const r = assistant.fallbackInterpret(user.id, 'done');
  assert.equal(r.updatedTasks.length, 1);
  assert.equal(r.updatedTasks[0].status, 'done');
  assert.ok(assistant.openTasks(user.id).length <= before);
});

test('fallback reply interpretation creates a task', () => {
  const r = assistant.fallbackInterpret(user.id, 'add call the accountant tomorrow');
  assert.equal(r.newTasks.length, 1);
  assert.match(r.newTasks[0].title, /accountant/);
});

test('buildBriefing falls back gracefully with no free provider', async () => {
  const r = await assistant.buildBriefing(user.id, 'morning');
  assert.equal(typeof r.text, 'string');
  assert.ok(r.text.length > 0);
  assert.equal(r.usedLLM, false);
});

test('summary counts open/done', () => {
  const s = assistant.buildSummary(user.id, 'day');
  assert.equal(typeof s.open, 'number');
  assert.ok(s.text.includes('summary'));
});

test('telephony provider validation', () => {
  assert.equal(sanitizePatch({ telephonyProvider: 'sim' }).telephonyProvider, 'sim');
  assert.equal(sanitizePatch({ telephonyProvider: 'twilio' }).telephonyProvider, 'twilio');
  assert.throws(() => sanitizePatch({ telephonyProvider: 'sip' }), /telephonyProvider/);
});

test('SIM guard needs no spend limits but respects activation/verification/quiet hours', () => {
  const sim = { ...baseSettings(), quietHours: { start: '00:00', end: '00:00' }, limits: { dailyUsd: 0, monthlyUsd: 0 } };
  assert.doesNotThrow(() => guard.assertSimAllowed(user.id, sim));
  assert.throws(() => guard.assertSimAllowed(user.id, { ...sim, callsEnabled: false }), (e) => e.code === 'CALLS_DISABLED');
  assert.throws(() => guard.assertSimAllowed(user.id, { ...sim, destinationVerified: false }), (e) => e.code === 'NUMBER_NOT_VERIFIED');
  assert.throws(() => guard.assertSimAllowed(user.id, { ...sim, quietHours: { start: '00:00', end: '23:59' } }), (e) => e.code === 'QUIET_HOURS');
});

test('SIM gateway capability detection', async () => {
  const sim = await import('../server/personal/sim.js');
  const c = sim.capabilities();
  assert.equal(typeof c.canCall, 'boolean');
  assert.equal(typeof c.tts, 'boolean');
  assert.equal(typeof c.stt, 'boolean');
});