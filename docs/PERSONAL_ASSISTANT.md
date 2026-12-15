# NEXA Personal Assistant (3CX-only telephony)

A modular, admin-only agent inside NEXA. It reuses the existing auth, RBAC, store,
free-only LLM router and audit trail. **Telephony is 3CX only** — Twilio, WhatsApp
and the local-SIM gateway were removed.

> Status: implemented and unit-tested with mocks. Not activated. No real 3CX call
> has been placed (that needs your 3CX instance + credentials).

## Files
```
server/personal/
  index.js      module init (starts the scheduler)
  settings.js   settings model + validation
  guard.js      activation / opt-out / quiet-hours / outbound-call guard
  assistant.js  briefings, summaries, reply understanding (LLM + deterministic fallback)
  workflows.js  delivery (in-app always; 3CX call optional) + scheduler
  routes.js     /api/assistant/*  (admin-only)
server/threecx/
  client.js     3CX control-plane client (test, users, makeCall, call log)
  routes.js     /api/threecx/*    (admin-only)
```

## What works with zero credentials
- Task tracking, notes, daily/weekly summaries.
- Morning/evening briefings and follow-up questions (deterministic; LLM-enhanced when a free provider is set).
- Reply understanding ("done", "not yet", "add …").
- Every briefing/follow-up is **always stored in-app** so it is visible even without telephony.
- All outbound-call actions fail **closed** until 3CX is configured and the destination is confirmed.

## Telephony: 3CX only
Configure 3CX either via environment variables or the **3CX tab** (admin). Then in
**Assistant → Settings**: set the **destination** (a 3CX extension like `1001`, or a
number), tick "I confirm this destination is mine", enable outbound calls, and Save.

- Delivery: `runBriefing` writes the text in-app and, when calls are enabled + the
  destination is confirmed + 3CX is configured, also asks 3CX to place a call.
- **Call me now via 3CX** triggers the same outbound call on demand.
- The AI's message is always available in **In-app messages**; the call itself is a
  3CX control-plane action (see `docs/THREECX.md` for the voice-media limitation).

## Security & cost controls
- Admin-only routes; CSRF on every mutation.
- Explicit activation phrase `ACTIVATE PERSONAL ASSISTANT`.
- Outbound guard: activated + calls enabled + destination **confirmed** + not opted
  out + outside quiet hours. No paid carrier is involved (3CX only).
- 3CX credentials live in `data/threecx-secrets.json` (0600) and are never returned.
- All calls/briefings are logged; actions are audited.

## Env / credentials
`NEXA_PERSONAL_ENABLED`, `NEXA_PERSONAL_TEST_MODE`, `NEXA_PUBLIC_URL`,
`THREECX_BASE_URL`, `THREECX_API_TOKEN`, `THREECX_CLIENT_ID`, `THREECX_CLIENT_SECRET`,
`THREECX_DEPARTMENT`, `THREECX_TIMEOUT_SECONDS`, `THREECX_ALLOW_INSECURE_LOCALHOST`.

## Tests
`node --test tests/*.test.js` — assistant settings/guard/briefing/interpretation plus
8 3CX client tests (config parsing, HTTPS validation, auth header, client-credentials
token flow, error mapping, makeCall, retry policy) against a mocked server.

## Not verified (needs your 3CX instance)
- A real outbound 3CX call, real user list and call log.
- Which 3CX edition exposes the API you need.
- Real-time AI voice on the call (see `docs/THREECX.md`).