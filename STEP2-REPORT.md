# M-REP — Step 2 Report: Postgres Adapter (live)

Date: 2026-12-11 (UTC). Scope: Step 2 ONLY — Postgres adapter for the
NestJS backend, switch from the in-memory store, re-run tests + smoke
test against live Postgres. No Step 3 work (Flutter), no GitHub push.

## Result: PASS — the server now runs on live PostgreSQL 16 + PostGIS

- `npm run build` — PASS, zero TypeScript errors (strict).
- `npm test` — **39 passed / 0 failed** (32 in-memory + 7 live-Postgres adapter tests).
- `npm run test:pg` — **7/7 passed, twice in a row** (re-runnability verified).
- Live smoke test — PASS (health, login, `/me`, `/companies`, wrong
  password → 401, cross-company → 403, persistence across a server restart).
- RLS re-verified against live Postgres through the adapter's own pool.
- Seed fixed (see §5): the demo now really is 2 Verified + 1 Flagged.

## 1. Adapter design — and why it looks like this

The service layer uses the Store **synchronously in 322 places**
(`store.users.get(id)`, `[...store.visits.values()]`, guards, scope
checks) — and, critically, it mutates entities **in place** without
calling `Map.set` again: `user.failedAttempts += 1` on a failed login,
`device.status = 'APPROVED'` on approval, `stored.revoked = true` on
token rotation, `other.status = 'BLOCKED'` on device replacement.
A drop-in async repository would have required rewriting all 322 call
sites in one step — too risky. So:

- `src/store/pg-store.ts` — **`PgStore extends Store`**. The Maps stay
  the live working set (zero call-site changes). `flush()` persists the
  full state to Postgres; `loadAll()` reads it back on startup.
- `flush()` is called after seed, after every non-GET request (via
  `PgFlushInterceptor`, which also flushes on errors — a failed login
  that increments `failedAttempts` must still be durable), and on
  shutdown (SIGINT/SIGTERM). A flush failure is logged, never fails the
  request; startup flush failures are fatal (fail fast, never silently
  fall back to memory).
- Every DB session sets tenant context (`SET LOCAL
  app.current_company_id`) inside a transaction, so RLS enforces
  isolation on the database itself. Rows with `company_id` NULL
  (Super Admin users, platform audit rows) go through a separate
  privileged pool — RLS structurally cannot express them, and the
  migration itself anticipates a separate privileged connection.
- Upserts use `ON CONFLICT (id) DO UPDATE` (or `(company_id, version)`
  for policies, `token`/`key` for refresh/idempotency). Deletes are
  tracked (`PgMap.delete`) and applied on flush. Audit inserts only
  rows not yet persisted (append-only). Users are upserted parents-first
  (manager depth); devices non-APPROVED before APPROVED (partial unique
  index allows one APPROVED device per user).
- `src/store/pg-env.ts` — minimal KEY=VALUE loader for `backend/.env`
  and repo-root `.env.local`; builds `DATABASE_URL` /
  `PLATFORM_DATABASE_URL` from the local-only passwords when unset.
- Wiring: `AppModule` provides Store via an async factory —
  `PgStore` when `DATABASE_URL` is set, otherwise the in-memory Store.
  `main.ts` loads env files before creating the app. Tests run with no
  `DATABASE_URL` in the environment and therefore stay in-memory;
  `test/postgres.spec.ts` loads `.env.local` itself.

### Known limit of this design (honest)
Single-instance dev adapter. Two server processes do not see each
other's writes until restart/reload, and `flush()` rewrites the full
state (cheap at demo scale: ~50 rows, measured ~90 ms per adapter
round-trip in tests). Production needs a proper repository layer with
targeted writes and a shared cache. This is documented in the code
(`pg-store.ts` header) and in `backend/README.md`.

## 2. Files changed

| File | Change |
|---|---|
| `backend/src/store/pg-store.ts` (new, ~950 lines) | `PgStore`, `PgMap`, 19 table defs (row mappers incl. PostGIS geography), `flush()`/`loadAll()`/`queryAsTenant()`, `PgFlushInterceptor`, `createStore()` |
| `backend/src/store/pg-env.ts` (new) | env-file loader + URL builders |
| `backend/src/app.module.ts` | Store via async factory (`createStore()`) |
| `backend/src/main.ts` | `loadEnvFiles()`, interceptor, flush after seed + on shutdown |
| `backend/src/seed.ts` | flush + close when on Postgres; guard `main()` to run only when executed directly (see §5); seed-verdict fix (see §5) |
| `backend/src/health/health.controller.ts` | health now reports `postgresql (live)` + `lastFlushAt`/`lastFlushError` instead of the stale in-memory string |
| `backend/migrations/002_rls.sql` | dead clause removed from users policy (see §3) |
| `backend/package.json` | added `pg@8.23.1`, `@types/pg`, `test:pg` script |
| `backend/test/postgres.spec.ts` (new, 7 tests) | live adapter suite (see §6) |
| `backend/scripts/reset-dev-db.sh` (new) | drop/recreate `mrep_dev`, apply migrations + grants (`--yes` guard) |
| `backend/.env.example`, `backend/README.md`, `README.md` | Postgres status now describes the live adapter |
| `backend/src/store/store.ts` | NOT changed (in-memory Store kept for unit tests) |

