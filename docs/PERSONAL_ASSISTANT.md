# NEXA Personal Assistant (Stage 4)

A modular agent inside NEXA — **not** a separate app. Admin-only. It reuses the
existing auth, RBAC, store, free-only LLM router and audit trail, and adds
telephony (Twilio), WhatsApp Cloud API, speech-to-text, workflows and cost guards.

> **Status: implemented and unit-tested with mocks. NOT activated.**
> No real phone call, WhatsApp message or voice transcription has been executed,
> because that requires your Twilio/Meta credentials and explicit authorization.
> Nothing here turns on a paid service automatically.

## Files

```
server/personal/
  index.js      module init (starts the scheduler)
  settings.js   settings model, validation, phone masking, credential status
  guard.js      activation/opt-out/quiet-hours/spend checks + webhook signatures
  twilio.js     Programmable Voice adapter (TwiML, calls, SMS, signature check)
  whatsapp.js   Meta WhatsApp Cloud API adapter (text, template, media, parsing)
  speech.js     STT via free-tier Whisper-compatible endpoint (Groq by default)
  assistant.js  briefings, summaries, reply understanding (LLM + deterministic fallback)
  workflows.js  delivery + scheduled morning/evening/follow-up ticks
  routes.js     /api/assistant/* and /api/webhooks/*
```

Mount points added to the existing router:
`/api/assistant/*` (admin, session + CSRF) and `/api/webhooks/*` (signed, public).

## What works with zero credentials
- Task tracking, notes, daily/weekly summaries.
- Morning/evening briefing **text** (deterministic; LLM used when a free provider is configured).
- Reply understanding via deterministic rules ("done", "not yet", "add …").
- Settings, authorization flow, quiet hours, spend guard, audit log.
- Everything fails **closed** for calls/WhatsApp until credentials + verification exist.

## Twilio (outbound calls)
1. Create a Twilio account and buy/verify a voice-capable number (Twilio is a **paid**
   service; trial credit may apply — you must provide it, nothing is purchased here).
2. In **Assistant → Credentials**, set `Account SID`, `Auth Token`, `From number` (E.164).
3. Set `NEXA_PUBLIC_URL` to the public HTTPS URL (the tunnel). Twilio must be able to
   fetch the TwiML webhook.
4. In Twilio, set the number's Voice webhook to `POST {NEXA_PUBLIC_URL}/api/webhooks/twilio/voice`.
5. Save settings: primary caller ID, destination number, **daily + monthly USD limits**,
   max call seconds, language, quiet hours. Verify the destination number.
6. Enable calls, then either let the schedule run or press **Call me now**.

Conversation design: the assistant's line is spoken inside
`<Gather input="speech" speechTimeout="auto" bargeIn="true">`, so you can interrupt it.
Speech recognition + TTS are Twilio's (real-time, two-way). Each turn is persisted to
the call transcript; the status callback stores duration, cost and a short summary.

## WhatsApp (Cloud API only)
1. Create a Meta app with the WhatsApp product, a Business phone number and a
   permanent token. (No WhatsApp Web / QR automation is used anywhere.)
2. In **Credentials**, set `token`, `phoneNumberId`, `verifyToken`, `appSecret`.
3. Webhook URL: `{NEXA_PUBLIC_URL}/api/webhooks/whatsapp`; subscribe to `messages`.
   Verification uses `hub.verify_token` = your verify token.
4. Add your WhatsApp number in settings and verify it.
5. Inbound **text** is understood directly. Inbound **voice notes** are downloaded,
   transcribed via the STT adapter (Groq Whisper free tier by default), then understood.
   Replies are sent conversationally; templates can be used with
   `POST /api/assistant/whatsapp/send { body, template:{name,language,components} }`.

### WhatsApp Business Calling API
Not implemented. Meta's calling capability is gated by account/business eligibility and
country rollout; it cannot be assumed available. **This build retains ordinary WhatsApp
messaging plus conventional Twilio phone calls.** If your Meta account exposes Calling
API in your region, it can be added as another adapter without changing the rest.

## Telephony options (pick one per account)

| Option | Cost | How it reaches a phone number | Status |
|---|---|---|---|
| **Twilio** | paid (trial credit) | carrier PSTN + real-time STT/TTS + barge-in | implemented (needs your Twilio account) |
| **Local SIM gateway (this phone)** | free (uses your SIM minutes) | `termux-telephony-call` dials from your SIM | implemented (Termux:API required) |
| **3CX / SIP PBX** | PBX is free-ish, **PSTN is not** | needs a **SIP trunk** (paid) or a **GSM/VoIP gateway device** | not implemented |

