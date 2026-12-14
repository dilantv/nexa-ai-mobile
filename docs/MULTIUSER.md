# NEXA multi-user platform — design and operations

Stage 2 of the NEXA build. This document describes what was added to the
existing free-only agent platform, how the isolation works, and how to operate
it. It is the server-side half of the multi-user work; the UI for these screens
is still pending.

---

## 1. Data model

`data/nexa.json` (schema version 2, mode 0600, git-ignored) is the single
database. Version 1 files are migrated on load: users gain `status` and
`profile`, usage rows gain `resource` and `costUsd`. Nothing is dropped.

| Collection | Owner | Notes |
| --- | --- | --- |
| `users` | — | `{ id, username, passwordHash, role, status, profile, createdAt, lastLoginAt }` |
| `sessions` | user | opaque token hash, CSRF token, expiry, user-agent, IP |
| `invites` | — | token **hash** only, expiry, `maxUses`, `uses`, `revoked`, `requireApproval` |
| `resets` | user | password reset tokens (hashed), single use |
| `userkeys` | user | personal provider keys, AES-256-GCM encrypted |
| `tasks`, `memory`, `usage`, `files`, `shares` | user | namespaced by `userId` |
| `audit` | user | append-only trail, mirrored to `data/audit.log` |
| `policy` | — | global cost-protection policy |
| `apicatalog` | — | reserved for the API Discovery Center (stage 9) |

Every per-user read goes through `store.list(coll, userId)` /
`store.get(coll, userId, id)`. The only cross-tenant accessors
(`findByIdAny`, `allOf`) are used by the orchestrator worker and by
administrator endpoints, never in a user-scoped response.

---

## 2. Roles and permissions

Two roles, defined in `server/rbac.js`:

- **admin** — the application owner. Every permission.
- **user** — an invited friend. Only the authorised features.

Permissions are checked **on the server** by `assertCan(user, permission)`.
Hiding a button in the UI is never treated as a security control.

`admin.*` permissions are never granted to `user`. Notably,
`POST /api/providers/:id/{enable,refresh,health}` and
`POST /api/admin/providers/:id/secret` are administrator-only: they spend
shared free capacity and change the app for everybody.

---

## 3. Registration and invitations

Registration is **invitation-only** by default:

```
NEXA_REGISTRATION_MODE=invite   # invite | public | closed
NEXA_INVITE_REQUIRE_APPROVAL=1  # new accounts wait for the owner
```

Flow:

1. Owner: **POST `/api/admin/invites`** → the response contains
   `link` and `token` **once**. Only the hash is stored, so a lost link must be
   re-issued, never recovered.
2. Friend opens the link (`/?invite=…`) and registers:
   **POST `/api/auth/register`**.
3. If approval is on, the account is created as `pending` and cannot sign in.
4. Owner approves: **POST `/api/admin/users/:id/status`** `{ "status": "active" }`.

An invitation carries its own expiry, use limit and `requireApproval` flag, and
can be revoked at any time:

```
POST /api/admin/invites/:id/revoke
```

Invite states are inspectable before registering
(`GET /api/auth/invite?token=…` → `valid` / `EXPIRED` / `REVOKED` / `EXHAUSTED`
/ `NOT_FOUND`).

---

## 4. Account lifecycle

| Action | Endpoint | Notes |
| --- | --- | --- |
| Approve / suspend / reactivate | `POST /api/admin/users/:id/status` | suspending **drops every live session immediately** |
| Change role | `POST /api/admin/users/:id/role` | the last active admin cannot be demoted |
| Force a new password | `POST /api/admin/users/:id/password` | drops that user's sessions |
| Delete | `DELETE /api/admin/users/:id` | purges tasks, memory, usage, keys, shares, files, sessions and settings; the audit trail is kept |
| Self-service password change | `POST /api/me/password` | requires the current password |
| Delete my own account | `DELETE /api/me` | requires the password |

Guards: the last active administrator cannot be suspended, demoted or deleted,
and an administrator cannot suspend or delete themselves through the admin
endpoints (`SELF_LOCKOUT`, `LAST_ADMIN`, `SELF_DELETE`).

---

## 5. Quotas

`server/quotas.js`. Defaults (adjustable per user and via `.env`):

| Resource | Default per day |
| --- | --- |
| `text` | 50 |
| `image` | 3 |
| `video_real` | 1 |
| `video_image` | 2 |
| `storageMb` | 500 |

