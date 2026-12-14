// NEXA Personal Assistant - reasoning: briefings, summaries, reply understanding.
// Uses the existing free-only LLM router when available, and a deterministic
// fallback so the assistant still works with zero providers configured.
import { store, uid } from '../store.js';
import { routeChat } from '../providers/adapter.js';

const PRIORITY_RANK = { high: 0, normal: 1, low: 2 };

export function openTasks(userId) {
  const rows = store.list('assistantTasks', userId).filter((t) => t.status === 'open');
  return rows.sort((a, b) => {
    const pa = PRIORITY_RANK[a.priority] ?? 1, pb = PRIORITY_RANK[b.priority] ?? 1;
    if (pa !== pb) return pa - pb;
    return String(a.dueAt || '9999').localeCompare(String(b.dueAt || '9999'));
  });
}
function dueLabel(t) {
  if (!t.dueAt) return '';
  const d = new Date(t.dueAt);
  return Number.isNaN(d.getTime()) ? '' : ` (due ${d.toISOString().slice(0, 10)})`;
}

export function fallbackBriefing(userId, kind = 'morning') {
  const open = openTasks(userId);
  const now = new Date().toISOString();
  const overdue = open.filter((t) => t.dueAt && t.dueAt < now);
  if (!open.length) {
    return kind === 'evening'
      ? 'Evening review: you have no open tasks. Everything is clear — add tomorrow\'s priorities when ready.'
      : 'Good morning. You have no open tasks today. Tell me what you want to focus on and I will track it.';
  }
  const top = open.slice(0, 3).map((t, i) => `${i + 1}) ${t.title}${dueLabel(t)}`).join(' ');
  if (kind === 'evening') {
    const doneToday = store.list('assistantTasks', userId).filter((t) => t.status === 'done' && (t.updatedAt || '').slice(0, 10) === now.slice(0, 10));
    return `Evening review: ${doneToday.length} task(s) completed today; ${open.length} still open. Tomorrow's priorities: ${top}${overdue.length ? ` Overdue: ${overdue.length}.` : ''}`;
  }
  return `Good morning. You have ${open.length} open task(s). Today's priorities: ${top}${overdue.length ? ` ${overdue.length} overdue.` : ''} Shall I walk through them?`;
}

async function llm(system, user) {
  try {
    const res = await routeChat([{ role: 'system', content: system }, { role: 'user', content: user }], { temperature: 0.3, maxTokens: 700 });
    return { text: res.text, provider: res.provider, model: res.model };
  } catch (e) {
    return { error: e };
  }
}

function taskContext(userId) {
  return openTasks(userId).slice(0, 12).map((t) => ({ id: t.id, title: t.title, project: t.project || '', priority: t.priority || 'normal', dueAt: t.dueAt || null }));
}

export async function buildBriefing(userId, kind = 'morning') {
  const base = fallbackBriefing(userId, kind);
  const tasks = taskContext(userId);
  if (!tasks.length) return { text: base, usedLLM: false };
  const sys = 'You are NEXA, a concise personal assistant. Write a short spoken-style briefing (max 90 words). Use only the tasks provided. Do not invent tasks.';
  const usr = `Kind: ${kind}. Tasks JSON: ${JSON.stringify(tasks)}. Produce the briefing text only.`;
  const r = await llm(sys, usr);
  if (r.error || !r.text) return { text: base, usedLLM: false, providerError: r.error ? r.error.code || r.error.message : undefined };
  return { text: r.text.trim().slice(0, 1200), usedLLM: true, provider: r.provider, model: r.model };
}

