# 3CX integration (control plane only)

NEXA talks to your **3CX PBX** as a client. It can test connectivity, list users,
ask 3CX to place a call to an extension, and read the call log. It is the **only**
telephony integration (Twilio, WhatsApp and the SIM gateway were removed).

## Configuration

Environment variables (server-side):

| Variable | Default | Meaning |
|---|---|---|
| `THREECX_BASE_URL` | *(empty)* | e.g. `https://pbx.example.com:5001` |
| `THREECX_API_TOKEN` | *(empty)* | bearer token (if your setup uses one) |
| `THREECX_CLIENT_ID` / `THREECX_CLIENT_SECRET` | *(empty)* | client-credentials (OAuth2) alternative |
| `THREECX_DEPARTMENT` | *(empty)* | optional department/scope |
| `THREECX_TIMEOUT_SECONDS` | `30` | per-request timeout (1–300) |
| `THREECX_ALLOW_INSECURE_LOCALHOST` | `false` | allow plain `http://` for localhost only (development) |

Or use the **3CX tab → Settings** (admin). Values are stored in
`data/threecx-secrets.json` (0600) and never returned to the app; only
`hasApiToken` / `hasClientCredentials` / `configured` booleans are exposed.
HTTPS is required for non-localhost hosts; certificate validation is never disabled.

## Endpoints used (configurable — verify against YOUR edition)
| Purpose | Default path |
|---|---|
| OAuth2 client-credentials token | `POST /connect/token` |
| Connection test + users | `GET /xapi/v1/Users` |
| Place a call | `POST /xapi/v1/CallControl/MakeCall` (body `{ extension }`) |
| Active calls | `GET /xapi/v1/ActiveCalls` |
| Call log | `GET /xapi/v1/CallLog` |

Auth: `Authorization: Bearer <token>` (either your static token, or one obtained
from `/connect/token` with client credentials, cached until expiry).

### Error handling
| Status | Meaning |
|---|---|
| 400 | bad request |
| 401 | authentication failed — check token / client credentials |
| 403 | denied — role/permission, or your **edition does not expose the API** |
| 404 | endpoint not found — verify the API path for your edition |
| 409 | conflicting state |
| 5xx | temporarily unavailable; **GET** requests are retried with bounded backoff |

No token or full `Authorization` header is ever logged.

## Honest limitations (important)
1. **3CX cannot run inside Termux/Android.** It is a Debian PBX service (systemd,
   x86_64/arm64 Debian). There is no free way to run 3CX on this phone.
2. **Free ways to get 3CX:** the 3CX **free hosted instance**, or self-hosting 3CX on
   a free-tier VM (most free tiers require a card). Access is via the **3CX Web
   Client** in your phone's browser.
3. **The HTTP API is edition-gated.** The Call Control / Configuration API is not
   available on every 3CX edition — check your 3CX admin console. If it is not
   exposed you will get `403`/`404`; the paths above are configurable for that reason.
4. **Real-time AI voice is NOT implemented.** 3CX can *ring* your extension, but to
   have the AI actually *speak and listen* on the call, the AI must be a **SIP/WebRTC
   media endpoint** (an extra extension with RTP + TTS/STT), which needs a SIP/WebRTC
   stack in Node. This client is the control plane only. A free path exists later
   (3CX free + a `sip.js`/WebRTC extension for the AI) but it is a separate, larger
   piece of work and is not claimed to work here.
5. **PSTN calling** (to a normal phone number) still needs a SIP trunk/GSM gateway,
   which is not free. Internal extension-to-extension calls do not.

## Tests
`node --test tests/threecx.test.js` — configuration parsing, HTTPS validation, bearer
header injection, client-credentials token caching, error mapping (400–5xx), the
`makeCall` flow, and the GET-only retry policy, all against a mocked server. No real
3CX instance is contacted.

## Security
- Admin-only routes; CSRF on every mutation.
- Secrets server-side (`0600`), never in the frontend, source control or logs.
- Responses are treated as untrusted: only known fields are read and bounded.