## 3. Platform role + RLS fix

- New role **`mrep_platform`** (LOGIN, BYPASSRLS, no superuser),
  password random, stored in `~/workspace/m-rep/.env.local` (mode 600,
  gitignored) as `MREP_PLATFORM_PASSWORD`. Used ONLY for NULL-company
  rows (Super Admin users, platform audit) and platform loads. All
  tenant data goes through `mrep_app` with `SET LOCAL`.
- **Dead RLS clause fixed** (`002_rls.sql`, users policy): the old
  policy had `OR id = app_current_company()::UUID`, comparing a USER id
  to a COMPANY id — always false, verified by Step 1 (P10). Removed;
  policy is now `USING (company_id = app_current_company())`. Applied
  to the live DB by the reset (below) and proven by a test asserting
  the policy text no longer contains the dead clause and that tenant A
  cannot see the Super Admin user.
- **Dev DB reset.** Step 1's probe data (companies A/B, users
  `admin.nova` / `mr.ali`, company 'Nova Pharma') collided with the
  demo seed (same names/logins), so `mrep_dev` was dropped and
  recreated from the fixed migrations with the Step 1 grants re-applied
  (`backend/scripts/reset-dev-db.sh --yes`). Step 1's probe scripts
  are preserved and the RLS checks are re-proven by the new suite (§6),
  so nothing of Step 1 was lost — only its throwaway rows.

## 4. How to run

```bash
# Against live Postgres (default on this machine — .env.local present):
cd backend && npm install && npm run dev        # :3000/api/v1
# Against the in-memory store instead:
DATABASE_URL= npm run dev                        # (unset DATABASE_URL; .env.local is NOT loaded when the var is set-but-empty — use `env -u DATABASE_URL`)
# Tests:
npm test        # 39 tests (32 in-memory + 7 live-Postgres; PG suite skips if no DB)
npm run test:pg # just the 7 live-Postgres tests
# Reset the dev DB (local only):
./scripts/reset-dev-db.sh --yes
```

## 5. Bug found and fixed in this step (seed, pre-existing)

