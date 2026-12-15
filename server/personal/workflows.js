// NEXA Personal Assistant - delivery + scheduled workflows.
import { config } from '../config.js';
import { store, uid } from '../store.js';
import { getSettings } from './settings.js';
import { assertWhatsAppAllowed, assertCallsAllowed, assertSimAllowed, localClock, minutesOf, inQuietHours } from './guard.js';
import { buildBriefing, openTasks } from './assistant.js';
import * as whatsapp from './whatsapp.js';
import * as twilio from './twilio.js';
import * as sim from './sim.js';

export function publicBase() {
  return (config.publicUrl || '').replace(/\/$/, '');
}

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

export async function deliverWhatsApp(userId, settings, body, { template } = {}) {
  assertWhatsAppAllowed(userId, settings);
  if (!whatsapp.whatsappConfigured()) {
    const e = new Error('WhatsApp Cloud API is not configured'); e.code = 'WHATSAPP_NOT_CONFIGURED'; e.status = 503; throw e;
  }
  const to = settings.whatsappNumber;
  const r = template
    ? await whatsapp.sendTemplate({ to, name: template.name, language: template.language, components: template.components })
    : await whatsapp.sendText({ to, body });
  const row = logMessage(userId, {
    channel: 'whatsapp', direction: 'out', to, body: body || `[template:${template?.name}]`,
    status: r.ok ? 'sent' : 'failed', providerId: r.id || null, error: r.ok ? null : r.error,
    costUsd: config.personal.cost.perMessageUsd,
  });
  if (!r.ok) { const e = new Error(r.error || 'WhatsApp send failed'); e.code = 'WHATSAPP_SEND_FAILED'; e.status = 502; e.row = row; throw e; }
  return { ok: true, id: r.id, message: row };
}

export async function deliverCall(userId, settings, reason) {
  // Local SIM gateway (on-device, free) vs Twilio Programmable Voice (paid).
  if ((settings.telephonyProvider || 'twilio') === 'sim') {
    assertSimAllowed(userId, settings);
    if (!sim.capabilities().canCall) {
      const e = new Error('SIM calling unavailable: termux-telephony-call not found (install Termux:API)'); e.code = 'SIM_NOT_AVAILABLE'; e.status = 503; throw e;
    }
    const r = await sim.placeCall(settings.destinationNumber);
    const row = logCall(userId, {
      provider: 'sim', sid: null, to: settings.destinationNumber, from: settings.primaryCallerId || 'device-sim',
      status: r.ok ? 'dialing' : 'failed', reason: reason || 'briefing', startedAt: new Date().toISOString(),
      costUsd: 0, summary: null, actionItems: [], transcript: [], error: r.ok ? null : r.error,
    });
    if (!r.ok) { const e = new Error(r.error || 'SIM call failed'); e.code = 'SIM_CALL_FAILED'; e.status = 502; e.row = row; throw e; }
    return { ok: true, sid: null, provider: 'sim', call: row };
  }
  assertCallsAllowed(userId, settings);
  if (!twilio.twilioConfigured()) {
    const e = new Error('Twilio is not configured'); e.code = 'TWILIO_NOT_CONFIGURED'; e.status = 503; throw e;
  }
  const base = publicBase();
  if (!base && !config.personal.testMode) {
    const e = new Error('NEXA_PUBLIC_URL must be set so Twilio can reach the voice webhook'); e.code = 'CALLBACK_UNREACHABLE'; e.status = 409; throw e;
  }
  const voiceUrl = `${base || 'https://invalid.local'}/api/webhooks/twilio/voice?reason=${encodeURIComponent(reason || 'briefing')}&turn=0`;
  const statusUrl = `${base || 'https://invalid.local'}/api/webhooks/twilio/status`;
  const r = await twilio.createCall({ to: settings.destinationNumber, url: voiceUrl, timeoutSec: settings.maxCallSeconds, statusCallback: statusUrl });
  const estimate = Math.round(((Number(settings.maxCallSeconds) || 300) / 60) * config.personal.cost.perMinuteUsd * 10000) / 10000;
  const row = logCall(userId, {
    provider: 'twilio', sid: r.sid || null, to: settings.destinationNumber, from: settings.primaryCallerId || twilio.twilioFrom(),
    status: r.ok ? 'initiated' : 'failed', reason: reason || 'briefing', startedAt: new Date().toISOString(),
    costUsd: r.ok ? estimate : 0, summary: null, actionItems: [], transcript: [], error: r.ok ? null : r.error,
  });
  if (!r.ok) { const e = new Error(r.error || 'call failed'); e.code = 'CALL_FAILED'; e.status = 502; e.row = row; throw e; }
  return { ok: true, sid: r.sid, call: row };
}

export async function runBriefing(userId, kind = 'morning', { deliver = true } = {}) {
  const settings = getSettings(userId);
  const b = await buildBriefing(userId, kind);
  if (!deliver) return { ...b, delivered: false, channel: null };
  let channel = null;
  if (settings.whatsappEnabled && settings.whatsappVerified) {
    await deliverWhatsApp(userId, settings, b.text);
    channel = 'whatsapp';
  } else if (settings.callsEnabled && settings.destinationVerified) {
    await deliverCall(userId, settings, `${kind}-briefing`);
    channel = 'call';
  }
  return { ...b, delivered: !!channel, channel };
}

function sameMinute(hhmm, target) {
  return minutesOf(hhmm) === minutesOf(target);
}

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
      try {
        const r = await runBriefing(u.id, 'morning', { deliver: true });
        if (r.delivered) store.setDoc('assistantSettings', u.id, { ...s, lastBriefingDate: date });
      } catch (e) { if (!e.status) throw e; }
    }
    if (sameMinute(hhmm, s.schedule.evening) && s.lastEveningDate !== date) {
      try {
        const r = await runBriefing(u.id, 'evening', { deliver: true });
        if (r.delivered) store.setDoc('assistantSettings', u.id, { ...s, lastEveningDate: date });
      } catch (e) { if (!e.status) throw e; }
    }
    if (sameMinute(hhmm, s.schedule.followUp) && s.lastFollowUpDate !== date) {
      const open = openTasks(u.id);
      if (open.length) {
        const t = open[0];
        try {
          await deliverWhatsApp(u.id, s, `Quick check-in: you planned to "${t.title}". Did you complete it? Reply done, not yet, or add <new task>.`);
          store.setDoc('assistantSettings', u.id, { ...s, lastFollowUpDate: date });
        } catch (e) { if (!e.status) throw e; }
      }
    }
  }
}