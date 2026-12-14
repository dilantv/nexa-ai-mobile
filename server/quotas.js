// NEXA AI MOBILE - per-user quotas and mandatory cost protection.
//
// Two different things are enforced here and they must never be confused:
//
//   1. Application quotas - how much of a shared resource one friend may use.
//      These are ceilings the owner sets; they are NOT provider guarantees.
//   2. Cost protection - a hard guarantee that nothing paid can ever run
//      without the owner's explicit approval. FREE BY DEFAULT.
//
// The provider's own limits (rate limits, free-tier caps) are enforced by the
// provider adapters; a request can still fail with FREE_CAPACITY_UNAVAILABLE
// even when the application quota has room. Quotas never fall back to paid.
import { config } from './config.js';
import { store, uid, spendUsd, usageCount } from './store.js';
import { HttpError } from './security.js';

export const RESOURCE = {
  TEXT: 'text',
  IMAGE: 'image',
  VIDEO_REAL: 'video_real',
  VIDEO_IMAGE: 'video_image',
};

export const QUOTA_RESOURCES = [RESOURCE.TEXT, RESOURCE.IMAGE, RESOURCE.VIDEO_REAL, RESOURCE.VIDEO_IMAGE];

export const RESOURCE_LABELS = {
  text: 'text AI requests',
  image: 'image generations',
  video_real: 'real AI video generations',
  video_image: 'image-based video generations',
};

/** The policy defaults suggested by the owner (adjustable per user). */
export function defaultQuota() {
  const d = config.quotaDefaults;
  return {
    text: d.text,
    image: d.image,
    video_real: d.video_real,
    video_image: d.video_image,
    storageMb: d.storageMb,
  };
}

const CAP_KEY = { text: 'dailyRequestCap' };

/**
 * Effective quota for a user: per-user override, then legacy global defaults,
 * then the policy default. `settings.dailyRequestCap` is honoured so existing
 * accounts keep the cap they already had.
 */
export function quotaFor(userId) {
  const settings = store.getSettings(userId);
  const quota = { ...defaultQuota(), ...(settings.quota || {}) };
  if (CAP_KEY.text && settings.dailyRequestCap !== undefined && (!settings.quota || settings.quota.text === undefined)) {
    quota.text = settings.dailyRequestCap;
  }
  return quota;
}

export function setQuota(userId, patch = {}) {
  const current = quotaFor(userId);
  const next = { ...current };
  for (const key of [...QUOTA_RESOURCES, 'storageMb']) {
    if (patch[key] === undefined || patch[key] === null || patch[key] === '') continue;
    const n = Number(patch[key]);
    if (!Number.isFinite(n) || n < 0 || n > 1_000_000) {
      throw new HttpError(400, `quota "${key}" must be a number between 0 and 1000000`);
    }
    next[key] = Math.trunc(n);
  }
  store.setSettings(userId, { quota: next });
  store.audit({
    id: uid('aud_'),
    ts: new Date().toISOString(),
    userId,
    action: 'quota.set',
    detail: { quota: next },
    ip: 'admin',
  });
  return next;
}

export function dayKey(d = new Date()) {
  return d.toISOString().slice(0, 10);
}
export function monthKey(d = new Date()) {
  return d.toISOString().slice(0, 7);
}
/** When the daily counter rolls over (next UTC midnight). */
export function dailyResetAt(d = new Date()) {
  const next = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 0, 0));
  return next.toISOString();
}

/**
 * Is this operation allowed right now, and if not, why?
 * Never throws - the caller decides. `enforceQuota` throws instead.
 */
export function checkQuota(userId, resource = RESOURCE.TEXT) {
  const quota = quotaFor(userId);
  const limit = quota[resource];
  const used = usageCount(userId, resource, dayKey());
  const resetAt = dailyResetAt();
  if (limit === undefined) {
    return { resource, allowed: true, used, limit: null, remaining: null, resetAt, unlimited: true };
  }
  const remaining = Math.max(0, limit - used);
  return {
    resource,
    allowed: used < limit,
    used,
    limit,
    remaining,
    resetAt,
    unlimited: false,
    label: RESOURCE_LABELS[resource] || resource,
  };
}

/**
 * Server-side enforcement point. When a limit is reached the operation is
 * stopped, the limit is explained, and the reset time is returned so the client
 * can show it. There is no paid fallback: the request simply fails.
 */
export function enforceQuota(userId, resource = RESOURCE.TEXT) {
  const state = checkQuota(userId, resource);
  if (!state.allowed) {
    throw new HttpError(
      429,
      `Daily limit reached: ${state.limit} ${state.label || resource} per day. ` +
        `This is an application limit set by the administrator, not a provider guarantee. ` +
        `The limit resets at ${state.resetAt}.`,
      'QUOTA_EXCEEDED',
      {
        resource,
        used: state.used,
        limit: state.limit,
        resetAt: state.resetAt,
        label: state.label,
      }
    );
  }
  return state;
}

