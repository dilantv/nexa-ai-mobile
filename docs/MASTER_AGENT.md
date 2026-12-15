# Master Agent (live orchestration)

NEXA's master agent is a real orchestrator, not a simulation.

## Flow
1. **Plan** — `plan()` asks the free-only LLM for strict JSON
   `{"steps":[{"agent","task"}],"summary"}`. With no provider available it falls back to a
   deterministic planner that splits the request (`and then`, `then`, `also`, `;`, newlines)
   and picks a specialist by keyword.
2. **Delegate** — each step runs through the specialist's **own persona + tool allowlist**
   using `routeChat` (real LLM calls, real tool execution). Steps are persisted on the task.
3. **Aggregate** — an LLM (or a deterministic join) unifies the step results into one answer
   with *Plan / What each specialist found / Next steps*.

## Specialists
`researcher`, `developer`, `automation`, `reviewer`, `voice`, `business`, `general`.

## Endpoints (authenticated)
| Method | Path | Purpose |
|---|---|---|
| POST | `/api/master/plan` | preview a plan (no execution) |
| POST | `/api/master/run` | create + run a master task |
| GET | `/api/master/status` | master/specialists/tool levels |
| POST | `/api/chat` with `{"agent":"master"}` | same as `/run` (from the chat picker) |

Master tasks appear in **Tasks** with their plan (`agentName` per step) and pause/resume.

## Task engine
- States: `queued → planning → running → succeeded | failed | paused | cancelled`
  (`awaiting_approval` still applies to single-agent tasks).
- **Retry limit** `NEXA_TASK_MAX_ATTEMPTS` (default 3).
- **Pause / Resume**: `POST /api/tasks/:id/pause|resume`.
- **Boot recovery**: on start, `queued` tasks are re-run and `running`/`planning` tasks are
  parked as `paused` (marked *interrupted*) and can be resumed — progress is never lost.

## Security
- Master steps are limited to tools of **level < 3**, so a plan can never bypass the
  human-approval gate for sensitive actions.
- Every step, tool and result is persisted and streamed; all actions are audited.