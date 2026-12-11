# M-REP — Step 1 Report: Live PostgreSQL 16 + PostGIS + RLS

Date: 2026-12-11 (UTC). Scope: Step 1 ONLY — live database, migrations, RLS probes.
No code changes, no backend adapter work, no push to GitHub in this step.

## Result: PASS — live PostgreSQL 16 + PostGIS is running, both migrations applied cleanly, all 12 RLS probes pass

## 1. What was installed

| Item | Version / detail |
|---|---|
| OS | Ubuntu 24.04.5 LTS (Noble), VM, root user, 4 vCPU, 7.8 GiB RAM, 148 GiB free disk |
| PostgreSQL | **16.16** (Ubuntu `16.16-0ubuntu0.24.04.1`), cluster `16/main`, port **5432**, data dir `/var/lib/postgresql/16/main` |
| PostGIS | **3.4.2** (GEOS 3.12.1, PROJ 9.4.0) via `postgresql-16-postgis-3` |
| Client | `postgresql-client-16` (`psql`) |
| Install method | `apt-get install -y --no-install-recommends postgresql-16 postgresql-16-postgis-3 postgresql-client-16` (53 packages, ~76 MB) |
| Database | `mrep_dev` (owner `postgres`; `REVOKE ALL ON DATABASE mrep_dev FROM PUBLIC`) |
| App role | `mrep_app` (LOGIN, no BYPASSRLS, no superuser). Grants: CONNECT on `mrep_dev`, USAGE on schema `public`, SELECT/INSERT/UPDATE/DELETE on all tables, EXECUTE on `app_current_company()`, plus default privileges for future tables. Password: random local-only, stored in `~/workspace/m-rep/.env.local` (mode 600, listed in `.gitignore`, never committed). |

## 2. How to start / stop / check PostgreSQL locally

```bash
pg_lsclusters                          # status: 16 main 5432 online
pg_ctlcluster 16 main start            # start
pg_ctlcluster 16 main stop             # stop
pg_ctlcluster 16 main restart          # restart
sudo -u postgres psql -d mrep_dev -c 'SELECT version();'   # smoke check
# App-role connection (password from .env.local):
PGPASSWORD=$(grep MREP_APP_PASSWORD ~/workspace/m-rep/.env.local | cut -d= -f2) \
  psql -h localhost -U mrep_app -d mrep_dev -c 'SELECT count(*) FROM doctors;'
```

Note: during `apt install`, the package's auto-start was denied by `policy-rc.d`
(`invoke-rc.d: policy-rc.d denied execution of start`), so the cluster was
started manually with `pg_ctlcluster 16 main start`. After a VM reboot, check
with `pg_lsclusters` and start it the same way if it shows `down`.

## 3. Migrations — applied cleanly, NO fixes needed

Applied as the `postgres` owner (superuser, required for `CREATE EXTENSION postgis/pgcrypto`):

```bash
psql -v ON_ERROR_STOP=1 -d mrep_dev -f backend/migrations/001_init.sql   # exit 0
psql -v ON_ERROR_STOP=1 -d mrep_dev -f backend/migrations/002_rls.sql    # exit 0
```

- `001_init.sql`: 20 tables, 5 indexes, PostGIS `GEOGRAPHY(Point, 4326)` clinic
  locations, `pgcrypto` for `gen_random_uuid()`. All `CREATE TABLE`/`CREATE INDEX`
  statements succeeded.
- `002_rls.sql`: RLS enabled on 16 tenant tables, 16 `tenant_isolation` policies,
  `app_current_company()` function, audit append-only trigger. All succeeded.
- No migration file was modified. (`/tmp` staging copies were used only because
  the `postgres` OS user cannot read `/home/hatch`, which is mode `drwxrws---`.)

Verified afterwards: `rowsecurity = t` on all 16 tenant tables; 16 policies named
`tenant_isolation`. Tables **without** RLS, by design in the migration:
`companies` (platform-managed), `refresh_tokens` and `idempotency_keys`
(neither carries a `company_id` column — they are user-scoped).

## 4. RLS cross-tenant probes — 12/12 PASS

Seed (Part A, run as owner): Company A = Nova Pharma
(`11111111-…`), Company B = MediCare Ltd (`22222222-…`); 3 users, 3 doctors,
2 clinics, 2 visits, 1 audit row. Probe scripts:
`~/workspace/m-rep/step1-probes.sql` (seed + probe list) and
`~/workspace/m-rep/step1-run-probes.sh` (runnable, reads password from `.env.local`).
All probes run as `mrep_app` unless stated otherwise.