export function fallbackInterpret(userId, text) {
  const raw = String(text || '').trim();
  const lower = raw.toLowerCase();
  const open = openTasks(userId);
  const doneMatch = /^(done|finished|complete[dt]?|termin[eé]e?|fini|yes|oui|نعم|تم)\b/.test(lower) || /\b(done|completed|finished)\b/.test(lower);
  if (doneMatch && open.length) {
    const target = open.find((t) => t.title && lower.includes(t.title.toLowerCase())) || open[0];
    store.update('assistantTasks', userId, target.id, { status: 'done', completedAt: new Date().toISOString() });
    return { reply: `Great — I marked "${target.title}" as done. ${open.length - 1} task(s) left.`, updatedTasks: [{ id: target.id, status: 'done' }], newTasks: [], usedLLM: false };
  }
  if (/not yet|pas encore|not done|blocked|لا\b/.test(lower)) {
    const target = open[0];
    if (target) store.update('assistantTasks', userId, target.id, { lastAskedAt: new Date().toISOString() });
    return { reply: target ? `Noted — "${target.title}" is still open. What is blocking it?` : 'Noted. You have no open tasks right now.', updatedTasks: [], newTasks: [], usedLLM: false };
  }
  const add = raw.match(/^(?:add|create|ajoute|ajouter|crée|أضف)\s+(.{3,200})$/i);
  if (add) {
    const row = { id: uid('atk_'), userId, title: add[1].trim(), status: 'open', priority: 'normal', project: '', dueAt: null, notes: '', lastAskedAt: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    store.insert('assistantTasks', row);
    return { reply: `Added task: "${row.title}".`, updatedTasks: [], newTasks: [{ id: row.id, title: row.title }], usedLLM: false };
  }
  const next = open[0];
  return {
    reply: next ? `I have ${open.length} open task(s). Next: "${next.title}". Did you complete it?` : 'No open tasks. Tell me what to add and I will track it.',
    updatedTasks: [], newTasks: [], usedLLM: false,
  };
}

export async function interpretReply(userId, text) {
  const tasks = taskContext(userId);
  if (!tasks.length) return fallbackInterpret(userId, text);
  const sys = `You are NEXA, a personal assistant. The user replies about their tasks. Return STRICT JSON only:
{"reply":"short reply","updates":[{"taskId":"...","status":"done|open|blocked"}],"newTasks":[{"title":"..."}]}
Rules: only use task ids from the provided list; never invent ids; keep reply under 60 words.`;
  const usr = `Tasks: ${JSON.stringify(tasks)}\nUser reply: ${JSON.stringify(String(text).slice(0, 800))}`;
  const r = await llm(sys, usr);
  if (!r.error && r.text) {
    const m = r.text.match(/\{[\s\S]*\}/);
    if (m) {
      try {
        const obj = JSON.parse(m[0]);
        const updates = [];
        for (const u of Array.isArray(obj.updates) ? obj.updates.slice(0, 8) : []) {
          const t = tasks.find((x) => x.id === u.taskId);
          if (t && ['done', 'open', 'blocked'].includes(u.status)) {
            store.update('assistantTasks', userId, t.id, { status: u.status, completedAt: u.status === 'done' ? new Date().toISOString() : null });
            updates.push({ id: t.id, status: u.status });
          }
        }
        const newTasks = [];
        for (const nt of Array.isArray(obj.newTasks) ? obj.newTasks.slice(0, 5) : []) {
          const title = String(nt.title || '').trim().slice(0, 200);
          if (!title) continue;
          const row = { id: uid('atk_'), userId, title, status: 'open', priority: 'normal', project: '', dueAt: null, notes: '', lastAskedAt: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
          store.insert('assistantTasks', row);
          newTasks.push({ id: row.id, title });
        }
        return { reply: String(obj.reply || '').slice(0, 500) || 'Noted.', updatedTasks: updates, newTasks, usedLLM: true, provider: r.provider };
      } catch { /* fall through */ }
    }
  }
  return fallbackInterpret(userId, text);
}

export function buildSummary(userId, period = 'day') {
  const tasks = store.list('assistantTasks', userId);
  const open = tasks.filter((t) => t.status === 'open');
  const done = tasks.filter((t) => t.status === 'done');
  const blocked = tasks.filter((t) => t.status === 'blocked');
  const since = period === 'week' ? new Date(Date.now() - 7 * 864e5).toISOString() : new Date().toISOString().slice(0, 10);
  const doneRecent = done.filter((t) => (t.completedAt || t.updatedAt || '') >= since);
  const overdue = open.filter((t) => t.dueAt && t.dueAt < new Date().toISOString());
  return {
    period,
    open: open.length, done: done.length, blocked: blocked.length, overdue: overdue.length,
    completedInPeriod: doneRecent.length,
    priorities: open.slice(0, 3).map((t) => t.title),
    text: `${period === 'week' ? 'Weekly' : 'Daily'} summary: ${doneRecent.length} completed, ${open.length} open, ${blocked.length} blocked, ${overdue.length} overdue.${open.length ? ` Next: ${open.slice(0, 3).map((t) => t.title).join('; ')}.` : ''}`,
    generatedAt: new Date().toISOString(),
  };
}