// NEXA AI MOBILE - frontend SPA (vanilla JS, no dependencies).
'use strict';

const S = {
  csrf: null, user: null, agents: [], settings: {}, providers: [], tasks: [],
  memory: [], usage: null, audit: [], view: 'chat', chat: [], activeTaskId: null,
  tools: [], busy: false,
};
// Voice state (client) — mic/TTS via the server's Termux:API bridge.
const VOICE = { caps: null, lang: 'en-US', pers: 'male-warm-professional', autoSpeak: false };
async function loadVoice() {
  try { const r = await api('/api/voice/status'); VOICE.caps = r.capabilities; VOICE.lang = r.language || VOICE.lang; VOICE.pers = r.personality || VOICE.pers; return r; } catch { return null; }
}
async function speakText(text) {
  if (!text || !VOICE.autoSpeak || !VOICE.caps || !VOICE.caps.tts) return;
  try { await api('/api/voice/speak', { method: 'POST', body: { text: String(text).slice(0, 800), language: VOICE.lang, personality: VOICE.pers } }); } catch { /* ignore */ }
}
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Real line icons (no emoji) for navigation and agents.
const svg = (p) => `<svg viewBox="0 0 24 24" aria-hidden="true">${p}</svg>`;
const ICONS = {
  chat: svg('<path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 9.6 9.6 0 0 1-3.9-.8L3 21l1.9-4.6A8.4 8.4 0 0 1 12 3a8.4 8.4 0 0 1 9 8.5z"/>'),
  assistant: svg('<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 2 .7 2.9a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.2-1.2a2 2 0 0 1 2.1-.5c.9.3 1.9.6 2.9.7a2 2 0 0 1 1.7 2z"/>'),
  agents: svg('<rect x="4" y="7" width="16" height="12" rx="3"/><path d="M9 3v4M15 3v4M9 13h.01M15 13h.01M9 19v2M15 19v2"/>'),
  tasks: svg('<path d="M9 6h11M9 12h11M9 18h11"/><path d="M4 6l1.5 1.5L8 5M4 12l1.5 1.5L8 11M4 18l1.5 1.5L8 17"/>'),
  logs: svg('<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/>'),
  providers: svg('<path d="M12 2v5M12 17v5M2 12h5M17 12h5"/><circle cx="12" cy="12" r="3"/>'),
  memory: svg('<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v6c0 1.7 3.6 3 8 3s8-1.3 8-3V5"/><path d="M4 11v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/>'),
  usage: svg('<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>'),
  settings: svg('<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M19.1 4.9L17 7M7 17l-2.1 2.1"/>'),
  admin: svg('<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M9 12l2 2 4-4"/>'),
  artex: svg('<circle cx="12" cy="12" r="9"/><path d="M12 3v4M12 17v4M3 12h4M17 12h4"/><circle cx="12" cy="12" r="2.5"/>'),
  threecx: svg('<rect x="3" y="7" width="18" height="12" rx="3"/><path d="M7 3v4M12 3v4M17 3v4M7 13h10"/>'),
  mic: svg('<path d="M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3z"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>'),
  briefcase: svg('<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2M3 12h18"/>'),
  crm: svg('<circle cx="9" cy="8" r="3"/><path d="M3 20a6 6 0 0 1 12 0M16 8h5M16 12h5M16 16h3"/>'),
};
const AGENT_ICONS = {
  master: svg('<circle cx="12" cy="5" r="2.5"/><circle cx="5" cy="19" r="2.5"/><circle cx="19" cy="19" r="2.5"/><path d="M12 7.5v4M12 11.5L6.5 17M12 11.5L17.5 17"/>'),
  voice: svg('<path d="M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3z"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>'),
  business: svg('<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2M3 12h18"/>'),
  researcher: svg('<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>'),
  developer: svg('<path d="M8 6l-6 6 6 6M16 6l6 6-6 6"/>'),
  automation: svg('<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>'),
  reviewer: svg('<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M9 12l2 2 4-4"/>'),
  general: svg('<path d="M12 3l1.8 4.2L18 9l-4.2 1.8L12 15l-1.8-4.2L6 9l4.2-1.8z"/><path d="M18 15l.9 2.1L21 18l-2.1.9L18 21l-.9-2.1L15 18l2.1-.9z"/>'),
};

async function api(path, { method = 'GET', body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (S.csrf && method !== 'GET') headers['x-csrf-token'] = S.csrf;
  const res = await fetch(path, { method, headers, credentials: 'same-origin', body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json = null; try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
  if (!res.ok) {
    const err = new Error(json?.error?.message || `HTTP ${res.status}`);
    err.code = json?.error?.code; err.status = res.status;
    throw err;
  }
  return json;
}

let toastTimer = null;
function toast(msg, isErr) {
  let el = $('#toast');
  if (!el) { el = document.createElement('div'); el.id = 'toast'; document.body.appendChild(el); }
  el.className = 'toast' + (isErr ? ' err' : '');
  el.textContent = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.remove(), 3600);
}

// ---------------------------------------------------------------- login
function renderLogin() {
  document.body.innerHTML = `
    <div class="login">
      <div class="card">
        <img class="brandlogo" src="/assets/branding/icons/nexa-app-icon-512.png" alt="NEXA AI" width="64" height="64" />
        <div class="logo"><div class="wordmark">NEXA <b>AI</b> MOBILE</div><small>free-only agent platform</small></div>
        <h1 style="margin-top:16px">Sign in</h1>
        <form id="loginForm">
          <label>Username</label>
          <input id="lu" autocomplete="username" value="admin" />
          <label>Password</label>
          <input id="lp" type="password" autocomplete="current-password" />
          <div style="height:14px"></div>
          <button class="btn primary block" type="submit">Sign in</button>
          <p class="muted small" style="margin-top:12px">The password is the one printed once at first startup (or NEXA_ADMIN_PASSWORD).</p>
        </form>
      </div>
    </div>`;
  $('#loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const r = await api('/api/auth/login', { method: 'POST', body: { username: $('#lu').value, password: $('#lp').value } });
      S.csrf = r.csrf; S.user = r.user;
      await boot();
    } catch (err) { toast(err.message, true); }
  });
}

// ---------------------------------------------------------------- shell
function renderShell() {
  const allTabs = [
    ['chat', 'Chat'], ['assistant', 'Assistant'], ['threecx', '3CX'], ['artex', 'ARTEX'], ['agents', 'Agents'], ['tasks', 'Tasks'], ['logs', 'Logs'],
    ['providers', 'Providers'], ['crm', 'CRM'], ['memory', 'Memory'], ['usage', 'Usage'], ['settings', 'Settings'], ['admin', 'Audit'],
  ];
  const tabs = allTabs.filter(([id]) => !['assistant', 'artex', 'threecx'].includes(id) || (S.user && S.user.role === 'admin'));
  document.body.innerHTML = `
    <div class="app">
      <header class="top">
        <div class="logo"><img class="mark" src="/assets/branding/icons/nexa-app-icon-96.png" alt="NEXA AI" width="28" height="28" /><div><span class="wordmark">NEXA <b>AI</b></span><small>free-only agent platform</small></div></div>
        <div class="spacer"></div>
        <span id="freePill" class="pill">free: ?</span>
        <button class="btn ghost small" id="logout" aria-label="Sign out"><svg viewBox="0 0 24 24" class="ic"><path d="M12 2v10"/><path d="M18.4 6.6a8 8 0 1 1-12.8 0"/></svg></button>
      </header>
      <main id="main"></main>
      <nav class="tabs" id="tabs">
        ${tabs.map(([id, l]) => `<button data-view="${id}" class="${S.view === id ? 'active' : ''}"><span class="i">${ICONS[id] || ''}</span>${l}</button>`).join('')}
      </nav>
    </div>`;
  $('#tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-view]'); if (!b) return;
    S.view = b.dataset.view; $$('#tabs button').forEach((x) => x.classList.toggle('active', x.dataset.view === S.view));
    renderView();
  });
  $('#logout').addEventListener('click', async () => { try { await api('/api/auth/logout', { method: 'POST' }); } catch {} S.csrf = null; S.user = null; renderLogin(); });
}

function renderView() {
  const old = $('#main'); if (!old) return;
  // Recreate <main> on every view change so stale event listeners from a
  // previous view can never fire again (this caused the keyboard to collapse
  // and the API-key field to be cleared mid-typing).
  const main = document.createElement('main');
  main.id = 'main';
  old.replaceWith(main);
  const views = { chat: viewChat, assistant: viewAssistant, threecx: viewThreeCx, artex: viewArtex, crm: viewCrm, agents: viewAgents, tasks: viewTasks, logs: viewLogs, providers: viewProviders, memory: viewMemory, usage: viewUsage, settings: viewSettings, admin: viewAdmin };
  (views[S.view] || viewChat)(main);
  window.scrollTo(0, 0);
}

