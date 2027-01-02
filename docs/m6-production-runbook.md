# M6 production runbook — backup, deploy, monitoring, pilot onboarding

Status: **runbook for the M6 milestone (PLAN.md: "Production + pilot")**. It is written
against what is actually in this repo today (RULES.md R6/R8/R9, `docs/deploy-live-testing.md`,
`infra/docker-compose.yml`, `render.yaml`, `apps/api/scripts/*`, `apps/api/Dockerfile`).
Where something does **not** exist yet it is marked **GAP** or **PROPOSED** — do not treat
those sections as already working. No secret values belong in this file, in git, or in chat;
every value below is typed only into the hosting/DB console or the server's own env files.

---

## 0. Environments: where we are, where production is

| Environment | Shape today | Data rule |
|---|---|---|
| Local | Docker Compose (`make dev`): Postgres 16.16, PgBouncer (transaction), Redis 7.4, school API `:8000`, platform API `:8001`, arq worker. Host ports bind `127.0.0.1` only. | Dev/seed data only (`make seed` demo schools). |
| Testing / staging (current live) | **Vercel + Neon free** (`docs/deploy-live-testing.md`): three Vercel projects from branch `develop` — backend (`apps/api`, one Python Function running `app.combined_main`: `/platform/v1/*` → platform API, everything else → school API), school portal (`apps/web`), Super Admin console (`apps/web` again, own host per R9). DB is Neon; app roles use the Neon **pooler** host. Render free (`render.yaml`, `sh scripts/start-deploy.sh`) is only a fallback if the Vercel backend blocks. | **Disposable test data only.** Not production (RULES R6). |
| Production (M6 target) | **Own VPS** (e.g. Hetzner): PostgreSQL 16+ installed on the server, school API and platform API as **separate processes** (never `app.combined_main`), Next.js web, Redis, arq worker, PgBouncer, Caddy wildcard HTTPS. Neon is not used in production long-term. | Real school data only after §2 restore drill + §6 secrets rotation pass. |

Known limitations of the current Vercel/Neon deploy that M6 must close:

