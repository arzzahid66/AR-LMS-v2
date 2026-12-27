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

## 1B. Alternative backend: Vercel Python function (free, testing only)

The same combined API can run as one Vercel Function instead of the Railway service —
useful if Railway signup/credit blocks, and it never sleeps the way free Railway does
(cold start is just the Python import, ~2 s locally). Config is committed:
`apps/api/api/index.py` (entrypoint; wraps `app.combined_main`, runs both lifespans),
`apps/api/vercel.json` (`maxDuration` 60 s, tests/migrations excluded from the bundle),
`apps/api/requirements.txt` (pinned from `uv.lock`; Vercel also reads
`pyproject.toml` + `uv.lock` natively) and `apps/api/.vercelignore`.
Verified locally: `GET /health` → `{"status":"ok"}`, `/platform/v1/*` reaches the
platform app, `/docs` is 404. Production dependencies are ~157 MB uncompressed,
well under Vercel's 500 MB Python bundle limit; Hobby functions may run up to 300 s
(we cap at 60 s in `vercel.json`) and request/response bodies up to 4.5 MB (our own
cap is 3 MB, so nothing changes).

Create a **third** Vercel project from the same repo, branch `develop` (or this
feature branch while testing it), **Root Directory `apps/api`**, framework preset
**Other** (FastAPI is auto-detected from the dependencies; no build command, no
output directory, no install command override). Name it e.g. `ar-lms-api`; its domain
is `<API>` for §2. In Project → Settings → Functions, set the region closest to the
Neon database region (check the Neon console first; do not leave a far default —
every request pays that round trip). Set the same variables as the §1 table
**except** `MIGRATION_DATABASE_URL` and `FSS_SUPERADMIN_*`: never put owner or
bootstrap credentials on the function. `DATABASE_URL` / `PLATFORM_DATABASE_URL` must
use the Neon **pooler** host: each function instance opens its own connection
(NullPool + PgBouncer transaction mode, already how `app/core/db.py` is built), so
the pooler is what keeps many instances from exhausting Neon connections.

**Migrations and Super Admin do not run on Vercel** — a function invocation is not a
deploy step, and there is no start script. Run them once, separately, before first
use (and again for each future migration), either way:

- one temporary Railway/Render deploy exactly as §1 (set `MIGRATION_DATABASE_URL` +
  `FSS_SUPERADMIN_*`, let it migrate and print the TOTP once, then delete the service
  or those variables), or
- from your own machine: in `apps/api`, with `MIGRATION_DATABASE_URL` (owner, direct
  host) and `PLATFORM_DATABASE_URL` set in your shell only, run
  `uv run alembic upgrade head`, then
  `FSS_SUPERADMIN_PASSWORD=... uv run python -m scripts.platform_admin create <email>`
  (prints the TOTP secret once). Do not paste these values into chat or git.
  (Muse's VM cannot reach Neon over TCP, so this step cannot run from there;
  the Neon SQL editor is not a substitute — Alembic migrations are many files with
  RLS/triggers and must run through Alembic.)

Vercel-backend limitations, on top of "Known limitations" below: **PDF challans will
answer 503** (WeasyPrint needs the Pango system libraries from the Docker image;
Vercel's Python runtime has no apt packages — the endpoints degrade gracefully, the
rest of fees works). No worker (same as §1). No background work after a response.
Each cold instance re-imports the app and re-checks settings, so a bad env var shows
as a function error on first request, not at deploy time — check `<API>/health` and
`<API>/health/db` right after deploying. Hobby is for non-commercial testing; this
stays a testing deploy either way (production is the VPS, RULES R6).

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