| Probe | What was checked | Expected | Actual | Result |
|---|---|---|---|---|
| P0 | `version()` / `PostGIS_Version()` / table count | PG 16, PostGIS 3.4, 20 tables | PG 16.16, PostGIS 3.4, 20 tables | PASS |
| P1 | Tenant A lists doctors | 2 rows (Dr A1, Dr A2) | Dr A1, Dr A2 | PASS |
| P2 | Tenant A counts company-B doctors | 0 | 0 | PASS |
| P3 | Tenant A joins doctors → clinics | 1 row (Dr A1 / Clinic A1) | Dr A1 / Clinic A1 | PASS |
| P4 | Tenant A reads Dr B1 by exact UUID | 0 rows | 0 | PASS |
| P5 | Tenant A INSERTs a company-B doctor | ERROR, row-level security violation | `ERROR: new row violates row-level security policy for table "doctors"` | PASS |
| P6 | Tenant A INSERTs a company-A doctor | 1 row inserted | `INSERT 0 1` (Dr A3; cleaned up afterwards) | PASS |
| P7 | No tenant set (`SET LOCAL … ''`) | 0 doctors, 0 visits | 0, 0 | PASS |
| P8 | Tenant A UPDATEs Dr B1 by exact UUID | 0 rows affected | `UPDATE 0` | PASS |
| P9a/b/c | Audit append-only | own-company INSERT ok; UPDATE/DELETE raise `audit_logs is append-only` | INSERT ok; UPDATE and DELETE both raised `audit_logs is append-only` | PASS |
| P10 | Tenant A lists users | 2 rows (admin.nova, mr.ali) | admin.nova, mr.ali | PASS |
| P11 | Owner (`postgres`) sees everything | 3→4 doctors, 2 clinics, 2 visits | 4 doctors (incl. probe row), 2 clinics, 2 visits | PASS — RLS bypass is the intended privileged platform path, not a leak |
| P12 | PostGIS distance Clinic A1 ↔ Clinic B1 | > 40 m, `ST_DWithin(…,40)` = false | **2931.9 m**, within_40m = `f`, self-check = `t` | PASS |

Final seeded state (after probe cleanup): 2 companies, 3 users, 3 doctors,
2 clinics, 2 visits, 2 audit rows. (The probe audit row from P9a cannot be
deleted — even by the owner — because the append-only trigger fires for every
role. That is the design working, not a problem.)

## 5. Blockers encountered (all resolved, none remaining for Step 1)

1. **Very slow apt network (~85 kB/s).** `apt-get update` took ~5 min and the
   first attempt (with Translation files) ran 10+ min before I stopped it and
   re-ran with `-o Acquire::Languages=none`. Install itself then completed.
2. **`policy-rc.d` denied auto-start** during install — started the cluster
   manually (see §2). Re-check after any VM reboot.
3. **`postgres` OS user cannot read `/home/hatch`** (mode `drwxrws---`) —
   worked around with `/tmp/mrep-migrations/` staging copies (mode 755).
4. **My own omission: `GRANT CONNECT` was missing** after `REVOKE … FROM PUBLIC`
   — first probe run failed with `permission denied for database "mrep_dev"`.
   Fixed with `GRANT CONNECT ON DATABASE mrep_dev TO mrep_app;` and re-ran;
   all probes then passed. No migration change was needed for this.

## 6. Observations (not blockers, no fix applied in Step 1)

- `002_rls.sql` users policy contains `OR id = app_current_company()::UUID`,
  which compares a **user** id to a **company** id — in practice always false,
  so the clause is dead but harmless. Worth a one-line cleanup in a later step;
  it does not weaken isolation (verified by P10).
- RAM is tight on this VM (~214 MiB available with Postgres running, default
  128 MiB `shared_buffers`). Fine for dev/Step 1; watch it if the backend and
  web dev servers run at the same time.
- No Docker is installed and none was needed — native `apt` PostgreSQL was
  the working path.

## 7. What is NOT done (next steps, not started)

- Step 2: Postgres adapter for the NestJS backend (replace in-memory Store),
  re-run the 32 backend tests against live Postgres.
- Step 3+: Flutter-machine verification, end-to-end pass, provider wiring,
  pilot gate, GitHub push of any Step 1 changes (none needed — migrations
  unmodified, so nothing to push for Step 1).

---

# Redo after VM replacement — 2026-12-11 (UTC)

The VM was replaced/rebooted after Steps 1–3. PostgreSQL installed via apt
was completely gone (no `/var/lib/postgresql/`, no `/etc/postgresql/`,
`dpkg` showed nothing). `~/workspace` persisted: code in
`~/workspace/m-rep/` intact, including `STEP1-REPORT.md`,
`STEP2-REPORT.md`, migrations, `step1-probes.sql`, `step1-run-probes.sh`,
and `.env.local` (mode 600, both passwords still present — reused, no
new password created). This redo restores Step 1 only. No Flutter SDK
work, no Step 3/4/5/6 work, no GitHub push in this redo.

## Redo result: PASS — PostgreSQL 16 + PostGIS reinstalled, migrations re-applied, all 12 RLS probes pass again

