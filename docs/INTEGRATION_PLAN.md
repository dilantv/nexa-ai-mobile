# NEXA Upgrade — Integration Plan

Compatibility-first: extend existing modules, add new ones, change nothing that already works.

## Architecture (additive)
```
server/
  master/            NEW  planner + delegator + aggregator (live, not simulated)
  voice/             NEW  TTS/STT via Termux:API + capability detection
  agents.js          + voice, business, master descriptors
  tools.js           + permission levels (1/2/3) + notify/clipboard/tts/search/file tools
  orchestrator.js    + planning/paused states, pause/resume, retry limit, boot recovery
  providers/         + Google Gemini (disabled + unverified by default)
  router.js/index.js mount /api/master, /api/voice; call recovery on boot
public/app.js        + Master panel, Voice panel (mic, indicators, transcript), memory categories
docs/                UPGRADE_AUDIT.md, INTEGRATION_PLAN.md, MASTER_AGENT.md, VOICE.md
scripts/             nexa-start.sh, install.sh
```

## Master agent (real execution)
1. **Plan** a prompt into ordered steps, each assigned to a specialist (LLM planner when a free
   provider is available; deterministic heuristic otherwise).
2. **Delegate**: run each step through the *specialist's own* persona + tool allowlist using the
   existing free-only `routeChat` (actual LLM calls, real tool runs) — no simulated output.
3. **Monitor/aggregate**: persist every step and result on the task; produce a unified final answer.
4. **Resume**: plans are persisted; interrupted steps are marked and can be resumed.

## Task engine
- Add states `planning`, `paused` (existing states untouched).
- `pauseTask` / `resumeTask` endpoints; retry limit via `NEXA_TASK_MAX_ATTEMPTS` (default 3).
- **Boot recovery**: `queued` → re-run; `running`/`planning` → `paused` (interrupted) and resumable.

## Voice
- Server: `/api/voice/{status,speak,listen}` backed by `termux-tts-speak`, `termux-speech-to-text`,
  `termux-microphone-record` (free, on-device). Barge-in = kill the TTS child process.
- Client: mic button, listening/thinking/speaking indicators, live transcript, stop-speaking,
  language (fr-FR/ar-SA/en-US), personality (male/warm/professional), text+voice simultaneously.
- Honest: turn-based STT→LLM→TTS with barge-in; **not** real-time streaming audio.

## Security
- Tools carry `level` 1 (read) / 2 (reversible) / 3 (sensitive → **approval required**).
- Orchestrator refuses level-3 without approval; everything audited. No arbitrary shell execution.

## Provider management
- Add `google_gemini` (OpenAI-compatible endpoint) **disabled + unverified** by default; user must
  add a key and enable it. Existing providers and their keys are preserved.
- Fallback already exists in `routeChat` (tries the next free provider on 429/5xx).

## Sequencing (highest value first)
1. Audit + plan (this file).
2. Tools permission levels (small, unblocks everything).
3. Voice module + routes.
4. Master agent (planner/runner/aggregator) + routes.
5. Task engine: states, pause/resume, recovery, retry limit.
6. Agents: voice + business.
7. Provider: Gemini entry + docs.
8. Memory categories.
9. Dashboard: master status, voice panel, activity timeline.
10. Scripts + docs + tests + verification.

## Explicitly out of scope / needs your input
- True streaming voice (WebRTC/SIP media) — would need a media stack; not claimed.
- Any paid provider or automatic billing — never enabled.
- Unrestricted Android app control — limited to Termux:API + permissions.