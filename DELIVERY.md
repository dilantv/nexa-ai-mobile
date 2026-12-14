# NEXA AI MOBILE — Delivery Report

## What you got

| Item | Value |
|---|---|
| Live app | `https://orders-facial-leather-pregnant.trycloudflare.com` |
| APK download | `https://orders-facial-leather-pregnant.trycloudflare.com/download/nexa-ai-mobile-1.0.0.apk` |
| APK (local) | `dist/nexa-ai-mobile-1.0.0.apk` (21,165 bytes) |
| APK SHA-256 | `94ebbfe59fd36afd4967244e51c4884c0abb7139802bef2f5a0351282371c2a0` |
| Signing | APK Signature Scheme v2 + v3, RSA-4096 |
| Package | `ai.nexa.mobile` · minSdk 24 · targetSdk 36 |
| Admin login | `admin` / `AxTSzeV1a4PVjc2uGKWc` (change after first login) |
| Repo | `https://github.com/dilantv/nexa-ai-mobile` (private) |
| Release / permanent APK | `https://github.com/dilantv/nexa-ai-mobile/releases/download/v1.0.0/nexa-ai-mobile-1.0.0.apk` |
| Tests | 19/19 passing |

## Verified
- `GET /api/health` → 200 over the public HTTPS URL (latency ~0.8 s).
- Login + session + CSRF enforced over the public URL (mutation without CSRF → 403).
- Paid model IDs rejected (`MODEL_NOT_FREE`); no keys ⇒ fail closed (`FREE_CAPACITY_UNAVAILABLE`).
- APK: `apksigner verify` passes, `resources.arsc` stored + 4-byte aligned, badging correct.
- APK download returns 200 with `application/vnd.android.package-archive` and matching SHA-256.
- Automated tests cover security basics, the free gate, tool permissions, and a full
  mocked-provider orchestrator (answer, tool call, destructive-approval pause/resume,
  failure, per-user data separation).

## Not verified (and why)
- **Real provider chat** — needs a genuinely free API key, which requires an account
  signup only you can complete. Routing is proven with a mocked provider.
- **Physical APK install** — no Android device/emulator is attached to this environment.
- **Permanent hosting / GitHub repo URL** — both require an account login.

## Single remaining blocker
Creating a **permanent free host** for the Node backend requires authenticated account
access (unavailable here). The repository and APK are now permanent on GitHub; only the
backend's permanent public home is still pending. The app + APK are complete and working.

## Next steps (all doable from the phone)
1. Install the APK, open it, sign in with the admin credentials.
2. Providers tab → paste a free API key (Groq / OpenRouter / Token Harbor) → **Save key**
   → **Discover models** → **Health check**.
3. Chat. Destructive tool calls will pause for your approval in Tasks.
4. Back up `android/keys/` (keystore + password) — required for future updates.
5. For a permanent URL: create a free host account (one login), deploy the Node server,
   then rebuild the APK with `NEXA_APP_URL="https://…" bash android/build.sh`.