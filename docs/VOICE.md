# Live Voice (free, on-device)

Voice is integrated into the existing chat interface. It uses **Termux:API** (free) — no paid
speech service.

## Capabilities & endpoints
| Method | Path | Backed by |
|---|---|---|
| GET | `/api/voice/status` | capability detection + languages/personalities |
| POST | `/api/voice/speak` | `termux-tts-speak` (`-l`, `-p`, `-r`) |
| POST | `/api/voice/stop` | kills the running TTS process (barge-in) |
| POST | `/api/voice/listen` | `termux-speech-to-text` |

Detected on this device: TTS ✅, STT ✅, microphone ✅, notifications ✅, clipboard ✅.

## UI
In **Chat**: **Speak** (mic), **Voice → send**, **Stop voice**, language (`en-US`, `fr-FR`,
`ar-SA`), personality (`male-warm-professional` default, `male-calm`, `female-warm`),
**speak replies** toggle, a live transcript box and a status line
(listening… / thinking… / speaking). Text and voice work simultaneously.

## Honest scope
- This is **turn-based**: speech → text (STT) → LLM → speech (TTS). It is **not** real-time
  streaming conversational audio; Android does not expose a live audio bus to apps.
- **Interruption/barge-in** = *Stop voice* kills the TTS process immediately; a new mic turn
  starts a fresh reply.
- Default personality is male, warm, professional; French/Arabic/English supported via the
  Android TTS language (`fr-FR`, `ar-SA`, `en-US`).
- Voice replies require Termux:API; if absent the UI shows "Voice unavailable" and everything
  else keeps working.

## Security
- Voice routes require an authenticated session and **CSRF** on POSTs.
- Spoken text is length-bounded; no audio is stored.