// ---------------------------------------------------------------- chat
function viewChat(main) {
  const agent = S.settings.defaultAgent || 'general';
  const free = S.providers.filter((p) => p.configured && p.enabled);
  main.innerHTML = `
    <div class="card">
      <h2>Chat</h2>
      <div class="chips" id="agentChips">
        ${S.agents.map((a) => `<button class="chip ${a.id === agent ? 'active' : ''}" data-agent="${a.id}">${esc(a.name)}</button>`).join('')}
      </div>
      <div class="row wrap" style="margin-top:10px">
        <select id="prov" style="max-width:220px">
          <option value="auto">auto (free-only routing)</option>
          ${free.map((p) => `<option value="${esc(p.id)}">${esc(p.name)} (${p.freeModelCount} free)</option>`).join('')}
        </select>
        <select id="model" style="max-width:260px"><option value="">auto model (free)</option></select>
        <span class="muted small">${free.length ? free.length + ' free provider(s) ready' : 'no free provider configured'}</span>
      </div>
      <label>Message</label>
      <textarea id="prompt" placeholder="Ask anything — or use the mic. Destructive tools need your approval."></textarea>
      <div class="row" style="margin-top:10px">
        <button class="btn primary" id="send">Send</button>
        <label class="row small muted" style="margin:0"><input type="checkbox" id="allowTools" checked style="width:auto"> allow tools</label>
      </div>
      <div class="row wrap" style="margin-top:10px">
        <button class="btn small primary" id="mic" title="Speak"><span class="i">${ICONS.mic}</span> Speak</button>
        <button class="btn small" id="vsend">Voice → send</button>
        <button class="btn small" id="vstop">Stop voice</button>
        <select id="vlang" style="max-width:120px"><option>en-US</option><option>fr-FR</option><option>ar-SA</option></select>
        <select id="vpers" style="max-width:190px"></select>
        <label class="row small" style="margin:0"><input type="checkbox" id="vspeak" checked style="width:auto"> speak replies</label>
      </div>
      <div id="vstatus" class="small muted" style="margin-top:6px"></div>
      <div id="vtranscript" class="log hidden" style="margin-top:6px;max-height:160px"></div>
    </div>
    <div class="card"><h2>Live output</h2><div class="chat" id="chatOut"></div></div>`;
  $('#agentChips').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-agent]'); if (!b) return;
    S.settings.defaultAgent = b.dataset.agent;
    $$('#agentChips .chip').forEach((x) => x.classList.toggle('active', x === b));
    api('/api/settings', { method: 'POST', body: { defaultAgent: b.dataset.agent } }).catch(() => {});
  });
  $('#send').addEventListener('click', sendChat);
  const fillModels = () => {
    const pid = $('#prov').value;
    const sel = $('#model'); if (!sel) return;
    const p = free.find((x) => x.id === pid);
    const list = p ? (p.freeModels || []) : [];
    sel.innerHTML = '<option value="">auto model (free)</option>' + list.map((m) => '<option value="' + esc(m) + '">' + esc(m) + '</option>').join('');
  };
  $('#prov').addEventListener('change', fillModels);
  fillModels();
  // ---- voice controls ----
  loadVoice().then((r) => {
    if (!r) return;
    const pv = $('#vpers');
    if (pv) pv.innerHTML = (r.personalities || []).map((x) => '<option value="' + esc(x.id) + '"' + (x.id === VOICE.pers ? ' selected' : '') + '>' + esc(x.label) + '</option>').join('');
    const vl = $('#vlang'); if (vl) vl.value = VOICE.lang;
    const st = $('#vstatus'); if (st) st.textContent = r.capabilities.tts ? (r.capabilities.stt ? 'Voice ready · turn-based (STT→LLM→TTS) with barge-in' : 'TTS ready') : 'Voice unavailable (install Termux:API)';
  });
  const vl = $('#vlang'); if (vl) vl.addEventListener('change', () => { VOICE.lang = vl.value; });
  const pv = $('#vpers'); if (pv) pv.addEventListener('change', () => { VOICE.pers = pv.value; });
  const vs = $('#vspeak'); if (vs) { VOICE.autoSpeak = vs.checked; vs.addEventListener('change', () => { VOICE.autoSpeak = vs.checked; }); }
  const listenOnce = async () => {
    const st = $('#vstatus'); if (st) st.textContent = 'listening…';
    if (VOICE.caps && !VOICE.caps.stt) { if (st) st.textContent = 'STT unavailable'; return; }
    try {
      const r = await api('/api/voice/listen', { method: 'POST', body: { timeout: 15000 } });
      const tr = $('#vtranscript');
      if (tr) { tr.classList.remove('hidden'); tr.textContent += (tr.textContent ? '\n' : '') + (r.ok ? ('You: ' + r.text) : ('error: ' + r.error)); }
      if (st) st.textContent = r.ok ? 'heard you' : 'listening failed';
      if (r.ok && r.text) { const p = $('#prompt'); if (p) p.value = r.text; }
    } catch (e) { if (st) st.textContent = 'error: ' + e.message; }
  };
  const mic = $('#mic'); if (mic) mic.addEventListener('click', listenOnce);
  const vsend = $('#vsend'); if (vsend) vsend.addEventListener('click', async () => { await listenOnce(); if ($('#prompt').value) sendChat(); });
  const vstop = $('#vstop'); if (vstop) vstop.addEventListener('click', async () => { try { await api('/api/voice/stop', { method: 'POST' }); toast('Voice stopped'); } catch { } });
  $('#prompt').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) sendChat(); });
  paintChat();
  if (!S.chat.length) {
    const out = $('#chatOut');
    if (out) out.innerHTML = `<div class="empty"><img src="/assets/branding/logo/nexa-logo-256.png" alt="" /><div><b>Start a conversation</b><div class="small">Choose an agent above. Routing is free-only; destructive tools pause for your approval.</div></div></div>`;
  }
}

function paintMessage(m) {
  const out = $('#chatOut'); if (!out) return;
  const div = document.createElement('div');
  if (m.kind === 'meta') { div.className = 'msg meta'; div.textContent = m.text; }
  else { div.className = 'msg ' + m.kind; div.textContent = m.text; }
  out.appendChild(div); out.scrollTop = out.scrollHeight;
  return div;
}
function paintChat() { S.chat.forEach(paintMessage); }

// Paint a task's final answer/error exactly once, fetching the authoritative
// task record (the local list is often stale right after completion).
const PAINTED = new Set();
const TASK_STATUS = new Map();
function markStatus(taskId, text) { const el = TASK_STATUS.get(taskId); if (el) el.textContent = text; }
async function finishTask(taskId, hint) {
  if (!taskId || PAINTED.has(taskId)) return;
  let task = S.tasks.find((t) => t.id === taskId);
  try {
    const r = await api('/api/tasks/' + taskId);
    task = r.task;
    const i = S.tasks.findIndex((t) => t.id === taskId);
    if (i >= 0) S.tasks[i] = task; else S.tasks.unshift(task);
  } catch { /* keep whatever we have */ }
  if (S.activeTaskId !== taskId) return;
  if (task && task.result && task.result.text) { PAINTED.add(taskId); paintMessage({ kind: 'agent', text: task.result.text }); markStatus(taskId, 'completed'); speakText(task.result.text); }
  else if (hint && hint.text) { PAINTED.add(taskId); paintMessage({ kind: 'agent', text: hint.text }); markStatus(taskId, 'completed'); speakText(hint.text); }
  else if (task && task.error) { PAINTED.add(taskId); paintMessage({ kind: 'agent', text: 'Error: ' + task.error.message + (task.error.code ? ` [${task.error.code}]` : '') }); markStatus(taskId, 'failed'); }
}

// Fallback poll: SSE can be buffered behind proxies/tunnels, so we also poll the
// authoritative task until it reaches a terminal state. Guarantees the reply shows.
async function pollTask(taskId, tries = 120) {
  for (let i = 0; i < tries; i++) {
    if (PAINTED.has(taskId)) return;
    await new Promise((r) => setTimeout(r, 1500));
    if (PAINTED.has(taskId)) return;
    try { await finishTask(taskId); } catch { /* retry */ }
  }
  markStatus(taskId, 'no response (check Logs)');
}

