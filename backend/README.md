# M-REP Backend

NestJS (TypeScript strict) + PostgreSQL 16 + PostGIS, Redis optional.
REST `/api/v1`. See `../docs/CONTRACT.md` (authoritative) and the SRS.

## Run
```bash
npm install
npm run build        # tsc, strict
npm test             # jest — verification boundaries, policy, API e2e (32, in-memory)
npm run test:pg      # jest — 7 live-Postgres adapter tests (needs .env.local / DATABASE_URL)
npm run dev          # ts-node, http://localhost:3000/api/v1 (Postgres when DATABASE_URL is set)
npm run seed         # demo company/users/doctors/clinics/plans (CONTRACT.md seed)
npm start            # node dist/main.js (after build)
```
Copy `.env.example` to `.env` and set `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET`
(32+ chars) before any real use. Demo passwords in the seed are DEMO ONLY.

## Persistence — read this
Live PostgreSQL 16 + PostGIS (Step 2): `src/store/pg-store.ts`
(`PgStore extends Store`) persists the full state to the `mrep_dev`
database and loads it on startup. The server uses Postgres when
`DATABASE_URL` is set (built from `../../.env.local`, which holds the
local-only `MREP_APP_PASSWORD` / `MREP_PLATFORM_PASSWORD`); without it,
it falls back to the in-memory `Store`. RLS is enforced per DB session
(`SET LOCAL app.current_company_id`); NULL-company rows (Super Admin
users, platform audit) go through the privileged `mrep_platform`
connection. `npm run test:pg` runs the 7 live-Postgres adapter tests;
plain `npm test` skips them when no database is reachable.
Reset the dev DB: `scripts/reset-dev-db.sh --yes` (local only).
Known limit (Step 2, single-instance dev adapter): the Maps stay the
live working set and `flush()` persists the full state after seed,
after every mutating request, and on shutdown. See `../STEP2-REPORT.md`.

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

## Providers (Step 5 — stub by default, real client when configured)
`src/providers/` holds the real clients behind the same interfaces the
stubs implement; `src/providers/factory.ts` selects real vs stub purely
from env (see `backend/.env.example` and `../STEP5-REPORT.md`). With no
provider env set, behaviour is exactly as before. Current status is at
`GET /api/v1/health` → `providers`.
- **Push (FCM HTTP v1):** `FcmNotificationProvider` — real client, but
  delivery is blocked until the mobile app registers FCM device tokens
  (no token is stored anywhere yet); until then it reports
  `fcm-no-device-token` and makes no call. APNs is configured in the
  Firebase Console, not in server code.
- **OTP (Twilio SMS/WhatsApp):** `TwilioOtpProvider` — real client, but
  no auth endpoint calls it yet; an OTP challenge in first login /
  recovery is Step 6 work.
- **Attestation (Android Play Integrity):** `PlayIntegrityAttestationProvider`
  — real Google verification, fail-closed. iOS App Attest server
  verification is NOT implemented (needs CBOR/x5c validation) — iOS stays stub.
- **Storage (S3-compatible):** `S3StorageProvider` — real SigV4 presigned
  PUT URLs; fully working once S3_* is set (verified in Step 5 smoke test).
- **Maps (web):** Google Maps JS API via `VITE_GOOGLE_MAPS_API_KEY` in
  `web/.env` (`web/src/api/maps.ts`); without the key the Doctors &
  Clinics page keeps its placeholder. Mobile maps need native work in
  Step 3/4 (Flutter untouched in Step 5).
