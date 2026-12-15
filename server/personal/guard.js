// NEXA Personal Assistant - security & cost guard.
import crypto from 'node:crypto';
import { store } from '../store.js';
import { HttpError } from '../security.js';
import { config } from '../config.js';

const PER_MIN = () => config.personal.cost.perMinuteUsd;
const PER_MSG = () => config.personal.cost.perMessageUsd;

export function minutesOf(hhmm) {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + m;
}

export function localClock(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(date);
  const get = (t) => parts.find((p) => p.type === t)?.value;
  const hour = get('hour') === '24' ? '00' : get('hour');
  return { date: `${get('year')}-${get('month')}-${get('day')}`, hhmm: `${hour}:${get('minute')}` };
}

export function inQuietHours(settings, now = new Date()) {
  const q = settings.quietHours || {};
  if (!q.start || !q.end || q.start === q.end) return false;
  const tz = settings.schedule?.timezone || 'UTC';
  const { hhmm } = localClock(now, tz);
  const cur = minutesOf(hhmm), s = minutesOf(q.start), e = minutesOf(q.end);
  return s < e ? (cur >= s && cur < e) : (cur >= s || cur < e);
}

function sumCost(rows, sinceIso) {
  return rows.filter((r) => (r.createdAt || '') >= sinceIso).reduce((a, r) => a + (Number(r.costUsd) || 0), 0);
}

export function spendStatus(userId, now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  const month = now.toISOString().slice(0, 7);
  const calls = store.list('assistantCalls', userId);
  const msgs = store.list('assistantMessages', userId);
  return {
    dailyUsd: Math.round((sumCost(calls, day) + sumCost(msgs, day)) * 10000) / 10000,
    monthlyUsd: Math.round((sumCost(calls, month) + sumCost(msgs, month)) * 10000) / 10000,
  };
}

export function estimateCallCost(settings) {
  return Math.round(((Number(settings.maxCallSeconds) || 300) / 60) * PER_MIN() * 10000) / 10000;
}

function assertSpend(userId, settings, addUsd) {
  if (addUsd <= 0) return;
  const limits = settings.limits || { dailyUsd: 0, monthlyUsd: 0 };
  if (!(limits.dailyUsd > 0) || !(limits.monthlyUsd > 0)) {
    throw new HttpError(403, 'paid usage is blocked: set positive daily and monthly limits first', 'SPEND_LIMIT');
  }
  const spent = spendStatus(userId);
  if (spent.dailyUsd + addUsd > limits.dailyUsd) throw new HttpError(403, `daily spend limit reached (${spent.dailyUsd.toFixed(2)} / ${limits.dailyUsd})`, 'SPEND_LIMIT');
  if (spent.monthlyUsd + addUsd > limits.monthlyUsd) throw new HttpError(403, `monthly spend limit reached (${spent.monthlyUsd.toFixed(2)} / ${limits.monthlyUsd})`, 'SPEND_LIMIT');
}

export function assertActivated(settings) {
  if (!settings.enabled) throw new HttpError(403, 'personal assistant is not activated (explicit authorization required)', 'ACTIVATION_REQUIRED');
}

export function assertCallsAllowed(userId, settings) {
  assertActivated(settings);
  if (!settings.callsEnabled) throw new HttpError(403, 'phone calls are disabled', 'CALLS_DISABLED');
  if (!settings.acknowledgePaid) throw new HttpError(403, 'paid telephony was not acknowledged', 'PAID_NOT_ACKNOWLEDGED');
  if (!settings.destinationNumber || !settings.destinationVerified) throw new HttpError(403, 'destination number is not verified', 'NUMBER_NOT_VERIFIED');
  if (settings.optOut) throw new HttpError(403, 'recipient has opted out', 'OPT_OUT');
  if (inQuietHours(settings)) throw new HttpError(403, 'quiet hours are active', 'QUIET_HOURS');
  assertSpend(userId, settings, estimateCallCost(settings));
}

// SIM (on-device) calls cost nothing but still respect activation, verification,
// opt-out and quiet hours. No spend limits required.
export function assertSimAllowed(userId, settings) {
  assertActivated(settings);
  if (!settings.callsEnabled) throw new HttpError(403, 'phone calls are disabled', 'CALLS_DISABLED');
  if (!settings.destinationNumber || !settings.destinationVerified) throw new HttpError(403, 'destination number is not verified', 'NUMBER_NOT_VERIFIED');
  if (settings.optOut) throw new HttpError(403, 'recipient has opted out', 'OPT_OUT');
  if (inQuietHours(settings)) throw new HttpError(403, 'quiet hours are active', 'QUIET_HOURS');
}

export function assertWhatsAppAllowed(userId, settings) {  assertActivated(settings);
  if (!settings.whatsappEnabled) throw new HttpError(403, 'WhatsApp is disabled', 'WHATSAPP_DISABLED');
  if (!settings.whatsappNumber || !settings.whatsappVerified) throw new HttpError(403, 'WhatsApp number is not verified', 'NUMBER_NOT_VERIFIED');
  if (settings.optOut) throw new HttpError(403, 'recipient has opted out', 'OPT_OUT');
  if (inQuietHours(settings)) throw new HttpError(403, 'quiet hours are active', 'QUIET_HOURS');
  assertSpend(userId, settings, PER_MSG());
}

// ---- webhook signature verification ----
export function twilioSignature(authToken, url, params = {}) {
  const keys = Object.keys(params).sort();
  let data = url;
  for (const k of keys) data += k + params[k];
  return crypto.createHmac('sha1', authToken).update(Buffer.from(data, 'utf8')).digest('base64');
}
export function verifyTwilioSignature({ authToken, url, params, signature }) {
  if (!authToken) return false;
  const expected = twilioSignature(authToken, url, params);
  const a = Buffer.from(expected), b = Buffer.from(String(signature || ''));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
export function verifyMetaSignature({ appSecret, rawBody, header }) {
  if (!appSecret || !header) return false;
  const provided = String(header).replace(/^sha256=/, '');
  const expected = crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');
  const a = Buffer.from(expected, 'hex'), b = Buffer.from(provided, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}