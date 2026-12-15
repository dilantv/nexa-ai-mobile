# ARTEX integration (client only)

NEXA talks to a **self-hosted ARTEX** pentest platform as an **external service**.
It is only a client: it lists/creates tasks, reads status/findings/coverage/outcome
and requests retests. No ARTEX agent code is copied here and there are no attack
buttons or exploitation techniques.

## Configuration

Environment variables (server-side):

| Variable | Default | Meaning |
|---|---|---|
| `ARTEX_BASE_URL` | *(empty)* | e.g. `https://artex.example.com` |
| `ARTEX_API_TOKEN` | *(empty)* | bearer token |
| `ARTEX_TIMEOUT_SECONDS` | `30` | per-request timeout (1–300) |
| `ARTEX_ALLOW_INSECURE_LOCALHOST` | `false` | allow plain `http://` **for localhost only** (development) |

They can also be edited in the app: **ARTEX tab → Settings** (admin only). Values
set there are stored in `data/artex-secrets.json` (mode `0600`) and **never**
returned by the API; only `hasToken` / `configured` booleans are exposed.

HTTPS is required for non-localhost hosts, and certificate validation is never
disabled. Plain HTTP is only accepted for `localhost`/`127.0.0.1`/`::1` when the
development flag is on.

## Service layer

`server/artex/client.js` exposes `createClient()` with:

`testConnection()`, `listTasks()`, `createTask(name, target)`, `pauseTask(id)`,
`deleteTask(id)`, `listFindings()`, `updateFinding(id, fields)`,
`retestFinding(id)`, `getCoverage(id)`, `getOutcome(id)`, and `login(user, pass)`.

Endpoints used: `POST /api/auth/login`, `GET|POST /api/tasks`,
`POST /api/tasks/{id}/pause`, `DELETE /api/tasks/{id}`, `GET /api/findings`,
`PATCH /api/findings/{id}`, `POST /api/findings/{id}/retest`,
`GET /api/tasks/{id}/coverage`, `GET /api/tasks/{id}/outcome`.

All requests send `Authorization: Bearer <token>`, JSON bodies, and the configured
timeout. Unknown response fields are ignored and every string is bounded, so minor
ARTEX version changes don't break the client.

### Error handling
| Status | Message / code |
|---|---|
| 401 | "session expired — update the API token" (`ARTEX_UNAUTHORIZED`) |
| 403 | "permission or scope denied" (`ARTEX_FORBIDDEN`) |
| 404 | "task or finding no longer exists" (`ARTEX_NOT_FOUND`) |
| 409 | "task is in a conflicting state" (`ARTEX_CONFLICT`) |
| 5xx | "temporarily unavailable" (`ARTEX_SERVER_ERROR`) |

Only **idempotent GET** requests are retried on 5xx, with bounded exponential
backoff (3 attempts, ≤2 s). Errors are never swallowed; the HTTP status and
`x-request-id`/`cf-ray` (when present) are surfaced to the user.

## UI (ARTEX tab, admin only)
1. **Settings** — base URL, token, timeout, localhost dev flag, **Test connection**, Save.
2. **Tasks** — list (name, target, status); create with name + explicitly authorized
   target; **Coverage**, **Outcome**, **Pause**, **Delete**.
3. **Findings** — title, severity, status; update status; **Retest**.
4. Creating a task requires ticking "target is owned by me or covered by written
   authorization" **and** a confirmation dialog before the request is sent.

## Security
- Admin-only routes; CSRF required on every mutation.
- Token stored server-side (`0600`), never in the frontend, source control, or logs.
- ARTEX responses are treated as untrusted: only known fields are read, strings are
  bounded, HTML is never rendered (the UI escapes all values).
- `testConnection()` uses `GET /api/tasks` purely as a connectivity/token probe.

## Tests
`node --test tests/artex.test.js` — configuration parsing, base-URL/HTTPS validation,
auth-header injection, response shaping (unknown fields dropped), error mapping for
401/403/404/409/5xx, the create-task flow, and the retry policy (GET only), all
against a **mocked** local HTTP server. No real ARTEX instance is contacted.