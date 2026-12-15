// NEXA Personal Assistant - security guard (3CX-only telephony).
import { HttpError } from '../security.js';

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

export function assertActivated(settings) {
  if (!settings.enabled) throw new HttpError(403, 'personal assistant is not activated (explicit authorization required)', 'ACTIVATION_REQUIRED');
}

// Outbound calls go through 3CX. No paid carrier is involved here.
export function assertOutboundAllowed(userId, settings) {
  assertActivated(settings);
  if (!settings.callsEnabled) throw new HttpError(403, 'outbound calls are disabled', 'CALLS_DISABLED');
  if (!settings.destinationNumber || !settings.destinationVerified) throw new HttpError(403, 'destination extension/number is not confirmed', 'NUMBER_NOT_VERIFIED');
  if (settings.optOut) throw new HttpError(403, 'recipient has opted out', 'OPT_OUT');
  if (inQuietHours(settings)) throw new HttpError(403, 'quiet hours are active', 'QUIET_HOURS');
}