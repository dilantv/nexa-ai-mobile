// NEXA Personal Assistant - delivery + scheduled workflows (3CX only).
import { config } from '../config.js';
import { store, uid } from '../store.js';
import { getSettings } from './settings.js';
import { assertOutboundAllowed, localClock, minutesOf, inQuietHours } from './guard.js';
import { buildBriefing, openTasks } from './assistant.js';
import { createClient, isConfigured } from '../threecx/client.js';

export function publicBase() { return (config.publicUrl || '').replace(/\/$/, ''); }

function logMessage(userId, row) {
  const full = { id: uid('amsg_'), userId, createdAt: new Date().toISOString(), ...row };
  store.insert('assistantMessages', full);
  return full;
}
function logCall(userId, row) {
  const full = { id: uid('acall_'), userId, createdAt: new Date().toISOString(), ...row };
  store.insert('assistantCalls', full);
  return full;
}

// In-app delivery: the briefing/question is always stored so it is visible in
// the app even when no call is placed.
export function deliverApp(userId, text, { kind = 'briefing' } = {}) {
  return logMessage(userId, { channel: 'app', direction: 'out', to: 'me', body: String(text).slice(0, 4000), status: 'delivered', kind, costUsd: 0 });
}

// Outbound call through 3CX (control plane). No carrier/paid provider involved.
export async function deliverCall(userId, settings, reason) {
  assertOutboundAllowed(userId, settings);
  if (!isConfigured()) {
    const e = new Error('3CX is not configured'); e.code = 'THREECX_NOT_CONFIGURED'; e.status = 503; throw e;
  }
  const client = createClient();
  try {
    const r = await client.makeCall(settings.destinationNumber);
    const row = logCall(userId, { provider: '3cx', to: settings.destinationNumber, status: 'initiated', reason: reason || 'briefing', startedAt: new Date().toISOString(), costUsd: 0, error: null, requestId: r.requestId || null });
    return { ok: true, call: row };
  } catch (e) {
    logCall(userId, { provider: '3cx', to: settings.destinationNumber, status: 'failed', reason: reason || 'briefing', startedAt: new Date().toISOString(), costUsd: 0, error: e.userMessage || e.message });
    throw e;
  }
}

export async function runBriefing(userId, kind = 'morning', { deliver = true } = {}) {
  const settings = getSettings(userId);
  const b = await buildBriefing(userId, kind);
  if (!deliver) return { ...b, delivered: false, channel: null };
  deliverApp(userId, b.text, { kind });
  let channel = 'app';
  if (settings.callsEnabled && settings.destinationVerified && isConfigured()) {
    try { await deliverCall(userId, settings, `${kind}-briefing`); channel = '3cx+app'; }
    catch (e) { if (!e.status) throw e; }
  }
  return { ...b, delivered: true, channel };
}

function sameMinute(a, b) { return minutesOf(a) === minutesOf(b); }

let timer = null;
export function startScheduler() {
  if (timer) return;
  timer = setInterval(() => { tick().catch((e) => console.error('[assistant] scheduler error:', e.message)); }, 60_000);
  timer.unref?.();
  console.log('[assistant] scheduler started (60s tick)');
}

export async function tick(now = new Date()) {
  for (const u of store.all('users')) {
    if (String(u.role || '').toLowerCase() !== 'admin') continue;
    const s = getSettings(u.id);
    if (!s.enabled) continue;
    if (s.optOut || inQuietHours(s, now)) continue;
    const tz = s.schedule?.timezone || 'UTC';
    const { date, hhmm } = localClock(now, tz);
    if (sameMinute(hhmm, s.schedule.briefing) && s.lastBriefingDate !== date) {
      try { const r = await runBriefing(u.id, 'morning', { deliver: true }); if (r.delivered) store.setDoc('assistantSettings', u.id, { ...s, lastBriefingDate: date }); }
      catch (e) { if (!e.status) throw e; }
    }
    if (sameMinute(hhmm, s.schedule.evening) && s.lastEveningDate !== date) {
      try { const r = await runBriefing(u.id, 'evening', { deliver: true }); if (r.delivered) store.setDoc('assistantSettings', u.id, { ...s, lastEveningDate: date }); }
      catch (e) { if (!e.status) throw e; }
    }
    if (sameMinute(hhmm, s.schedule.followUp) && s.lastFollowUpDate !== date) {
      const open = openTasks(u.id);
      if (open.length) {
        deliverApp(u.id, `Quick check-in: you planned to "${open[0].title}". Reply with done / not yet / add <task>.`, { kind: 'followup' });
        store.setDoc('assistantSettings', u.id, { ...s, lastFollowUpDate: date });
      }
    }
  }
}