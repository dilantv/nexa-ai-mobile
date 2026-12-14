# Deployment — NEXA AI MOBILE

## Current deployment (verified live)

- **Public URL:** see `data/public-url.txt`
  (e.g. `https://<random>.trycloudflare.com`)
- **APK:** `/download/nexa-ai-mobile-1.0.0.apk` on that URL, and locally at
  `dist/nexa-ai-mobile-1.0.0.apk`
- **API health:** `GET /api/health` → `{"status":"ok"}` (verified over the public URL)

### How it runs
```
Termux (Android)
 ├─ node server/index.js            # 127.0.0.1:8090 (zero deps)
 ├─ cloudflared tunnel --url …      # free quick tunnel, no login, TLS
 └─ scripts/supervise.sh            # restarts server if it dies
```
Start/repair: `bash scripts/deploy.sh` · Health: `node scripts/healthcheck.js`

## Free hosting reality check

| Option | Free? | Login needed? | Suitable as permanent backend? |
|---|---|---|---|
| **Cloudflare quick tunnel** (chosen) | yes | **no** | works while the device stays online; **hostname changes on restart** |
| Cloudflare Pages / Workers | yes | yes | static/edge only; serverless port needed; account required |
| Vercel / Netlify | yes | yes | serverless; no durable local fs; account required |
| Render / Railway / Fly | limited free | yes | sleeps / limits; account + often card |
| GitHub Pages | yes | yes | static only, no backend |
| GitHub Codespaces | yes (quota) | yes | **not** a permanent production server (explicitly out of scope) |
| Oracle/AWS/GCP free tier | yes | yes | account + card typically required |

**Conclusion:** there is no permanently-available, login-free, card-free backend
that this environment can provision autonomously. The delivered architecture is a
real, working deployment on a free, login-free tunnel. For a permanent URL the
admin needs a free host account (one login) — that is the single remaining
external blocker. This is not a Codespace URL and is not presented as permanent.

### Making it permanent (admin, later)
1. Create a free account on any static/edge host (Cloudflare Pages is a good fit
   for the static PWA) **and** a free process host for the Node API, or
   self-host the Node server on any always-on device.
2. Set `NEXA_PUBLIC_URL` and run behind HTTPS.
3. Rebuild the APK with the new URL: `NEXA_APP_URL="https://…" bash android/build.sh`.

---

## OmniRoute inspection (official repository)

- **Repo:** `cheaper-inference/OmniRoute` — **License: MIT** — ~94k stars,
  actively maintained (last push 2026-12-14). Created by Diego Souza.
- **What it is:** a self-hosted, OpenAI-compatible AI gateway aggregating 400+
  providers / free tiers behind one endpoint (`/v1/chat/completions`, model
  `auto`), with quota-aware routing, caching and key encryption.
- **Requirements:** Node 24 (`.nvmrc`: `24`; README: Node 22.22.2+ on 22.x, or
  24.x/25.x/26.x). Dashboard at `http://localhost:20128`.
- **Install:** `npm install -g omniroute` then `omniroute`; or Docker
  (`cheaperinference/omniroute`). Create a dashboard password, connect a provider,
  create an OmniRoute API key, then call `http://localhost:20128/v1`.
- **Security posture:** ships `SECURITY.md`, gitleaks + zizmor + trivy configs,
  encrypted key storage and a password-gated dashboard. Because it aggregates
  *many* providers (including paid ones), it must **not** be trusted to enforce
  our free-only policy — NEXA therefore requires an explicit model allowlist when
  routing through OmniRoute, and keeps OmniRoute **disabled by default**.
- **Integration:** set `OMNIROUTE_BASE_URL` / `OMNIROUTE_API_KEY` (or use
  Providers → OmniRoute → “Save URL”), allowlist free model IDs, then enable it.