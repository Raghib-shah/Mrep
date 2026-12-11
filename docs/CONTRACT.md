# M-REP — Shared Contract (READ FIRST, all builders)

This file is the single source of truth for cross-cutting decisions.
Backend, web and mobile MUST all follow it. If a detail here conflicts
with a builder's local guess, this file wins.

## Stack (fixed)
- Backend: NestJS (TypeScript, strict), PostgreSQL 16 + PostGIS, Redis (queue/cache, optional in dev), REST `/api/v1`.
- Web: React 18 + TypeScript + Vite, no heavy UI framework — hand-built design system in `web/src/design/` (see DESIGN.md).
- Mobile: Flutter (Dart, null-safe), offline-first with local SQLite + outbox queue.

## Design system (shared, see docs/DESIGN.md)
- Font: Inter (web via system stack fallback; mobile via `google_fonts` Inter, fallback system).
- Colours: Primary navy `#0F2A44`, Primary-600 `#1D4ED8`, Accent teal `#0D9488`,
  Success `#059669`, Warning `#D97706`, Danger `#DC2626`, Info `#0284C7`,
  Background `#F6F8FB`, Surface `#FFFFFF`, Border `#E2E8F0`,
  Text `#0F172A`, Muted `#64748B`.
- Radius: cards 16px, inputs/buttons 12px. Spacing: 8pt grid.
- Status chips: Verified = green, Flagged = amber, Rejected = red,
  Provisional = blue, Planned = slate, In Progress = teal, Missed = red outline, Cancelled = grey.
- No lorem ipsum, no unstyled default screens, no emoji in UI.
  Every screen has loading, empty and error states.

## API contract — /api/v1
- Base: `http://localhost:3000/api/v1` (web/mobile env `VITE_API_URL` / `--dart-define=API_URL`).
- Auth: `POST /auth/login` { loginId, password } -> { accessToken, refreshToken, user, mustChangePassword }.
  `POST /auth/refresh`, `POST /auth/change-password`, `POST /auth/logout`.
  Header: `Authorization: Bearer <accessToken>`. Short-lived access (15 min), rotating refresh (7 d).
- Error shape (ALL endpoints): `{ "error": { "code": "VALIDATION_ERROR", "message": "human readable" } }`
  with HTTP status. Codes: `VALIDATION_ERROR`, `UNAUTHORIZED`, `FORBIDDEN`,
  `NOT_FOUND`, `CONFLICT`, `ACCOUNT_LOCKED`, `DEVICE_NOT_APPROVED`, `POLICY_VIOLATION`.
- Idempotency: every mobile write carries `clientId` (UUID v4). Re-sending the same
  `clientId` returns the original result, never a duplicate.
- Pagination: `?page=1&limit=20` -> `{ data: [...], meta: { page, limit, total, totalPages } }`.
- All timestamps ISO-8601 UTC. All money/ids are strings where the SRS says so.
- Roles: `SUPER_ADMIN`, `COMPANY_ADMIN`, `MD`, `GM`, `RSM`, `ASM`, `MR`.
- Account states: `REQUESTED, HEAD_OFFICE_APPROVED, ACCOUNT_CREATED, SCHEDULED,
  ACTIVATED, DEVICE_PENDING, ACTIVE, SUSPENDED, EXIT_REQUESTED, EXIT_APPROVED, ARCHIVED`.

### Endpoints (minimum — implement all of these)
```
POST /auth/login  POST /auth/refresh  POST /auth/change-password
GET  /me  GET /me/policy
POST /companies  GET /companies  GET /companies/:id  PATCH /companies/:id  POST /companies/:id/suspend  POST /companies/:id/reactivate   (SUPER_ADMIN)
GET  /companies/:id/policies  POST /companies/:id/policies  (versioned)
POST /employees/requests  GET /employees/requests  POST /employees/requests/:id/approve  POST /employees/requests/:id/reject
GET  /employees  GET /employees/:id  POST /employees/:id/suspend  POST /employees/:id/exit-request  POST /employees/:id/exit-approve
POST /devices/register  GET /devices/pending  POST /devices/:id/approve  POST /devices/:id/reject  POST /devices/:id/block  POST /devices/:id/replace-request
GET  /doctors  POST /doctors  GET /doctors/:id  PATCH /doctors/:id  POST /doctors/:id/deactivate
GET  /clinics  POST /clinics  GET /clinics/:id  PATCH /clinics/:id
POST /clinics/requests  GET /clinics/requests  POST /clinics/requests/:id/approve  POST /clinics/requests/:id/reject  (pinning)
GET  /tour-plans?employeeId=&month=2026-12  POST /tour-plans  PATCH /tour-plans/:id  POST /tour-plans/:id/submit  POST /tour-plans/:id/approve  POST /tour-plans/:id/copy-previous
GET  /tour-plans/:id/entries  POST /tour-plans/:id/entries  PATCH /tour-plans/entries/:entryId  DELETE /tour-plans/entries/:entryId
POST /attendance/start-day  POST /attendance/end-day  GET /attendance?employeeId=&from=&to=  GET /attendance/today
POST /visits/start  POST /visits/:id/end  POST /visits/:id/dcr  GET /visits?employeeId=&from=&to=&status=  GET /visits/:id  POST /visits/:id/request-review  POST /visits/:id/review (approve/flag/reject, manager)
POST /visits/planned-review  (Step 6, OPS-9: planned visit that could never start — body { doctorId, clinicId?, planEntryId?, reason, clientId? }; creates a FLAGGED review record, never Verified, idempotent by clientId; clinic resolved from the doctor's approved clinic when clinicId is omitted)
POST /sync  (batch: { attendance: [], visits: [], dcrs: [], tracking: [] } -> per-record verdicts; a visits item with type 'request-review' is routed to the planned-review record instead of the normal visit path)
POST /tracking/batch  GET /tracking/gaps?employeeId=
GET  /reports/attendance  GET /reports/plan-compliance  GET /reports/visits  GET /reports/flagged
GET  /dashboard/today  GET /dashboard/approvals  GET /dashboard/team-performance
GET  /audit-logs?companyId=&from=&to=
GET  /notifications  POST /notifications/:id/read
POST /uploads/sign-url  (stub: returns a fake signed URL + object key; no real S3)
GET  /health
```