async function sendChat() {
  if (S.busy) return;
  const prompt = $('#prompt').value.trim(); if (!prompt) return;
  const chatOut = $('#chatOut');
  if (chatOut && chatOut.querySelector('.empty')) chatOut.innerHTML = '';
  const agent = S.settings.defaultAgent || 'general';
  const provider = $('#prov').value;
  const model = ($('#model') && $('#model').value) || '';
  const allowTools = $('#allowTools').checked;
  S.chat.push({ kind: 'user', text: prompt }); paintMessage({ kind: 'user', text: prompt });
  $('#prompt').value = '';
  S.busy = true;
  const statusEl = paintMessage({ kind: 'meta', text: 'queued…' });
  try {
    const r = await api('/api/chat', { method: 'POST', body: { agent, prompt, provider, model: model || null, allowTools } });
    const task = r.task;
    S.activeTaskId = task.id;
    statusEl.textContent = 'working…';
    TASK_STATUS.set(task.id, statusEl);
    appendLogBox(task);
    refreshTasks();
    pollTask(task.id);
  } catch (e) {
    statusEl.textContent = 'error: ' + e.message;
    paintMessage({ kind: 'agent', text: 'Error: ' + e.message + (e.code ? ` [${e.code}]` : '') });
    if (e.code === 'FREE_CAPACITY_UNAVAILABLE' || e.code === 'DAILY_CAP' || e.code === 'MODEL_NOT_FREE') {
      paintMessage({ kind: 'meta', text: 'Hint: add a free provider key in Providers, or check Usage.' });
    }
  } finally { S.busy = false; }
}

function appendLogBox(task) {
  const out = $('#chatOut'); if (!out) return;
  const wrap = document.createElement('div');
  wrap.className = 'msg agent'; wrap.style.maxWidth = '100%';
  wrap.innerHTML = `<div class="small muted" style="margin-bottom:6px">execution log · <b>${esc(task.id)}</b> · <span data-state>${esc(task.state)}</span></div><div class="log" data-log></div>`;
  out.appendChild(wrap); out.scrollTop = out.scrollHeight;
  renderTaskSteps(wrap.querySelector('[data-log]'), task.steps || []);
}

function stepLine(s) {
  const d = s.detail || {};
  const msg = d.message || d.text || d.result || d.error || d.tool || d.state || JSON.stringify(d);
  return `<span class="t">${new Date(s.at).toLocaleTimeString()}</span> <span class="${esc(s.type)}">[${esc(s.type)}]</span> ${esc(String(msg)).slice(0, 400)}`;
}
function renderTaskSteps(el, steps) { if (el) el.innerHTML = steps.map(stepLine).join('\n'); el && (el.scrollTop = el.scrollHeight); }

// ---------------------------------------------------------------- agents
function viewAgents(main) {
  main.innerHTML = `<div class="card"><h2>Agents</h2><p class="muted small">Each agent has an explicit tool allowlist. Destructive tools require your approval.</p></div>` +
    S.agents.map((a) => `<div class="card"><div class="row"><span class="agent-avatar">${AGENT_ICONS[a.id] || ICONS.agents}</span><h2 style="margin:0">${esc(a.name)}</h2><div class="spacer"></div><span class="badge">${a.maxSteps} max steps</span></div>      <p class="muted small" style="margin:8px 0">${esc(a.description)}</p>
      <div class="chips">${a.tools.map((t) => `<span class="chip">${esc(t)}</span>`).join('')}</div>
      <div style="height:10px"></div>
      <button class="btn small primary" data-use="${esc(a.id)}">Use in chat</button></div>`).join('');
  main.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-use]'); if (!b) return;
    S.settings.defaultAgent = b.dataset.use; S.view = 'chat'; syncTabs(); renderView();
  });
}

// ---------------------------------------------------------------- tasks
function viewTasks(main) {
  main.innerHTML = `<div class="card"><h2>Task queue</h2><p class="muted small">${S.tasks.length} task(s). Tap to inspect, approve or cancel.</p>
    <button class="btn small" id="reloadTasks">Refresh</button></div>` +
    (S.tasks.length ? '' : `<div class="card muted">No tasks yet. Start one from Chat.</div>`) +
    S.tasks.map((t) => `<div class="card" data-task="${esc(t.id)}">
      <div class="row"><span class="badge ${t.state === 'succeeded' ? 'ok' : t.state === 'failed' ? 'bad' : t.state === 'awaiting_approval' ? 'warn' : ''}">${esc(t.state)}</span>
      <span class="muted small">${esc(t.agentName)} · ${esc(t.provider || 'auto')} · ${new Date(t.createdAt).toLocaleString()}</span></div>
      <p style="margin:8px 0 6px">${esc(t.prompt).slice(0, 240)}</p>
      <div class="log" data-steps></div>
      ${t.result ? `<div class="msg agent" style="margin-top:8px">${esc(t.result.text)}</div>` : ''}
      ${(t.plan && t.plan.length) ? `<div class="small muted" style="margin-top:8px">Plan: ${t.plan.map((s, i) => `${i + 1}. ${esc(s.agentName || s.agent)}`).join(' → ')}</div>` : ''}
      ${t.error ? `<div class="msg agent" style="border-color:#5a2530;margin-top:8px">Error: ${esc(t.error.code)}: ${esc(t.error.message)}</div>` : ''}
      ${(t.approvals || []).filter((a) => a.status === 'pending').map((a) => `<div class="warnbox" style="margin-top:8px">Approval needed: <b>${esc(a.tool)}</b> ${esc(JSON.stringify(a.args))}
        <div style="height:8px"></div><button class="btn small primary" data-approve="${esc(a.id)}">Approve</button> <button class="btn small danger" data-deny="${esc(a.id)}">Deny</button></div>`).join('')}
      <div style="height:8px"></div>
      ${['running', 'queued', 'planning'].includes(t.state) ? `<button class="btn small" data-pause="${esc(t.id)}">Pause</button> ` : ''}
      ${t.state === 'paused' ? `<button class="btn small primary" data-resume="${esc(t.id)}">Resume</button> ` : ''}
      <button class="btn small danger" data-cancel="${esc(t.id)}">Cancel</button>
    </div>`).join('');
  $$('[data-steps]', main).forEach((el, i) => renderTaskSteps(el, S.tasks[i].steps || []));
  $('#reloadTasks').addEventListener('click', () => refreshTasks(true));
  main.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-task]');
    try {
      if (e.target.dataset.approve) { await api(`/api/tasks/${t.dataset.task}/approve`, { method: 'POST', body: { approvalId: e.target.dataset.approve, decision: 'approve' } }); toast('Approved'); refreshTasks(true); }
      else if (e.target.dataset.deny) { await api(`/api/tasks/${t.dataset.task}/approve`, { method: 'POST', body: { approvalId: e.target.dataset.deny, decision: 'deny' } }); toast('Denied'); refreshTasks(true); }
      else if (e.target.dataset.cancel) { await api(`/api/tasks/${t.dataset.task}/cancel`, { method: 'POST' }); toast('Cancelled'); refreshTasks(true); }
      else if (e.target.dataset.pause) { await api(`/api/tasks/${t.dataset.task}/pause`, { method: 'POST' }); toast('Paused'); refreshTasks(true); }
      else if (e.target.dataset.resume) { await api(`/api/tasks/${t.dataset.task}/resume`, { method: 'POST' }); toast('Resumed'); refreshTasks(true); }
    } catch (err) { toast(err.message, true); }
  });
}
async function refreshTasks(rerender) {
  try { const r = await api('/api/tasks'); S.tasks = r.tasks; if (rerender && S.view === 'tasks') renderView(); } catch {}
}

// ---------------------------------------------------------------- logs
function viewLogs(main) {
  const t = S.tasks.find((x) => x.id === S.activeTaskId) || S.tasks[0];
  main.innerHTML = `<div class="card"><h2>Execution logs</h2>
    <select id="logTask">${S.tasks.map((x) => `<option value="${esc(x.id)}" ${t && x.id === t.id ? 'selected' : ''}>${esc(x.id)} · ${esc(x.agentName)} · ${esc(x.state)}</option>`).join('')}</select>
    <div style="height:10px"></div><div class="log" id="logBody" style="max-height:60vh"></div></div>`;
  const paint = () => { const id = $('#logTask').value; const task = S.tasks.find((x) => x.id === id); renderTaskSteps($('#logBody'), (task && task.steps) || []); };
  $('#logTask').addEventListener('change', paint); paint();
}