Enforcement is server-side at the point of work:

```
POST /api/chat  →  quotas.enforceQuota(userId, 'text')
```

When a limit is reached the operation **stops**:

```json
{
  "error": {
    "code": "QUOTA_EXCEEDED",
    "message": "Daily limit reached: 50 text AI requests per day. This is an application limit set by the administrator, not a provider guarantee. The limit resets at 2026-12-15T00:00:00.000Z.",
    "details": { "resource": "text", "used": 50, "limit": 50, "resetAt": "2026-12-15T00:00:00.000Z" }
  }
}
```

Two rules worth remembering:

- A request that **failed on the provider side** does not consume quota
  (`usage.ok === false` is skipped). A provider outage must not eat a friend's
  daily allowance; the rate limiter handles abuse.
- These are application limits. The provider's own limits are enforced by the
  adapters, and a request can still fail with `FREE_CAPACITY_UNAVAILABLE` while
  the application quota has room.

---

## 6. Cost protection (mandatory)

Free by default, and impossible to loosen accidentally. Paid usage requires
**all four**:

1. `NEXA_ALLOW_PAID=1` in the environment — the owner's container-level switch.
2. A positive **monthly ceiling** in the dashboard.
3. An explicit `confirm: true` in the request.
4. An acknowledged estimate for the account that would be charged.

`POST /api/admin/policy` is the only way to change it, and it is audited.
Errors: `PAID_DISABLED`, `PAID_DISABLED_BY_ENV`, `PAID_NEEDS_CEILING`,
`PAID_NEEDS_CONFIRMATION`, `PAID_NOT_APPROVED`, `PAID_CEILING_REACHED`,
`PAID_USER_CEILING_REACHED`, `PAID_PROVIDER_CEILING_REACHED`.

There is **no paid fallback anywhere**: `NEXA_ALLOW_UNVERIFIED_FREE=0` keeps the
router fail-closed, and `assertPaidAllowed()` is the single gate for any future
paid call. Ordinary users can never authorise paid use of shared credentials —
they have no permission to touch the policy at all.

---

## 7. Personal API keys

```
GET    /api/me/keys            # masked hints only
POST   /api/me/keys            # { provider, apiKey, label, acknowledgeBilling: true }
DELETE /api/me/keys/:id
```

- Stored with AES-256-GCM; the key material is derived from a persisted
  `data/.data-key` file (mode 0600), not from any user password.
- Every response contains only `••••1234`.
- A key belongs to one user. Another user gets 404 and cannot read it, delete
  it, or see it in any listing.
- `acknowledgeBilling: true` is mandatory: the user's own provider account may
  be charged.
- `userkeys.revealKey(userId, provider)` is the only decrypt path and is for
  internal use by the adapters. **Adapter wiring is still pending** — see the
  pending list in `DELIVERY.md`.

---

## 8. Operations

**Rotate the administrator password** (required if it has ever been in a
repository, a chat, or a screenshot):

```bash
pkill -f 'node server/index.js'          # the server holds the DB in memory
node scripts/rotate-admin-password.js    # prints once, writes data/ADMIN-CREDENTIALS.txt
node server/index.js
```

**Invite a friend:**

```bash
# from the admin dashboard once the UI lands, or over the API:
curl -s -X POST http://127.0.0.1:8090/api/admin/invites \
  -H 'content-type: application/json' -H "cookie: nexa_session=…" -H "x-csrf-token: …" \
  -d '{"role":"user","expiresInHours":168,"maxUses":1,"requireApproval":true}'
```

**Backups.** `data/nexa.json` plus `data/.session-secret` and `data/.data-key`
are the whole state. `store.flush()` writes pending changes immediately and is
called on SIGINT/SIGTERM, so a graceful stop is safe to copy.

**Audit.** `GET /api/admin/audit` (admin only) or `data/audit.log`, which is
append-only and mirrored on every audited action.

---

## 9. Known limits of this stage

- No email delivery: password resets are issued by the owner (a deliberate
  choice to keep the zero-dependency server).
- Quota checks are not transactional. Two simultaneous requests from the same
  account could both pass the final slot; per-user concurrency is 1 in practice
  because the UI awaits each task. Atomic counters would be the next step.
- The UI does not yet expose any of these endpoints.
