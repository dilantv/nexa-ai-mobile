// Local CRM tests - contacts CRUD, phone normalisation, 3CX lookup token guard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

process.env.NEXA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nexa-crm-'));

const crm = await import('../server/crm/index.js');
const { store } = await import('../server/store.js');
const { TOOLS } = await import('../server/tools.js');

const user = { id: 'usr_crm', username: 'admin', role: 'admin', createdAt: new Date().toISOString() };
store.addUser(user);

function fakeRes() {
  return { code: 0, body: '', writeHead(c) { this.code = c; }, end(b) { this.body = b; } };
}

test('phone normalisation matches formatted vs raw numbers', () => {
  assert.equal(crm.normPhone('+33612345678'), crm.normPhone('612345678'));
  assert.equal(crm.normPhone('+33 6 12 34 56 78').length, 9);
});

test('contact create / search / update / delete', () => {
  const c = crm.createContact(user.id, { name: 'Alice', company: 'ACME', phone: '+33611111111', stage: 'customer', tags: ['vip'] });
  assert.equal(c.stage, 'customer');
  assert.equal(crm.listContacts(user.id, { q: 'alice' }).length, 1);
  assert.equal(crm.listContacts(user.id, { tag: 'vip' }).length, 1);
  assert.equal(crm.listContacts(user.id, { stage: 'lead' }).length, 0);
  const u = crm.updateContact(user.id, c.id, { company: 'ACME Corp' });
  assert.equal(u.company, 'ACME Corp');
  const n = crm.addNote(user.id, c.id, 'Call back Friday');
  assert.equal(n.notes.length, 1);
  assert.equal(crm.removeContact(user.id, c.id), true);
});

test('upsertByPhone creates then updates the same contact', () => {
  const a = crm.upsertByPhone(user.id, { name: 'Bob', phone: '0612222222', stage: 'lead' });
  assert.equal(a.created, true);
  const b = crm.upsertByPhone(user.id, { name: 'Bob B', phone: '+33612222222', company: 'B Ltd' });
  assert.equal(b.created, false);
  assert.equal(b.contact.id, a.contact.id);
  assert.equal(b.contact.company, 'B Ltd');
});

test('3CX lookup is token-protected and matches by phone suffix', () => {
  crm.createContact(user.id, { name: 'Caller One', company: 'NEXA', phone: '+33700112233' });
  const token = crm.lookupToken();
  const mk = (q) => ({ headers: {}, url: new URL(`http://x/api/crm/lookup?${q}`) });
  let res = fakeRes(); crm.handleLookup(mk('phone=%2B33700112233'), res, new URL('http://x/api/crm/lookup?phone=%2B33700112233'));
  assert.equal(res.code, 403, 'no token -> 403');
  res = fakeRes(); crm.handleLookup(mk(`phone=%2B33700112233&token=wrong`), res, new URL(`http://x/api/crm/lookup?phone=%2B33700112233&token=wrong`));
  assert.equal(res.code, 403, 'wrong token -> 403');
  res = fakeRes(); const u = new URL(`http://x/api/crm/lookup?phone=700112233&token=${token}`); crm.handleLookup(mk(`phone=700112233&token=${token}`), res, u);
  assert.equal(res.code, 200);
  const body = JSON.parse(res.body);
  assert.equal(body.found, true);
  assert.equal(body.displayName, 'Caller One');
  res = fakeRes(); const u2 = new URL(`http://x/api/crm/lookup?phone=999999999&token=${token}`); crm.handleLookup({ headers: {}, url: u2 }, res, u2);
  assert.equal(JSON.parse(res.body).found, false);
});

test('CRM tools carry the right permission levels', () => {
  assert.equal(TOOLS['crm.search'].level, 1);
  assert.equal(TOOLS['crm.upsert'].level, 2);
  assert.equal(TOOLS['crm.delete'].level, 3);
  assert.equal(TOOLS['crm.delete'].requiresApproval, true);
});
test('lookup accepts 3CX parameter variants and POST bodies', async () => {
  crm.createContact(user.id, { name: 'Variant Caller', phone: '+33799887766' });
  const token = crm.lookupToken();
  const res1 = fakeRes();
  const u1 = new URL(`http://x/api/crm/lookup?CallerNumber=799887766&token=${token}`);
  await crm.handleLookup({ method: 'GET', headers: {}, url: u1 }, res1, u1);
  assert.equal(JSON.parse(res1.body).displayName, 'Variant Caller');
  const res2 = fakeRes();
  const u2 = new URL(`http://x/api/crm/lookup?token=${token}`);
  await crm.handleLookup({ method: 'POST', headers: {}, url: u2 }, res2, u2, { phone: '+33 7 99 88 77 66' });
  assert.equal(JSON.parse(res2.body).found, true);
  const res3 = fakeRes();
  const u3 = new URL(`http://x/api/crm/lookup?token=${token}`);
  await crm.handleLookup({ method: 'POST', headers: {}, url: u3 }, res3, u3, { CallerNumber: '799887766' });
  assert.equal(JSON.parse(res3.body).found, true);
});

test('recent lookups are recorded', async () => {
  crm.createContact(user.id, { name: 'Ring Buffer', phone: '+33711223344' });
  const token = crm.lookupToken();
  const res = fakeRes(); const u = new URL(`http://x/api/crm/lookup?phone=711223344&token=${token}`);
  await crm.handleLookup({ method: 'GET', headers: {}, url: u }, res, u);
  const list = crm.recentLookups();
  assert.ok(list.length >= 1);
  assert.equal(list[0].found, true);
});
