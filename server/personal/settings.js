// NEXA Personal Assistant - settings model (admin-only, server-side).
import { store } from '../store.js';
import { HttpError } from '../security.js';
import { config } from '../config.js';

export const DEFAULT_SETTINGS = Object.freeze({
  enabled: false,
  authorizedAt: null,
  acknowledgePaid: false,
  callsEnabled: false,
  whatsappEnabled: false,
  primaryCallerId: '',
  destinationNumber: '',
  destinationVerified: false,
  whatsappNumber: '',
  whatsappVerified: false,
  schedule: { briefing: '08:00', evening: '20:00', followUp: '18:00', timezone: 'Europe/Paris' },
  quietHours: { start: '22:00', end: '07:00' },
  voice: 'Polly.Joanna',
  language: 'en-US',
  telephonyProvider: 'twilio',
  maxCallSeconds: 300,
  limits: { dailyUsd: 0, monthlyUsd: 0 },
  optOut: false,
  lastBriefingDate: null,
  lastEveningDate: null,
  lastFollowUpDate: null,
});

export function e164(v) {
  const s = String(v || '').replace(/[\s()-]/g, '');
  return /^\+[1-9]\d{7,14}$/.test(s) ? s : null;
}
export function maskPhone(v) {
  const s = String(v || '');
  return s.length <= 4 ? '****' : s.slice(0, 3) + '****' + s.slice(-2);
}

function merge(base, patch) {
  return {
    ...base,
    ...patch,
    schedule: { ...base.schedule, ...(patch.schedule || {}) },
    quietHours: { ...base.quietHours, ...(patch.quietHours || {}) },
    limits: { ...base.limits, ...(patch.limits || {}) },
  };
}

export function getSettings(userId) {
  return merge(DEFAULT_SETTINGS, store.getDoc('assistantSettings', userId) || {});
}

export function saveSettings(userId, patch) {
  const next = merge(getSettings(userId), patch);
  next.updatedAt = new Date().toISOString();
  store.setDoc('assistantSettings', userId, next);
  return next;
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const LANGS = ['en-US', 'fr-FR', 'ar-SA'];
function oneOfStr(v, allowed, name) {
  if (!allowed.includes(v)) throw new HttpError(400, `${name} must be one of: ${allowed.join(', ')}`, 'BAD_VALUE');
  return v;
}

export function sanitizePatch(body) {
  const p = {};
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);

  if (has('callsEnabled')) p.callsEnabled = !!body.callsEnabled;
  if (has('whatsappEnabled')) p.whatsappEnabled = !!body.whatsappEnabled;
  if (has('optOut')) p.optOut = !!body.optOut;
  if (has('primaryCallerId')) {
    const n = body.primaryCallerId ? e164(body.primaryCallerId) : '';
    if (body.primaryCallerId && !n) throw new HttpError(400, 'primaryCallerId must be E.164 (e.g. +33612345678)', 'BAD_NUMBER');
    p.primaryCallerId = n || '';
  }
  if (has('destinationNumber')) {
    const n = body.destinationNumber ? e164(body.destinationNumber) : '';
    if (body.destinationNumber && !n) throw new HttpError(400, 'destinationNumber must be E.164', 'BAD_NUMBER');
    p.destinationNumber = n || '';
    p.destinationVerified = false; // any change requires re-verification
  }
  if (has('whatsappNumber')) {
    const n = body.whatsappNumber ? e164(body.whatsappNumber) : '';
    if (body.whatsappNumber && !n) throw new HttpError(400, 'whatsappNumber must be E.164', 'BAD_NUMBER');
    p.whatsappNumber = n || '';
    p.whatsappVerified = false;
  }
  if (has('schedule')) {
    const s = body.schedule || {};
    const out = {};
    for (const k of ['briefing', 'evening', 'followUp']) {
      if (s[k] !== undefined) { if (!HHMM.test(s[k])) throw new HttpError(400, `invalid time ${k}`, 'BAD_TIME'); out[k] = s[k]; }
    }
    if (s.timezone !== undefined) {
      try { new Intl.DateTimeFormat('en', { timeZone: s.timezone }); } catch { throw new HttpError(400, 'invalid timezone', 'BAD_TZ'); }
      out.timezone = s.timezone;
    }
    p.schedule = out;
  }
  if (has('quietHours')) {
    const q = body.quietHours || {};
    const out = {};
    for (const k of ['start', 'end']) { if (q[k] !== undefined) { if (!HHMM.test(q[k])) throw new HttpError(400, `invalid quiet hour ${k}`, 'BAD_TIME'); out[k] = q[k]; } }
    p.quietHours = out;
  }
  if (has('language')) {
    if (!LANGS.includes(body.language)) throw new HttpError(400, `language must be one of ${LANGS.join(', ')}`, 'BAD_LANG');
    p.language = body.language;
  }
  if (has('voice')) p.voice = String(body.voice || '').slice(0, 60);
  if (has('telephonyProvider')) p.telephonyProvider = oneOfStr(body.telephonyProvider, ['twilio', 'sim'], 'telephonyProvider');
  if (has('maxCallSeconds')) {
    const n = Math.round(Number(body.maxCallSeconds));
    if (!Number.isFinite(n) || n < 30 || n > 3600) throw new HttpError(400, 'maxCallSeconds must be 30..3600', 'BAD_LIMIT');
    p.maxCallSeconds = n;
  }
  if (has('limits')) {
    const l = body.limits || {};
    const out = {};
    for (const k of ['dailyUsd', 'monthlyUsd']) {
      if (l[k] !== undefined) {
        const n = Number(l[k]);
        if (!Number.isFinite(n) || n < 0 || n > 1000) throw new HttpError(400, `${k} must be 0..1000`, 'BAD_LIMIT');
        out[k] = Math.round(n * 100) / 100;
      }
    }
    p.limits = out;
  }
  return p;
}

export function credentialStatus() {
  const { twilio, whatsapp, stt } = config.personal;
  return {
    twilio: { configured: !!(twilio.accountSid && twilio.authToken && twilio.fromNumber), fromNumberMasked: twilio.fromNumber ? maskPhone(twilio.fromNumber) : '' },
    whatsapp: { configured: !!(whatsapp.token && whatsapp.phoneNumberId), verifyTokenSet: !!whatsapp.verifyToken, appSecretSet: !!whatsapp.appSecret },
    stt: { configured: !!stt.apiKey, model: stt.model },
    testMode: config.personal.testMode,
  };
}

export function publicSettings(s) {
  return {
    ...s,
    destinationNumber: s.destinationNumber ? maskPhone(s.destinationNumber) : '',
    whatsappNumber: s.whatsappNumber ? maskPhone(s.whatsappNumber) : '',
    primaryCallerId: s.primaryCallerId ? maskPhone(s.primaryCallerId) : '',
  };
}