// ---------------------------------------------------------------- providers
function viewProviders(main) {
  main.innerHTML = `<div class="card"><h2>Providers (free-only)</h2>
    <div class="warnbox">Paid models are refused and there is <b>no paid fallback</b>. API keys stay server-side and are never sent to the app.</div></div>` +
    S.providers.map((p) => `<div class="card">
      <div class="row"><h2 style="margin:0">${esc(p.name)}</h2><div class="spacer"></div>
        <span class="badge ${p.configured ? 'ok' : ''}">${p.configured ? 'key set' : 'no key'}</span>
        <span class="badge ${p.verified ? 'ok' : 'warn'}">${p.verified ? 'verified free' : 'unverified'}</span></div>
      <p class="muted small" style="margin:8px 0">${esc(p.notes)}</p>
      <div class="kv"><span>free models</span><b>${p.freeModelCount}</b></div>
      <div class="kv"><span>enabled</span><b>${p.enabled ? 'yes' : 'no'}</b></div>
      <div class="kv"><span>last health</span><b>${p.lastHealth ? (p.lastHealth.ok ? 'ok ' + (p.lastHealth.latencyMs || 0) + 'ms' : 'fail: ' + esc(p.lastHealth.error || '')) : '—'}</b></div>
      <div class="row wrap" style="margin-top:10px">
        <button class="btn small" data-refresh="${esc(p.id)}">Discover models</button>
        <button class="btn small" data-health="${esc(p.id)}">Health check</button>
        <button class="btn small ${p.enabled ? 'danger' : 'primary'}" data-enable="${esc(p.id)}" data-val="${p.enabled ? '0' : '1'}">${p.enabled ? 'Disable' : 'Enable'}</button>
        <a class="btn small ghost" href="${esc(p.docsUrl)}" target="_blank" rel="noopener">docs</a>
      </div>
      <div class="row" style="margin-top:8px">
        <input data-key-input="${esc(p.id)}" type="password" autocomplete="off" placeholder="${p.configured ? 'key set — paste a new key to replace' : 'paste free API key'}" style="flex:1" />
        <button class="btn small primary" data-savekey="${esc(p.id)}">Save key</button>
      </div>
      ${p.id === 'omniroute' ? `<div class="row" style="margin-top:6px"><input data-base-input="omniroute" placeholder="OmniRoute base URL, e.g. http://127.0.0.1:20128/v1" style="flex:1" /><button class="btn small" data-savebase="omniroute">Save URL</button></div>
      <label style="margin-top:8px">Free model allowlist (one ID per line — only these are ever routed)</label>
      <textarea data-models-input="omniroute" placeholder="e.g. openai/gpt-oss-20b">${esc((p.freeModels || []).join('\n'))}</textarea>
      <div style="height:6px"></div><button class="btn small" data-savemodels="omniroute">Save allowlist</button>` : ''}
      <p class="muted small" style="margin-top:6px">Keys are stored server-side only (0600 file) and are never returned to the app.</p>
      <details style="margin-top:8px"><summary class="small muted">free model IDs (${p.freeModelCount})</summary>
        <div class="log" style="margin-top:8px;max-height:200px">${esc((p.freeModels || []).join('\n')) || 'none discovered yet'}</div></details>
    </div>`).join('');
  main.addEventListener('click', async (e) => {
    const r = e.target.dataset.refresh, h = e.target.dataset.health, en = e.target.dataset.enable;
    const sk = e.target.dataset.savekey, sb = e.target.dataset.savebase, sm = e.target.dataset.savemodels;
    if (!r && !h && !en && !sk && !sb && !sm) return; // ignore unrelated clicks
    try {
      if (sk) {
        const inp = main.querySelector(`[data-key-input="${sk}"]`);
        const val = (inp && inp.value || '').trim();
        if (!val) { toast('Enter an API key first', true); return; }
        await api(`/api/admin/providers/${sk}/secret`, { method: 'POST', body: { apiKey: val } });
        toast('Key saved server-side'); if (inp) inp.value = '';
      }
      if (sb) {
        const inp = main.querySelector('[data-base-input="omniroute"]');
        const val = (inp && inp.value || '').trim();
        if (!val) { toast('Enter a base URL', true); return; }
        await api('/api/admin/providers/omniroute/secret', { method: 'POST', body: { baseUrl: val } });
        toast('OmniRoute URL saved');
      }
      if (sm) {
        const ta = main.querySelector('[data-models-input="omniroute"]');
        const models = (ta && ta.value || '').split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
        await api('/api/admin/providers/omniroute/secret', { method: 'POST', body: { models } });
        toast(`Allowlist saved (${models.length} model IDs)`);
      }
      if (r) { toast('Discovering…'); await api(`/api/providers/${r}/refresh`, { method: 'POST' }); toast('Models refreshed'); }
      if (h) { const res = await api(`/api/providers/${h}/health`, { method: 'POST' }); toast(res.health.ok ? 'Healthy (' + (res.health.latencyMs || 0) + 'ms)' : 'Health: ' + (res.health.error || 'fail'), !res.health.ok); }
      if (en) { await api(`/api/providers/${en}/enable`, { method: 'POST', body: { enabled: e.target.dataset.val === '1' } }); toast('Updated'); }
      await loadProviders(); renderView();
    } catch (err) { toast(err.message, true); }
  });
}

// ---------------------------------------------------------------- memory
function viewMemory(main) {
  main.innerHTML = `<div class="card"><h2>Memory</h2><p class="muted small">Private to your account. Agents can read/write memory; deletion needs approval in tools.</p>
    <label>Key</label><input id="mk" placeholder="e.g. timezone" />
    <label>Value</label><textarea id="mv" placeholder="e.g. CET, prefers concise answers"></textarea>
    <label>Category</label><select id="mcat">
      <option value="general">general</option><option value="preference">preference</option><option value="project">project</option>
      <option value="instruction">instruction</option><option value="knowledge">knowledge</option><option value="summary">summary</option>
    </select>
    <div style="height:10px"></div><button class="btn primary" id="mAdd">Save memory</button></div>
    <div class="card"><h2>Stored (${S.memory.length})</h2>${S.memory.length ? '' : '<p class="muted small">Empty.</p>'}</div>` +
    S.memory.map((m) => `<div class="card"><div class="row"><b>${esc(m.key)}</b><div class="spacer"></div><button class="btn small danger" data-del="${esc(m.id)}">Delete</button></div>
      <p class="small" style="white-space:pre-wrap;margin:6px 0 0">${esc(m.value)}</p></div>`).join('');
  $('#mAdd').addEventListener('click', async () => {
    try { await api('/api/memory', { method: 'POST', body: { key: $('#mk').value || 'note', value: $('#mv').value, category: $('#mcat') ? $('#mcat').value : 'general' } }); toast('Saved'); await loadMemory(); renderView(); }
    catch (e) { toast(e.message, true); }
  });
  main.addEventListener('click', async (e) => {
    const d = e.target.dataset.del; if (!d) return;
    try { await api('/api/memory/' + d, { method: 'DELETE' }); toast('Deleted'); await loadMemory(); renderView(); } catch (err) { toast(err.message, true); }
  });
}

// ---------------------------------------------------------------- usage
function viewUsage(main) {
  const u = S.usage?.summary || {};
  const pct = u.dailyRequestCap ? Math.min(100, Math.round((u.todayRequests / u.dailyRequestCap) * 100)) : 0;
  main.innerHTML = `<div class="card"><h2>Usage & quota</h2>
    <div class="kv"><span>Requests total</span><b>${u.totalRequests || 0}</b></div>
    <div class="kv"><span>Today</span><b>${u.todayRequests || 0} / ${u.dailyRequestCap || 0}</b></div>
    <div class="kv"><span>Errors</span><b>${u.errors || 0}</b></div>
    <div class="kv"><span>Tokens in / out</span><b>${u.totalInputTokens || 0} / ${u.totalOutputTokens || 0}</b></div>
    <div style="height:10px"></div><div class="bar"><i style="width:${pct}%"></i></div>
    <p class="muted small" style="margin-top:6px">${u.dailyRemaining || 0} requests left today (local cap protects free quota).</p></div>
    <div class="card"><h2>By provider</h2>${Object.entries(u.byProvider || {}).map(([k, v]) => `<div class="kv"><span>${esc(k)}</span><b>${v.requests} req · ${v.inputTokens + v.outputTokens} tok · ${v.errors} err</b></div>`).join('') || '<p class="muted small">No usage yet.</p>'}</div>
    <div class="card"><h2>Recent calls</h2><div class="log">${(S.usage?.recent || []).map((r) => `${new Date(r.createdAt).toLocaleTimeString()} ${r.ok ? 'ok' : 'err'} ${esc(r.provider)}/${esc(r.model)} ${r.inputTokens}+${r.outputTokens}tok ${r.latencyMs}ms`).join('\n') || 'none'}</div></div>`;
}