## Verification engine (server-side only — ONE service, `VerificationService`)
Inputs: visit + raw GPS readings + clinic pin + policy version in force + device state + prior points.
Rules (all must pass for Verified; any soft failure -> Flagged with reasons; hard failure -> Rejected):
- inside geofence: distance(clinic, best reading) <= radius (default 40 m, clinic override)
- accuracy: best reading accuracy <= maxAccuracy (default 30 m)
- duration: end - start >= minVisitMinutes (default 5)
- inside duty window + grace (default 30 min) OR outside-duty with reason -> Flagged
- device approved + attested, no mock-location / tamper signal (SEC-4: mock visit NEVER Verified)
- no duplicate (same doctor + overlapping time, same clientId)
- plausible travel: speed from previous verified point <= 200 km/h, else Flagged
- server time is final; |deviceTime - serverTime| > 5 min -> Flagged
- offline record: starts Provisional, judged by the SAME engine on sync (OFF-6)
- record stores: raw readings, computed distance, accuracy, policyVersion, serverTime, deviceTime, verdict + reasons[]
- NEVER trust client-computed distance/duration/late status.

## Policy defaults (v1.0, versioned, config not code)
```
dutyWindows: Mon-Sat 09:00-18:00 (Asia/Karachi), Sun off
graceMinutes: 30, geofenceRadiusM: 40, maxGpsAccuracyM: 30, minVisitMinutes: 5
trackingMode: PERIODIC_DURING_DUTY, trackingIntervalMinutes: 10-15
planTimeToleranceMinutes: 30, outsideDutyVisit: ALLOWED_WITH_REASON
extendedDuty: ON, autoRecovery: ON (max 3 per 30 days)
visitSuggestion: A=4/month, B=2/month, C=1/month
mockLocationAction: BLOCK, deviceApprovalBy: DIRECT_SUPERIOR
```

## Seed data (demo company — all three builders use the SAME seed)
- Company: `Nova Pharma (Pvt) Ltd`, Karachi, PK, timezone Asia/Karachi, industry Pharma, plan `GROWTH` (limit 50 users), status ACTIVE.
- Super Admin: loginId `super.admin` / password `Super@123`
- Company Admin: `Ayesha Siddiqui`, loginId `admin.nova` / `Admin@123`
- ASM: `Ahmed Raza`, loginId `asm.ahmed` / `Asm@123`, territory Karachi South
- MR 1: `Ali Khan`, loginId `mr.ali` / `Mr@123`, territory Clifton/Defence
- MR 2: `Sara Malik`, loginId `mr.sara` / `Mr@123`, territory Gulshan/North Nazimabad
- MR 3: `Bilal Hussain`, loginId `mr.bilal` / `Mr@123`, territory Saddar/Korangi
- Doctors (all assigned, approved clinics):
  1. Dr. Ayesha Khan — Cardiology, Class A — Aga Khan Clinic, Clifton (24.8130, 67.0350), radius 40
  2. Dr. Bilal Ahmed — Internal Medicine, Class A — South City Hospital, Clifton (24.8180, 67.0320)
  3. Dr. Sana Malik — Pediatrics, Class B — Liaquat National Clinic, Gulshan (24.9200, 67.0800)
  4. Dr. Usman Tariq — Dermatology, Class B — Ziauddin Clinic, North Nazimabad (24.9400, 67.0400)
  5. Dr. Hina Raza — Gynecology, Class C — Mamji Hospital, Saddar (24.8600, 67.0100)
  6. Dr. Faisal Qureshi — Orthopedics, Class C — Patel Hospital, Korangi (24.8500, 67.1400)
- December 2026 tour plan for each MR: 4 visits for Class A doctors, 2 for B, 1 for C,
  weekdays 09:30–17:30, plus 2 completed Verified visits + 1 Flagged visit in history
  (seeded as past records for the dashboard/reports to show real data).
- All demo passwords are DEMO ONLY and must be forced-changed on first login in real use.
  Seed script prints them once and never logs them in audit.

## File ownership (no two builders touch the same file)
- backend/ — backend builder ONLY
- web/ — web builder ONLY
- mobile/ — mobile builder ONLY
- docs/ (except CONTRACT.md, DESIGN.md, README.md, QUALITY.md — coordinator owns) — builders may ADD docs, not edit the contract
- Root files: docker-compose.yml + README.md + QUALITY.md — coordinator owns (builders: do NOT create them)

## Quality bar
- TypeScript strict + lint clean; Dart `flutter analyze` / `dart analyze` clean (or documented blocker).
- Tests: backend unit tests for verification engine boundaries + policy resolver +
  tenancy/scope/self-approval; web: build + typecheck; mobile: analyze + widget tests for
  core flows where feasible. Every test must PASS before you report done — fix failures, do not skip.
- No placeholder screens, no lorem, no `TODO: implement` in business logic.
  Provider stubs (FCM/APNs, OTP, Maps, Play Integrity/App Attest) are explicit
  interfaces with a `Stub*` implementation that logs and returns a safe demo result.
