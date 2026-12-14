// NEXA Personal Assistant - speech to text (WhatsApp voice notes).
// Uses a free-tier OpenAI-compatible transcription endpoint (Groq Whisper by
// default). If no key is configured it fails closed - it never silently skips.
import { config } from '../config.js';

export function sttConfigured() {
  return !!config.personal.stt.apiKey;
}

export async function transcribe({ buffer, filename = 'audio.ogg', mime = 'audio/ogg' }) {
  const { apiKey, model, baseUrl } = config.personal.stt;
  if (!apiKey) return { ok: false, disabled: true, error: 'STT provider not configured' };
  try {
    const form = new FormData();
    form.append('file', new Blob([buffer], { type: mime }), filename);
    form.append('model', model);
    form.append('response_format', 'json');
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 30000);
    const res = await fetch(`${baseUrl.replace(/\/$/, '')}/audio/transcriptions`, {
      method: 'POST', headers: { Authorization: `Bearer ${apiKey}` }, body: form, signal: ctrl.signal,
    });
    clearTimeout(t);
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch {}
    if (!res.ok) return { ok: false, status: res.status, error: (json && json.error && (json.error.message || json.error)) || text.slice(0, 200) };
    return { ok: true, text: (json && json.text) || '' };
  } catch (e) {
    return { ok: false, error: e.name === 'AbortError' ? 'timeout' : e.message };
  }
}