export function quotaStatus(userId) {
  const quota = quotaFor(userId);
  return {
    limits: quota,
    resources: QUOTA_RESOURCES.map((r) => checkQuota(userId, r)),
    storage: storageStatus(userId),
    resetsAt: dailyResetAt(),
  };
}

/* --------------------------------------------------------------- storage */

export function bytesUsed(userId) {
  let total = 0;
  for (const f of store.list('files', userId)) total += Number(f.sizeBytes) || 0;
  return total;
}

export function storageStatus(userId) {
  const quota = quotaFor(userId);
  const limitBytes = quota.storageMb * 1024 * 1024;
  const usedBytes = bytesUsed(userId);
  return {
    usedBytes,
    limitBytes,
    usedMb: Math.round((usedBytes / (1024 * 1024)) * 100) / 100,
    limitMb: quota.storageMb,
    remainingBytes: Math.max(0, limitBytes - usedBytes),
    allowed: usedBytes < limitBytes,
  };
}

export function enforceStorage(userId, incomingBytes) {
  const s = storageStatus(userId);
  if (s.usedBytes + Number(incomingBytes || 0) > s.limitBytes) {
    throw new HttpError(
      413,
      `Storage limit reached: ${s.limitMb} MB per user. ${s.usedMb} MB are in use. ` +
        'Delete files or ask the administrator to raise the limit.',
      'STORAGE_EXCEEDED',
      { usedBytes: s.usedBytes, limitBytes: s.limitBytes, limitMb: s.limitMb }
    );
  }
  return true;
}

/* ------------------------------------------------------- cost protection */

/**
 * Effective policy. The environment is the owner-level master switch: paid
 * usage needs `NEXA_ALLOW_PAID=1` (container/env) AND a persisted policy with a
 * positive ceiling (dashboard decision) AND explicit confirmation. Any one of
 * them missing keeps everything free.
 */
export function policy() {
  const stored = store.getPolicy();
  const ceiling = Number(stored.monthlyCeilingUsd) || 0;
  const envOk = !!config.allowPaid;
  return {
    paidEnabled: !!stored.paidEnabled && envOk && ceiling > 0,
    paidSwitchStored: !!stored.paidEnabled,
    envPaidAllowed: envOk,
    monthlyCeilingUsd: ceiling,
    perUserCeilingUsd: Number(stored.perUserCeilingUsd) || 0,
    providerCeilings: stored.providerCeilings || {},
    paidApprovedBy: stored.paidApprovedBy || null,
    paidApprovedAt: stored.paidApprovedAt || null,
    updatedAt: stored.updatedAt || null,
  };
}

/**
 * Change the cost policy. Only admins reach this. Turning paid usage ON demands
 * a positive ceiling, an explicit confirmation flag and the environment master
 * switch, so it can never be switched on by accident or by an ordinary user.
 */
export function setPolicy(actor, patch = {}) {
  const current = policy();
  const next = {
    paidEnabled: patch.paidEnabled === undefined ? current.paidSwitchStored : !!patch.paidEnabled,
    monthlyCeilingUsd: patch.monthlyCeilingUsd === undefined ? current.monthlyCeilingUsd : Number(patch.monthlyCeilingUsd),
    perUserCeilingUsd: patch.perUserCeilingUsd === undefined ? current.perUserCeilingUsd : Number(patch.perUserCeilingUsd),
    providerCeilings: patch.providerCeilings || current.providerCeilings,
  };
  if (!Number.isFinite(next.monthlyCeilingUsd) || next.monthlyCeilingUsd < 0) {
    throw new HttpError(400, 'monthlyCeilingUsd must be a positive number or 0');
  }
  if (!Number.isFinite(next.perUserCeilingUsd) || next.perUserCeilingUsd < 0) {
    throw new HttpError(400, 'perUserCeilingUsd must be a positive number or 0');
  }
  if (next.paidEnabled && next.monthlyCeilingUsd <= 0) {
    throw new HttpError(
      400,
      'paid usage cannot be enabled with a zero ceiling; set a monthly ceiling first',
      'PAID_NEEDS_CEILING'
    );
  }
  if (next.paidEnabled && patch.confirm !== true) {
    throw new HttpError(
      400,
      'enabling paid usage requires explicit confirmation: send { "paidEnabled": true, "confirm": true }',
      'PAID_NEEDS_CONFIRMATION'
    );
  }
  if (next.paidEnabled && !config.allowPaid) {
    throw new HttpError(
      400,
      'paid usage is disabled at the deployment level. Set NEXA_ALLOW_PAID=1 in the environment first, then enable it here.',
      'PAID_DISABLED_BY_ENV'
    );
  }
  store.setPolicy({
    ...next,
    paidApprovedBy: next.paidEnabled ? (actor ? actor.id : null) : null,
    paidApprovedAt: next.paidEnabled ? new Date().toISOString() : null,
    updatedAt: new Date().toISOString(),
  });
  store.audit({
    id: uid('aud_'),
    ts: new Date().toISOString(),
    userId: actor ? actor.id : null,
    action: 'policy.cost',
    detail: next,
    ip: 'admin',
  });
  return policy();
}