// ---------------------------------------------------------------- settings
function viewSettings(main) {
  const s = S.settings;
  main.innerHTML = `<div class="card"><h2>Settings</h2>
    <label>Default agent</label><select id="sAgent">${S.agents.map((a) => `<option ${a.id === s.defaultAgent ? 'selected' : ''} value="${esc(a.id)}">${esc(a.name)}</option>`).join('')}</select>
    <label>Daily request cap (local guard)</label><input id="sCap" type="number" min="1" max="1000" value="${s.dailyRequestCap}">
    <label class="row" style="margin-top:10px"><input type="checkbox" id="sMem" ${s.memoryEnabled ? 'checked' : ''} style="width:auto"> use memory context in prompts</label>
    <div style="height:12px"></div><button class="btn primary" id="sSave">Save</button></div>
    <div class="card"><h2>Account</h2><div class="kv"><span>user</span><b>${esc(S.user?.username)}</b></div><div class="kv"><span>role</span><b>${esc(S.user?.role)}</b></div>
    <p class="muted small">Sessions are hardened (HttpOnly, SameSite, CSRF double-submit). Sign out to end this session.</p></div>`;
  $('#sSave').addEventListener('click', async () => {
    try { const r = await api('/api/settings', { method: 'POST', body: { defaultAgent: $('#sAgent').value, dailyRequestCap: Number($('#sCap').value), memoryEnabled: $('#sMem').checked } }); S.settings = r.settings; toast('Saved'); }
    catch (e) { toast(e.message, true); }
  });
}

// ---------------------------------------------------------------- audit/admin
function viewAdmin(main) {
  main.innerHTML = `<div class="card"><h2>Audit log</h2><p class="muted small">Append-only trail of security-relevant actions for this account.</p>
    <div class="log" style="max-height:60vh">${S.audit.map((a) => `${new Date(a.ts).toLocaleTimeString()} ${esc(a.action)} ${esc(JSON.stringify(a.detail))}`).join('\n') || 'none'}</div></div>
    <div class="card"><h2>Tools &amp; permissions</h2>${S.tools.map((t) => `<div class="kv"><span>${esc(t.name)} · L${t.level}${t.requiresApproval ? ' (approval)' : ''}</span><b>${t.disabled ? 'disabled' : esc((t.permissions || []).join(','))}</b></div>`).join('')}</div>`;
}

function syncTabs() { $$('#tabs button').forEach((x) => x.classList.toggle('active', x.dataset.view === S.view)); }

// ---------------------------------------------------------------- assistant
function viewAssistant(main) {
  main.innerHTML = `<div class="card"><h2>Personal Assistant</h2><p class="muted small">Loading…</p></div>`;
  api('/api/assistant').then((d) => paintAssistant(main, d)).catch((e) => {
    main.innerHTML = `<div class="card"><h2>Personal Assistant</h2><div class="warnbox">${esc(e.message)}</div></div>`;
  });
}

function paintAssistant(main, d) {
  const s = d.settings, st = d.status || {};
  const tc = st.threecx || {};
  const badge = (ok, label) => `<span class="badge ${ok ? 'ok' : 'bad'}">${esc(label)}</span>`;
  const openCount = (d.tasks || []).filter((t) => t.status === 'open').length;
  main.innerHTML = `
    <div class="card"><div class="row"><h2 style="margin:0">Personal Assistant</h2><div class="spacer"></div>${badge(s.enabled, 'authorized')} ${badge(tc.configured, '3cx')} ${badge(st.callsReady, 'calls ready')}</div>
      <p class="muted small">Admin-only. Telephony is <b>3CX only</b>. Briefings are always saved in-app; a 3CX call is placed only when calls are enabled and the destination is confirmed.</p>
      ${s.enabled
        ? `<button class="btn small danger" id="pa_deactivate">Deactivate</button>`
        : `<label>Type: ACTIVATE PERSONAL ASSISTANT</label><input id="pa_confirm" placeholder="ACTIVATE PERSONAL ASSISTANT">
           <div style="height:8px"></div><button class="btn primary" id="pa_activate">Activate</button>`}
    </div>

    <div class="card"><h2>Settings</h2>
      <div class="grid two">
        <div><label>Destination (3CX extension or number)</label><input id="pa_dest" placeholder="${esc(s.destinationNumber || 'e.g. 1001')}"></div>
        <div><label>Timezone</label><input id="pa_tz" value="${esc(s.schedule.timezone)}"></div>
        <div><label>Morning briefing</label><input id="pa_brief" value="${esc(s.schedule.briefing)}"></div>
        <div><label>Evening review</label><input id="pa_evening" value="${esc(s.schedule.evening)}"></div>
        <div><label>Follow-up</label><input id="pa_follow" value="${esc(s.schedule.followUp)}"></div>
        <div><label>Quiet hours</label><div class="row"><input id="pa_qs" value="${esc(s.quietHours.start)}"><input id="pa_qe" value="${esc(s.quietHours.end)}"></div></div>
        <div><label>Language</label><select id="pa_lang">${['en-US', 'fr-FR', 'ar-SA'].map(function (l) { return '<option value="' + l + '"' + (l === s.language ? ' selected' : '') + '>' + l + '</option>'; }).join('')}</select></div>
        <div><label>Max call seconds</label><input id="pa_max" type="number" value="${s.maxCallSeconds}"></div>
      </div>
      <label class="row" style="margin-top:10px"><input type="checkbox" id="pa_calls" ${s.callsEnabled ? 'checked' : ''} style="width:auto"> enable outbound 3CX calls</label>
      <label class="row"><input type="checkbox" id="pa_confirmdest" style="width:auto"> I confirm this destination is mine (3CX extension/number)</label>
      <div style="height:10px"></div><button class="btn primary" id="pa_save">Save settings</button>
    </div>

    <div class="card"><h2>Actions</h2>
      <div class="row wrap">
        <button class="btn small" id="pa_preview">Preview briefing</button>
        <button class="btn small" id="pa_sendbrief">Send briefing now</button>
        <button class="btn small primary" id="pa_call">Call me now via 3CX</button>
      </div>
      <div id="pa_out" class="msg agent hidden" style="margin-top:10px"></div>
    </div>

    <div class="card"><h2>Tasks (${openCount} open)</h2>
      <div class="row"><input id="pa_title" placeholder="Add a task…"><button class="btn small primary" id="pa_add">Add</button></div>
      <div style="height:8px"></div>
      ${(d.tasks || []).slice(0, 12).map(function (t) {
        return '<div class="kv"><span>' + esc(t.title) + (t.status !== 'open' ? ' <span class="badge">' + esc(t.status) + '</span>' : '') + '</span>' +
          (t.status === 'open' ? '<button class="btn small" data-done="' + esc(t.id) + '">Done</button>' : '') + '</div>';
      }).join('') || '<p class="muted small">No tasks yet.</p>'}
    </div>

    <div class="card"><h2>In-app messages</h2><div class="log" style="max-height:240px">${(d.messages || []).slice(0, 20).map(function (m) {
      return esc(m.channel) + ' ' + esc(String(m.body).slice(0, 160));
    }).join('\n') || 'none'}</div></div>

    <div class="card"><h2>Calls</h2>${(d.calls || []).length ? (d.calls || []).map(function (c) {
      return '<div class="kv"><span>' + esc(c.status) + ' · ' + esc(c.reason || '') + '</span><b>' + esc(c.provider || '3cx') + '</b></div>';
    }).join('') : '<p class="muted small">No calls.</p>'}</div>
  `;
  wireAssistant(main);
}

