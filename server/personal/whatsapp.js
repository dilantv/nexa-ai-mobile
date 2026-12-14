// NEXA Personal Assistant - official Meta WhatsApp Business Cloud API adapter.
// No WhatsApp Web automation, no QR sessions: Cloud API only.
import { config } from '../config.js';

const VERSION = 'v20.0';
const GRAPH = 'https://graph.facebook.com';

export function whatsappConfigured() {
  const w = config.personal.whatsapp;
  return !!(w.token && w.phoneNumberId);
}

async function graph(path, { method = 'GET', body } = {}) {
  const w = config.personal.whatsapp;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 25000);
  try {
    const res = await fetch(`${GRAPH}/${VERSION}/${w.phoneNumberId}${path}`, {
      method,
      headers: { Authorization: `Bearer ${w.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch {}
    return { ok: res.ok, status: res.status, json, text };
  } finally { clearTimeout(t); }
}

export async function sendText({ to, body }) {
  const r = await graph('/messages', {
    method: 'POST',
    body: { messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'text', text: { preview_url: false, body: String(body).slice(0, 4096) } },
  });
  if (!r.ok) return { ok: false, status: r.status, error: errOf(r) };
  return { ok: true, id: r.json?.messages?.[0]?.id };
}

export async function sendTemplate({ to, name, language = 'en_US', components = [] }) {
  const r = await graph('/messages', {
    method: 'POST',
    body: { messaging_product: 'whatsapp', to, type: 'template', template: { name, language: { code: language }, components } },
  });
  if (!r.ok) return { ok: false, status: r.status, error: errOf(r) };
  return { ok: true, id: r.json?.messages?.[0]?.id };
}

export async function markRead(messageId) {
  return graph('/messages', { method: 'POST', body: { messaging_product: 'whatsapp', status: 'read', message_id: messageId } });
}

function errOf(r) {
  const e = r.json && r.json.error;
  return (e && (e.message || e.error_user_msg)) || r.text.slice(0, 200) || `HTTP ${r.status}`;
}

// Media: two-step (get URL, then download with auth). Requires the token.
export async function getMediaUrl(mediaId) {
  const r = await graph(`/${mediaId}`);
  if (!r.ok) return { ok: false, status: r.status, error: errOf(r) };
  return { ok: true, url: r.json.url, mime: r.json.mime_type, size: r.json.file_size };
}

export async function downloadMedia(url) {
  const w = config.personal.whatsapp;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 30000);
  try {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${w.token}` }, signal: ctrl.signal });
    if (!res.ok) return { ok: false, status: res.status, error: `media download HTTP ${res.status}` };
    const arrayBuf = await res.arrayBuffer();
    return { ok: true, buffer: Buffer.from(arrayBuf), mime: res.headers.get('content-type') || '' };
  } finally { clearTimeout(t); }
}

// Normalise the Cloud API webhook payload into a flat message list.
export function parseWebhook(payload) {
  const out = [];
  for (const entry of payload?.entry || []) {
    for (const change of entry.changes || []) {
      const v = change.value || {};
      for (const m of v.messages || []) {
        const base = { id: m.id, from: m.from, timestamp: m.timestamp, type: m.type, contact: v.contacts?.[0]?.profile?.name || '' };
        if (m.type === 'text') out.push({ ...base, text: m.text?.body || '' });
        else if (m.type === 'audio' || m.type === 'voice') out.push({ ...base, mediaId: m.audio?.id || m.voice?.id, mime: m.audio?.mime_type || m.voice?.mime_type, isVoice: true });
        else if (m.type === 'document' && String(m.document?.mime_type || '').startsWith('audio/')) out.push({ ...base, mediaId: m.document.id, mime: m.document.mime_type, isVoice: true, filename: m.document.filename });
        else if (m.type === 'button') out.push({ ...base, text: m.button?.text || '' });
        else if (m.type === 'interactive') out.push({ ...base, text: m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || '' });
        else out.push({ ...base, unsupported: true });
      }
    }
  }
  return out;
}