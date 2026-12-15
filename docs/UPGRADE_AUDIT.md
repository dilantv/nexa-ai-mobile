# NEXA Upgrade — Compatibility Audit

Date: 2026-12-15 · Scope: existing project (no rebuild). No secrets are included.

## 1. Stack (as-is)
- **Runtime:** Node.js 24, **zero runtime npm dependencies** (Node built-ins only).
- **Backend:** `node:http` + hand-rolled router (`server/router.js`), modular mounts
  (`/api/*`, `/api/assistant/*`, `/api/artex/*`, `/api/threecx/*`).
- **Frontend:** vanilla JS PWA (`public/app.js`, `styles.css`, `index.html`), service worker,
  mobile-first, real SVG icons, NEXA brand assets.
- **Android:** WebView shell APK (`android/`), built locally via aapt2/d8/apksigner; CI workflow present.
- **Store:** single JSON file (`data/nexa.json`, atomic writes) + `data/audit.log`; per-user namespacing.

## 2. Existing AI providers / integrations
- **Providers (`server/providers/`):** Groq, OpenRouter, Token Harbor, OpenCode Zen (disabled),
  OmniRoute (disabled). Strict **free-only gate**, no paid fallback, dynamic free-model discovery
  (`-free` / `:free` suffix, OpenRouter pricing filter).
- **LLM router:** `routeChat()` — iterates free+configured providers, retries on 429/5xx, fails closed.
- **External services:** ARTEX (client), 3CX (control plane). Personal Assistant (tasks/briefings, 3CX calls).

## 3. Existing agent / task / voice / memory modules
- **Agents (`server/agents.js`):** researcher, developer, automation, reviewer, general (personas + tool allowlists).
- **Orchestrator (`server/orchestrator.js`):** states `queued → running → (awaiting_approval) → succeeded | failed | cancelled`;
  bounded steps, retry with backoff, destructive-tool approval, SSE + persisted step log, per-user separation.
- **Tools (`server/tools.js`):** memory.read/write/delete, calc, http.fetch (SSRF guard + allowlist), code.run (disabled).
- **Memory:** key/value + search, per-user (`store.searchMemory`).
- **Voice:** **none** (no TTS/STT anywhere).
- **Avatar:** brand mark only (no avatars/animation).

## 4. Auth, permissions, quotas
- scrypt passwords, opaque hashed sessions, CSRF double-submit, rate limits, audit trail.
- RBAC: `admin` / `user` with a permission catalogue (`server/rbac.js`); quota engine (`server/quotas.js`);
  per-user provider keys (`server/userkeys.js`, AES-256-GCM).

## 5. Mobile responsiveness
- Single-column, sticky header, bottom tab bar, safe-area insets, glassmorphism, `?v=` cache-busting.
  Tabs today: Chat, Assistant, 3CX, ARTEX, Agents, Tasks, Logs, Providers, Memory, Usage, Settings, Audit.

## 6. Environment variables (names only)
`NEXA_PORT/HOST/DATA_DIR/PUBLIC_URL/ADMIN_USER/ADMIN_PASSWORD/SESSION_SECRET/SESSION_TTL_MS`,
`NEXA_ALLOW_UNVERIFIED_FREE`, `NEXA_ALLOW_PAID`, `NEXA_MONTHLY_CEILING_USD`, `NEXA_PER_USER_CEILING_USD`,
`NEXA_REGISTRATION_MODE`, `NEXA_INVITE_*`, `NEXA_RESET_TTL_MINUTES`, `NEXA_QUOTA_*`,
`GROQ_API_KEY`, `OPENROUTER_API_KEY`, `TOKENHARBOR_API_KEY`, `OPENCODE_API_KEY`/`NEXA_ENABLE_OPENCODE_ZEN`,
`OMNIROUTE_BASE_URL/API_KEY`, `NEXA_PERSONAL_*`, `THREECX_*`, `ARTEX_*`.

## 7. Gaps vs. the requested upgrade (detected)
| Requested | Status |
|---|---|
| Live **master agent** that plans + delegates + aggregates | **Missing** (single-agent only) |
| Specialist agents: **Voice**, **Business** | **Missing** (researcher/developer/automation/reviewer/general exist) |
| **Voice** (TTS/STT, transcript, interrupt, FR/AR/EN) | **Missing** (Termux:API available: tts/speech/mic/notification/clipboard all present) |
| Task states **pending/planning/paused/…**, resume after restart | **Partial** (queued/running/awaiting_approval/succeeded/failed/cancelled; no planning/paused, no boot recovery) |
| **Permission levels 1–3** on actions | **Partial** (destructive flag exists; no explicit levels) |
| **Memory categories** | **Partial** (flat key/value) |
| **Gemini free tier** | **Missing** |
| Search provider for research | **Missing** (only allowlisted `http.fetch`) |
| Android integrations (notify/clipboard/TTS/STT) | **Missing** |
| Master/voice/activity dashboard | **Missing** |
| Duplicated/incomplete | None found; modules are clean and non-overlapping. |

## 8. Risk notes
- Keep the zero-dependency approach where possible; Termux:API is invoked via child processes.
- Do not disturb the free-only policy or existing provider configs.
- SSE may be buffered by the tunnel (already handled client-side with polling).
- Android restricts background/audio; voice is turn-based (STT→LLM→TTS) with barge-in, not true streaming audio.