function wireAssistant(main) {
  const val = (id) => { const el = $('#' + id); return el ? String(el.value).trim() : ''; };
  const reload = async () => { try { paintAssistant(main, await api('/api/assistant')); } catch (e) { toast(e.message, true); } };
  const show = (text) => { const o = $('#pa_out'); if (o) { o.classList.remove('hidden'); o.textContent = text; } };
  const on = (id, fn) => { const el = $('#' + id); if (el) el.addEventListener('click', fn); };

  on('pa_activate', async () => {
    try { await api('/api/assistant/authorize', { method: 'POST', body: { confirm: val('pa_confirm') } }); toast('Assistant activated'); reload(); }
    catch (e) { toast(e.message, true); }
  });
  on('pa_deactivate', async () => {
    try { await api('/api/assistant/deactivate', { method: 'POST' }); toast('Deactivated'); reload(); } catch (e) { toast(e.message, true); }
  });
  on('pa_save', async () => {
    const body = {
      callsEnabled: $('#pa_calls').checked,
      schedule: { timezone: val('pa_tz'), briefing: val('pa_brief'), evening: val('pa_evening'), followUp: val('pa_follow') },
      quietHours: { start: val('pa_qs'), end: val('pa_qe') },
      language: $('#pa_lang').value,
      maxCallSeconds: Number(val('pa_max')),
    };
    if (val('pa_dest')) body.destinationNumber = val('pa_dest');
    if ($('#pa_confirmdest').checked) body.confirmDestination = true;
    try { await api('/api/assistant/settings', { method: 'POST', body }); toast('Settings saved'); reload(); }
    catch (e) { toast(e.message, true); }
  });
  on('pa_preview', async () => {
    try { const r = await api('/api/assistant/briefing', { method: 'POST', body: { kind: 'morning', deliver: false } }); show(r.text); }
    catch (e) { toast(e.message, true); }
  });
  on('pa_sendbrief', async () => {
    try { const r = await api('/api/assistant/briefing', { method: 'POST', body: { kind: 'morning', deliver: true } }); show(`Delivered via ${r.channel}: ${r.text}`); reload(); }
    catch (e) { toast(e.message, true); }
  });
  on('pa_call', async () => {
    if (!confirm('Place an outbound call through 3CX now?')) return;
    try { await api('/api/assistant/call', { method: 'POST', body: { confirm: true, reason: 'manual-test' } }); toast('Call requested via 3CX'); reload(); }
    catch (e) { toast(e.message, true); }
  });
  on('pa_add', async () => {
    const title = val('pa_title'); if (!title) return;
    try { await api('/api/assistant/tasks', { method: 'POST', body: { title } }); toast('Task added'); reload(); }
    catch (e) { toast(e.message, true); }
  });
  main.onclick = async (e) => {
    const id = e.target.dataset.done; if (!id) return;
    try { await api('/api/assistant/tasks/' + id, { method: 'PATCH', body: { status: 'done' } }); toast('Done'); reload(); }
    catch (err) { toast(err.message, true); }
  };
}

// ---------------------------------------------------------------- 3CX
function viewThreeCx(main) {
  main.innerHTML = `<div class="card"><h2>3CX</h2><p class="muted small">Loading…</p></div>`;
  api('/api/threecx/config').then((c) => paintThreeCx(main, c)).catch((e) => {
    main.innerHTML = `<div class="card"><h2>3CX</h2><div class="warnbox">${esc(e.message)}</div></div>`;
  });
}

function paintThreeCx(main, c) {
  const cfg = c.config || {};
  main.innerHTML = `
    <div class="card"><h2>3CX service</h2>
      <p class="muted small">NEXA is a <b>control-plane client</b> of your 3CX PBX: test connectivity, list users, place a call to an extension, read the call log. 3CX cannot run inside Termux — see <code>docs/THREECX.md</code>. Endpoint paths differ by edition; the token/client-credentials endpoint is <code>/connect/token</code>.</p>
      <div class="row wrap" style="margin-top:6px">
        <span class="badge ${cfg.configured ? 'ok' : 'bad'}">${cfg.configured ? 'configured' : 'not configured'}</span>
        <span class="badge">${esc(cfg.baseUrl || 'no URL')}</span>
        <span class="badge ${(cfg.hasApiToken || cfg.hasClientCredentials) ? 'ok' : 'bad'}">${cfg.hasApiToken ? 'bearer' : (cfg.hasClientCredentials ? 'client-credentials' : 'no auth')}</span>
      </div>
    </div>

    <div class="card"><h2>Settings</h2>
      <label>3CX base URL (https)</label><input id="tc_url" value="${esc(cfg.baseUrl || '')}" placeholder="https://3cx.example.com">
      <label>API token (bearer)</label><input id="tc_token" type="password" autocomplete="off" placeholder="${cfg.hasApiToken ? 'token set — paste to replace' : 'paste token (or use client credentials)'}">
      <label>Client ID (client-credentials)</label><input id="tc_cid" placeholder="${cfg.hasClientCredentials ? 'set' : ''}">
      <label>Client secret</label><input id="tc_secret" type="password" autocomplete="off" placeholder="••••">
      <label>Department (optional)</label><input id="tc_dept" value="${esc(cfg.department || '')}">
      <label>Timeout (seconds)</label><input id="tc_timeout" type="number" min="1" max="300" value="${Number(cfg.timeoutSeconds) || 30}">
      <label class="row" style="margin-top:8px"><input type="checkbox" id="tc_insecure" ${cfg.allowInsecureLocalhost ? 'checked' : ''} style="width:auto"> allow plain HTTP for localhost only (development)</label>
      <p class="muted small">HTTPS is required for non-localhost hosts. Credentials are stored server-side (0600) and never returned.</p>
      <div class="row wrap"><button class="btn small" id="tc_test">Test connection</button><button class="btn small" id="tc_save">Save</button><button class="btn small" id="tc_users">List users</button><button class="btn small" id="tc_log">Call log</button></div>
      <div id="tc_out" class="small muted" style="margin-top:6px"></div>
    </div>

    <div class="card"><h2>Place a call</h2>
      <div class="row"><input id="tc_ext" placeholder="extension to ring (e.g. 1001)"><button class="btn small primary" id="tc_call">Call</button></div>
      <p class="muted small">Requires your 3CX edition to expose the call-control API.</p>
    </div>

    <div class="card"><h2>Result</h2><div id="tc_result" class="log" style="max-height:320px">—</div></div>
  `;
  wireThreeCx(main);
}

function wireThreeCx(main) {
  const val = (id) => { const el = $('#' + id); return el ? String(el.value).trim() : ''; };
  const result = (t) => { const el = $('#tc_result'); if (el) el.textContent = typeof t === 'string' ? t : JSON.stringify(t, null, 2); };
  const on = (id, fn) => { const el = $('#' + id); if (el) el.addEventListener('click', fn); };

  on('tc_save', async () => {
    const body = { baseUrl: val('tc_url'), department: val('tc_dept'), timeoutSeconds: Number(val('tc_timeout')), allowInsecureLocalhost: $('#tc_insecure').checked };
    if (val('tc_token')) body.apiToken = val('tc_token');
    if (val('tc_cid')) body.clientId = val('tc_cid');
    if (val('tc_secret')) body.clientSecret = val('tc_secret');
    try { await api('/api/threecx/config', { method: 'POST', body }); toast('3CX settings saved'); viewThreeCx(main); }
    catch (e) { $('#tc_out').textContent = e.message; toast(e.message, true); }
  });
  on('tc_test', async () => {
    $('#tc_out').textContent = 'Testing…';
    try { const r = await api('/api/threecx/test', { method: 'POST' }); $('#tc_out').textContent = `OK · ${r.result.userCount ?? '?'} user(s)` + (r.result.requestId ? ` · req ${r.result.requestId}` : ''); }
    catch (e) { $('#tc_out').textContent = 'Failed: ' + e.message; }
  });
  on('tc_users', async () => {
    try { result(await api('/api/threecx/users')); } catch (e) { result('Error: ' + e.message); }
  });
  on('tc_log', async () => {
    try { result(await api('/api/threecx/calls')); } catch (e) { result('Error: ' + e.message); }
  });
  on('tc_call', async () => {
    const ext = val('tc_ext'); if (!ext) { toast('Enter an extension', true); return; }
    if (!confirm('Ask 3CX to ring extension ' + ext + '?')) return;
    try { result(await api('/api/threecx/call', { method: 'POST', body: { extension: ext } })); toast('Call requested'); }
    catch (e) { result('Error: ' + e.message); toast(e.message, true); }
  });
}

// ---------------------------------------------------------------- ARTEX
function viewArtex(main) {
  main.innerHTML = `<div class="card"><h2>ARTEX</h2><p class="muted small">Loading…</p></div>`;
  Promise.all([
    api('/api/artex/config').catch((e) => ({ error: e.message, config: null })),
    api('/api/artex/tasks').catch((e) => ({ tasks: [], error: e.message })),
    api('/api/artex/findings').catch((e) => ({ findings: [], error: e.message })),
  ]).then(([cfg, tf, ff]) => paintArtex(main, cfg, tf, ff));
}

