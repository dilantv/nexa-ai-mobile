# Security Notes — NEXA AI MOBILE

## Secrets
- Provider API keys live **only on the server**. They are loaded from `.env`
  or from `data/provider-secrets.json` (mode `0600`). The API returns a
  `configured: true/false` boolean, never the key. Verified by test: the key
  string never appears in `/api/providers`.
- The APK and frontend bundle contain **no** provider secrets.
- `.env`, `data/`, `android/keys/`, `*.jks`, `*.apk` are git-ignored.

## Authentication & sessions
- Passwords hashed with `scrypt` (N=16384, r=8, p=1) + random salt.
- Session tokens are 256-bit random, stored **hashed** (HMAC-SHA256) with expiry.
- Cookie: `HttpOnly`, `SameSite=Lax`, `Secure` when the request arrives over HTTPS
  (detected via `X-Forwarded-Proto` behind the tunnel).
- CSRF: per-session token, required in `x-csrf-token` on all state-changing calls
  (double-submit). Verified: mutation without it returns `403 CSRF`.
- Login attempts rate-limited to 8 / 5 min per IP.

## Authorization
- Two roles since stage 2: `admin` (the owner) and `user` (an invited friend).
  Permissions live in `server/rbac.js` and are enforced by
  `assertCan(user, permission)` on the server; hiding a UI control is never
  treated as a security control.
- Administrator-only: user management, invitations, password resets, provider
  enable/refresh/health, provider secrets, quotas, cost policy, system health
  and the global audit log. An ordinary user receives `403 FORBIDDEN`.
- Strict per-user namespacing on tasks, memory, usage, userkeys, shares, files,
  sessions and settings. Cross-tenant access returns 404 (or `removed:false`),
  never another user's data.
- The last active administrator cannot be suspended, demoted or deleted, and an
  administrator cannot lock themselves out (`SELF_LOCKOUT`, `LAST_ADMIN`,
  `SELF_DELETE`).
- Suspension and password resets drop every live session immediately, so a
  stale cookie stops working at once.

## Multi-user accounts
- Registration is invitation-only by default (`NEXA_REGISTRATION_MODE=invite`).
  Invitation tokens are 192-bit and stored **hashed**; the raw token is returned
  once at creation and never again. Invitations carry an expiry, a use limit and
  an optional approval requirement, and can be revoked.
- New accounts may start as `pending` and cannot sign in until an administrator
  approves them (`ACCOUNT_PENDING`, `ACCOUNT_SUSPENDED`).
- Password resets are single-use, expiring, hashed tokens. The request endpoint
  answers identically for unknown usernames, so it cannot enumerate accounts.
- Account deletion purges every row owned by that tenant. The audit trail is
  deliberately retained (append-only, no personal data).

## Personal API keys
- Per-user provider keys are encrypted with AES-256-GCM before they are written;
  the data key lives in `data/.data-key` (mode 0600) and is not derived from any
  user password.
- Every API response exposes only a `••••1234` hint. The plaintext never appears
  in a response, a log line, or `data/nexa.json`.
- Storing a key requires an explicit billing acknowledgement, because the user's
  own provider account may be charged.
- `scripts/verify-multiuser.js` asserts that the plaintext is absent from the
  database file and invisible to other users (including the administrator).

## Cost protection
- Free by default. Paid usage requires all of: `NEXA_ALLOW_PAID=1`, a positive
  monthly ceiling, `confirm: true`, and an acknowledged estimate for the account
  being charged. Anything missing keeps the operation blocked, and there is no
  paid fallback path in the router.
- `assertPaidAllowed()` is the single gate for any future paid call; ordinary
  users have no permission to modify the policy.

## Quotas
- Per-user daily limits are enforced server-side before the work starts
  (`QUOTA_EXCEEDED` with `details.resetAt`), so the client can explain which
  limit was hit and when it resets.
- A request that failed on the provider side does not consume quota, so a
  free-tier outage cannot drain an account's allowance. Abuse is handled by the
  rate limiter instead.

## Input handling
- JSON body limit 1 MB; strict validators (`str`, `oneOf`, `idStr`).
- SSRF guard for `http.fetch`: blocks localhost/loopback/private/link-local/
  metadata hosts, requires `http(s)`, and enforces a domain allowlist.
- No `eval`: the `calc` tool uses a shunting-yard evaluator over a strict charset.

## Orchestrator safety
- Bounded steps per task; retries only on retryable status (429/5xx) with backoff.
- Destructive tools (`memory.delete`, disabled `code.run`) require explicit human
  approval; the task pauses in `awaiting_approval`.
- Tool permissions are an explicit per-agent allowlist, enforced at execution time.

## Transport
- Public TLS terminated by Cloudflare (quick tunnel). App enforces HTTPS-only and
  refuses cleartext traffic.

## APK signing
- Release keystore generated locally at `android/keys/nexa-release.jks` (RSA-4096,
  ~30-year validity). Password in `android/keys/keystore.password` (mode `0600`).
- Signed with APK Signature Scheme v2 + v3, verified with `apksigner verify`.
- **Backup procedure:** copy `android/keys/` to an encrypted offline location
  (password manager attachment / encrypted archive) **now**. Losing the keystore
  means future updates cannot be installed over this app (Android rejects a
  different signing identity). Never commit or share these files.

## Known limitations
- Cloudflare quick tunnel is free and needs no login but is **not permanent**;
  its hostname changes if the tunnel process restarts.
- Free provider tiers have small quotas (e.g. Groq free: 10 RPM / 100 RPD).
- Token Harbor free-route traffic may be retained/reviewed per their policy.
- OpenCode Zen free chat models are ToS-restricted to the official OpenCode
  client, so that adapter is disabled by default.