| Item | Detail |
|---|---|
| OS | Ubuntu 24.04.5 LTS (Noble), root, 7.5 GiB free disk, ~556 MiB RAM available |
| PostgreSQL | **16.16** (same Ubuntu package as before), cluster `16/main`, port **5432**, data dir `/var/lib/postgresql/16/main` |
| PostGIS | **3.4.2** via `postgresql-16-postgis-3` |
| Install | `apt-get update -o Acquire::Languages=none` (27 s this time — network was fast, no slow-network workaround needed beyond the Languages flag) then `apt-get install -y --no-install-recommends postgresql-16 postgresql-16-postgis-3 postgresql-client-16` — exit 0 |
| Start | `policy-rc.d` blocked auto-start again (same as before); started manually with `pg_ctlcluster 16 main start` — cluster `online` |

## Database / roles recreated

Used the existing `backend/scripts/reset-dev-db.sh --yes` (written in Step 2):
it creates roles from `~/workspace/m-rep/.env.local`, drops/recreates
`mrep_dev`, applies `001_init.sql` then `002_rls.sql`, and re-applies the
grants. Exit 0. This also recreated the `mrep_platform` role (BYPASSRLS,
from Step 2) alongside `mrep_app` (LOGIN, no BYPASSRLS, no superuser),
so the Step 2 adapter state is restored too. No migration file was
modified — `002_rls.sql` was used as-is with the Step 2 dead-clause fix
already in it.

- `mrep_dev`: 20 tables, 16 tables with `rowsecurity = t`, 16
  `tenant_isolation` policies, PostGIS 3.4.
- Grants: CONNECT on `mrep_dev` to both roles; USAGE on schema `public`;
  SELECT/INSERT/UPDATE/DELETE on all tables; EXECUTE on
  `app_current_company()`; default privileges for future tables.

## Migrations — re-applied cleanly, NO fixes needed

- `001_init.sql`: exit 0 (20 tables, PostGIS geography, pgcrypto).
- `002_rls.sql`: exit 0 (16 policies, audit append-only trigger).

## RLS probes — 12/12 PASS again

Seed Part A from `step1-probes.sql` applied as owner (2 companies,
3 users, 3 doctors, 2 clinics, 2 visits, 1 audit row), then
`step1-run-probes.sh` run as `mrep_app`:

| Probe | Result |
|---|---|
| P0 version + PostGIS + 20 tables | PASS — PG 16.16, PostGIS 3.4, 20 tables |
| P1 tenant A lists doctors | PASS — Dr A1, Dr A2 |
| P2 tenant A counts company-B doctors | PASS — 0 |
| P3 tenant A joins doctors → clinics | PASS — Dr A1 / Clinic A1 |
| P4 tenant A reads Dr B1 by exact UUID | PASS — 0 rows |
| P5 tenant A INSERTs company-B doctor | PASS — `ERROR: new row violates row-level security policy for table "doctors"` |
| P6 tenant A INSERTs company-A doctor | PASS — Dr A3 inserted (`INSERT 0 1`), cleaned up afterwards by owner |
| P7 no tenant set | PASS — 0 doctors, 0 visits |
| P8 tenant A UPDATEs Dr B1 | PASS — `UPDATE 0` |
| P9a/b/c audit append-only | PASS — own-company INSERT ok; UPDATE and DELETE both raised `audit_logs is append-only` |
| P10 tenant A lists users | PASS — admin.nova, mr.ali (not admin.medicare) |
| P11 owner sees everything | PASS — 4 doctors (incl. probe row), 2 clinics, 2 visits |
| P12 PostGIS distance Clinic A1 ↔ Clinic B1 | PASS — **2931.9 m**, within_40m = `f`, self-check = `t` (run as owner — see note below) |

Note on P12: the probe script runs P12 as `mrep_app` with no tenant
context set, so RLS hides all clinics and it prints empty — that is
isolation working, not a failure. The distance was verified directly
as the owner (privileged path): 2931.9 m, exactly as in the original
Step 1 run.

Final state after probe cleanup (identical to original Step 1):
2 companies, 3 users, 3 doctors, 2 clinics, 2 visits, 2 audit rows
(the P9a probe audit row cannot be deleted by design — append-only
trigger). Cluster online: `16 main 5432 online`.

## Blockers in this redo

None. The only differences from the original Step 1 run: apt was fast
this time (27 s vs ~5 min), and the database/roles were restored with
the Step 2 reset script instead of by hand — same end state. The
`postgres` OS user still cannot read `/home/hatch`, so the seed file
was staged via `/tmp/mrep-migrations/` as before.

## What is NOT done (still pending)

- Step 2 redo: the backend adapter code is intact in the workspace, but
  it has not been re-verified against this fresh database (tests +
  smoke test not re-run in this step — that is the Step 2 redo).
- Step 3+: Flutter, end-to-end, providers, pilot gate — untouched.
- No GitHub push in this redo.