function paintArtex(main, cfg, tf, ff) {
  const c = cfg.config || {};
  const tasks = tf.tasks || [];
  const findings = ff.findings || [];
  const esc2 = esc;
  main.innerHTML = `
    <div class="card"><h2>ARTEX — external service</h2>
      <p class="muted small">NEXA is only a <b>client</b> of your self-hosted ARTEX. It creates tasks, reads status/findings, and requests retests. No exploitation logic lives here.</p>
      ${cfg.error ? `<div class="warnbox">${esc2(cfg.error)}</div>` : ''}
      <div class="row wrap" style="margin-top:6px">
        <span class="badge ${c.configured ? 'ok' : 'bad'}">${c.configured ? 'configured' : 'not configured'}</span>
        <span class="badge">${esc2(c.baseUrl || 'no URL')}</span>
        <span class="badge ${c.hasToken ? 'ok' : 'bad'}">${c.hasToken ? 'token set' : 'no token'}</span>
      </div>
    </div>

    <div class="card"><h2>Settings</h2>
      <label>Server base URL (https)</label><input id="ax_url" placeholder="https://artex.example.com" value="${esc2(c.baseUrl || '')}">
      <label>API token (bearer)</label><input id="ax_token" type="password" autocomplete="off" placeholder="${c.hasToken ? 'token set — paste to replace' : 'paste token'}">
      <label>Timeout (seconds)</label><input id="ax_timeout" type="number" min="1" max="300" value="${Number(c.timeoutSeconds) || 30}">
      <label class="row" style="margin-top:8px"><input type="checkbox" id="ax_insecure" ${c.allowInsecureLocalhost ? 'checked' : ''} style="width:auto"> allow plain HTTP for localhost only (development)</label>
      <p class="muted small">HTTPS is required for non-localhost hosts. The token is stored server-side (0600) and never returned to the app.</p>
      <div class="row wrap"><button class="btn small" id="ax_test">Test connection</button><button class="btn small primary" id="ax_save">Save</button></div>
      <div id="ax_cfgout" class="small muted" style="margin-top:6px"></div>
    </div>

    <div class="card"><h2>Tasks (${tasks.length})</h2>
      <label>New task name</label><input id="ax_name" placeholder="e.g. weekly-external-scan">
      <label>Authorized target</label><input id="ax_target" placeholder="e.g. app.example.com (owned by you / written authorization)">
      <label class="row" style="margin-top:8px"><input type="checkbox" id="ax_auth" style="width:auto"> I confirm this target is owned by me or covered by written authorization</label>
      <div style="height:8px"></div><button class="btn small primary" id="ax_create">Create task</button>
      <div style="height:10px"></div>
      ${tasks.length ? tasks.map((t) => `<div class="kv"><span>${esc2(t.name || '(unnamed)')} · <span class="muted">${esc2(t.target || '')}</span> ${t.id ? '<span class="badge">' + esc2(t.id) + '</span>' : ''}</span>
        <span class="row"><span class="badge">${esc2(t.status || '?')}</span>
        <button class="btn small" data-cov="${esc2(t.id)}">Coverage</button>
        <button class="btn small" data-out="${esc2(t.id)}">Outcome</button>
        <button class="btn small" data-pause="${esc2(t.id)}">Pause</button>
        <button class="btn small danger" data-del="${esc2(t.id)}">Delete</button></span></div>`).join('') : '<p class="muted small">No tasks.</p>'}
    </div>

    <div class="card"><h2>Findings (${findings.length})</h2>
      ${findings.length ? findings.map((f) => `<div class="kv"><span>${esc2(f.title || '(untitled)')} ${f.id ? '<span class="badge">' + esc2(f.id) + '</span>' : ''}</span>
        <span class="row"><span class="badge ${/crit|high/i.test(f.severity || '') ? 'bad' : ''}">${esc2(f.severity || '?')}</span>
        <span class="badge">${esc2(f.status || '?')}</span>
        <select data-fsev="${esc2(f.id)}" style="max-width:150px">
          ${['open', 'triaged', 'in_progress', 'fixed', 'false_positive'].map((s) => '<option value="' + s + '"' + (s === f.status ? ' selected' : '') + '>' + s + '</option>').join('')}
        </select>
        <button class="btn small" data-fupdate="${esc2(f.id)}">Update</button>
        <button class="btn small primary" data-retest="${esc2(f.id)}">Retest</button></span></div>`).join('') : '<p class="muted small">No findings.</p>'}
    </div>

    <div class="card"><h2>Result</h2><div id="ax_out" class="log" style="max-height:340px">—</div></div>
  `;
  wireArtex(main);
}

function wireArtex(main) {
  const val = (id) => { const el = $('#' + id); return el ? String(el.value).trim() : ''; };
  const reload = () => viewArtex(main);
  const out = (t) => { const o = $('#ax_out'); if (o) o.textContent = typeof t === 'string' ? t : JSON.stringify(t, null, 2); };
  const on = (id, fn) => { const el = $('#' + id); if (el) el.addEventListener('click', fn); };

  on('ax_save', async () => {
    const body = { baseUrl: val('ax_url'), timeoutSeconds: Number(val('ax_timeout')), allowInsecureLocalhost: $('#ax_insecure').checked };
    if (val('ax_token')) body.apiToken = val('ax_token');
    try { await api('/api/artex/config', { method: 'POST', body }); toast('ARTEX settings saved'); reload(); }
    catch (e) { $('#ax_cfgout').textContent = e.message; toast(e.message, true); }
  });
  on('ax_test', async () => {
    $('#ax_cfgout').textContent = 'Testing…';
    try { const r = await api('/api/artex/test', { method: 'POST' }); $('#ax_cfgout').textContent = `OK · ${r.result.taskCount} task(s) visible` + (r.result.requestId ? ` · req ${r.result.requestId}` : ''); }
    catch (e) { $('#ax_cfgout').textContent = 'Failed: ' + e.message; }
  });
  on('ax_create', async () => {
    if (val('ax_name') && !$('#ax_auth').checked) { toast('Tick the authorization confirmation first', true); return; }
    if (!confirm('Create this ARTEX task? Confirm the target is owned by you or covered by written authorization.')) return;
    try {
      const r = await api('/api/artex/tasks', { method: 'POST', body: { name: val('ax_name'), target: val('ax_target'), authorized: true } });
      out({ created: r.task }); toast('Task created'); reload();
    } catch (e) { toast(e.message, true); out(e.message); }
  });

  main.onclick = async (e) => {
    const d = e.target.dataset;
    try {
      if (d.pause) { await api('/api/artex/tasks/' + d.pause + '/pause', { method: 'POST' }); toast('Paused'); reload(); }
      else if (d.del) { if (confirm('Delete this ARTEX task?')) { await api('/api/artex/tasks/' + d.del, { method: 'DELETE' }); toast('Deleted'); reload(); } }
      else if (d.cov) { out(await api('/api/artex/tasks/' + d.cov + '/coverage')); }
      else if (d.out) { out(await api('/api/artex/tasks/' + d.out + '/outcome')); }
      else if (d.retest) { await api('/api/artex/findings/' + d.retest + '/retest', { method: 'POST' }); toast('Retest requested'); reload(); }
      else if (d.fupdate) {
        const sel = main.querySelector('[data-fsev="' + d.fupdate + '"]');
        await api('/api/artex/findings/' + d.fupdate, { method: 'PATCH', body: { fields: { status: sel.value } } });
        toast('Finding updated'); reload();
      }
    } catch (err) { toast(err.message, true); }
  };
}

