// NEXA Personal Assistant - settings model (admin-only, server-side).
import { store } from '../store.js';
import { HttpError } from '../security.js';
import { config } from '../config.js';

export const DEFAULT_SETTINGS = Object.freeze({
  enabled: false,
  authorizedAt: null,
  callsEnabled: false,
  destinationNumber: '',      // 3CX extension (e.g. "1001") or number to reach you
  destinationVerified: false, // requires an explicit ownership confirmation
  schedule: { briefing: '08:00', evening: '20:00', followUp: '18:00', timezone: 'Europe/Paris' },
  quietHours: { start: '22:00', end: '07:00' },
  language: 'en-US',
  maxCallSeconds: 300,
  optOut: false,
  lastBriefingDate: null,
  lastEveningDate: null,
  lastFollowUpDate: null,
});

export const DEST_RE = /^(?:\+?[0-9]{2,15}|[A-Za-z0-9_-]{1,32})$/;

export function maskPhone(v) {
  const s = String(v || '');
  return s.length <= 3 ? '***' : s.slice(0, 2) + '***' + s.slice(-1);
}

function merge(base, patch) {
  return {
    ...base,
    ...patch,
    schedule: { ...base.schedule, ...(patch.schedule || {}) },
    quietHours: { ...base.quietHours, ...(patch.quietHours || {}) },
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
  if (has('optOut')) p.optOut = !!body.optOut;
  if (has('destinationNumber')) {
    const raw = String(body.destinationNumber || '').trim();
    if (raw && !DEST_RE.test(raw)) throw new HttpError(400, 'destination must be a 3CX extension (e.g. 1001) or a number', 'BAD_DESTINATION');
    p.destinationNumber = raw;
    p.destinationVerified = false; // any change requires re-confirmation
  }
  if (has('confirmDestination') && body.confirmDestination === true) {
    if (!(p.destinationNumber || body.destinationNumber)) throw new HttpError(400, 'set a destination first', 'NO_DESTINATION');
    p.destinationVerified = true;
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
  if (has('language')) p.language = oneOfStr(body.language, LANGS, 'language');
  if (has('maxCallSeconds')) {
    const n = Math.round(Number(body.maxCallSeconds));
    if (!Number.isFinite(n) || n < 30 || n > 3600) throw new HttpError(400, 'maxCallSeconds must be 30..3600', 'BAD_LIMIT');
    p.maxCallSeconds = n;
  }
  return p;
}

// Telephony is 3CX only; report whether it is configured (never the secrets).
export function credentialStatus() {
  const t = config.threecx || {};
  return {
    telephony: '3cx',
    threecx: {
      configured: !!(t.baseUrl && (t.apiToken || (t.clientId && t.clientSecret))),
      baseUrl: t.baseUrl || '',
      auth: t.apiToken ? 'bearer' : (t.clientId && t.clientSecret ? 'client-credentials' : 'none'),
    },
    testMode: !!config.personal.testMode,
  };
}

export function publicSettings(s) {
  return {
    ...s,
    destinationNumber: s.destinationNumber ? maskPhone(s.destinationNumber) : '',
  };
}