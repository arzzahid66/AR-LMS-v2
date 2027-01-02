# Live testing deploy (free) — Vercel (web + backend) + Neon

Goal: the real app (not mock mode) live today for testing, at $0. This is the temporary
staging setup from RULES R6; production later is our own VPS with the two APIs as separate
processes. Nothing here is production-grade: see "Known limitations".

**Owner decision (2026-12-27): the backend runs on Vercel too** (Railway was rejected —
account verification/card). **Shape:** three Vercel projects from this one repo, branch
`develop`: (1) the backend — one Vercel Python Function running both APIs in one process
(`app.combined_main`, `/platform/v1/*` → platform API, everything else → school API)
against the existing Neon database; (2) the school portal and (3) the Super Admin console
— the same `apps/web` twice, because the console must live on its own host (RULES R9), so
one domain cannot be both. The parent PWA is the school portal itself (same app, installs
from the browser) — no separate mobile deployment.

**Secrets rule:** every value below is typed only into the Vercel/Neon web UIs or your own
machine's shell. Never paste a secret into chat, git, or this file. Generate each secret
separately (e.g. `openssl rand -hex 32` on your own machine); JWT, platform JWT and
internal tenant secrets must all be different, each ≥ 32 chars.

## 0. One-time database setup (your own machine — migrations do not run on Vercel)

A function invocation is not a deploy step and there is no start script, so migrations and
Super Admin creation run once, separately, before first use (and again for each future
migration). Muse's VM cannot reach Neon over TCP, so this runs on your machine:

```bash
git clone https://github.com/arzzahid66/AR-LMS-v2.git
cd AR-LMS-v2
git checkout develop
cd apps/api
uv sync

# Owner role, DIRECT Neon host (not -pooler), scheme postgresql+asyncpg://, query ?ssl=require
export MIGRATION_DATABASE_URL='postgresql+asyncpg://<fss_owner>:<password>@<direct-host>/<db>?ssl=require'
uv run alembic upgrade head

# Creates the Super Admin; prints the TOTP secret + otpauth URI ONCE — scan immediately.
FSS_SUPERADMIN_PASSWORD='<choose-a-strong-password>' \
  uv run python -m scripts.platform_admin create <your-admin-email>

unset MIGRATION_DATABASE_URL
```

The Neon SQL editor is not a substitute — Alembic migrations are many files with
RLS/triggers and must run through Alembic. Re-running `alembic upgrade head` is idempotent;
re-running `create` with an existing email changes nothing (it refuses).

## 1. Vercel — backend (free, testing only)

Config is committed: `apps/api/api/index.py` (entrypoint; wraps `app.combined_main`,
runs both lifespans), `apps/api/vercel.json` (`maxDuration` 60 s, tests/migrations
excluded from the bundle), `apps/api/requirements.txt` (pinned from `uv.lock`; Vercel also
reads `pyproject.toml` + `uv.lock` natively) and `apps/api/.vercelignore`. Verified
locally: `GET /health` → `{"status":"ok"}`, `/platform/v1/*` reaches the platform app,
`/docs` is 404. Production dependencies are ~157 MB uncompressed, well under Vercel's
500 MB Python bundle limit; Hobby functions may run up to 300 s (we cap at 60 s in
`vercel.json`) and request/response bodies up to 4.5 MB (our own cap is 3 MB).

At vercel.com/new import `arzzahid66/AR-LMS-v2`, branch `develop`,
**Root Directory `apps/api`**, framework preset **Other** (FastAPI is auto-detected from
the dependencies; no build command, no output directory, no install command override).
Name it e.g. `ar-lms-api`; its domain is `<API>` for §2. In Project → Settings →
Functions, set the region closest to the Neon database region (check the Neon console
first; do not leave a far default — every request pays that round trip).