export function costStatus(userId = null) {
  const p = policy();
  const month = monthKey();
  const globalSpend = spendUsd({ month });
  const userSpend = userId ? spendUsd({ userId, month }) : null;
  const remaining = Math.max(0, p.monthlyCeilingUsd - globalSpend);
  const overCeiling = p.monthlyCeilingUsd > 0 ? globalSpend >= p.monthlyCeilingUsd : true;
  const userOver = userId && p.perUserCeilingUsd > 0 ? userSpend >= p.perUserCeilingUsd : false;
  return {
    month,
    freeByDefault: true,
    paidEnabled: p.paidEnabled,
    blocked: !p.paidEnabled || overCeiling || userOver,
    monthlyCeilingUsd: p.monthlyCeilingUsd,
    globalSpendUsd: globalSpend,
    globalRemainingUsd: remaining,
    perUserCeilingUsd: p.perUserCeilingUsd,
    userSpendUsd: userSpend,
    providerCeilings: p.providerCeilings,
    paidApprovedBy: p.paidApprovedBy,
    paidApprovedAt: p.paidApprovedAt,
    reason: !p.paidEnabled ? 'PAID_DISABLED' : overCeiling ? 'GLOBAL_CEILING_REACHED' : userOver ? 'USER_CEILING_REACHED' : null,
  };
}

/**
 * The single gate every would-be paid operation must pass.
 * @returns {{estimatedCostUsd: number}}
 * @throws HttpError 402 with code PAID_* - never silently falls back.
 */
export function assertPaidAllowed(userId, estimatedCostUsd = 0, { provider = null, approvedByUser = false } = {}) {
  const p = policy();
  const cost = Number(estimatedCostUsd) || 0;
  if (!p.paidEnabled) {
    throw new HttpError(
      402,
      'Paid usage is disabled. NEXA is free by default and only the administrator can authorise paid operations.',
      'PAID_DISABLED'
    );
  }
  if (cost > 0 && !approvedByUser) {
    // Personal-key users must acknowledge the charge before their own account
    // can be billed; shared credentials require the administrator.
    throw new HttpError(
      402,
      'This operation may cost money and the account has not acknowledged it. ' +
        'Personal keys require an explicit acknowledgement; shared credentials require administrator approval.',
      'PAID_NOT_APPROVED'
    );
  }
  const month = monthKey();
  const globalSpend = spendUsd({ month });
  if (p.monthlyCeilingUsd > 0 && globalSpend + cost > p.monthlyCeilingUsd) {
    throw new HttpError(
      402,
      `Global monthly spending ceiling reached (${p.monthlyCeilingUsd} USD). Paid operations are blocked until the next month or until the administrator raises the ceiling.`,
      'PAID_CEILING_REACHED',
      { ceilingUsd: p.monthlyCeilingUsd, spentUsd: globalSpend }
    );
  }
  if (p.perUserCeilingUsd > 0 && userId) {
    const own = spendUsd({ userId, month });
    if (own + cost > p.perUserCeilingUsd) {
      throw new HttpError(
        402,
        `Your monthly spending limit of ${p.perUserCeilingUsd} USD has been reached.`,
        'PAID_USER_CEILING_REACHED',
        { ceilingUsd: p.perUserCeilingUsd, spentUsd: own }
      );
    }
  }
  if (provider && p.providerCeilings[provider] !== undefined) {
    const cap = Number(p.providerCeilings[provider]) || 0;
    const spent = spendUsd({ month });
    if (cap > 0 && spent + cost > cap) {
      throw new HttpError(402, `Provider budget for "${provider}" is exhausted for this month.`, 'PAID_PROVIDER_CEILING_REACHED', {
        provider,
        ceilingUsd: cap,
      });
    }
  }
  return { estimatedCostUsd: cost };
}

/** Structured view for the admin dashboard. */
export function systemUsage() {
  const month = monthKey();
  return {
    month,
    globalSpendUsd: spendUsd({ month }),
    policy: policy(),
    users: store.listUsers().map((u) => {
      const quota = quotaFor(u.id);
      return {
        id: u.id,
        username: u.username,
        role: u.role,
        status: u.status || 'active',
        quota,
        usage: {
          text: usageCount(u.id, RESOURCE.TEXT, dayKey()),
          image: usageCount(u.id, RESOURCE.IMAGE, dayKey()),
          video_real: usageCount(u.id, RESOURCE.VIDEO_REAL, dayKey()),
          video_image: usageCount(u.id, RESOURCE.VIDEO_IMAGE, dayKey()),
        },
        totalRequests: store.count('usage', u.id),
        spendUsd: spendUsd({ userId: u.id, month }),
        storage: storageStatus(u.id),
      };
    }),
  };
}
