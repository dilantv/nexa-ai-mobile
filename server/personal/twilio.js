// NEXA Personal Assistant - Twilio Programmable Voice adapter.
import { config } from '../config.js';

const API = 'https://api.twilio.com/2010-04-01';

export function twilioConfigured() {
  const t = config.personal.twilio;
  return !!(t.accountSid && t.authToken && t.fromNumber);
}
export function twilioFrom() { return config.personal.twilio.fromNumber; }

export function xmlEscape(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

export function parseForm(raw) {
  const out = {};
  for (const [k, v] of new URLSearchParams(raw.toString('utf8'))) out[k] = v;
  return out;
}

function authHeader() {
  const { accountSid, authToken } = config.personal.twilio;
  return 'Basic ' + Buffer.from(`${accountSid}:${authToken}`).toString('base64');
}

async function twilioPost(path, params) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 20000);
  try {
    const res = await fetch(`${API}${path}`, {
      method: 'POST',
      headers: { Authorization: authHeader(), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString(),
      signal: ctrl.signal,
    });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch {}
    return { ok: res.ok, status: res.status, json, text };
  } finally { clearTimeout(t); }
}

export async function createCall({ to, url, timeoutSec = 300, statusCallback }) {
  const params = { To: to, From: twilioFrom(), Url: url, Timeout: String(timeoutSec) };
  if (statusCallback) params.StatusCallback = statusCallback;
  const r = await twilioPost(`/Accounts/${config.personal.twilio.accountSid}/Calls.json`, params);
  if (!r.ok) {
    const msg = (r.json && r.json.message) || r.text.slice(0, 200) || `HTTP ${r.status}`;
    return { ok: false, status: r.status, error: msg };
  }
  return { ok: true, sid: r.json.sid, status: r.json.status, to: r.json.to, from: r.json.from };
}

export async function sendSms({ to, body }) {
  const r = await twilioPost(`/Accounts/${config.personal.twilio.accountSid}/Messages.json`, {
    To: to, From: twilioFrom(), Body: String(body).slice(0, 1000),
  });
  if (!r.ok) return { ok: false, status: r.status, error: (r.json && r.json.message) || `HTTP ${r.status}` };
  return { ok: true, sid: r.json.sid, status: r.json.status };
}

// TwiML: the assistant's line is spoken *inside* <Gather bargeIn="true"> so the
// caller can interrupt it naturally.
export function gatherTwiml({ text, actionUrl, language = 'en-US', voice = 'Polly.Joanna', timeout = 8 }) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Gather input="speech" action="${xmlEscape(actionUrl)}" method="POST" speechTimeout="auto" timeout="${Number(timeout) || 8}" bargeIn="true" language="${xmlEscape(language)}" actionOnEmptyResult="true">
    <Say voice="${xmlEscape(voice)}" language="${xmlEscape(language)}">${xmlEscape(text)}</Say>
  </Gather>
  <Say voice="${xmlEscape(voice)}" language="${xmlEscape(language)}">I did not catch that. Let's try again later. Goodbye.</Say>
  <Hangup/>
</Response>`;
}

export function hangupTwiml({ text, language = 'en-US', voice = 'Polly.Joanna' }) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say voice="${xmlEscape(voice)}" language="${xmlEscape(language)}">${xmlEscape(text || 'Goodbye.')}</Say>
  <Hangup/>
</Response>`;
}

export const LANG_TO_VOICE = {
  'en-US': 'Polly.Joanna',
  'fr-FR': 'Polly.Lea',
  'ar-SA': 'Polly.Zeina',
};