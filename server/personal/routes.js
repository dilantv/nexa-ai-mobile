// NEXA Personal Assistant - HTTP routes + Twilio/WhatsApp webhooks.
import crypto from 'node:crypto';
import { config, savePersonalSecrets } from '../config.js';
import { store, uid } from '../store.js';
import { HttpError, str, idStr, oneOf } from '../security.js';
import { isAdmin } from '../rbac.js';
import { clientIp } from '../auth.js';
import {
  getSettings, saveSettings, sanitizePatch, publicSettings, credentialStatus, e164, maskPhone,
} from './settings.js';
import {
  assertCallsAllowed, assertWhatsAppAllowed, assertSimAllowed, assertActivated, inQuietHours, spendStatus, estimateCallCost,
  verifyTwilioSignature, verifyMetaSignature,
} from './guard.js';
import { buildBriefing, buildSummary, interpretReply, openTasks } from './assistant.js';
import { deliverWhatsApp, deliverCall, runBriefing, publicBase } from './workflows.js';
import * as whatsapp from './whatsapp.js';
import * as twilio from './twilio.js';
import * as speech from './speech.js';
import * as sim from './sim.js';

/* ------------------------------- helpers -------------------------------- */
function json(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function readRaw(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new HttpError(413, 'payload too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJson(req) {
  const raw = await readRaw(req);
  if (!raw.length) return {};
  try { return JSON.parse(raw.toString('utf8')); } catch { throw new HttpError(400, 'invalid JSON body'); }
}
function requireAdmin(ctx) {
  if (!isAdmin(ctx.user)) throw new HttpError(403, 'administrator only', 'FORBIDDEN');
}
function requireCsrf(ctx) {
  const hdr = ctx.req.headers['x-csrf-token'];
  if (!hdr || hdr !== ctx.session?.csrf) throw new HttpError(403, 'invalid or missing CSRF token', 'CSRF');
}
function adminUsers() {
  return store.all('users').filter((u) => String(u.role || '').toLowerCase() === 'admin');
}
function adminForNumber(number, field) {
  return adminUsers().find((u) => getSettings(u.id)[field] === number) || null;
}
function primaryAdmin() { return adminUsers()[0] || null; }
function audit(userId, action, detail, req) {
  store.audit({ id: uid('aud_'), ts: new Date().toISOString(), userId, action, detail, ip: req ? clientIp(req) : 'webhook' });
}
function fullUrl(req, url) {
  if (config.publicUrl) return config.publicUrl.replace(/\/$/, '') + url.pathname + url.search;
  const proto = req.headers['x-forwarded-proto'] || 'http';
  const host = req.headers['x-forwarded-host'] || req.headers.host || '127.0.0.1';
  return `${proto}://${host}${url.pathname}${url.search}`;
}
function findCallBySid(sid) {
  return store.all('assistantCalls').find((c) => c.sid === sid);
}

/* ------------------------------ API routes ------------------------------ */
export async function handleApi(req, res, url, ctx) {
  requireAdmin(ctx);
  const userId = ctx.user.id;
  const method = req.method;
  const p = url.pathname.replace(/^\/api\/assistant/, '') || '/';

  if (p === '/' && method === 'GET') {
    const s = getSettings(userId);
    return json(res, 200, {
      settings: publicSettings(s),
      status: {
        ...credentialStatus(),
        sim: sim.capabilities(),
        spend: spendStatus(userId),
        estimatedCallUsd: estimateCallCost(s),
        quietHoursActive: inQuietHours(s),
        callsReady: s.enabled && s.callsEnabled && s.destinationVerified && !s.optOut,
        whatsappReady: s.enabled && s.whatsappEnabled && s.whatsappVerified && !s.optOut,
      },
      tasks: store.list('assistantTasks', userId).slice(-200).reverse(),
      calls: store.list('assistantCalls', userId).slice(-50).reverse(),
      messages: store.list('assistantMessages', userId).slice(-50).reverse(),
      notes: store.list('assistantNotes', userId).slice(-100).reverse(),
    });
  }

  if (p === '/settings' && method === 'POST') {
    requireCsrf(ctx);
    const body = await readJson(req);
    const patch = sanitizePatch(body);
    const s = saveSettings(userId, patch);
    audit(userId, 'assistant.settings.update', { keys: Object.keys(patch) }, req);
    return json(res, 200, { settings: publicSettings(s) });
  }

  if (p === '/authorize' && method === 'POST') {
    requireCsrf(ctx);
    const body = await readJson(req);
    if (String(body.confirm || '') !== 'ACTIVATE PERSONAL ASSISTANT') {
      throw new HttpError(400, 'type the exact confirmation phrase "ACTIVATE PERSONAL ASSISTANT"', 'CONFIRM_REQUIRED');
    }
    const s = saveSettings(userId, { enabled: true, authorizedAt: new Date().toISOString(), acknowledgePaid: body.acknowledgePaid === true });
    audit(userId, 'assistant.authorize', { acknowledgePaid: !!body.acknowledgePaid }, req);
    return json(res, 200, { settings: publicSettings(s) });
  }

  if (p === '/deactivate' && method === 'POST') {
    requireCsrf(ctx);
    const s = saveSettings(userId, { enabled: false, callsEnabled: false, whatsappEnabled: false });
    audit(userId, 'assistant.deactivate', {}, req);
    return json(res, 200, { settings: publicSettings(s) });
  }

  if (p === '/credentials' && method === 'POST') {
    requireCsrf(ctx);
    const body = await readJson(req);
    const c = config.personal;
    const set = (group, key, val, max = 300) => {
      if (val === undefined) return;
      c[group][key] = str(val, { max, name: key });
    };
    if (body.twilio) {
      set('twilio', 'accountSid', body.twilio.accountSid, 80);
      set('twilio', 'authToken', body.twilio.authToken, 200);
      const fn = body.twilio.fromNumber;
      if (fn !== undefined) {
        const n = fn ? e164(fn) : '';
        if (fn && !n) throw new HttpError(400, 'fromNumber must be E.164', 'BAD_NUMBER');
        c.twilio.fromNumber = n || '';
      }
    }
    if (body.whatsapp) {
      set('whatsapp', 'token', body.whatsapp.token, 500);
      set('whatsapp', 'phoneNumberId', body.whatsapp.phoneNumberId, 80);
      set('whatsapp', 'verifyToken', body.whatsapp.verifyToken, 200);
      set('whatsapp', 'appSecret', body.whatsapp.appSecret, 200);
    }
    if (body.stt) {
      set('stt', 'apiKey', body.stt.apiKey, 300);
      set('stt', 'model', body.stt.model, 80);
    }
    savePersonalSecrets();
    audit(userId, 'assistant.credentials.update', { groups: Object.keys(body).filter((k) => ['twilio', 'whatsapp', 'stt'].includes(k)) }, req);
    return json(res, 200, { status: credentialStatus() });
  }

  if (p === '/verify/start' && method === 'POST') {
    requireCsrf(ctx);
    const body = await readJson(req);
    const number = e164(body.number);
    if (!number) throw new HttpError(400, 'number must be E.164', 'BAD_NUMBER');
    const channel = oneOf(body.channel || 'sms', ['sms', 'whatsapp'], 'channel');
    const s = getSettings(userId);
    if (![s.destinationNumber, s.whatsappNumber].includes(number)) {
      throw new HttpError(400, 'save this number in settings first (destination or WhatsApp)', 'NUMBER_NOT_CONFIGURED');
    }
    const code = String(crypto.randomInt(100000, 1000000));
    const codeHash = crypto.createHash('sha256').update(`${userId}:${number}:${code}`).digest('hex');
    const rec = { id: uid('aver_'), userId, number, channel, codeHash, expiresAt: Date.now() + 10 * 60_000, attempts: 0, verifiedAt: null, createdAt: new Date().toISOString() };
    store.insert('assistantVerifications', rec);

    let sent = false, error = null;
    try {
      if (channel === 'sms') {
        if (!twilio.twilioConfigured()) throw new HttpError(503, 'Twilio is not configured', 'TWILIO_NOT_CONFIGURED');
        const r = await twilio.sendSms({ to: number, body: `NEXA verification code: ${code} (valid 10 min)` });
        sent = !!r.ok; error = r.error || null;
      } else {
        if (!whatsapp.whatsappConfigured()) throw new HttpError(503, 'WhatsApp is not configured', 'WHATSAPP_NOT_CONFIGURED');
        const r = await whatsapp.sendText({ to: number, body: `NEXA verification code: ${code} (valid 10 min)` });
        sent = !!r.ok; error = r.error || null;
      }
    } catch (e) {
      if (!config.personal.testMode) throw e;
      error = e.message;
    }
    audit(userId, 'assistant.verify.start', { channel, number: maskPhone(number), sent }, req);
    const out = { sent, channel, expiresIn: 600, error };
    if (config.personal.testMode && !sent) out.devCode = code; // test mode only
    return json(res, 200, out);
  }

  if (p === '/verify/confirm' && method === 'POST') {
    requireCsrf(ctx);
    const body = await readJson(req);
    const number = e164(body.number);
    const code = String(body.code || '').trim();
    if (!number || !/^\d{6}$/.test(code)) throw new HttpError(400, 'number and 6-digit code required', 'BAD_INPUT');
    const rows = store.list('assistantVerifications', userId).filter((r) => r.number === number && !r.verifiedAt && r.expiresAt > Date.now());
    const rec = rows[rows.length - 1];
    if (!rec) throw new HttpError(400, 'no active verification for this number', 'NO_VERIFICATION');
    rec.attempts += 1;
    if (rec.attempts > 5) { store.update('assistantVerifications', userId, rec.id, { attempts: rec.attempts, expiresAt: 0 }); throw new HttpError(429, 'too many attempts', 'TOO_MANY_ATTEMPTS'); }
    const expected = crypto.createHash('sha256').update(`${userId}:${number}:${code}`).digest('hex');
    if (expected !== rec.codeHash) { store.update('assistantVerifications', userId, rec.id, { attempts: rec.attempts }); throw new HttpError(400, 'incorrect code', 'BAD_CODE'); }
    store.update('assistantVerifications', userId, rec.id, { verifiedAt: new Date().toISOString() });
    const s = getSettings(userId);
    const patch = {};
    if (s.destinationNumber === number) patch.destinationVerified = true;
    if (s.whatsappNumber === number) patch.whatsappVerified = true;
    const next = saveSettings(userId, patch);
    audit(userId, 'assistant.verify.confirm', { number: maskPhone(number) }, req);
    return json(res, 200, { verified: true, settings: publicSettings(next) });
  }

  if (p === '/tasks' && method === 'GET') {
    return json(res, 200, { tasks: store.list('assistantTasks', userId).slice(-200).reverse() });
  }
  if (p === '/tasks' && method === 'POST') {
    requireCsrf(ctx);
    const body = await readJson(req);
    const row = {
      id: uid('atk_'), userId,
      title: str(body.title || '', { min: 1, max: 200, name: 'title' }),
      project: String(body.project || '').slice(0, 120),
      priority: oneOf(body.priority || 'normal', ['low', 'normal', 'high'], 'priority'),
      status: 'open', dueAt: body.dueAt ? new Date(body.dueAt).toISOString() : null,
      notes: String(body.notes || '').slice(0, 1000), lastAskedAt: null,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    };
    store.insert('assistantTasks', row);
    audit(userId, 'assistant.task.create', { id: row.id }, req);
    return json(res, 200, { task: row });
  }

  let m;
  if ((m = p.match(/^\/tasks\/([^/]+)$/)) && method === 'PATCH') {
    requireCsrf(ctx);
    const body = await readJson(req);
    const patch = {};
    if (body.title !== undefined) patch.title = str(body.title, { min: 1, max: 200, name: 'title' });
    if (body.status !== undefined) patch.status = oneOf(body.status, ['open', 'done', 'blocked'], 'status');
    if (body.priority !== undefined) patch.priority = oneOf(body.priority, ['low', 'normal', 'high'], 'priority');
    if (body.project !== undefined) patch.project = String(body.project).slice(0, 120);
    if (body.notes !== undefined) patch.notes = String(body.notes).slice(0, 1000);
    if (body.dueAt !== undefined) patch.dueAt = body.dueAt ? new Date(body.dueAt).toISOString() : null;
    if (patch.status === 'done') patch.completedAt = new Date().toISOString();
    const row = store.update('assistantTasks', userId, idStr(m[1], 'taskId'), patch);
    if (!row) throw new HttpError(404, 'task not found');
    return json(res, 200, { task: row });
  }
  if ((m = p.match(/^\/tasks\/([^/]+)$/)) && method === 'DELETE') {
    requireCsrf(ctx);
    return json(res, 200, { removed: store.remove('assistantTasks', userId, idStr(m[1], 'taskId')) });
  }

  if (p === '/briefing' && method === 'POST') {
    requireCsrf(ctx);
    const body = await readJson(req);
    const kind = oneOf(body.kind || 'morning', ['morning', 'evening'], 'kind');
    const r = await runBriefing(userId, kind, { deliver: body.deliver === true });
    audit(userId, 'assistant.briefing', { kind, delivered: r.delivered, channel: r.channel }, req);
    return json(res, 200, r);
  }

  if (p === '/summary' && method === 'POST') {
    requireCsrf(ctx);
    const body = await readJson(req);
    return json(res, 200, { summary: buildSummary(userId, oneOf(body.period || 'day', ['day', 'week'], 'period')) });
  }

  if (p === '/call' && method === 'POST') {
    requireCsrf(ctx);
    const body = await readJson(req);
    if (body.confirm !== true) throw new HttpError(400, 'set confirm:true — outbound calls cost money', 'CONFIRM_REQUIRED');
    const s = getSettings(userId);
    if ((s.telephonyProvider || 'twilio') === 'sim') assertSimAllowed(userId, s);
    else assertCallsAllowed(userId, s); // throws precise reason
    const r = await deliverCall(userId, s, body.reason || 'manual');
    audit(userId, 'assistant.call.start', { sid: r.sid, to: maskPhone(s.destinationNumber) }, req);
    return json(res, 200, { call: r.call, sid: r.sid });
  }

  if (p === '/sim/status' && method === 'GET') {
    return json(res, 200, { capabilities: sim.capabilities(), telephonyProvider: getSettings(userId).telephonyProvider });
  }
  if (p === '/sim/speak' && method === 'POST') {
    requireCsrf(ctx);
    const s = getSettings(userId); assertActivated(s);
    const body = await readJson(req);
    const text = str(body.text || '', { min: 1, max: 1500, name: 'text' });
    const r = await sim.speak(text);
    audit(userId, 'assistant.sim.speak', { ok: r.ok }, req);
    if (!r.ok) throw new HttpError(502, r.error || 'TTS failed', 'SIM_TTS_FAILED');
    return json(res, 200, { ok: true });
  }
  if (p === '/sim/listen' && method === 'POST') {
    requireCsrf(ctx);
    const s = getSettings(userId); assertActivated(s);
    const body = await readJson(req);
    const r = body.mode === 'record'
      ? await sim.recordAndTranscribe(speech, { seconds: Math.max(3, Math.min(30, Number(body.seconds) || 8)) })
      : await sim.listen({ timeout: Math.max(5000, Math.min(60000, Number(body.timeout) || 20000)) });
    audit(userId, 'assistant.sim.listen', { ok: r.ok }, req);
    return json(res, 200, { ok: r.ok, text: r.text || '', error: r.ok ? null : r.error });
  }

  if (p === '/whatsapp/send' && method === 'POST') {
    requireCsrf(ctx);
    const body = await readJson(req);
    const s = getSettings(userId);
    assertWhatsAppAllowed(userId, s);
    const text = str(body.body || '', { min: 1, max: 4000, name: 'body' });
    const r = await deliverWhatsApp(userId, s, text, body.template ? { template: body.template } : {});
    audit(userId, 'assistant.whatsapp.send', { id: r.id }, req);
    return json(res, 200, { message: r.message });
  }

  if (p === '/messages' && method === 'GET') {
    return json(res, 200, { messages: store.list('assistantMessages', userId).slice(-100).reverse() });
  }
  if (p === '/calls' && method === 'GET') {
    return json(res, 200, { calls: store.list('assistantCalls', userId).slice(-100).reverse() });
  }
  if (p === '/notes' && method === 'POST') {
    requireCsrf(ctx);
    const body = await readJson(req);
    const row = { id: uid('anote_'), userId, text: str(body.text || '', { min: 1, max: 2000, name: 'text' }), tags: Array.isArray(body.tags) ? body.tags.slice(0, 8).map(String) : [], at: new Date().toISOString() };
    store.insert('assistantNotes', row);
    return json(res, 200, { note: row });
  }

  throw new HttpError(404, 'assistant route not found');
}

/* ------------------------------- webhooks ------------------------------- */
export async function handleWebhook(req, res, url) {
  const p = url.pathname;

  if (p === '/api/webhooks/twilio/voice') {
    const raw = req.method === 'POST' ? await readRaw(req) : Buffer.alloc(0);
    const params = raw.length ? twilio.parseForm(raw) : Object.fromEntries(url.searchParams);
    const authToken = config.personal.twilio.authToken;
    if (authToken) {
      const sigOk = verifyTwilioSignature({ authToken, url: fullUrl(req, url), params, signature: req.headers['x-twilio-signature'] });
      if (!sigOk) { res.writeHead(403); return res.end('invalid signature'); }
    } else if (!config.personal.testMode) {
      res.writeHead(503); return res.end('twilio auth token not configured');
    }

    const callSid = params.CallSid || '';
    const rec = callSid ? findCallBySid(callSid) : null;
    const admin = (rec && store.findUserById(rec.userId)) || adminForNumber(params.To, 'destinationNumber') || primaryAdmin();
    if (!admin) { res.writeHead(503, { 'Content-Type': 'text/xml' }); return res.end(twilio.hangupTwiml({ text: 'Assistant is not configured.' })); }
    const s = getSettings(admin.id);
    const lang = s.language || 'en-US';
    const voice = s.voice || twilio.LANG_TO_VOICE[lang] || 'Polly.Joanna';
    const turn = Math.max(0, Math.min(20, Number(url.searchParams.get('turn') || 0)));
    const actionUrl = `${publicBase() || fullUrl(req, { pathname: p, search: '' })}${p}?reason=${encodeURIComponent(url.searchParams.get('reason') || 'briefing')}&turn=${turn + 1}`;

    let replyText;
    const speechResult = params.SpeechResult || '';
    if (speechResult) {
      const interpreted = await interpretReply(admin.id, speechResult);
      replyText = interpreted.reply;
      if (rec) {
        const transcript = (rec.transcript || []).concat([{ role: 'user', text: String(speechResult).slice(0, 1000), at: new Date().toISOString() }, { role: 'assistant', text: replyText, at: new Date().toISOString() }]);
        store.update('assistantCalls', admin.id, rec.id, { transcript, lastTurnAt: new Date().toISOString() });
      }
    } else {
      const b = await buildBriefing(admin.id, 'morning');
      const next = openTasks(admin.id)[0];
      replyText = b.text + (next ? ` Next up: ${next.title}. Did you complete it?` : '');
      if (rec) store.update('assistantCalls', admin.id, rec.id, { transcript: [{ role: 'assistant', text: replyText, at: new Date().toISOString() }] });
    }

    const xml = turn >= 12
      ? twilio.hangupTwiml({ text: replyText + ' Ending the call now. Goodbye.', language: lang, voice })
      : twilio.gatherTwiml({ text: replyText, actionUrl, language: lang, voice });
    res.writeHead(200, { 'Content-Type': 'text/xml; charset=utf-8' });
    return res.end(xml);
  }

  if (p === '/api/webhooks/twilio/status' && req.method === 'POST') {
    const raw = await readRaw(req);
    const params = twilio.parseForm(raw);
    const authToken = config.personal.twilio.authToken;
    if (authToken && !verifyTwilioSignature({ authToken, url: fullUrl(req, url), params, signature: req.headers['x-twilio-signature'] })) {
      res.writeHead(403); return res.end('invalid signature');
    }
    const rec = findCallBySid(params.CallSid);
    if (rec && req.method === 'POST') {
      const duration = Number(params.CallDuration || 0);
      const cost = Math.round((duration / 60) * config.personal.cost.perMinuteUsd * 10000) / 10000;
      const patch = { status: params.CallStatus || rec.status, durationSec: duration, costUsd: cost, endedAt: new Date().toISOString() };
      if (['completed', 'failed', 'busy', 'no-answer', 'canceled'].includes(patch.status)) {
        const tr = (rec.transcript || []).filter((x) => x.role === 'user').map((x) => x.text);
        patch.summary = tr.length ? `You said: ${tr.slice(-3).join(' | ')}`.slice(0, 500) : 'Call completed with no captured speech.';
      }
      store.update('assistantCalls', rec.userId, rec.id, patch);
    }
    res.writeHead(204); return res.end();
  }

  if (p === '/api/webhooks/whatsapp' && req.method === 'GET') {
    const mode = url.searchParams.get('hub.mode');
    const token = url.searchParams.get('hub.verify_token');
    const challenge = url.searchParams.get('hub.challenge') || '';
    if (mode === 'subscribe' && config.personal.whatsapp.verifyToken && token === config.personal.whatsapp.verifyToken) {
      res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end(challenge);
    }
    res.writeHead(403); return res.end('verification failed');
  }

  if (p === '/api/webhooks/whatsapp' && req.method === 'POST') {
    const raw = await readRaw(req);
    const appSecret = config.personal.whatsapp.appSecret;
    if (appSecret && !verifyMetaSignature({ appSecret, rawBody: raw, header: req.headers['x-hub-signature-256'] })) {
      res.writeHead(403); return res.end('invalid signature');
    } else if (!appSecret && !config.personal.testMode) {
      res.writeHead(503); return res.end('whatsapp app secret not configured');
    }
    let payload; try { payload = JSON.parse(raw.toString('utf8')); } catch { res.writeHead(400); return res.end('bad json'); }
    // Ack fast; process synchronously but bounded.
    res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('ok');

    const msgs = whatsapp.parseWebhook(payload);
    for (const msg of msgs) {
      try {
        const admin = adminForNumber(msg.from, 'whatsappNumber') || primaryAdmin();
        if (!admin) continue;
        const s = getSettings(admin.id);
        const inboundBody = msg.text || (msg.mediaId ? '[voice note]' : '[unsupported message]');
        store.insert('assistantMessages', {
          id: uid('amsg_'), userId: admin.id, channel: 'whatsapp', direction: 'in', to: msg.from,
          body: inboundBody, status: 'received', providerId: msg.id || null, costUsd: 0, createdAt: new Date().toISOString(),
        });
        const lower = String(msg.text || '').toLowerCase();
        if (/^(stop|unsubscribe|désabonner|desabonner|إلغاء)\b/.test(lower)) {
          saveSettings(admin.id, { optOut: true });
          await whatsapp.sendText({ to: msg.from, body: 'You are opted out. Reply START to resume.' }).catch(() => {});
          continue;
        }
        if (/^start\b/.test(lower)) { saveSettings(admin.id, { optOut: false }); await whatsapp.sendText({ to: msg.from, body: 'Opted back in. Welcome back.' }).catch(() => {}); continue; }

        let text = msg.text || '';
        if (msg.mediaId) {
          const meta = await whatsapp.getMediaUrl(msg.mediaId);
          if (!meta.ok) { await whatsapp.sendText({ to: msg.from, body: `Could not fetch the voice note (${meta.error}).` }).catch(() => {}); continue; }
          const dl = await whatsapp.downloadMedia(meta.url);
          if (!dl.ok) { await whatsapp.sendText({ to: msg.from, body: 'Could not download the voice note.' }).catch(() => {}); continue; }
          const st = await speech.transcribe({ buffer: dl.buffer, mime: dl.mime || meta.mime, filename: 'voice-note.ogg' });
          if (!st.ok) { await whatsapp.sendText({ to: msg.from, body: `Voice transcription is unavailable (${st.disabled ? 'STT not configured' : st.error}). Please send text.` }).catch(() => {}); continue; }
          text = st.text;
          store.insert('assistantMessages', {
            id: uid('amsg_'), userId: admin.id, channel: 'whatsapp', direction: 'in', to: msg.from,
            body: `[transcript] ${text}`.slice(0, 4000), status: 'transcribed', transcript: text, costUsd: 0, createdAt: new Date().toISOString(),
          });
        }
        if (!text && !msg.unsupported) continue;
        const interpreted = await interpretReply(admin.id, text || '');
        const res2 = await whatsapp.sendText({ to: msg.from, body: interpreted.reply });
        store.insert('assistantMessages', {
          id: uid('amsg_'), userId: admin.id, channel: 'whatsapp', direction: 'out', to: msg.from,
          body: String(interpreted.reply).slice(0, 4000), status: res2.ok ? 'sent' : 'failed', providerId: res2.id || null,
          error: res2.ok ? null : res2.error, costUsd: config.personal.cost.perMessageUsd, createdAt: new Date().toISOString(),
        });
        audit(admin.id, 'assistant.whatsapp.inbound', { from: maskPhone(msg.from), type: msg.type }, null);
      } catch (e) {
        console.error('[assistant] inbound message error:', e.message);
      }
    }
    return;
  }

  throw new HttpError(404, 'webhook not found');
}