### Local SIM gateway (recommended for free testing)
Set **Telephony provider = sim** in Assistant settings. NEXA then dials your verified
destination number from **this phone's SIM** and drives the conversation on-device:

- `termux-telephony-call <number>` — places the call from your SIM.
- `termux-tts-speak "<text>"` — the AI speaks (text-to-speech).
- `termux-speech-to-text` / `termux-microphone-record` — the AI listens (speech-to-text).

**Hard limits (not hidden):**
1. Android forbids apps from injecting audio **into** a cellular call. The only
   practical method is the **speakerphone loop**: NEXA speaks on the speaker and the
   live call's microphone carries it to the other side. **You must enable speakerphone**
   when you answer.
2. Quality/echo depend on the device; it is not carrier-grade.
3. Requires the **Termux:API** app installed and granted `CALL_PHONE` + `RECORD_AUDIO`.
4. It is a manual, push-to-talk style flow (Speak / Listen buttons), not a
   fully automated two-way loop, because call audio cannot be intercepted.

The SIM path skips the paid guards (no spend limits) but still enforces: assistant
activated, calls enabled, destination **verified**, not opted out, and outside quiet hours.

### Why not 3CX?
3CX is a PBX (call routing), not a carrier. To place a call to a real mobile number it
still needs a **SIP trunk from a telecom provider (paid)** or a **GSM gateway device**
(SIM box hardware). 3CX's free licence does not include PSTN minutes, and Android
cannot bridge its own SIM audio into a SIP server without root. If you later have a SIP
trunk or a GSM gateway, a SIP adapter (SIP + RTP + TTS/STT) can be added as another
provider without changing the rest of the system.

## Security & cost controls

- Admin-only routes (`isAdmin`), CSRF on every mutation, secrets in `data/personal-secrets.json` (0600), never returned.
- **Explicit activation**: POST `/api/assistant/authorize` with the exact phrase
  `ACTIVATE PERSONAL ASSISTANT`; `acknowledgePaid` must be set for calls.
- **Number ownership**: a 6-digit code is sent to the number; only a matching code marks it verified. Changing a number resets verification.
- **Only the configured, verified number** can be called or messaged.
- **Quiet hours**, **opt-out** (`STOP`/`START`), and **spend limits** are enforced server-side.
- Calls require `confirm:true`; spend is checked against daily/monthly USD limits before dialing.
- **Webhook signatures** are verified: Twilio `X-Twilio-Signature` (HMAC-SHA1) and Meta `X-Hub-Signature-256` (HMAC-SHA256). Missing secrets fail closed outside test mode.
- All calls/messages are logged with status, cost and timestamps; actions are audited.

## Env / credentials
`.env.example` lists `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`,
`WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_VERIFY_TOKEN`,
`WHATSAPP_APP_SECRET`, `NEXA_STT_API_KEY`, `NEXA_PUBLIC_URL`,
`NEXA_PERSONAL_TEST_MODE`, `NEXA_CALL_PER_MIN_USD`, `NEXA_WA_MESSAGE_USD`.
They can also be entered from the Assistant credentials panel (stored server-side).

## Tests
`node --test tests/personal.test.js` — 14 tests: E.164 + settings validation, phone
masking, quiet-hours wrap, fail-closed call guard ordering, Twilio & Meta signature
verification, barge-in TwiML, WhatsApp webhook parsing (text + voice), deterministic
briefing, "done"/"add" reply interpretation, LLM-fallback behaviour, summary counts.
Full suite: 49/49 passing.

### Not verified (requires your accounts)
- Real outbound call, real-time speech recognition/TTS, barge-in on a live call.
- Real WhatsApp send/receive, voice-note download + transcription.
- WhatsApp Calling API availability.
- Actual Twilio/Meta pricing and country availability.

## Scheduled workflows
Every 60 s the scheduler checks each admin's timezone and fires:
- morning briefing at `schedule.briefing`
- evening review at `schedule.evening`
- follow-up question at `schedule.followUp` (first open task)
Delivery uses WhatsApp if enabled+verified, else a call if enabled+verified; otherwise
the briefing is only produced on demand. Duplicate sends per day are prevented by
`lastBriefingDate` / `lastEveningDate` / `lastFollowUpDate`.