// ---------------------------------------------------------------- CRM
function viewCrm(main) {
  main.innerHTML = `<div class="card"><h2>CRM</h2><p class="muted small">Loading…</p></div>`;
  Promise.all([
    api('/api/crm').catch((e) => ({ contacts: [], error: e.message })),
    api('/api/crm/meta').catch(() => ({})),
    api('/api/crm/lookups').catch(() => ({ lookups: [] })),
  ]).then(([list, meta, lk]) => paintCrm(main, list, meta, lk));
}
function paintCrm(main, list, meta, lk) {
  const contacts = list.contacts || [];
  const lookups = (lk && lk.lookups) || [];
  const q = (S.crmQuery || '');
  main.innerHTML = `
    <div class="card"><h2>CRM — contacts &amp; leads</h2>
      <p class="muted small">Local, free, per-user. Agents can search (L1) and upsert (L2); deletion needs approval (L3).</p>
      ${list.error ? `<div class="warnbox">${esc(list.error)}</div>` : ''}
      <div class="row wrap" style="margin-top:8px">
        <input id="crm_q" placeholder="Search name / company / phone…" value="${esc(q)}" style="flex:1">
        <button class="btn small" id="crm_find">Search</button>
        <span class="badge">${contacts.length} shown</span>
      </div>
    </div>

    <div class="card"><h2>Add contact</h2>
      <div class="grid two">
        <div><label>Name</label><input id="crm_name" placeholder="Full name"></div>
        <div><label>Company</label><input id="crm_company"></div>
        <div><label>Phone</label><input id="crm_phone" placeholder="+33…"></div>
        <div><label>Email</label><input id="crm_email"></div>
        <div><label>Stage</label><select id="crm_stage"><option>lead</option><option>contact</option><option>customer</option><option>partner</option><option>other</option></select></div>
        <div><label>Tags (comma)</label><input id="crm_tags" placeholder="caller,vip"></div>
      </div>
      <div style="height:10px"></div><button class="btn primary" id="crm_add">Save contact</button>
    </div>

    <div class="card"><h2>3CX inbound-call lookup</h2>
      <p class="muted small">Add this as a <b>custom CRM template</b> in 3CX (Integrations → CRM) so inbound calls show the caller's name. Token-protected.</p>
      <div class="kv"><span>Lookup URL</span><b>${esc(meta.lookupUrl || '')}</b></div>
      <div class="kv"><span>Token</span><b>${esc(meta.token || '')}</b></div>
      <div class="log" style="margin-top:6px">${esc(meta.sample || '')}</div>
      <p class="muted small">3CX request URL: <code>${esc(meta.lookupUrl || '')}?phone=%CallerNumber%&amp;token=${esc(meta.token || '')}</code> → JSON fields: <code>displayName</code>, <code>name</code>, <code>company</code>, <code>email</code>, <code>stage</code>.</p>
      <div class="row wrap" style="margin-top:8px"><input id="crm_tphone" placeholder="+33612345678" style="flex:1"><button class="btn small primary" id="crm_test">Test lookup</button></div>
      <div id="crm_testout" class="small muted" style="margin-top:6px"></div>
    </div>

    <div class="card"><h2>Recent 3CX lookups (${lookups.length})</h2>
      ${lookups.length ? lookups.map((l) => `<div class="kv"><span>${esc(l.at || '')} · ${esc(l.phone || '')} · ${l.ok ? (l.found ? 'matched ' + esc(l.name || '') : 'no match') : 'rejected (' + esc(l.reason || '') + ')'}</span><b>${esc(l.ip || '')}</b></div>`).join('') : '<p class="muted small">No lookups yet. 3CX calls this URL on an inbound call.</p>'}
    </div>

    <div class="card"><h2>Contacts (${contacts.length})</h2>
      ${contacts.length ? contacts.map((c) => `<div class="kv"><span>${esc(c.name || '(no name)')} · <span class="muted">${esc(c.company || '')} ${esc(c.phone || '')}</span> <span class="badge">${esc(c.stage || '')}</span>${(c.tags || []).map((t) => ' <span class="badge">' + esc(t) + '</span>').join('')}</span>
        <span class="row"><button class="btn small" data-note="${esc(c.id)}">Note</button><button class="btn small danger" data-cdel="${esc(c.id)}">Delete</button></span></div>`).join('') : '<p class="muted small">No contacts yet.</p>'}
    </div>
    <div class="card hidden" id="crm_notes"></div>`;
  wireCrm(main);
}
function wireCrm(main) {
  const val = (id) => { const el = $('#' + id); return el ? String(el.value).trim() : ''; };
  const reload = () => viewCrm(main);
  const on = (id, fn) => { const el = $('#' + id); if (el) el.addEventListener('click', fn); };
  on('crm_find', () => { S.crmQuery = val('crm_q'); reload(); });
  on('crm_add', async () => {
    if (!val('crm_name')) { toast('Name is required', true); return; }
    try {
      await api('/api/crm', { method: 'POST', body: { name: val('crm_name'), company: val('crm_company'), phone: val('crm_phone'), email: val('crm_email'), stage: $('#crm_stage').value, tags: val('crm_tags').split(',').map((s) => s.trim()).filter(Boolean) } });
      toast('Contact saved'); S.crmQuery = ''; reload();
    } catch (e) { toast(e.message, true); }
  });
  on('crm_test', async () => {
    const out = $('#crm_testout'); if (out) out.textContent = 'testing…';
    try {
      const u = new URL(meta.lookupUrl); u.searchParams.set('phone', val('crm_tphone')); u.searchParams.set('token', meta.token);
      const r = await fetch(u.toString()); const j = await r.json();
      if (out) out.textContent = 'HTTP ' + r.status + ' · ' + JSON.stringify(j);
      viewCrm(main);
    } catch (e) { if (out) out.textContent = 'error: ' + e.message; }
  });
  main.onclick = async (e) => {
    const d = e.target.dataset;
    try {
      if (d.note) {
        const text = prompt('Note for this contact:'); if (!text) return;
        await api('/api/crm/' + d.note + '/notes', { method: 'POST', body: { text } });
        toast('Note added'); reload();
      } else if (d.cdel) {
        if (!confirm('Delete this contact?')) return;
        await api('/api/crm/' + d.cdel, { method: 'DELETE' }); toast('Deleted'); reload();
      }
    } catch (err) { toast(err.message, true); }
  };
}

// ---------------------------------------------------------------- SSE + loaders
function connectSSE() {
  try {
    const es = new EventSource('/api/events');
    es.addEventListener('task', (ev) => {
      let p; try { p = JSON.parse(ev.data); } catch { return; }
      const task = S.tasks.find((t) => t.id === p.taskId);
      if (task) {
        if (p.type === 'state') task.state = p.detail.state;
        if (p.type === 'thinking' || p.type === 'output' || p.type === 'tool_result' || p.type === 'error' || p.type === 'retry' || p.type === 'approval_required' || p.type === 'tool_denied' || p.type === 'tool_error') {
          task.steps = task.steps || []; task.steps.push({ n: p.detail.step || task.steps.length + 1, type: p.type, detail: p.detail, at: p.ts });
        }
      }
      // live chat log box
      const boxes = $$('#chatOut [data-log]');
      const box = boxes[boxes.length - 1];
      if (box && S.activeTaskId === p.taskId && p.type !== 'state' && p.type !== 'usage') {
        box.innerHTML += '\n' + stepLine({ type: p.type, detail: p.detail, at: p.ts });
        box.scrollTop = box.scrollHeight;
        const stateEl = box.parentElement.querySelector('[data-state]');
        if (stateEl) stateEl.textContent = task ? task.state : '';
      }
      if (p.type === 'result' && p.detail && p.detail.text) finishTask(p.taskId, { text: p.detail.text });
      if (p.type === 'state' && p.detail.state === 'awaiting_approval') toast('Approval required — open Tasks');
      if (p.type === 'state' && ['succeeded', 'failed', 'cancelled'].includes(p.detail.state)) finishTask(p.taskId);
      if (p.type === 'state' && S.view === 'tasks') refreshTasks(true);
    });
  } catch {}
}

async function loadProviders() { try { S.providers = (await api('/api/providers')).providers; } catch {} updateFreePill(); }
async function loadMemory() { try { S.memory = (await api('/api/memory')).memory; } catch {} }
async function loadUsage() { try { S.usage = await api('/api/usage'); } catch {} }
async function loadAudit() { try { S.audit = (await api('/api/audit')).audit; } catch {} }
async function loadTools() { try { S.tools = (await api('/api/tools')).tools; } catch {} }
function updateFreePill() {
  const ready = S.providers.filter((p) => p.configured && p.enabled).length;
  const el = $('#freePill'); if (!el) return;
  el.textContent = ready ? `free: ${ready} ready` : 'free: none';
  el.className = 'pill ' + (ready ? 'ok' : 'bad');
}

// ---------------------------------------------------------------- boot
async function boot() {
  renderShell();
  const sess = await api('/api/session');
  S.csrf = sess.csrf; S.user = sess.user; S.agents = sess.agents; S.settings = sess.settings;
  await Promise.all([loadProviders(), loadMemory(), loadUsage(), loadAudit(), loadTools(), refreshTasks()]);
  connectSSE();
  renderView();
  if (S.providers.every((p) => !p.configured)) {
    toast('No free provider configured — open Providers. Routing fails closed until one is added.', true);
  }
}

(async function init() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  try {
    const sess = await api('/api/session');
    S.csrf = sess.csrf; S.user = sess.user; S.agents = sess.agents; S.settings = sess.settings;
    await boot();
  } catch {
    renderLogin();
  }
})();
