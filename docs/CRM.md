# Local CRM + 3CX contact lookup

A free, self-hosted contacts/leads store inside NEXA. No external account, no paid CRM.

## Data model
`{ id, userId, name, company, phone, email, stage, tags[], notes[{text,at}], createdAt, updatedAt }`
Stages: `lead · contact · customer · partner · other`. Per-user (namespaced by `userId`).

## API (authenticated, CSRF on writes)
| Method | Path | Purpose |
|---|---|---|
| GET | `/api/crm?q=&stage=&tag=` | list/search contacts |
| POST | `/api/crm` | create contact |
| GET/PATCH/DELETE | `/api/crm/:id` | read / update / delete |
| POST | `/api/crm/:id/notes` | add a note |
| GET | `/api/crm/meta` | the 3CX lookup URL + token |

## Agent tools
| Tool | Level | Notes |
|---|---|---|
| `crm.search` | 1 (read) | available to researcher, automation, voice, business, general |
| `crm.upsert` | 2 (reversible) | create/update by phone — business, general |
| `crm.delete` | **3 (sensitive)** | **requires human approval** |

Phone numbers are matched by their last 9 digits, so `+33 6 12 34 56 78`, `0612345678`
and `612345678` resolve to the same contact.

## 3CX inbound-call lookup (custom CRM template)
There is a **public, token-protected** endpoint for 3CX:

```
GET {NEXA_PUBLIC_URL}/api/crm/lookup?phone=%CallerNumber%&token=<NEXA_CRM_TOKEN>
```
Response:
```json
{ "found": true, "displayName": "Caller One", "name": "Caller One",
  "company": "NEXA", "email": "c@x.com", "stage": "customer", "source": "nexa" }
```

Setup in **3CX → Integrations → CRM → Add → Custom/HTTP template**:
1. **Request URL:** the URL above (3CX replaces `%CallerNumber%` per call).
2. **Method:** `GET`.
3. **Output mapping:** map *Contact name* → `displayName` (or `name`), *Company* → `company`,
   *Email* → `email`. (Exact field names depend on your 3CX CRM template editor; the JSON
   keys above are what NEXA returns.)
4. Save and test with an inbound call.

Token: generated once and stored server-side (`NEXA_CRM_TOKEN` env, or the persisted
`data/.crm-token`). Visible to an authenticated user under **CRM tab → 3CX lookup**. Rotate it
by changing `NEXA_CRM_TOKEN` in `.env` and restarting.

## Security
- Writes require an authenticated session + CSRF; reads are per-user.
- The lookup endpoint requires the shared token (**403 without it**) and never exposes other users' data beyond the single matched contact's name/company/email.
- HTTPS is required in production (the token travels in the URL — keep it on TLS).

## Tests
`node --test tests/crm.test.js` — phone normalisation, CRUD, upsert-by-phone, the
token-protected 3CX lookup (403 without/with a wrong token, 200 with a match, 404-style
`found:false` for unknown numbers) and the tool permission levels.