**The demo seed never actually produced "2 Verified + 1 Flagged".**
`seed.ts` judged visits with `deviceTime = start` but
`serverTime = end`, so the two 10/12-minute "good" visits were FLAGGED
for `CLOCK_DRIFT` (10.0 / 12.0 min > 5 min). All three seed visits
were FLAGGED in the database (verified by direct query); the seed's
own log line claiming "2 Verified + 1 Flagged" was a hardcoded
string, not a computed count — so the original build report repeated
a claim that was never true. Fix: `deviceTime = end` (a historical
record's device clock agreed with the server when it was made), and
the log now prints computed counts. After the fix the seed really is
2 Verified + 1 Flagged (verified in PG: `visits=3 verified=2`).

Two smaller fixes in the same step:
- `seed.ts` ran `main()` on import, which booted a second Nest app
  (and killed the jest process) when the spec imported `seedStore`.
  Now guarded with `require.main === module`.
- `health` reported the stale string `in-memory (dev/test); ...` even
  when running on Postgres. It now reports `postgresql (live)` plus
  `lastFlushAt` / `lastFlushError`.

No business rules, geofence/accuracy/duration defaults, or UI were
changed in this step.

## 6. Test results (all re-run by me, not taken on trust)

| Check | Result |
|---|---|
| `npm run build` (TypeScript strict) | PASS, zero errors |
| `npm test` | **39 passed / 0 failed** (4 suites: 32 in-memory + 7 live-Postgres) |
| `npm run test:pg`, run 1 | **7/7 passed** |
| `npm run test:pg`, run 2 (re-runnability) | **7/7 passed** |

Live-Postgres suite (`test/postgres.spec.ts`, 7 tests):
1. Round-trip: company + users + doctor + clinic written via Maps,
   flushed, reloaded in a fresh `PgStore` — fields, lat/lng (PostGIS)
   and radius all equal.
2. In-place mutations survive flush + reload (`failedAttempts = 3`,
   `lockedUntil`, clinic `radiusM` 40 → 80, with NO `Map.set` call) —
   the key adapter risk, proven.
3. Idempotency keys round-trip through Postgres.
4. RLS via the adapter's tenant pool: tenant A sees only its 1 doctor,
   0 of B's; cross-tenant INSERT rejected with a row-level security
   error; tenant A sees only its own users (Super Admin invisible);
   no-tenant session sees 0 rows.
5. Users policy text contains no dead clause.
6. Platform audit rows (company_id NULL) persist via the platform pool.
7. Seed idempotent: Nova created exactly once across repeated seeds;
   fresh load finds `super.admin` (Super Admin), `mr.ali` (MR),
   6 Nova doctors, 2 Verified + 1 Flagged visits.

Live smoke test (real server, `node dist/main.js`, Postgres):
- `GET /health` → `ok`, `store: postgresql (live)`, counts
  companies 7 / users 9 / visits 3 (includes Step 2 test companies).
- Login `super.admin` → 271-char token; `GET /me` → Super Admin.
- `GET /companies` → 7 companies incl. Nova Pharma.
- Wrong password → **401**. MR cross-company employee read → **403**.
- Direct PG counts: `companies=7, users=9, visits=3 verified=2`.
- Server restarted → login again succeeds (201), same counts:
  **persistence across restart proven**.

### Bugs found while testing (all fixed in this step)
1. `seed.ts` auto-ran `main()` on import (see §5).
2. `loadAll()` crashed on `auditLogs` (array, not a Map) — skipped in
   the clear loop.
3. First `test:pg` run left test data behind after a cleanup failure,
   then the next run hit `users_login_id_key` — fixed by unique
   per-run test names/logins and by removing row-deletion cleanup:
   audit rows are append-only AND referenced by FKs
   (`audit_logs.company_id` / `actor_id`), so audited companies/users
   cannot be deleted at all. Test companies accumulate in the dev DB
   by design; `reset-dev-db.sh` gives a clean slate.
4. `health` TS narrowing error (fixed; build is clean).

## 7. Blockers encountered (all resolved, none remaining for Step 2)

1. Step 1 probe data collided with the demo seed → DB reset (§3).
2. No Docker on this VM — not needed; native `apt` PostgreSQL from
   Step 1 is the working path.
3. RAM is tight (~214 MiB free with Postgres running). The backend
   and Postgres ran together fine for tests + smoke test; avoid
   running the web dev server at the same time on this VM.

## 8. Honest limitations — what was NOT verified

- The adapter is single-instance (see §1): no cross-process cache
  invalidation, full-state flush per mutating request. Fine for dev
  and the pilot; production needs a repository layer.
- Test companies from repeated suite runs accumulate in `mrep_dev`
  (see §6.3). They are namespaced per run (`Step2 Test Co A-<runid>`)
  and harmless; reset the DB for a clean slate.
- Web and mobile were NOT re-verified in this step (unchanged code);
  their demo-mode behaviour is as in QUALITY.md. End-to-end
  web+mobile against the live API is Step 4.
- Providers remain stubs (FCM/APNs, OTP, Maps, Play Integrity /
  App Attest, S3) — Step 5.
- No Docker image / production deployment was created (out of scope
  for Step 2; nothing was published or deployed anywhere).

## 9. What is NOT done (next steps, not started)

- Step 3: Flutter SDK install, `flutter analyze` + `flutter test`,
  fix findings, debug APK.
- Step 4: end-to-end web + mobile against the live API.
- Step 5: wire real providers behind the stub interfaces.
- Step 6: pilot gate, final quality report, GitHub push (no push was
  made in this step — the remote still has the Step 1 code; Step 2
  changes are local in `~/workspace/m-rep/`).

---

## Step 2 re-verification after VM replacement

Date: 2026-12-11 (UTC). Scope: Step 2 re-verification ONLY — no Flutter (Step 3), no end-to-end (Step 4), no providers (Step 5), no pilot gate / GitHub push (Step 6).

Background: the VM was replaced after Step 2 was completed. Step 1 was redone first (PostgreSQL 16.16 + PostGIS 3.4.2, cluster 16/main port 5432, database `mrep_dev` recreated, migrations 001_init.sql and 002_rls.sql re-applied cleanly, RLS probes 12/12 PASS — see STEP1-REPORT.md). The adapter code (`backend/src/store/pg-store.ts` etc.) was intact in the workspace but had NOT been re-verified against the fresh database. This section is that re-verification.

### Result: PASS — 39/39 tests, 7/7 live-Postgres, live smoke test PASS

- `npm run build` — PASS, zero TypeScript errors (strict). No `node_modules` reinstall was needed (dependencies survived the VM replacement).
- `npm test` — **39 passed / 0 failed** (32 in-memory + 7 live-Postgres) on the final run.
- `npm run test:pg` — **7/7 passed**, on a second consecutive run (re-runnability confirmed).
- Live smoke test — PASS (health, login, `/me`, `/companies`, wrong password → 401, MR cross-company read → 403, persistence across a server restart; seeded visits verified in the DB as 2 VERIFIED + 1 FLAGGED, Nova doctors 6).
- No server left running at the end (port 3000 free, verified). Postgres left running as a system service (cluster 16/main, PID 5213).
- No GitHub push in this step. No migrations changed. No business rules, geofence/accuracy/duration defaults, or UI changed.

### Failure found on the first run — and the fix

First `npm test` run: **38 passed / 1 failed**. The failing test was `seed is idempotent against live Postgres (Nova created exactly once)` in `test/postgres.spec.ts`, throwing `HttpException: loginId 'admin.nova' already exists` from `AuthService.createUser` (via `seedStore` → `mkUser`).

Root cause (diagnosed, not guessed): the Step 1 redo left its probe data in `mrep_dev` — companies `MediCare Ltd` and `Nova Pharma`, users `admin.nova`, `mr.ali`, `admin.medicare`. The seed guard only checks for a company named `Nova Pharma (Pvt) Ltd`, which was absent, so the seed proceeded and then collided on the probe user `admin.nova` (a user from a different probe company). This is the same collision the original Step 2 run hit (see §3 of this report) and the same documented remedy applies.

Fix: reset the dev database with the documented script — `backend/scripts/reset-dev-db.sh --yes` (drop + recreate `mrep_dev`, re-apply migrations 001/002, re-apply `mrep_app`/`mrep_platform` grants). No code was changed for this fix. After the reset, `npm test` was re-run: **39/39 PASS**, and `npm run test:pg` re-run: **7/7 PASS**.

Deliberately NOT done: making `seedStore` reuse stray users with demo logins. The probe `mr.ali`/`admin.nova` belong to a different company, so reusing them would have cross-wired Nova's doctors, tour plans and visits to another company's users. The seed's company-name guard plus the documented reset-script procedure is the correct behaviour; the report notes it here so the next re-verification does the reset first.

Note: the first failing run also left its own `Step2 Test Co A/B-<runid>` rows in the DB (earlier tests flush before the seed test runs). Those are RUN_ID-namespaced test leftovers, harmless, and are the same accumulation already documented in §6.3/§8.

### Live smoke test — exact results (server: `node dist/main.js`, port 3000)

| Check | Result |
|---|---|
| `GET /api/v1/health` | 200, `{"status":"ok","store":"postgresql (live)","lastFlushAt":...,"lastFlushError":null,"counts":{"companies":5,"users":8,"visits":3}}` |
| Login `super.admin` / `Super@123` | token, 271 chars |
| `GET /api/v1/me` (Super Admin token) | `super.admin`, `SUPER_ADMIN`, `companyId: null` |
| `GET /api/v1/companies` (Super Admin) | 5 companies: Nova Pharma (Pvt) Ltd + 4 `Step2 Test Co` rows from the two test runs |
| Wrong password (`super.admin` / `Wrong@123`) | 401, `{"error":{"code":"UNAUTHORIZED","message":"Invalid login ID or password"}}` |
| MR `mr.ali` login, `GET /api/v1/companies/<Step2 Test Co A id>` | 403, `{"error":{"code":"FORBIDDEN","message":"Outside your company scope"}}` |
| Persistence across restart (server killed, port 3000 confirmed free, server restarted) | health counts unchanged (5 companies, 8 users, 3 visits); login works again (271-char token); `/companies` list identical; `/me` still `super.admin` / `SUPER_ADMIN`; no duplicate Nova created on restart |
| Seeded visits in DB (psql, platform user) | `VERIFIED 2`, `FLAGGED 1`; Nova doctors 6 |

Smoke-test note: my first `/me` call used the wrong path (`/api/v1/auth/me` → 404). The correct route is `GET /api/v1/me` (`AuthController` `@Get('me')`); the re-run with the correct path passed. No code issue — test-script error on my side, recorded here for honesty.

### Blockers

None. Postgres was already running; no install was needed. The only failure was the seed/probe-data collision above, fixed by the documented DB reset.
