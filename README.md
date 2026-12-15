# NEXA AI MOBILE

A mobile-first, **strictly free-only** AI agent platform: central chat, agent
manager, task queue with human approval, execution logs, provider/model manager,
memory, usage/quota dashboard, audit trail and an installable Android app.

- **Live app:** see `data/public-url.txt` (current Cloudflare quick-tunnel URL)
- **Installable APK:** `dist/nexa-ai-mobile-1.0.0.apk` (also served at `/download/nexa-ai-mobile-1.0.0.apk`)
- **Zero runtime dependencies** on the server (Node built-ins only) → small supply-chain surface
- **No paid APIs, no paid fallback.** If no verified-free capacity exists, requests **fail closed** with `FREE_CAPACITY_UNAVAILABLE`.

---

## Architecture

```
┌──────────────────────────── Android APK (WebView) ────────────────────────────┐
│  hardened shell: HTTPS-only, no cleartext, no file access, no embedded secrets │
└───────────────────────────────────┬───────────────────────────────────────────┘
                                    │ https
┌───────────────────────────────────▼───────────────────────────────────────────┐
│  Node.js server (zero deps)                                                    │
│  ├─ auth: scrypt + opaque sessions (HttpOnly cookie) + CSRF double-submit      │
│  ├─ orchestrator: states, retries+backoff, step budget, approvals, audit       │
│  ├─ agents: Researcher / Developer / Automation / Reviewer / General           │
│  ├─ tools: explicit permission allowlist; destructive ⇒ human approval         │
│  ├─ providers: Groq, OpenRouter, Token Harbor, OpenCode Zen*, OmniRoute*       │
│  └─ free-only router: allowlisted models only, no paid fallback                │
│                                    │                                           │
│  provider adapters ───────────────►│──► free-tier APIs only                    │
└────────────────────────────────────┴───────────────────────────────────────────┘
       * disabled by default / requires explicit opt-in
```

### Task lifecycle
`queued → running → (awaiting_approval) → succeeded | failed | cancelled`

Bounded execution: per-task step budget, retry with backoff only on `429/5xx`,
hard per-request fetch timeout. Every step is streamed to the UI over SSE and
persisted. Destructive tool calls pause the task until a human approves or denies.

### Data separation
Every task, memory note, usage row and audit entry is namespaced by `userId`.
The orchestrator worker looks tasks up by id only for internal execution; all API
reads filter by the authenticated user.

---

## Quick start (server)

```bash
cp .env.example .env      # set NEXA_ADMIN_PASSWORD and provider keys
node server/index.js      # http://127.0.0.1:8090
node --test tests/*.test.js
```

On first run the admin account is created. If `NEXA_ADMIN_PASSWORD` is empty a
strong password is generated and printed **once**.

## Providers (free-only)

| Provider | Free access verified? | How free models are enforced |
|---|---|---|
| **Groq** | Yes — official rate-limit docs | static free allowlist (e.g. `openai/gpt-oss-20b`, `openai/gpt-oss-120b`, `qwen/qwen3.8-27b`) |
| **OpenRouter** | Yes — live `/models` pricing | dynamic: only IDs with `pricing.prompt == "0"` and `pricing.completion == "0"` |
| **Token Harbor** | Yes — `$0` tier, no card | static free allowance (`deepseek-v4.1-flash`, `mimo-v2.6-flash`); enable free models in their dashboard |
| **OpenCode Zen** | **No for third-party clients** — docs say free chat models *require OpenCode* | adapter ships **disabled by default**; ToS-respecting fail-closed |
| **OmniRoute** | MIT self-hosted gateway | allowlist only; free-only mode requires an explicit model list |

Add keys from the phone: **Providers → paste key → Save key** (stored server-side
in `data/provider-secrets.json`, mode `0600`, never returned by the API), then
**Discover models → Health check**. Keys can also come from `.env`.

> A provider being *listed* is not proof it is free. Only allowlisted /
> price-verified model IDs are ever routed. Paid IDs are rejected with
> `MODEL_NOT_FREE`; there is no automatic paid switch.

## Agents & tools

| Agent | Allowed tools |
|---|---|
| Researcher | `http.fetch` (SSRF-guarded, domain allowlist), `memory.read/write` |
| Developer | `memory.read/write` |
| Automation | `memory.read/write/delete` (delete = destructive), `calc` |
| Reviewer | `memory.read` |
| General | `memory.read/write`, `calc` |

`code.run` exists but is **disabled**. `http.fetch` blocks private/loopback/
link-local hosts and only allows an explicit domain allowlist.

## Security highlights
- API keys **server-side only**; never in the APK, never in the frontend bundle.
- scrypt password hashing; opaque session tokens stored hashed with expiry.
- CSRF double-submit required on every mutating request.
- Per-IP login rate limit; per-user API rate limit; local daily request cap.
- Strict CSP, `X-Frame-Options: DENY`, no-referrer, no-sniff.
- Append-only audit log (`data/audit.log`) in addition to the in-store trail.
- APK: HTTPS-only (network security config), no cleartext, no file access.
- APK signing key generated locally, password in `android/keys/` (git-ignored).

See [SECURITY.md](SECURITY.md) and [DEPLOYMENT.md](DEPLOYMENT.md).

## Tests
`node --test tests/*.test.js` — 19 tests covering security primitives, the free
gate, tool permissions, and a full mocked-provider orchestrator run (answer, tool
call, destructive-approval pause/resume, failure, data separation).
## ARTEX integration (client only)

NEXA can act as a **client** of a self-hosted [ARTEX](https://example.com) pentest
platform: list/create tasks, read status/findings/coverage/outcome, request retests.
Configure with environment variables (`ARTEX_BASE_URL`, `ARTEX_API_TOKEN`,
`ARTEX_TIMEOUT_SECONDS`, `ARTEX_ALLOW_INSECURE_LOCALHOST`) **or** the admin-only
**ARTEX tab → Settings** (stored server-side in `data/artex-secrets.json`, 0600).
HTTPS is required except for localhost development; the token is never returned to
the app and never logged. See [docs/ARTEX.md](docs/ARTEX.md).

## Live agents, voice & task engine (upgrade)
- **Master agent** — plans, delegates to specialists and aggregates (real execution; see `docs/MASTER_AGENT.md`).
- **Specialist agents** — researcher, developer, automation, reviewer, **voice**, **business**, general.
- **Live voice** — free on-device TTS/STT via Termux:API, mic + transcript + barge-in (`docs/VOICE.md`).
- **Task engine** — `queued/planning/running/paused/succeeded/failed`, retry limit, **pause/resume**, **boot recovery**.
- **Tool permission levels** — L1 read · L2 reversible · **L3 sensitive → human approval**.
- **Memory categories** — general / preference / project / instruction / knowledge / summary.
- **Providers** — Google Gemini added **disabled + unverified**; free-only policy and fallback preserved (see `docs/UPGRADE_AUDIT.md`).
