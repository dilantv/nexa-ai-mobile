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
- Single-role admin in this build (bootstrap user). Admin-only endpoints
  (provider key management) check `role === 'admin'`.
- Strict per-user namespacing on tasks, memory, usage, audit.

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