// NEXA - Voice module. Free, on-device TTS/STT via Termux:API.
// Honest scope: turn-based speech (STT -> LLM -> TTS) with barge-in (stop speaking).
// This is NOT real-time streaming audio; Android does not expose a live audio bus.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { HttpError, str, oneOf } from '../security.js';
import { config } from '../config.js';

const PREFIX = process.env.PREFIX || '/data/data/com.termux/files/usr';
function hasBin(prefix, name) { try { return fs.existsSync(path.join(prefix, 'bin', name)); } catch { return false; } }

export const PERSONALITIES = {
  'male-warm-professional': { pitch: 0.90, rate: 0.96, label: 'Male · warm · professional' },
  'male-calm': { pitch: 0.85, rate: 0.92, label: 'Male · calm' },
  'female-warm': { pitch: 1.10, rate: 1.00, label: 'Female · warm' },
};

export function capabilities(prefix = PREFIX) {
  const tts = hasBin(prefix, 'termux-tts-speak');
  const stt = hasBin(prefix, 'termux-speech-to-text');
  const mic = hasBin(prefix, 'termux-microphone-record');
  return { platform: process.platform, tts, stt, mic, notification: hasBin(prefix, 'termux-notification'), canTalk: tts && (stt || mic) };
}

function run(cmd, args, { timeout = 60000 } = {}) {
  return new Promise((resolve) => {
    let out = '', err = '', p;
    try { p = spawn(cmd, args); } catch (e) { return resolve({ ok: false, error: e.message, proc: null }); }
    const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch {} }, timeout);
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', (e) => { clearTimeout(t); resolve({ ok: false, error: e.message, proc: p }); });
    p.on('close', (code) => { clearTimeout(t); resolve({ ok: code === 0, code, stdout: out.trim(), stderr: err.trim(), proc: p }); });
  });
}

let currentTts = null;

export async function speak({ text, language, personality }) {
  if (!capabilities().tts) return { ok: false, error: 'TTS unavailable (install Termux:API)' };
  const p = PERSONALITIES[personality] || PERSONALITIES['male-warm-professional'];
  const args = ['-l', language || config.voice.language || 'en-US', '-p', String(p.pitch), '-r', String(p.rate), String(text).slice(0, 1000)];
  try { if (currentTts) currentTts.kill('SIGKILL'); } catch {}
  const res = await run('termux-tts-speak', args, { timeout: 90000 });
  currentTts = res.proc;
  return { ok: res.ok, error: res.ok ? null : (res.stderr || res.error), personality: Object.keys(PERSONALITIES).find((k) => PERSONALITIES[k] === p) };
}

export function stopSpeak() {
  let stopped = false;
  try { if (currentTts) { currentTts.kill('SIGKILL'); stopped = true; currentTts = null; } } catch {}
  return { stopped };
}

export async function listen({ timeout = 20000 } = {}) {
  if (!capabilities().stt) return { ok: false, error: 'STT unavailable (install Termux:API)' };
  const r = await run('termux-speech-to-text', [], { timeout });
  if (!r.ok) return { ok: false, error: r.stderr || r.error || 'recognition failed' };
  return { ok: true, text: r.stdout };
}

/* ------------------------------- routes -------------------------------- */
function json(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function readRaw(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new HttpError(413, 'payload too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJson(req) { const raw = await readRaw(req); if (!raw.length) return {}; try { return JSON.parse(raw.toString('utf8')); } catch { throw new HttpError(400, 'invalid JSON body'); } }
function requireAuth(ctx) { if (!ctx.user) throw new HttpError(401, 'authentication required', 'UNAUTHENTICATED'); }
function requireCsrf(ctx) { if (ctx.req.headers['x-csrf-token'] !== ctx.session?.csrf) throw new HttpError(403, 'invalid or missing CSRF token', 'CSRF'); }

export async function handleApi(req, res, url, ctx) {
  requireAuth(ctx);
  const method = req.method;
  const p = url.pathname.replace(/^\/api\/voice/, '') || '/';

  if (p === '/status' && method === 'GET') {
    return json(res, 200, {
      capabilities: capabilities(),
      language: config.voice.language,
      personality: config.voice.personality,
      personalities: Object.keys(PERSONALITIES).map((k) => ({ id: k, label: PERSONALITIES[k].label })),
      languages: ['en-US', 'fr-FR', 'ar-SA'],
      mode: 'turn-based (STT → LLM → TTS) with barge-in; not real-time streaming',
    });
  }
  if (p === '/speak' && method === 'POST') {
    requireCsrf(ctx);
    const body = await readJson(req);
    const text = str(body.text || '', { min: 1, max: 1000, name: 'text' });
    if (body.language !== undefined) oneOf(body.language, ['en-US', 'fr-FR', 'ar-SA'], 'language');
    const r = await speak({ text, language: body.language, personality: body.personality });
    return json(res, 200, r);
  }
  if (p === '/stop' && method === 'POST') { requireCsrf(ctx); return json(res, 200, stopSpeak()); }
  if (p === '/listen' && method === 'POST') {
    requireCsrf(ctx);
    const body = await readJson(req);
    const r = await listen({ timeout: Math.max(5000, Math.min(60000, Number(body.timeout) || 20000)) });
    return json(res, 200, r);
  }
  throw new HttpError(404, 'voice route not found');
}