Variables (Project → Settings → Environment Variables). Neon connection strings: copy
from the Neon console and change the scheme to `postgresql+asyncpg://` and the query to
`?ssl=require` (asyncpg does not accept `sslmode=`). Both app roles use the **pooler**
host (`-pooler` in the hostname): each function instance opens its own connection
(NullPool + PgBouncer transaction mode, already how `app/core/db.py` is built), so the
pooler is what keeps many instances from exhausting Neon connections.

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
| `SMTP_HOST` | mail server for password-reset codes, e.g. `smtp.gmail.com` (optional until set: forgot-password answers 202 but sends nothing, warning logged) |
| `SMTP_PORT` | `587` (STARTTLS, default), `465` (SSL) or `25` |
| `SMTP_USERNAME` + `SMTP_PASSWORD` | mailbox login / app password (both or neither) |
| `SMTP_FROM_EMAIL` | sender address, e.g. `no-reply@<domain>` (required with `SMTP_HOST`) |
| `SMTP_SECURITY` | `starttls` (default), `ssl` or `none` |
| `SMTP_FROM_NAME` | optional fixed sender name; unset = school name (tenant users) / `PLATFORM_NAME` (school admin) |
| `PASSWORD_OTP_MINUTES` | reset-code lifetime, 5–10 (default 10) |
| `PLATFORM_NAME` | company name shown to the school admin (default `FSS LMS`) |

Never set `MIGRATION_DATABASE_URL`, `FSS_SUPERADMIN_*` or `DEV_MODE` on this project — the
running function must hold no owner or bootstrap credentials. After deploying, check
`<API>/health` and `<API>/health/db` immediately: each cold instance re-imports the app
and re-checks settings, so a bad env var shows as a function error on first request, not
at deploy time. Do not enable Vercel AI Gateway (it asks for a card).

**Fallback (only if the Vercel backend blocks):** `render.yaml` in the repo root is the
same combined service on Render free (no card, 0.1 CPU, spins down after 15 min, ~1 min
wake, Singapore); its start script runs migrations + Super Admin creation on first deploy
while `MIGRATION_DATABASE_URL` + `FSS_SUPERADMIN_*` are set, then those variables must be
deleted and the service redeployed. Same runtime variables as the table above.

## 2. Vercel — web (free, two projects, same repo)

At vercel.com/new import `arzzahid66/AR-LMS-v2` **twice more**, branch `develop`,
**Root Directory `apps/web`** both times (framework auto-detected; no `vercel.json`
needed). Name them e.g. `ar-lms` (school portal) and `ar-lms-admin` (Super Admin). Deploy
the admin project first so its domain is known for `PLATFORM_HOST` above; if the domain
differs from what you set, update `PLATFORM_HOST` on the backend and admin projects and
redeploy.

School portal project variables:

| Variable | Value |
|---|---|
| `API_URL` | `<API>` from §1 |
| `INTERNAL_TENANT_SECRET` | same value as on the backend project |
| `SCHOOL_BASE_DOMAIN` | same value as on the backend project |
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

- **Cold start:** the backend function never sleeps the way free container hosts do, but a
  cold instance re-imports the app (~2 s locally). Hobby is for non-commercial testing;
  this stays a testing deploy either way (production is the VPS, RULES R6).
- **PDF challans answer 503** on the Vercel backend (WeasyPrint needs the Pango system
  libraries from the Docker image; Vercel's Python runtime has no apt packages — the
  endpoints degrade gracefully, the rest of fees works). School logo in PDFs would also
  need `LOGO_BASE_URL` set to the school portal origin.
- **Worker deferred:** no Redis/arq worker in this deploy. What breaks: attendance push
  alerts are not sent, the nightly fee integrity check and cleanup do not run (fee screens
  show the last-check time going stale). Core attendance marking, fees, announcements,
  parent PWA all work — they are request/response. No background work runs after a
  response on a function.
- **Combined process:** school + platform APIs share one function and both credentials.
  Testing only; production splits them (see `app/combined_main.py`).
- **Email is a stub:** password-reset/invite emails are not actually sent.
- Data lives in Neon free; treat this database as disposable test data. Rotate the Neon
  owner password before any real data (it was pasted in chat during setup).
