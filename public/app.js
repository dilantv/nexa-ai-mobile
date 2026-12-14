// NEXA AI MOBILE - frontend SPA (vanilla JS, no dependencies).
'use strict';

const S = {
  csrf: null, user: null, agents: [], settings: {}, providers: [], tasks: [],
  memory: [], usage: null, audit: [], view: 'chat', chat: [], activeTaskId: null,
  tools: [], busy: false,
};
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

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
  const tabs = [
    ['chat', '💬', 'Chat'], ['agents', '🤖', 'Agents'], ['tasks', '📋', 'Tasks'], ['logs', '📜', 'Logs'],
    ['providers', '🔌', 'Providers'], ['memory', '🧠', 'Memory'], ['usage', '📊', 'Usage'],
    ['settings', '⚙️', 'Settings'], ['admin', '🛡️', 'Audit'],
  ];
  document.body.innerHTML = `
    <div class="app">
      <header class="top">
        <div class="logo"><img class="mark" src="/assets/branding/icons/nexa-app-icon-96.png" alt="NEXA AI" width="28" height="28" /><div><span class="wordmark">NEXA <b>AI</b></span><small>free-only agent platform</small></div></div>
        <div class="spacer"></div>
        <span id="freePill" class="pill">free: ?</span>
        <button class="btn ghost small" id="logout">⎋</button>
      </header>
      <main id="main"></main>
      <nav class="tabs" id="tabs">
        ${tabs.map(([id, i, l]) => `<button data-view="${id}" class="${S.view === id ? 'active' : ''}"><span class="i">${i}</span>${l}</button>`).join('')}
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
  const main = $('#main'); if (!main) return;
  const views = { chat: viewChat, agents: viewAgents, tasks: viewTasks, logs: viewLogs, providers: viewProviders, memory: viewMemory, usage: viewUsage, settings: viewSettings, admin: viewAdmin };
  main.innerHTML = '';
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
        <span class="muted small">${free.length ? free.length + ' free provider(s) ready' : 'no free provider configured'}</span>
      </div>
      <label>Message</label>
      <textarea id="prompt" placeholder="Ask anything. Destructive tools will need your approval."></textarea>
      <div class="row" style="margin-top:10px">
        <button class="btn primary" id="send">Send</button>
        <label class="row small muted" style="margin:0"><input type="checkbox" id="allowTools" checked style="width:auto"> allow tools</label>
      </div>
    </div>
    <div class="card"><h2>Live output</h2><div class="chat" id="chatOut"></div></div>`;
  $('#agentChips').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-agent]'); if (!b) return;
    S.settings.defaultAgent = b.dataset.agent;
    $$('#agentChips .chip').forEach((x) => x.classList.toggle('active', x === b));
    api('/api/settings', { method: 'POST', body: { defaultAgent: b.dataset.agent } }).catch(() => {});
  });
  $('#send').addEventListener('click', sendChat);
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

