// NEXA AI MOBILE - personal API keys (per-user, encrypted at rest).
//
// A user may optionally connect their own provider key. Rules:
//   * the plaintext key is encrypted with AES-256-GCM before it is written;
//   * the API only ever returns a masked hint (last 4 characters);
//   * a key belongs to exactly one user and is invisible to everybody else,
//     including other users who guess the id;
//   * usage made with a personal key is recorded as mode "personal" so it is
//     never mixed up with shared/house capacity;
//   * connecting a personal key means the user's OWN provider account may be
//     charged, which the user must acknowledge explicitly.
import { store, uid } from './store.js';
import { HttpError, encryptSecret, decryptSecret, maskSecret } from './security.js';
import { PROVIDERS } from './providers/registry.js';

export const USAGE_MODE = { SHARED: 'shared', PERSONAL: 'personal' };

export function publicKey(row) {
  return {
    id: row.id,
    provider: row.provider,
    label: row.label || '',
    hint: row.last4 ? '••••' + row.last4 : '••••',
    mode: USAGE_MODE.PERSONAL,
    acknowledgedBilling: !!row.acknowledgedBilling,
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt || null,
  };
}

/** All keys of one user. Namespaced by userId - never cross-tenant. */
export function listKeys(userId) {
  return store.list('userkeys', userId).map(publicKey);
}

export function addKey(userId, { provider, apiKey, label, acknowledgeBilling }) {
  const pid = String(provider || '').toLowerCase();
  if (!PROVIDERS[pid]) throw new HttpError(400, 'unknown provider', 'UNKNOWN_PROVIDER');
  const key = String(apiKey || '').trim();
  if (key.length < 8) throw new HttpError(400, 'that API key looks too short', 'BAD_KEY');
  if (key.length > 400) throw new HttpError(400, 'that API key is too long', 'BAD_KEY');
  if (acknowledgeBilling !== true) {
    throw new HttpError(
      400,
      'You must acknowledge that your own provider account may be charged before a personal key is activated.',
      'BILLING_ACK_REQUIRED'
    );
  }
  const existing = store.list('userkeys', userId).find((k) => k.provider === pid);
  const enc = encryptSecret(key);
  if (existing) {
    // Rotation replaces the material in place; the old secret is dropped.
    store.update('userkeys', userId, existing.id, {
      ...enc,
      last4: key.slice(-4),
      label: String(label || existing.label || '').slice(0, 60),
      acknowledgedBilling: true,
      updatedAt: new Date().toISOString(),
    });
    audit(userId, 'userkey.rotate', { provider: pid, keyId: existing.id });
    return publicKey(store.get('userkeys', userId, existing.id));
  }
  const row = {
    id: uid('key_'),
    userId,
    provider: pid,
    label: String(label || '').slice(0, 60),
    last4: key.slice(-4),
    ...enc,
    acknowledgedBilling: true,
    mode: USAGE_MODE.PERSONAL,
    createdAt: new Date().toISOString(),
    lastUsedAt: null,
  };
  store.insert('userkeys', row);
  audit(userId, 'userkey.add', { provider: pid, keyId: row.id, hint: maskSecret(key) });
  return publicKey(row);
}

export function removeKey(userId, keyId) {
  const row = store.get('userkeys', userId, keyId);
  if (!row) throw new HttpError(404, 'key not found');
  store.remove('userkeys', userId, keyId);
  audit(userId, 'userkey.remove', { provider: row.provider, keyId: row.id });
  return { removed: true };
}

/**
 * Internal use only: decrypt a user's key for an outbound provider call.
 * Never expose the result to an HTTP response.
 */
export function revealKey(userId, provider) {
  const row = store.list('userkeys', userId).find((k) => k.provider === String(provider).toLowerCase());
  if (!row) return null;
  try {
    store.update('userkeys', userId, row.id, { lastUsedAt: new Date().toISOString() });
    return { key: decryptSecret(row), mode: USAGE_MODE.PERSONAL, keyId: row.id };
  } catch {
    throw new HttpError(500, 'the stored key could not be decrypted', 'KEY_DECRYPT_FAILED');
  }
}

export function hasKey(userId, provider) {
  return !!store.list('userkeys', userId).find((k) => k.provider === String(provider).toLowerCase());
}

function audit(userId, action, detail) {
  store.audit({ id: uid('aud_'), ts: new Date().toISOString(), userId, action, detail, ip: 'api' });
}
