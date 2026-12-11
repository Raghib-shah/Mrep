# M-REP Backend

NestJS (TypeScript strict) + PostgreSQL 16 + PostGIS, Redis optional.
REST `/api/v1`. See `../docs/CONTRACT.md` (authoritative) and the SRS.

## Run
```bash
npm install
npm run build        # tsc, strict
npm test             # jest — verification boundaries, policy, API e2e
npm run dev          # ts-node, http://localhost:3000/api/v1
npm run seed         # demo company/users/doctors/clinics/plans (CONTRACT.md seed)
npm start            # node dist/main.js (after build)
```
Copy `.env.example` to `.env` and set `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET`
(32+ chars) before any real use. Demo passwords in the seed are DEMO ONLY.

## Persistence — read this
This machine has **no Postgres/Redis installed**, so dev/test run on an
in-memory `Store` (`src/store/store.ts`) with exactly the same entity shapes
as the SQL schema. Production/staging must use real PostgreSQL:
1. Create a PostgreSQL 16 database with PostGIS.
2. Apply `migrations/001_init.sql` then `migrations/002_rls.sql`
   (schema + Row Level Security tenant isolation, append-only audit log).
3. Set `DATABASE_URL` (and `REDIS_URL` if used) and swap the store for a
   Postgres adapter implementing the same entity shapes — the service layer
   only depends on the store's shape, never on SQL. The in-memory store is
   NOT a production persistence layer (data is lost on restart).

## Structure
- `src/auth` — login, rotating refresh, forced password change, temp
  password (48h, single-use, hashed), 5-failed-attempt lockout (15 min), bcrypt.
- `src/policy` — versioned policy engine, defaults from CONTRACT.md,
  platform min/max clamps, Karachi duty-window math.
- `src/verification` — **the one** `VerificationService`: haversine
  geofence (40m), accuracy (30m), min duration (5m), duty window + grace,
  mock => never Verified (Rejected), duplicate => Rejected, impossible
  travel >200 km/h, clock drift >5 min, offline => Provisional judged by
  the same engine. Never trusts client-computed values.
- `src/companies`, `src/employees` (joiner/leaver, user-limit, ROL-3
  self-approval ban), `src/devices` (1 user = 1 device, attestation stub),
  `src/doctors` (pinning approval, radius override), `src/tour-plans`,
  `src/attendance`, `src/visits` (+ DCR, manager review),
  `src/sync` (batch + per-record verdicts + clientId idempotency),
  `src/tracking` (duty-window only, gaps), `src/reports`,
  `src/dashboard`, `src/audit` (append-only), `src/notifications`
  (store + StubNotificationService FCM/APNs + StubOtpService),
  `src/uploads` (stub signed URL), `src/health`.
- `src/common` — uniform error shape `{ error: { code, message } }`,
  JWT + roles guards, scope service (ROL-1..ROL-4).
- `src/seed.ts` — exact CONTRACT.md demo seed.

## API surface
All endpoints in `../docs/CONTRACT.md` under `/api/v1` are implemented:
auth/login, refresh, change-password, logout, /me, /me/policy;
companies CRUD + suspend/reactivate + policies; employees/requests
approve/reject, employees list/get/suspend/exit-request/exit-approve,
issue-temp-password; devices/register, pending, approve/reject/block,
replace-request, mine; doctors + clinics CRUD/deactivate; clinics/requests
approve/reject; tour-plans (+ submit/approve/copy-previous, entries CRUD,
changes); attendance start-day/end-day/list/today; visits start/end/dcr/
list/get/request-review/review; POST /sync; tracking/batch, gaps,
location-off; reports/attendance, plan-compliance, visits, flagged;
dashboard/today, approvals, team-performance; audit-logs; notifications
list/read; uploads/sign-url; GET /health.

## Provider stubs (explicit, never faked as real)
`StubAttestationService` (Play Integrity/App Attest — accepts only the
demo token `stub-valid`), `StubNotificationService` (FCM/APNs),
`StubOtpService` (SMS/WhatsApp — logs the code, never sends).