- **PDF challans answer 503** on Vercel (WeasyPrint needs the Pango system libraries from
  `apps/api/Dockerfile`; Vercel's Python runtime has no apt packages). Rest of fees works.
- **No worker**: no Redis/arq, so attendance push alerts are not sent and the nightly fee
  integrity check + cleanup do not run (fee screens show last-check going stale; a check
  older than 48 h is never shown as OK — `FEE_CHECK_STALE_HOURS` in `app/core/config.py`).
- **Combined process**: school + platform APIs share one function and both DB credentials /
  both JWT secrets. Testing only; production splits them.
- **Email is a stub**: password-reset/invite emails are not actually sent.
- Migrations and Super Admin creation do **not** run on Vercel (no start script); they run
  manually from the owner's machine (§5.1). Muse's VM cannot reach Neon over TCP.
- The Neon owner password was pasted in chat during setup — **rotate it before any real
  data** (already noted in `docs/deploy-live-testing.md`; see §6).

### Process / credential map (least privilege — keep this split in production)

| Process | Entrypoint | DB role | Secrets it may hold | Must never hold |
|---|---|---|---|---|
| School API | `uvicorn app.main:app --host 0.0.0.0 --port 8000` | `fss_app` via PgBouncer | `DATABASE_URL`, `JWT_SECRET`, `INTERNAL_TENANT_SECRET` (only if web forwards tenant host), `LOGO_BASE_URL`, `VAPID_PUBLIC_KEY`, `SMTP_HOST`/`SMTP_PORT`/`SMTP_USERNAME`/`SMTP_PASSWORD`/`SMTP_FROM_EMAIL`/`SMTP_SECURITY` (password-reset codes; unset = inert, see deploy doc) | owner/platform DB URLs, `PLATFORM_JWT_SECRET`, `VAPID_PRIVATE_KEY`, `MIGRATION_DATABASE_URL`, `DEV_MODE` |
| Platform API | `uvicorn app.platform_main:app --host 0.0.0.0 --port 8001` | `fss_platform` **direct to Postgres** (PgBouncer only knows `fss_app` — see compose comment) | `PLATFORM_DATABASE_URL`, `PLATFORM_JWT_SECRET`, `SCHOOL_BASE_DOMAIN`, `PLATFORM_HOST` | `JWT_SECRET` value equal to platform secret (startup refuses), school runtime creds beyond the equality check |
| Worker | `arq app.worker.WorkerSettings` | `fss_app` via PgBouncer | `DATABASE_URL`, `REDIS_URL`, `FEE_CHECK_HOUR`, `VAPID_PUBLIC_KEY` + `VAPID_PRIVATE_KEY` + `VAPID_SUBJECT` | any JWT secret (it needs none), owner/platform URLs |
| Migrations / bootstrap (one-off, deliberate) | `alembic upgrade head`, `python -m scripts.platform_admin create <email>` | `fss_owner` direct (never pooler/PgBouncer) | `MIGRATION_DATABASE_URL`, `FSS_SUPERADMIN_PASSWORD` (bootstrap only) | — remove these from the running services immediately after use |
| Web (school portal) | `pnpm --filter web start` (after `build`) | none | `API_URL`, `INTERNAL_TENANT_SECRET` (same value as school API, only in forwarding mode), `SCHOOL_BASE_DOMAIN`, `FSS_ENV=production` | DB URLs, JWT secrets, `FSS_DEV_TENANT_HEADER` |
| Web (Super Admin) | same `apps/web`, own host | none | `API_URL`, `PLATFORM_API_URL`, `PLATFORM_HOST`, `FSS_ENV=production` | as above |

Startup guards that will refuse to boot (by design — fix the env, don't bypass):
`DEV_MODE` outside `APP_ENV=local`; `JWT_SECRET` / `PLATFORM_JWT_SECRET` /
`INTERNAL_TENANT_SECRET` shorter than 32 chars; school and platform JWT secrets equal.
`/docs`, `/redoc`, `/openapi.json` exist only when `APP_ENV=local`.

---

## 1. Owner decisions needed before M6 starts (do not guess these)

From `docs/KICKOFF-CHECKLIST.md` B1/B7/B8 and PLAN.md — M6 is blocked on:

- [ ] Product name/brand + domain to buy (each school = `<slug>.<domain>`; Super Admin on
      its own host). Placeholder today is `fsslms` / `SCHOOL_BASE_DOMAIN` examples only.
- [ ] VPS provider/account + size (PLAN estimate ~PKR 2,000–2,500/month shared by several
      schools; kickoff suggests Hetzner ~€6/month to start) and region close to Pakistan.
- [ ] Object storage for files/backups (Hetzner Object Storage or Cloudflare R2) — backups
      must be copied **off-server** (RULES R8.1). **GAP:** no storage/backup tooling is wired
      in the repo yet.
- [ ] Sentry + uptime monitor accounts (free tiers) — see §4. Sentry is wired in the
      API, worker and web (env-gated, off until a DSN is set); **GAP:** no account/DSN yet.
- [ ] Who runs day-to-day ops (this runbook is written for that person).
- [ ] Pilot school(s): name, branches, students/staff counts, class list, session dates,
      fee heads/amounts, opening balances, logo/colours (kickoff B2–B6) — see §7.
- [ ] Pricing, terms/privacy notice, support channel (kickoff B8) before charging anyone.

---

## 2. Backup and restore

Rule (RULES R8.1): **daily full backup + continuous WAL archiving (point-in-time restore),
copied off-server; restore tested every quarter.** The M6 slice adds
`infra/scripts/backup-db.sh` (nightly `pg_dump --format=custom --no-owner --no-privileges`,
verifies with `pg_restore --list`, keeps 14 days locally) and
`infra/scripts/restore-drill.sh` (restores into a throwaway DB whose name must contain
`drill`/`restore_test`, prints Alembic revision + tenant count). Still **GAP**: no scheduler
wiring, no encryption/off-server copy, and no WAL archiving/PITR tooling in the repo yet, and
no Caddyfile (PLAN's repo layout mentions one). Until the job is scheduled, shipped
off-server, and drilled, treat every environment as un-backed-up.

```bash
# Owner/direct URL in plain postgresql:// form (NOT the app fss_app URL, NOT pooler):
DATABASE_URL='postgresql://fss_owner:…@<direct-host>/fss?sslmode=require' \
  sh infra/scripts/backup-db.sh backups
RESTORE_DATABASE_URL='postgresql://fss_owner:…@<scratch-host>/fss_drill' \
  sh infra/scripts/restore-drill.sh backups/ar-lms-YYYYMMDD-HHMMSS.dump
```

Caution: the backup script reuses the name `DATABASE_URL` for the **owner** connection —
never export that value into the running API/worker, whose `DATABASE_URL` must stay the
`fss_app` role (§0). Run it from cron/a timer with its own env file.

### 2.1 Rules that apply everywhere

- Back up as the **owner role on a direct connection** — never through PgBouncer or the Neon
  pooler host (transaction pooling breaks `pg_dump`).
- App connection strings use the asyncpg form `postgresql+asyncpg://…?ssl=require`.
  `pg_dump`/`pg_restore`/`psql` (libpq) need the plain form: `postgresql://…?sslmode=require`
  (asyncpg does not accept `sslmode=`; libpq does not accept `ssl=require`).
- A backup file contains all schools' data (one pooled DB, R1). Encrypt it before it leaves
  the server, store it in object storage with versioning/lifecycle, and never put it in git,
  chat, or email. Record date, source environment, Alembic revision, and file checksum with
  each backup.
- Roles are **not** in a single-database dump. A restore onto a fresh Postgres must first
  recreate `fss_owner` / `fss_app` / `fss_platform` with `infra/postgres/init/01-roles.sh`
  (it creates the roles + `fss` database; passwords come from `FSS_OWNER_PASSWORD`,
  `FSS_APP_PASSWORD`, `FSS_PLATFORM_PASSWORD` env vars, `PGHOST`/`PGUSER`/`PGPASSWORD` point
  it at the target — same way CI runs it). Table grants/RLS come back with the dump because
  migrations created them.
- Never restore over the live production database to "test". Drills go to a scratch database
  or a Neon branch (§2.4).

### 2.2 Neon (current testing DB) — backup

Neon keeps its own history/PITR on the project; the retention window depends on the plan —
**verify the actual window in the Neon console and write it here once known (GAP).** Do not
rely on it alone; also take a logical dump before any risky migration or data change, from
the owner's machine (Muse's VM cannot reach Neon over TCP):

```bash
# Direct host (NOT -pooler), owner role. Password typed in your shell only.
export PGPASSWORD='<owner password>'
pg_dump --host=<direct-neon-host> --username=fss_owner --dbname=fss \
  --format=custom --no-owner --no-privileges \
  --file=fss-neon-$(date +%F-%H%M).dump
unset PGPASSWORD
sha256sum fss-neon-*.dump   # record this with the backup
```

(`--no-owner --no-privileges` only if restoring into a DB where roles are recreated first
per §2.1; for a like-for-like Neon restore keep owner/privileges. Decide once, document it,
and drill exactly that path.) Upload the encrypted dump to object storage; delete the local
copy after the upload is verified.

### 2.3 VPS Postgres (production) — backup (`infra/scripts/backup-db.sh` + `restore-drill.sh`)

1. Nightly logical dump (cron/systemd timer, e.g. 01:30 Asia/Karachi, before the 02:00 fee
   check), same `pg_dump --format=custom` shape as §2.2 against the local direct socket/host
   as `fss_owner`, then encrypt + copy off-server, keep e.g. 14 daily + 8 weekly + 6 monthly
   (owner to confirm retention). Alert if the job fails or the newest off-server backup is
   older than 36 h (§3).
2. WAL archiving for point-in-time restore (R8.1) — **GAP:** tool choice not made
   (e.g. pgBackRest / WAL-G to the same object storage). Pick one, configure
   `archive_mode`/`archive_command` (or the tool's equivalent), and only then claim PITR.
   Until then the honest recovery point is "last nightly dump".
3. Also back up, separately from the DB: Caddy config + certificates volume, the server env
   files (encrypted, in a password manager — not in the backup bucket next to the data),
   and any object-storage buckets holding school files/logos.

### 2.4 Restore drill (quarterly, and before pilot go-live)

Run the whole drill on a scratch target and time it; record date, backup used, duration,
and result in the ops log. A backup that has never been restored is not a backup.

Neon drill (fastest): create a **branch** from the production/testing branch at a chosen
point in time in the Neon console, point a throwaway API instance (or just `psql`) at the
branch's direct host, run the verification below, then delete the branch.

VPS / dump drill:

```bash
# 1. Fresh scratch Postgres 16 (container or spare VM), then roles + empty DB:
PGHOST=<scratch-host> PGUSER=postgres PGPASSWORD='<scratch superuser pw>' \
FSS_OWNER_PASSWORD='<new>' FSS_APP_PASSWORD='<new>' FSS_PLATFORM_PASSWORD='<new>' \
  sh infra/postgres/init/01-roles.sh

# 2. Restore the dump as the owner (direct connection):
pg_restore --host=<scratch-host> --username=fss_owner --dbname=fss \
  --no-owner --no-privileges --exit-on-error fss-YYYY-MM-DD-HHMM.dump
```

Verification checklist (both paths):

- [ ] `cd apps/api && MIGRATION_DATABASE_URL=<scratch owner url> uv run alembic current`
      shows the expected revision (head at backup time; migrations are additive, R5.3).
- [ ] Row counts for `tenants`, `users`, `students`, `fee_challans`, `audit_log` match the
      numbers recorded when the backup was taken (record them at backup time).
- [ ] School API boots against the restored DB as `fss_app` and `GET /health` +
      `GET /health/db` return `{"status":"ok"}` (§3).
- [ ] Log in as a school admin and as Super Admin (TOTP) on the scratch copy; open one
      school's students, attendance, and fees; confirm another school's data is not visible
      (RLS spot-check).
- [ ] `DATABASE_URL=<scratch fss_app url> uv run python -m scripts.fee_check --all`
      exits 0 (1 = mismatch/failed, 3 = busy/module off — see §8).
- [ ] One challan PDF renders (§9) if the scratch host has Pango.
- [ ] Drill duration + any manual steps written down; fix runbook gaps found.

Real restore (incident): stop writes first (Caddy maintenance page / stop school API +
worker), restore to a **new** database, verify as above, then repoint env vars and restart.
Keep the damaged database untouched until the incident is closed — it is evidence and may
hold newer rows than the backup.

---

## 3. Monitoring and health

Health endpoints that exist today:

| Check | URL / command | Meaning |
|---|---|---|
| School API liveness | `GET /health` → `{"status":"ok"}` | Process up. Does **not** touch the DB. |
| School API DB | `GET /health/db` → ok / `503 database unavailable` | `SELECT 1` through PgBouncer with a 3 s timeout (PgBouncer accepts connections even when Postgres is down, hence the timeout). No connection details leaked. |
| Platform API liveness | `GET /health` on `:8001` → `{"status":"ok"}` | Process up. **GAP:** no `/health/db` on the platform service. |
| Worker | `arq --check app.worker.WorkerSettings` | Arq health key in Redis (60 s interval; compose healthcheck uses it). |
| Fee integrity freshness | Super Admin school detail / fee screens | Last completed check; >48 h old is never shown OK. Nightly at `FEE_CHECK_HOUR` (default 02:00 Asia/Karachi). |
| Render fallback | `healthCheckPath: /health` in `render.yaml`; Railway `healthcheckPath` in `apps/api/railway.toml` | Free-tier only. |

PROPOSED monitoring setup (accounts are an owner decision, §1):

- [ ] External uptime monitor (free tier) hitting, every 1–5 min, from outside the VPS:
      school portal login page, `<api>/health`, `<api>/health/db`, Super Admin host.
      Alert to the ops person's WhatsApp/email after 2 consecutive failures. Note: on the
      Vercel testing deploy a cold function re-imports the app (~2 s locally) — don't alert
      on a single slow response there.
- [ ] On the VPS: systemd/Docker restart policies + `journalctl`/container logs retained
      ≥14 days; alert on disk >80%, memory pressure, Postgres connections near limit,
      PgBouncer pool wait, Redis down, Caddy certificate renewal failure, backup job
      failure / stale backup (§2.3), worker `--check` failing.
- [ ] Daily 5-minute ops glance (PLAN: daily ops 5–10 min): uptime green, last backup OK,
      fee check ran last night for every fees-on school, no Sentry spike (§4), disk headroom.
- [ ] Weekly: apply OS security updates, review Super Admin audit log for unknown logins,
      check object-storage backup list actually grew.
- [ ] Monthly (~1 h, PLAN): dependency/image updates in staging first, restore drill if
      due (quarterly minimum), secrets review (§6), capacity check vs students cap.

**GAP:** no metrics/tracing (Prometheus/OpenTelemetry), no log shipping, and no alerting
integration exists in the repo today. Health endpoints + external uptime + log review are
the M6 baseline; anything more is a new slice.

---

## 4. Sentry (optional, env-gated)

The M6 slice adds `sentry-sdk[fastapi]` to `apps/api/pyproject.toml` and
`apps/api/app/core/monitoring.py`: `init_monitoring(service)` is called by the school and
platform APIs, is a **no-op unless `SENTRY_DSN` is set**, and initialises with
`max_request_body_size="never"`, `traces_sample_rate=0.0`, `environment` from `APP_ENV`
(default `production`), and a `service` tag. The worker initialises it too (`service=worker`), release comes from
`SENTRY_RELEASE`/`VERCEL_GIT_COMMIT_SHA`, automatic collection is off in **every**
`data_collection` category (user/cookies/headers/bodies/query/DB data/stack variables,
plus graphql/gen_ai/mcp inputs+outputs, queue payloads and source-context lines - omitted
categories default to collecting) and a `before_send` scrubber redacts sensitive
keys/values incl. undashed CNIC, spaced `+92` mobiles, opaque tokens, argon2 hashes,
base32 TOTP secrets and dashed UUIDs in messages, transaction/culprit and pathnames
(m6-security-hardening, security SEND BACK fix).
The **web app is wired too** (no `@sentry/nextjs`): server errors via
`apps/web/instrumentation.ts` `onRequestError` (`SENTRY_DSN` on the web server) and
browser errors via `app/error.tsx` only if `NEXT_PUBLIC_SENTRY_DSN` is set; both POST one
scrubbed event (`apps/web/lib/monitoring/`, scrubber mirrors the API's, https DSN only -
http accepted solely for a localhost dev Sentry). Unset = no-op everywhere.
**GAP remaining:** no Sentry account/DSN exists until the owner creates one (kickoff B7).

- [x] Env-gated: `SENTRY_DSN` unset/empty ⇒ Sentry completely off, app boots and behaves
      exactly as before (same pattern as VAPID: empty = not set up). School + platform APIs
      initialise at startup with a `service` tag so their errors stay distinguishable.
- [x] Worker wired (`service=worker`). Web wired (server `SENTRY_DSN` via
      instrumentation; browser only with `NEXT_PUBLIC_SENTRY_DSN`).
- [x] `SENTRY_ENVIRONMENT` honoured (fallback `APP_ENV`); release = `SENTRY_RELEASE` or Vercel git SHA.
- [x] PII scrubbing implemented (`data_collection` all categories off + `before_send`
      scrubber, unit-tested API + web; security SEND BACK shapes fixed, re-review owed
      before enabling). Requirement: student/guardian names, phones, CNIC/Form-B, fee amounts,
      passwords, JWTs, DB URLs, and request bodies must never be sent (request bodies never sent + a `before_send` scrubber). This is tenancy/money-adjacent code — security review
      per AGENTS.md pipeline before it ships.
- [ ] Sampling conservative on the free tier (errors 100%, traces low/off) so a crash loop
      cannot burn the quota and hide real errors.
- [ ] Verify after enabling: trigger one deliberate test error per process in staging,
      confirm it arrives scrubbed, then remove the trigger. Add "Sentry receiving events"
      to the daily glance (§3) only after this passes.
- [ ] Rotating a DSN: create new key in Sentry, update env, restart, delete old key (§6).

Until a DSN is set in production and a test event is verified, error visibility = process
logs + uptime monitor + fee-check freshness. Do not claim Sentry coverage to a pilot school
before it is verified live.

---

## 5. Deploy

### 5.1 Current: Vercel + Neon (testing) — summary, full steps in `docs/deploy-live-testing.md`

1. Migrations + Super Admin first, from the owner's machine (never on Vercel).
   **Migration 0033 (TOTP encryption) MUST be applied to Neon BEFORE deploying the
   `m6-security-hardening` code**: platform login/CLI reference the new
   `totp_secret_encrypted` column, so code-first = platform login 500s. Order:
   backup (§2.2) → `alembic upgrade head` (0033) → deploy API + web → verify Super
   Admin login → only then set `TOTP_ENCRYPTION_KEY` (§6, back it up first).
   `cd apps/api && uv sync`, export `MIGRATION_DATABASE_URL` (owner role, **direct** Neon
   host, `postgresql+asyncpg://…?ssl=require`), `uv run alembic upgrade head`, then
   `FSS_SUPERADMIN_PASSWORD=… uv run python -m scripts.platform_admin create <admin-email>`
   (prints TOTP secret + otpauth URI **once** — scan immediately; re-running `create` with
   an existing email refuses and changes nothing). `unset MIGRATION_DATABASE_URL` after.
2. Backend Vercel project: root `apps/api`, branch `develop`, framework Other, region
   closest to the Neon region. Env: `APP_ENV=production`, `DATABASE_URL` + 
   `PLATFORM_DATABASE_URL` (app roles, **pooler** host), `JWT_SECRET`,
   `PLATFORM_JWT_SECRET`, `INTERNAL_TENANT_SECRET` (all different, ≥32 chars, generated
   e.g. `openssl rand -hex 32`), `SCHOOL_BASE_DOMAIN`, `PLATFORM_HOST`. Never set
   `MIGRATION_DATABASE_URL`, `FSS_SUPERADMIN_*`, or `DEV_MODE` there. After deploy check
   `<API>/health` and `<API>/health/db` immediately — a bad env var shows as a function
   error on first request, not at deploy time. Do not enable Vercel AI Gateway (asks card).
3. Two web projects (root `apps/web`): school portal (`API_URL`, `INTERNAL_TENANT_SECRET`,
   `SCHOOL_BASE_DOMAIN`, `FSS_ENV=production`) and Super Admin (`API_URL`,
   `PLATFORM_API_URL` = same backend, `PLATFORM_HOST` = its own domain,
   `FSS_ENV=production`). Deploy admin first so its domain is known for `PLATFORM_HOST`.
   No `API_URL` ⇒ mock demo mode (demo schools, no login) — that is the tell.
   Never set `FSS_DEV_TENANT_HEADER` deployed.
4. Tenant forwarding: web sends `<slug>.<SCHOOL_BASE_DOMAIN>` in `X-Internal-Tenant-Host`,
   authenticated by `INTERNAL_TENANT_SECRET`; slug from `?school=<slug>` cookie.
   **Security review of this header is still owed before real school data** (noted in the
   deploy doc) — production subdomains (§5.2) avoid the header entirely.
5. Render fallback only: `render.yaml` + `apps/api/scripts/start-deploy.sh` run migrations
   and Super Admin creation on start **while** `MIGRATION_DATABASE_URL` + `FSS_SUPERADMIN_*`
   are set; delete those variables and redeploy right after first success. `RUN_WORKER=1`
   (+ `REDIS_URL`, `VAPID_*`) enables the worker there; default off to save free credit.
   Production on the VPS does **not** use `start-deploy.sh`.

### 5.2 Production: VPS + Caddy + PgBouncer (PROPOSED topology — no prod config in repo yet)

**GAP:** there is no Caddyfile, production compose file, or systemd units in the repo.
`infra/docker-compose.yml` is **local dev only** (bind mounts, `--reload`, `APP_ENV=local`,
`DEV_MODE=true`, host ports) — never copy it to the VPS as-is. The shape below reuses the
same images/commands/roles so staging behaviour carries over.

Topology (one VPS to start):

```
Internet ── Caddy (443, wildcard cert) ──┬─ *.<domain>        → web (school portal)  :3000
                                         ├─ admin.<domain>    → web (Super Admin)    :3000*  (*own host, R9)
                                         └─ (API not public, or api.<domain> if needed)
web ──server-to-server──► school API :8000 ──► PgBouncer :6432 (transaction) ──► Postgres :5432
web (admin) ────────────► platform API :8001 ───────────────── direct ─────────► Postgres :5432
worker (arq) ───────────► PgBouncer :6432 ; Redis :6379 (localhost/private only)
```

- DNS: `A` records for `<domain>`, `*.<domain>`, `admin.<domain>` → VPS. Wildcard TLS in
  Caddy needs the **DNS challenge** (a DNS-provider API token in Caddy's env — treat as a
  secret, §6); plain HTTP challenge cannot issue `*.<domain>`. Alternatively per-school
  certificates via on-demand TLS with an ask endpoint — **decision needed**, wildcard + DNS
  challenge is the simpler default for many schools.
- Firewall: only 22 (SSH, key-only, ideally restricted), 80 (redirect/ACME), 443 public.
  Postgres, PgBouncer, Redis, API, web ports bind localhost/private network only.
- Postgres 16+ on the server (R6), data dir on its own volume, `pg_isready` healthcheck
  shape as in compose. Create roles once with `infra/postgres/init/01-roles.sh` (§2.4),
  then migrations as owner: `cd apps/api && MIGRATION_DATABASE_URL=<direct owner url> uv run alembic upgrade head`
  (or `make migrate` with the root `.env` present — note the Makefile only exports API
  variables to API targets, by design).
- PgBouncer: transaction pool mode, `AUTH_TYPE=scram-sha-256`, only `fss_app` (compose uses
  `edoburu/pgbouncer:v1.25.1-p0`, listen 6432). Platform API bypasses it (direct), exactly
  as locally. Migrations and `pg_dump` also bypass it.
- API processes: build `apps/api/Dockerfile` (Python 3.12 slim + Pango libs + bundled
  fonts; runs as uid 10001; default CMD is the school API on :8000). Platform API and
  worker override the command (`uvicorn app.platform_main:app --port 8001`,
  `arq app.worker.WorkerSettings`) — same image, three services, env per §0 table,
  `APP_ENV=production`, no bind mounts, no `--reload`, restart `unless-stopped`.
- Web: `pnpm install --frozen-lockfile && pnpm --filter web build && pnpm --filter web start`
  (Node 24 per CI), two instances/hosts as in §5.1 step 3 but with real subdomains, so
  tenant resolution is by Host and `INTERNAL_TENANT_SECRET` forwarding is not needed
  (leave it unset on the API ⇒ header ignored). `LOGO_BASE_URL` = school portal origin so
  PDFs can fetch logos (§9).
- Redis 7.4, private only, persistence on (worker health/jobs); it holds no school records,
  but whoever can write to Redis must not get code execution — the worker already uses JSON
  job serialisation, never pickle.

Deploy procedure (each release):

- [ ] CI green on the exact commit (`make lint`, `make test`, web build, e2e — CI also sets
      `FSS_REQUIRE_PDF=1` so PDF tests cannot silently skip).
- [ ] Backup first (§2) if the release carries a migration. Migrations are additive
      (expand → migrate → contract, R5.3); a release must run against the previous schema
      until its migration has run, and vice versa for rollback. Exception to note:
      migration 0033 must land **before** the m6-security-hardening code (login UPDATE
      references `totp_secret_encrypted`); old code runs fine on the 0033 schema, so
      migrate-then-deploy is also the rollback-safe order there.
- [ ] Deploy to staging (Vercel/Neon) first, smoke-test login + one module per role.
- [ ] On VPS: pull/build new image + web build, run `alembic upgrade head` as a separate
      deliberate step (owner URL present only for that command), restart school API,
      platform API, worker, web; check `/health`, `/health/db`, platform `/health`,
      `arq --check`, then log in as school admin + Super Admin and open fees/attendance.
- [ ] Rollback: restart previous image/build. Do **not** downgrade the DB in an incident;
      additive migrations are designed to let old code run on the new schema. If data is
      damaged, follow the real-restore path in §2.4.
- [ ] Record release SHA, migration revision, and who deployed, in the ops log.

---

## 6. Secrets rotation checklist

Generate each secret separately on a trusted machine (`openssl rand -hex 32`); type values
only into consoles/env files; never into chat, git, tickets, or this doc. Rotate on:
suspected leak, staff with access leaving, provider request, and at least before pilot
go-live for anything ever pasted anywhere (the Neon owner password is the known case).

| Secret | Where it lives | Rotation steps | Side effects / verify |
|---|---|---|---|
| Neon owner password | Neon console; owner's shell for migrations | Reset in Neon console → update owner's migration env → `alembic current` succeeds | Old password dead everywhere; app roles unaffected |
| `fss_owner` / `fss_app` / `fss_platform` DB passwords | Postgres roles; API/worker/platform env; PgBouncer `DB_PASSWORD` (app) | `ALTER ROLE … PASSWORD …` as superuser/owner → update every env that uses it → restart that process → `/health/db` ok | Brief connection errors during restart; do app + PgBouncer together |
| `JWT_SECRET` (school) | School API env only | New ≥32-char value, different from platform secret → restart school API | All school access tokens invalid; users log in again (refresh flow may also need re-login — tell the school) |
| `PLATFORM_JWT_SECRET` | Platform API env only | As above, restart platform API | Super Admin sessions invalid; log in again with password + TOTP |
| `INTERNAL_TENANT_SECRET` | Backend + school-portal web env (Vercel forwarding mode) | Change both sides to the same new value, redeploy both | Mismatch ⇒ tenant header ignored ⇒ schools resolve by Host only (login breaks in `?school=` mode until both match) |
| `VAPID_PRIVATE_KEY` (+ public) | Worker (private+public+subject), school API (public only) | Generate new pair (§8), update env, restart API + worker | **Every phone must turn alerts on again** — avoid rotating unless leaked |
| Super Admin password / TOTP | DB (`super_admins`), authenticator app | `python -m scripts.platform_admin reset <email>` with `FSS_SUPERADMIN_PASSWORD` + owner `MIGRATION_DATABASE_URL` (m6-security-hardening). TOTP secrets encrypt at rest (AES-256-GCM) when a valid `TOTP_ENCRYPTION_KEY` (base64/hex 32 bytes, `openssl rand -base64 32`) is set on the platform API; unset/malformed = legacy plaintext keeps working. **Before setting the key, back it up** in the password manager: a valid-but-unsaved key encrypts on first login, then locks the owner out until restored or CLI `reset`. **Rotation:** set `TOTP_ENCRYPTION_KEY_OLD` = current key, `TOTP_ENCRYPTION_KEY` = new key (backed up), restart; each admin's secret re-encrypts on next successful login; after every admin has logged in, remove `_OLD` and restart. `_OLD` is decrypt-only - new secrets never encrypt under it, and old-only/malformed-current stores plaintext (CLI warns). **Rollback:** unset `TOTP_ENCRYPTION_KEY` only if no row is encrypted yet; once rows are encrypted, keep the key (or `_OLD`) set - removing it fails TOTP generic (no lockout counting) until restored; CLI `reset` is the break-glass. Never downgrade migration 0033 with encrypted rows (downgrade refuses). | Verify Super Admin login after each step; wrong/missing key = generic 401, account not locked |
| `FSS_SUPERADMIN_PASSWORD`, `MIGRATION_DATABASE_URL` | Bootstrap/migration moments only | Use, then **delete** from any hosted service env and redeploy (Render fallback rule); `unset` in shells | Running services must hold no owner/bootstrap credentials |
| Caddy DNS-challenge token, object-storage keys, Sentry DSN, uptime-monitor keys | VPS env / provider consoles | Create new → update env → restart → delete old at provider | Verify cert renewal / backup upload / test event after change |
| School secrets (WhatsApp/JazzCash, Phase 2) | Encrypted in DB (R8.2), never returned to browser | Per-school, in Super Admin/school settings when those modules exist | Not applicable until Phase 2 |

After any rotation: confirm old value fails, new value works, health checks green, and log
date + reason (never the value) in the ops log.

---

## 7. Pilot onboarding checklist

PLAN M6: onboard the pilot and **run in parallel with their old system for one fee cycle**.
Everything ships off; the Super Admin console turns modules/flags on per school (R5, R9).

### 7.1 Before creating anything

- [ ] Kickoff B2–B6 collected: school name, branches, student/staff counts, class/section
      list as they use it, subjects, session dates, admission-number format, staff list,
      roles the school actually has + who may give discounts (and approval threshold),
      attendance timings/late rule/undo window (default 5 min), alert wording EN+Urdu
      approved, fee heads + amount per class, discount types, late-fee rule, challan
      issue/due dates, a photo of their current challan + receipt, family voucher or
      per-child, arrears handling, **opening balances per student**, logo (square PNG) +
      colours, parent-app language choice.
- [ ] Production prerequisites green: restore drill passed (§2.4), monitoring live (§3),
      secrets rotated (§6), worker + VAPID live (§8), challan PDF verified (§9).
- [ ] Agree in writing: pilot scope, parallel-run dates, who at the school is the contact,
      support channel, and what "go-live" requires (§7.5).

### 7.2 Create the school (Super Admin console)

- [ ] Log in to the Super Admin host (`/platform`) with email + password + TOTP.
- [ ] Create the school: name, slug (host becomes `<slug>.<SCHOOL_BASE_DOMAIN>`), plan,
      branding (logo/colours), first admin account. **Note the one-time temporary admin
      password it shows** and hand it over in person/securely; it must be changed on first
      login (temporary passwords also expire — migration 0021).
- [ ] Confirm status (trial/active), Main Campus branch, academic session, and seeded roles
      (admin, principal, accountant, teacher, parent, student) exist; adjust roles/permissions
      and branch scope with the principal (R2).
- [ ] Suspend/reactivate understood: login blocked, data kept (R9.6) — the pilot kill switch.

### 7.3 Modules and feature flags (enable in this order, pilot school only)

Modules (`tenant_modules`, registry in `app/modules/__init__.py`) — disabled = API 403, UI
hidden, data kept:

- [ ] `students` (set `students_cap` limit if on a plan — cap **warns**, never blocks an
      admission/import, R11.1)
- [ ] `attendance`
- [ ] `fees`
- [ ] `announcements`

Feature flags (`feature_flags`, stages `off → pilot → general → retired`; a stage change
applies to the next request, `off` is the kill switch). Current keys, all seeded `off`:
`parent_portal`, `attendance_alerts`, `leave_requests`, `attendance_offline`, `staff_leave`,
`registration_wizard`, `staff_profile`, `teaching_assignments`, `admin_dashboard`,
`announcements`, `parent_pwa`. (Seed-only sample flags `attendance_qr`/`dashboard_v2` exist
only in dev seed data.)

- [ ] Set each needed flag to `pilot` and add **only the pilot school**; leave the rest `off`.
- [ ] `parent_portal`/`parent_pwa` only after parent logins exist (§7.4) and push is tested.
- [ ] `attendance_alerts` only after worker + VAPID are verified (§8) — alerts wait for the
      undo window, absent alerts cannot be muted by parents (R7.3).

### 7.4 Data setup and import

- [ ] Branches, current academic session, classes/sections, subjects, teacher assignments
      entered (or confirmed from onboarding defaults) **before** import — unknown class or
      section in the CSV is an error, never created silently.
- [ ] Staff users created with correct roles/branch scope; each changes password on first
      login. Test one login per role at 360 px (phone) before training.
- [ ] Student CSV import (Students → Import): download the template, fill from the school's
      export (admission no, names, gender, DOB, admitted on, class, section, roll no,
      guardian, relation, phone, CNIC, family no, address). Limits: **2,000 rows / 2 MB**,
      UTF-8 (BOM ok), dates `YYYY-MM-DD` or `DD/MM/YYYY` only. Upload → check first: fix
      every error row; decide each possible duplicate (skip vs import as new — nothing is
      merged/overwritten; duplicates are judged inside this school only). Import is one
      transaction and safe to retry; abandoned uploads are purged after 7 days by the worker.
      Out of scope: Excel files, updating existing students, staff/fees import.
- [ ] Reconcile counts after import: students per class/section vs school register; families
      joined correctly (same family no / guardian CNIC; same phone alone only suggests).
- [ ] Fees setup: fee heads, class fee structures, discount types + approval limit, late-fee
      rule, challan numbering/dates. **GAP to confirm:** opening balances / arrears carry-in
      have no import path in the handoffs — agree how unpaid dues at go-live are entered
      (they must end up as previous-balance lines linked to challans, R4.5) before the first
      real challan run. Never use a "mark as paid" shortcut — balances come from allocations.
- [ ] Parent logins issued (class/parent login flow), one test parent per class verified:
      child switcher, today's attendance, dues, announcements; PWA install from the school
      portal (same app, school-branded) demonstrated on a real Android phone.
- [ ] Dry run with the school's own data: mark attendance for one class → parent alert
      arrives after undo window; generate one class's challans → PDF prints (§9) → collect
      one payment at the counter → receipt + allocation + balance correct; reverse it and
      confirm history shows the reversal (challans/payments are never edited/deleted, R4.2).

### 7.5 Training and parallel run

- [ ] Train by role, on their phones, in their language: office/admin (students, import,
      users), teachers (mark attendance: all Present → tap absentees → Save; offline
      behaviour if `attendance_offline` is on; leave requests), accountant (challans,
      collection, discounts/approvals, defaulters, reports), principal (dashboard,
      approvals), parents (install PWA, alerts, fees view).
- [ ] One-page Urdu/English cheat sheet per role + support contact + "what to do if" list
      (forgot password — note email reset is a stub until a provider is wired, so resets are
      admin-assisted; wrong attendance inside undo window; challan mistake = reversal).
- [ ] **Parallel run for one full fee cycle**: old system remains the record; AR-LMS mirrors
      admissions, attendance, challans, and collections daily. Reconcile daily: attendance
      counts per class, challans issued/total, cash collected per day, arrears list.
      Investigate every mismatch same-day; nightly fee integrity check must stay green.
- [ ] Go-live criteria (agree numbers with the school beforehand): zero unexplained money
      mismatches in the cycle, attendance marked in AR-LMS first for ≥ agreed % of days,
      parent alerts received, backups + restore drill current, school contact signs off.
- [ ] Cutover: freeze old-system entry, final opening-balance reconciliation, announce to
      parents, keep old system read-only for one more cycle. Rollback = return to old system
      as record + suspend school in console if needed; data entered stays for diagnosis.
- [ ] After go-live: daily glance (§3) includes this school's fee-check freshness and
      last-activity in the Super Admin console; weekly check-in with the school for the
      first month; only then consider flag stage `pilot → general` for other schools.

---

## 8. Worker and VAPID (Web Push) setup

The worker is its own process, never part of the API (`app/worker.py`): every 30 s it sends
due attendance alerts; nightly (Asia/Karachi) it runs the fee integrity check at
`FEE_CHECK_HOUR` (default 02:00, timeout 1 h) and cleanup at +30 min (un-imported student
uploads >7 days, alert rows >90 days). It connects as `fss_app` only and needs no JWT
secret. Arq does not catch up runs missed while down — the school then shows its last-check
time, which is why freshness monitoring (§3) matters. Cron jobs are unique per scheduled
time, so two workers do not double-run a job.

Setup:

- [ ] Redis reachable only by the worker (private/localhost), `REDIS_URL` set on the worker.
- [ ] Generate the VAPID pair **once** for the platform, on a trusted machine:
      `cd apps/api && uv run python -m scripts.vapid_keys`
      It prints `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT=mailto:you@example.com`
      (replace with a real monitored mailbox). Store the private key only in the worker's
      env (password manager backup); the school API gets **only** `VAPID_PUBLIC_KEY`
      (give the worker the public key too — it verifies the pair matches and disables push
      with a log error if not). Changing the pair later forces every phone to re-enable
      alerts (§6).
- [ ] Start: `arq app.worker.WorkerSettings` (Docker: same API image, command override;
      compose service `worker` is the local reference). `FEE_CHECK_HOUR` if not 02:00.
- [ ] Verify: `arq --check app.worker.WorkerSettings` passes; logs show the 30 s alert job;
      enable `attendance_alerts` for the pilot (§7.3), mark a test class, confirm the parent
      phone receives present/late/absent after the undo window; confirm a correction sends
      an update.
- [ ] Manual fee check any time (also the post-restore/post-incident check):
      `cd apps/api && DATABASE_URL=<fss_app url> uv run python -m scripts.fee_check --all`
      or `--school <host-or-id>`; root shortcut `make fee-check`. Exit codes: `0` ok,
      `1` mismatch/failed (investigate before collecting more money), `3` busy or module off.
- [ ] On the free Render fallback only: `RUN_WORKER=1` + `REDIS_URL` + `VAPID_*` in
      `start-deploy.sh`; default off because 30 s polling burns free credit. On Vercel there
      is no worker at all — push/nightly jobs simply do not run there.

**GAP:** no dead-letter/alerting on repeated worker job failures beyond logs + fee-check
staleness; add worker-log review to the daily glance until Sentry (§4) covers the worker.

---

## 9. Challan PDF production path

PDFs are WeasyPrint 70 (HTML → PDF) with bundled Urdu/Latin fonts, rendered in separate
worker processes with per-school queue lanes (class prints / single+family / parents),
Jinja autoescaping, and logo fetch restricted to `LOGO_BASE_URL` (PNG/JPEG only, size/pixel
caps, no redirects; failure = no logo, never a failed challan). The DB transaction is
closed before rendering, so a slow PDF never holds a pooled connection.

Endpoints (fees module must be on; permission + branch scope enforced):

| Endpoint | Output | Limits |
|---|---|---|
| `GET /api/v1/fees/challans/{challan_id}/pdf` | One student's challan | — |
| `GET /api/v1/fees/challans/pdf?class_id=…&period=YYYY-MM[&section_id=…]` | Whole class/section, roll order, one page each, void challans excluded | Max **100** pages — print one section at a time above that (422) |
| `GET /api/v1/fees/students/{student_id}/family-slip/pdf` | Family slip: open challans of siblings in caller's branches (printout only; collect per student) | Max **20** children |

Browser print (m6-security-hardening): `/admin/fees/challans/[id]/print` renders the
same challan data as a Bank/School/Parent 3-up sheet on one A4 landscape page
(Print → Save as PDF in the browser; void = nothing payable, same payable maths as the
PDF). This is the no-Pango fallback for a single challan; class-wide print stays the
class PDF below (browser version would need one detail call per challan).

Production requirements:

- [ ] Run the API from `apps/api/Dockerfile` (or install the same system libraries:
      `libpango-1.0-0 libpangoft2-1.0-0 libharfbuzz0b libharfbuzz-subset0` — the exact set
      CI installs). Without Pango the API still starts and PDF endpoints answer
      `503 "PDF is not available on this server"`; queue saturation answers
      `503 "too many PDFs are being made; try again in a moment"` — both are graceful, and
      the rest of fees keeps working. **This is why Vercel cannot serve challan PDFs** and
      the VPS/Docker path is the production path.
- [ ] `LOGO_BASE_URL` = school portal origin (e.g. `https://<domain>`; locally
      `http://web:3000`). Unset/invalid ⇒ PDFs carry school name + colours without a logo.
      School logo must be PNG/JPEG reachable under that origin.
- [ ] CI must keep `FSS_REQUIRE_PDF=1` so PDF tests fail instead of skipping on a machine
      without Pango (Windows hosts skip locally — expected).
- [ ] Verify on production before pilot fee day: single challan, one full class print
      (check page count, roll order, Urdu names, amounts in rupees from paisa, previous
      balance line, due date, school colours/logo), family slip with a left-with-dues
      sibling marked "left", and a void challan showing nothing payable. Print on the
      school's actual printer/paper and compare with their old challan layout (kickoff B5).
- [ ] Capacity note: class prints are the heavy lane; stagger large schools' print runs and
      watch API memory during the first fee cycle. **GAP:** no PDF render metrics/alerts yet;
      503 rate in API logs is the signal.

---

## 10. Incident quick reference

| Symptom | First checks | Action |
|---|---|---|
| Portal down, `/health` ok, `/health/db` 503 | Postgres up? PgBouncer? disk full? | Restart Postgres/PgBouncer; if data damaged → §2.4 real restore |
| All logins failing after deploy | Env changed? JWT secrets ≥32 and different? `APP_ENV`? | Fix env, restart API; check startup guard messages in logs |
| School resolves to wrong/no tenant | Host/DNS, `SCHOOL_BASE_DOMAIN`, `PLATFORM_HOST`; on Vercel `INTERNAL_TENANT_SECRET` match both sides | Fix env/DNS; never enable `DEV_MODE`/`FSS_DEV_TENANT_HEADER` outside local |
| Parent alerts not arriving | Worker `--check`, Redis, VAPID env pair, `attendance_alerts` flag stage/pilot list, undo window | §8 verify steps; check worker logs for "push is off" |
| Fee check stale >48 h | Worker down at 02:00 PKT? `make fee-check` manually | Run manually, read exit code; mismatch (1) = stop and investigate money first |
| Challan PDF 503 | Pango present (Docker image)? queue busy? `LOGO_BASE_URL` (logo only) | §9; retry busy, fix image for unavailable |
| Suspected secret leak | Which secret, where exposed | Rotate per §6 immediately, then investigate; force re-login via JWT rotation if tokens may be forged |
| School must be cut off (non-payment/abuse) | — | Suspend in Super Admin console (login blocked, data kept); reactivate when resolved |

---

## 11. Gaps summary (build/decision list for M6)

1. Backup/restore-drill scripts exist (`infra/scripts/`) but no scheduler, encryption,
   off-server copy, or WAL archiving/PITR tooling yet (§2) — R8.1 not yet met.
   Neon PITR retention window unverified.
2. No Caddyfile / production compose / systemd units; VPS topology in §5.2 is proposed (§5).
3. Sentry env-gated in school/platform APIs + worker + web (server, and browser with
   `NEXT_PUBLIC_SENTRY_DSN`) with scrubbers; no account/DSN yet, security re-review
   owed before enabling (§4).
4. No metrics/log-shipping/alerting integration; platform API has no `/health/db` (§3).
5. Email provider not wired (reset/invite stub) — parent/staff password resets are
   admin-assisted until then (§7.5).
6. ~~Super Admin reset CLI~~ done (m6-security-hardening); TOTP encryption needs owner to set `TOTP_ENCRYPTION_KEY` (§6).
7. Opening-balances/arrears import path unconfirmed for pilot cutover (§7.4).
8. Object storage for school files/logos/backups not wired; logo serving assumes web origin
   (§5.2, §9). Domain/brand, VPS, storage, Sentry/uptime accounts, ops owner: §1.
9. `X-Internal-Tenant-Host` forwarding (Vercel mode) still owed a security review before
   real school data; production subdomains avoid it (§5.1).
10. Worker/PDF failure alerting beyond logs + staleness (§8, §9).

Related docs: `RULES.md` (R6 environments, R8 data safety, R9 Super Admin),
`PLAN.md` (M6 scope), `docs/deploy-live-testing.md` (current Vercel/Neon),
`docs/KICKOFF-CHECKLIST.md` (owner inputs), `infra/docker-compose.yml` (local reference
topology), `render.yaml` + `apps/api/scripts/start-deploy.sh` (free-tier fallback only).