async function sendChat() {
  if (S.busy) return;
  const prompt = $('#prompt').value.trim(); if (!prompt) return;
  const chatOut = $('#chatOut');
  if (chatOut && chatOut.querySelector('.empty')) chatOut.innerHTML = '';
  const agent = S.settings.defaultAgent || 'general';
  const provider = $('#prov').value;
  const allowTools = $('#allowTools').checked;
  S.chat.push({ kind: 'user', text: prompt }); paintMessage({ kind: 'user', text: prompt });
  $('#prompt').value = '';
  S.busy = true;
  const statusEl = paintMessage({ kind: 'meta', text: 'queued…' });
  try {
    const r = await api('/api/chat', { method: 'POST', body: { agent, prompt, provider, allowTools } });
    const task = r.task;
    S.activeTaskId = task.id;
    statusEl.textContent = `task ${task.id} · ${task.state}`;
    S.chat.push({ kind: 'meta', text: `task ${task.id}` });
    appendLogBox(task);
    refreshTasks();
  } catch (e) {
    statusEl.textContent = 'error: ' + e.message;
    paintMessage({ kind: 'agent', text: '⚠️ ' + e.message + (e.code ? ` [${e.code}]` : '') });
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
    S.agents.map((a) => `<div class="card"><div class="row"><img class="agent-avatar" src="/assets/branding/icons/nexa-app-icon-96.png" alt="" /><h2 style="margin:0">${esc(a.name)}</h2><div class="spacer"></div><span class="badge">${a.maxSteps} max steps</span></div>
      <p class="muted small" style="margin:8px 0">${esc(a.description)}</p>
      <div class="chips">${a.tools.map((t) => `<span class="chip">🔧 ${esc(t)}</span>`).join('')}</div>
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
    <button class="btn small" id="reloadTasks">↻ Refresh</button></div>` +
    (S.tasks.length ? '' : `<div class="card muted">No tasks yet. Start one from Chat.</div>`) +
    S.tasks.map((t) => `<div class="card" data-task="${esc(t.id)}">
      <div class="row"><span class="badge ${t.state === 'succeeded' ? 'ok' : t.state === 'failed' ? 'bad' : t.state === 'awaiting_approval' ? 'warn' : ''}">${esc(t.state)}</span>
      <span class="muted small">${esc(t.agentName)} · ${esc(t.provider || 'auto')} · ${new Date(t.createdAt).toLocaleString()}</span></div>
      <p style="margin:8px 0 6px">${esc(t.prompt).slice(0, 240)}</p>
      <div class="log" data-steps></div>
      ${t.result ? `<div class="msg agent" style="margin-top:8px">${esc(t.result.text)}</div>` : ''}
      ${t.error ? `<div class="msg agent" style="border-color:#5a2530;margin-top:8px">⚠️ ${esc(t.error.code)}: ${esc(t.error.message)}</div>` : ''}
      ${(t.approvals || []).filter((a) => a.status === 'pending').map((a) => `<div class="warnbox" style="margin-top:8px">Approval needed: <b>${esc(a.tool)}</b> ${esc(JSON.stringify(a.args))}
        <div style="height:8px"></div><button class="btn small primary" data-approve="${esc(a.id)}">Approve</button> <button class="btn small danger" data-deny="${esc(a.id)}">Deny</button></div>`).join('')}
      <div style="height:8px"></div><button class="btn small danger" data-cancel="${esc(t.id)}">Cancel</button>
    </div>`).join('');
  $$('[data-steps]', main).forEach((el, i) => renderTaskSteps(el, S.tasks[i].steps || []));
  $('#reloadTasks').addEventListener('click', () => refreshTasks(true));
  main.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-task]');
    try {
      if (e.target.dataset.approve) { await api(`/api/tasks/${t.dataset.task}/approve`, { method: 'POST', body: { approvalId: e.target.dataset.approve, decision: 'approve' } }); toast('Approved'); refreshTasks(true); }
      else if (e.target.dataset.deny) { await api(`/api/tasks/${t.dataset.task}/approve`, { method: 'POST', body: { approvalId: e.target.dataset.deny, decision: 'deny' } }); toast('Denied'); refreshTasks(true); }
      else if (e.target.dataset.cancel) { await api(`/api/tasks/${t.dataset.task}/cancel`, { method: 'POST' }); toast('Cancelled'); refreshTasks(true); }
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
        <button class="btn small" data-refresh="${esc(p.id)}">↻ Discover models</button>
        <button class="btn small" data-health="${esc(p.id)}">♥ Health check</button>
        <button class="btn small ${p.enabled ? 'danger' : 'primary'}" data-enable="${esc(p.id)}" data-val="${p.enabled ? '0' : '1'}">${p.enabled ? 'Disable' : 'Enable'}</button>
        <a class="btn small ghost" href="${esc(p.docsUrl)}" target="_blank" rel="noopener">docs ↗</a>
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
    <div style="height:10px"></div><button class="btn primary" id="mAdd">Save memory</button></div>
    <div class="card"><h2>Stored (${S.memory.length})</h2>${S.memory.length ? '' : '<p class="muted small">Empty.</p>'}</div>` +
    S.memory.map((m) => `<div class="card"><div class="row"><b>${esc(m.key)}</b><div class="spacer"></div><button class="btn small danger" data-del="${esc(m.id)}">Delete</button></div>
      <p class="small" style="white-space:pre-wrap;margin:6px 0 0">${esc(m.value)}</p></div>`).join('');
  $('#mAdd').addEventListener('click', async () => {
    try { await api('/api/memory', { method: 'POST', body: { key: $('#mk').value || 'note', value: $('#mv').value } }); toast('Saved'); await loadMemory(); renderView(); }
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
    <div class="card"><h2>Recent calls</h2><div class="log">${(S.usage?.recent || []).map((r) => `${new Date(r.createdAt).toLocaleTimeString()} ${r.ok ? '✓' : '✗'} ${esc(r.provider)}/${esc(r.model)} ${r.inputTokens}+${r.outputTokens}tok ${r.latencyMs}ms`).join('\n') || 'none'}</div></div>`;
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
    <div class="card"><h2>Tools & permissions</h2>${S.tools.map((t) => `<div class="kv"><span>${esc(t.name)} ${t.requiresApproval ? '🔒' : ''}</span><b>${t.disabled ? 'disabled' : esc(t.permissions.join(','))}</b></div>`).join('')}</div>`;
}

function syncTabs() { $$('#tabs button').forEach((x) => x.classList.toggle('active', x.dataset.view === S.view)); }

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
      if (p.type === 'state' && p.detail.state === 'awaiting_approval') toast('Approval required — open Tasks');
      if (p.type === 'state' && p.detail.state === 'succeeded') {
        const finalText = task?.result?.text;
        if (finalText && S.activeTaskId === p.taskId) paintMessage({ kind: 'agent', text: finalText });
      }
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
