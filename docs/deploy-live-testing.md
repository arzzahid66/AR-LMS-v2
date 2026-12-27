# Live testing deploy (free) — Vercel + Railway + Neon

Goal: the real app (not mock mode) live today for testing, at $0. This is the temporary
staging setup from RULES R6; production later is our own VPS with the two APIs as separate
processes. Nothing here is production-grade: see "Known limitations".

**Shape:** one Railway service runs both APIs in one process (`app.combined_main`,
`/platform/v1/*` → platform API, everything else → school API) against the existing Neon
database. Two Vercel projects run the same `apps/web`: one is the school portal, one is the
Super Admin console (it must live on its own host, RULES R9, so one domain cannot be both).

**Secrets rule:** every value below is typed only into the Railway/Vercel/Neon web UIs.
Never paste a secret into chat, git, or this file. Generate each secret separately
(e.g. `openssl rand -hex 32` on your own machine); JWT, platform JWT and internal tenant
secrets must all be different.

## 1. Railway — backend (free)

Sign up at railway.com (GitHub login, no card for the free plan). New Project →
Deploy from GitHub repo → `arzzahid66/AR-LMS-v2`, branch `develop`.
Service → Settings → **Root Directory: `apps/api`** (picks up `railway.toml` + `Dockerfile`).
If a region choice is offered, pick Singapore (closest to Pakistan).
Generate a public domain (Settings → Networking → Generate Domain). Call it `<API>`,
e.g. `https://ar-lms-api.up.railway.app`. Check `<API>/health` returns `{"status":"ok"}`
after the first deploy (first request after idle can take ~30–60 s: the free service sleeps).

Variables (Service → Variables). Neon connection strings: copy from the Neon console and
change the scheme to `postgresql+asyncpg://` and the query to `?ssl=require`
(asyncpg does not accept `sslmode=`). App roles use the **pooler** host (`-pooler` in the
hostname); the migration/owner role uses the **direct** host.

| Variable | Value |
|---|---|
| `APP_ENV` | `production` |
| `DATABASE_URL` | `fss_app` role, pooler host |
| `PLATFORM_DATABASE_URL` | `fss_platform` role, pooler host |
| `JWT_SECRET` | generated, ≥ 32 chars |
| `PLATFORM_JWT_SECRET` | generated, different from `JWT_SECRET` |
| `INTERNAL_TENANT_SECRET` | generated, different again (web sends it, see §3) |
| `SCHOOL_BASE_DOMAIN` | e.g. `schools.ar-lms.example` (any domain-shaped string; schools get `<slug>.<this>` as their host — it does not need DNS for testing) |
| `PLATFORM_HOST` | the Super Admin Vercel domain from §2, e.g. `ar-lms-admin.vercel.app` (refused as a school host) |
| `MIGRATION_DATABASE_URL` | `fss_owner` role, **direct** host — first deploy only, see below |
| `FSS_SUPERADMIN_EMAIL` + `FSS_SUPERADMIN_PASSWORD` | first deploy only, see below |

**First deploy does the one-time setup:** while `MIGRATION_DATABASE_URL` is set, the start
script (`apps/api/scripts/start-deploy.sh`) runs `alembic upgrade head` (idempotent) and,
if the two `FSS_SUPERADMIN_*` variables are set, creates the Super Admin and prints the
TOTP secret **once** in the deploy logs — scan it into an authenticator app immediately.
Then **delete `MIGRATION_DATABASE_URL`, `FSS_SUPERADMIN_EMAIL` and `FSS_SUPERADMIN_PASSWORD`**
and redeploy, so the running service holds no owner credentials. (Production difference:
on the VPS, migrations and admin creation are separate deliberate steps, never on startup.
To deploy a future migration here, set `MIGRATION_DATABASE_URL` again for one deploy.)

Fallback if Railway signup is blocked: `render.yaml` in the repo root is the same service
on Render free (0.1 CPU, spins down after 15 min, ~1 min wake, Singapore). Same variables.

## 2. Vercel — web (free, two projects, same repo)

At vercel.com/new import `arzzahid66/AR-LMS-v2` **twice**, branch `develop`,
**Root Directory `apps/web`** both times (framework auto-detected; no `vercel.json` needed).
Name them e.g. `ar-lms` (school portal) and `ar-lms-admin` (Super Admin). Deploy the admin
project first so its domain is known for `PLATFORM_HOST` above; if the domain differs from
what you set, update `PLATFORM_HOST` on Railway and the admin project and redeploy.

School portal project variables:

| Variable | Value |
|---|---|
| `API_URL` | `<API>` from §1 |
| `INTERNAL_TENANT_SECRET` | same value as on Railway |
| `SCHOOL_BASE_DOMAIN` | same value as on Railway |
| `FSS_ENV` | `production` |

Super Admin project variables: `API_URL` = `<API>`, `PLATFORM_API_URL` = `<API>` (same
service), `PLATFORM_HOST` = this project's own domain, `FSS_ENV` = `production`.
Do **not** set `FSS_DEV_TENANT_HEADER` anywhere deployed. Without `API_URL` the web app is
in mock demo mode — if you see demo schools with no login, `API_URL` is missing.

## 3. How the school is picked (tenant forwarding)

The web server calls the API server-to-server, so the API cannot see the school's host.
The web server forwards `<slug>.<SCHOOL_BASE_DOMAIN>` in `X-Internal-Tenant-Host`,
authenticated by `INTERNAL_TENANT_SECRET`; the API trusts it only when the secret matches
(constant-time compare, `apps/api/app/core/tenancy.py`). Without the secret the header is
ignored and the API resolves the school from the Host header as before. The slug comes from
the `?school=<slug>` picker cookie, e.g. `https://ar-lms.vercel.app/login?school=pilot`.
**Security review (fss-security) is still owed on this header before real school data** —
it is tenancy code (AGENTS.md pipeline).

## 4. First school + flags

1. Open `https://<admin domain>/platform`, log in with the Super Admin email/password + TOTP.
2. Create the pilot school (slug e.g. `pilot`). Note the one-time temporary admin password
   it shows. Its host is `pilot.<SCHOOL_BASE_DOMAIN>` automatically.
3. In the console, enable the modules/flags for the pilot school (everything ships off).
4. Open `https://<school domain>/login?school=pilot`, log in as the school admin,
   change the temporary password when asked.

## Known limitations (testing only)

- **Sleep/cold start:** free Railway services sleep after ~5–10 min idle; the first page
  load after that waits for wake-up. The web app's 5 s API timeout can show "unavailable"
  on that first hit — reload once. Free plan: $5 usage credit/month, 0.5 GB RAM/service,
  no custom domain. Testing a few hours a day stays inside the credit; leaving it awake
  24/7 does not.
- **Worker deferred:** no Redis/arq worker in this deploy. What breaks: attendance push
  alerts are not sent, the nightly fee integrity check and cleanup do not run (fee screens
  show the last-check time going stale). Core attendance marking, fees, announcements,
  parent PWA all work — they are request/response. To enable later: set `RUN_WORKER=1`,
  `REDIS_URL` (e.g. Upstash free), `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` on Railway — note
  the 30 s polling keeps the service awake and burns the free credit.
- **Combined process:** school + platform APIs share one process and both credentials.
  Testing only; production splits them (see `app/combined_main.py`).
- **Email is a stub:** password-reset/invite emails are not actually sent.
- **PDFs** work (Pango is in the Docker image); school logo in PDFs needs `LOGO_BASE_URL`
  set to the school portal origin, optional.
- Data lives in Neon free; treat this database as disposable test data.
