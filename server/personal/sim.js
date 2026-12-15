// NEXA Personal Assistant - Local SIM gateway (on-device, uses the phone's SIM).
//
// Uses Termux:API so the AI can place a real call from YOUR SIM and drive the
// conversation with on-device TTS/STT. No SIP trunk, no paid provider.
//
// HARD LIMITS (documented, not hidden):
//  - Android does not let a normal app inject audio INTO a cellular call.
//    The practical method is the "speakerphone loop": the phone plays TTS on the
//    speaker and the active call's microphone picks it up (the other side hears
//    it through mic bleed). You must enable speakerphone manually.
//  - Echo/quality depend on the device; this is not carrier-grade.
//  - Termux:API app + permissions (CALL_PHONE, RECORD_AUDIO) are required.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const PREFIX = process.env.PREFIX || '/data/data/com.termux/files/usr';
const has = (c) => fs.existsSync(path.join(PREFIX, 'bin', c));

export function capabilities() {
  const caps = {
    platform: process.platform,
    telephonyCall: has('termux-telephony-call'),
    tts: has('termux-tts-speak'),
    stt: has('termux-speech-to-text'),
    mic: has('termux-microphone-record'),
    callLog: has('termux-call-log'),
  };
  caps.canCall = caps.telephonyCall;
  caps.canConverse = caps.tts && (caps.stt || caps.mic);
  return caps;
}

function run(cmd, args, { timeout = 30000 } = {}) {
  return new Promise((resolve) => {
    let out = '', err = '';
    let p;
    try { p = spawn(cmd, args); } catch (e) { return resolve({ ok: false, error: e.message }); }
    const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch {} }, timeout);
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', (e) => { clearTimeout(t); resolve({ ok: false, error: e.message, stdout: out, stderr: err }); });
    p.on('close', (code) => { clearTimeout(t); resolve({ ok: code === 0, code, stdout: out.trim(), stderr: err.trim() }); });
  });
}

export async function placeCall(to) {
  if (!capabilities().telephonyCall) return { ok: false, error: 'termux-telephony-call not installed (install Termux:API)' };
  const r = await run('termux-telephony-call', [String(to)], { timeout: 20000 });
  return { ok: r.ok, error: r.ok ? null : (r.stderr || r.error || 'call failed') };
}

export async function speak(text) {
  if (!capabilities().tts) return { ok: false, error: 'termux-tts-speak not installed' };
  const r = await run('termux-tts-speak', [String(text).slice(0, 1500)], { timeout: 90000 });
  return { ok: r.ok, error: r.ok ? null : (r.stderr || r.error) };
}

export async function listen({ timeout = 20000 } = {}) {
  if (!capabilities().stt) return { ok: false, error: 'termux-speech-to-text not installed' };
  const r = await run('termux-speech-to-text', [], { timeout });
  if (!r.ok) return { ok: false, error: r.stderr || r.error || 'recognition failed' };
  return { ok: true, text: r.stdout };
}

// Record a clip and transcribe via the configured STT provider (Groq Whisper).
export async function recordAndTranscribe(speech, { seconds = 8 } = {}) {
  if (!capabilities().mic) return { ok: false, error: 'termux-microphone-record not installed' };
  const file = path.join(process.env.PREFIX || '/tmp', 'tmp', `nexa-sim-${Date.now()}.m4a`);
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); } catch {}
  const rec = await run('termux-microphone-record', ['-f', file, '-l', String(seconds)], { timeout: (seconds + 5) * 1000 });
  if (!rec.ok) return { ok: false, error: rec.stderr || rec.error || 'recording failed' };
  try {
    const buf = fs.readFileSync(file);
    const st = await speech.transcribe({ buffer: buf, filename: 'sim-voice.m4a', mime: 'audio/mp4' });
    return st;
  } catch (e) {
    return { ok: false, error: e.message };
  } finally {
    try { fs.unlinkSync(file); } catch {}
  }
}