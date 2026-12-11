# Step 4 Report — End-to-End Pass (web + mobile against the live API)

Date: 2026-12-11 · Scope: Step 4 **excluding the debug APK build** (see §7). No publishing, no deployment, no GitHub push in this step.

## 0. Environment at start

- PostgreSQL 16.16 + PostGIS 3.4.2, database `mrep_dev`, restarted after the VM replacement (`backend/scripts/reset-dev-db.sh --yes`, migrations re-applied).
- Backend: NestJS, `npm run build` PASS, `npm test` **56/56** at start.
- Flutter 3.50.3 / Dart 3.14.3, `flutter analyze` 0 errors / 0 warnings, `flutter test` 25/25 at start.
- Seed: Nova Pharma, 6 demo users, 6 doctors/clinics, Dec 2026 tour plans, 2 Verified + 1 Flagged visits.

## 1. End-to-end results — API flows (Python script, real HTTP)

Script: `/tmp/e2e_step4.py` (logs: `/tmp/e2e_phaseA.log`, `/tmp/e2e_phaseB.log`).

| Flow | Phase A (pre-fix baseline) | Phase B (after fixes) |
|---|---|---|
| Login all 6 demo users + wrong password 401 + no-token 401 | 6×201, 401, 401 | same |
| `/me`, `/me/policy`, doctors (asm 6 / mr.ali 2), clinics 6, tour plans + 8 entries | PASS | same |
| Attendance start-day VERIFIED, duplicate 409, mock 400 | PASS | same |
| Live visit start in-geofence 201; out-of-geofence 400 (7508 m, allowed 40 m); mock 400 | PASS | same |
| **Live 5-min visit end** | **FLAGGED — CLOCK_DRIFT 5.0 min** (Bug 1) | **VERIFIED, reasons=[]** |
| Sync A (10 min, no deviceEnd) | FLAGGED CLOCK_DRIFT 10.0 min | FLAGGED CLOCK_DRIFT 10.0 min (correct) |
| Sync B (10 min, deviceEnd=now) | FLAGGED CLOCK_DRIFT 10.0 min (Bug 1) | **VERIFIED** |
| Sync C mock | REJECTED (mock + drift) | REJECTED (mock only) |
| Sync D out-of-geofence | FLAGGED (geofence + drift) | FLAGGED (geofence only) |
| Sync E 2-min short | FLAGGED VISIT_TOO_SHORT | same |
| Sync tracking in-duty ACCEPTED / out-of-duty IGNORED; retry same clientId → DUPLICATE_IGNORED; visit count stable | PASS | same |
| Clinic pin request → ASM approve (radius 60) → clinic APPROVED | PASS | same |
| Device register → pending visible to ASM → approve → `/devices/mine` approved | PASS | same |
| DCR on live visit 201; manager review approve → VERIFIED; MR review attempt 403 | PASS | same |
| Reports / dashboard / plan-compliance / audit-logs | PASS | same |
| End-day (earlyDeparture=true), duplicate end-day 409 | PASS | same |
| **Total** | **48/48** (with Bug 1 present) | **48/48** (Bug 1 fixed) |

## 2. Bugs found and fixed

### Bug 1 — Clock-drift judged on the visit START time (backend, PROVEN)
`VisitsController.judgeVisit` passed `deviceTime = v.deviceStartTime` while `serverTime` was the end/sync time. Any visit lasting ≥ 5 min tripped `CLOCK_DRIFT`, contradicting the 5-minute minimum-visit rule: the live 5-min visit and every 10-min synced visit were FLAGGED.
**Fix:** `deviceTime: v.deviceEndTime ?? v.deviceStartTime ?? v.startTime` (`backend/src/visits/visits.controller.ts`). Records without an end device time still flag (sync A proves the fallback). Tests added in `test/api.spec.ts` (10-min sync with deviceEnd → no CLOCK_DRIFT; without deviceEnd → FLAGGED CLOCK_DRIFT).

### Bug 2 — Mobile sync verdicts never arrived (mobile)
`HttpApiClient.syncBatch` read `json['verdicts']`, but `POST /sync` returns `{syncedAt, results: {attendance, visits, dcrs, tracking}}` — no `verdicts` key. Verdicts were always `{}`, so `runSyncStep` counted every synced record as failed and the outbox never drained.
**Fix:** parse `results` into a per-clientId verdict map (lowercase statuses) in `mobile/lib/services/api_client.dart`. Proven by the new live-API Dart test (`test/live_api_test.dart`, tracking verdict returned) and a new core test for the live verdict vocabulary.

### Bug 3 — Mobile API client spoke a different contract than the backend (mobile)
`GpsReading.toJson` sent `{latitude, longitude, accuracyM, timestampUtc, mockLocation}`; the API requires `{lat, lng, accuracy, timestamp, mock}`. Consequence: geofence/accuracy/mock checks passed vacuously for mobile readings, and `POST /attendance/start-day`, `/visits/start` and `/clinics/requests` rejected the payloads outright (`readings` required). `startVisit` also omitted the required `clinicId`. Response mapping read `startedAt/endedAt`, embedded `doctor`, `isLate`, flat policy fields and a String `version` — the API returns `startTime/endTime`, `doctorId`, `late`, `{version: int, settings: {...}}` and UPPERCASE statuses (every live visit mapped to `Planned`).
**Fixes (mobile):**
- `models.dart`: `GpsReading.toJson` → API shape; `Clinic.fromJson` accepts `lat/lng`; `Policy.fromJson` parses `{version, settings}` (version via `.toString()`); `VisitStatusLabel.fromString` case-insensitive, `_`/space-insensitive; `Dcr.toJson` sends `nextFollowUpDate` (was silently dropped).
- `api_client.dart`: `startDay`/`endDay` send `readings` and map `startTime/late/earlyDeparture`; `startVisit` takes `clinicId` and maps the real response; `endVisit` maps `startTime/endTime` + case-insensitive status; `requestClinic` sends `readings`; `getDoctors` joins `/clinics` by `doctorId` (real coordinates); `getTourPlan` fetches `/tour-plans/:id/entries` (raw array — new `_getList`) and joins doctors; `getVisits` maps `startTime/endTime/doctorId`/status; `getTodayAttendance` handles `NOT_STARTED` and `startTime/late`.
- `app_state.dart` (offline outbox payloads were un-syncable): attendance payloads now carry `date/startTime/endTime`; end-day merges into the start-day outbox item (same clientId, `enqueue` replaces on primary key); visit start payload carries `clinicId/startTime/deviceStartTime`; end merges start + end into ONE outbox item (same clientId) with `clinicId`, both time pairs and both reading bursts (previously a separate `end` item with a new clientId and no clinicId/times → server `REJECTED: Clinic not found`).
- `demo_api.dart` + `test/core_test.dart` fake updated for the new `startVisit` signature.

### Bug 4 — Sync could duplicate a live-started visit (backend)
Live `POST /visits/start` stored idempotency under `visit-start:<clientId>`, but `POST /sync` only checked `visit:<clientId>` — a phone syncing its outbox copy of a live-started visit created a second record.
**Fix:** sync checks the `visit-start:` key too and returns `DUPLICATE_IGNORED` (`backend/src/sync/sync.controller.ts`). Covered by a new test.

### Bug 5 — Web service passed raw API envelopes to the pages (web)
`api.get` returns the raw JSON body, but `getVisits`/`getAttendance`/`getDoctors`/`getClinics`/`getEmployees`/`getCompanies`/`getJoinerRequests`/`getDeviceRequests`/`getClinicRequests`/`getAuditLogs` returned it as if it were already the UI array — in live mode the pages would crash on `.filter`/`.map` of an envelope object. Also: statuses were UPPERCASE vs UI Title Case, times were ISO vs `HH:mm`, names were id references, `/me/policy` is `{version, settings}`, `/dashboard/today` and `/reports/*` are aggregates, `/tour-plans/:id/entries` is a raw array, `decideApproval` posted to non-existent `POST /dashboard/approvals/:id/approve`, `addPlanEntry` omitted the required `clinicId`, `savePolicy` posted the flat UI Policy to non-existent `/companies/me/policies`, and login returned a user with no `companyName`/`avatarInitials`.
**Fix:** full live-mapping layer in `web/src/api/service.ts` (unwrap + map every list, `HH:mm` in Asia/Karachi, status/title mapping, lookups for doctor/clinic/employee names); `decideApproval` routes by id prefix (`jr:`/`dev:`/`cl:`/`visit:`) to the real endpoints; `addPlanEntry` resolves `clinicId` from the doctor; `savePolicy` posts `{settings}` to `/companies/:id/policies`; login fills `companyName` + initials. `ApprovalItem` gained kind `'Visit review'` (`src/types.ts`, `src/pages/Approvals.tsx` filter).

### Bug 6 — `GET /clinics/requests` 404 (backend route ordering)
`@Get('clinics/:id')` was declared before `@Get('clinics/requests')`, so `requests` matched `:id` → `NOT_FOUND: Clinic not found`. The clinic-requests queue could never load in live mode.
**Fix:** moved `listPinRequests` above `getClinic` (`backend/src/doctors/doctors.controller.ts`), with a comment. Other controllers checked — no other static/param shadowing.

### Bug 7 — No `GET /devices` list endpoint (backend, small addition)
The web Employees page needs device status per employee; only `/devices/pending` and `/devices/mine` existed.
**Fix:** added manager-scoped `GET /devices` (`backend/src/devices/devices.controller.ts`), MRs get 403. Covered by a new test.

## 3. Test results after fixes

- Backend: `npm run build` PASS; `npm test` **60/60 PASS** (56 + 4 new Step 4 tests). One run showed a `postgres.spec` failure (expected 6 Nova doctors, got 7) — environmental: the live `mrep_dev` still held Phase A/B data (clinic-pin approval adds a doctor). After `reset-dev-db.sh --yes`, 60/60 green. (The postgres.spec expects a pristine seeded DB; run the reset first.)
- Mobile: `flutter analyze` **0 errors / 0 warnings, 28 info** (same pre-existing deprecation notices as Step 3); `flutter test` **27/27 PASS** (25 + new live-API test + new sync-vocabulary test).
- Web: `npm run build` PASS (`tsc -b && vite build`, 53 modules, 280.89 KB JS / 82.71 KB gzip). Preview on :4173 serves `/` HTTP 200 and the JS bundle HTTP 200; CORS preflight returns `Access-Control-Allow-Origin: *`.
- Web endpoint verification script (`/tmp/web_verify.py`, live API, admin/asm tokens): **22/22 PASS** — every endpoint the web service calls, including `GET /devices` (new), `GET /clinics/requests` (route fix), `GET /companies/:id/policies`, reports aggregates, raw-array entries, and confirmation that the old `POST /dashboard/approvals/:id/approve` 404s.

## 4. Mobile live-API test (new)

`mobile/test/live_api_test.dart` — drives the real `HttpApiClient` against `http://localhost:3000/api/v1`: login, getMe, getPolicy (no throw on `{version: int, settings}`), getDoctors (real clinic names), getTourPlan (non-empty, entries joined), getVisits (a VERIFIED status maps correctly), getTodayAttendance (starts the day first if not started), syncBatch tracking verdict returned. It is a live test, not part of the offline suite — it needs the backend running.

## 5. Known gaps NOT fixed in this step (documented, need decisions)

- **Planned-visit Request Review has no offline path:** `AppState.requestReviewForPlanned` enqueues a `visit` outbox item of type `request-review` with no clinicId/times; `/sync` rejects it as `Clinic not found`, so it stays in the outbox forever, and the live call uses a local UUID as the visit id (404). Needs a backend endpoint for planned-entry reviews (API-contract change) — left for Step 6.
- **No in-browser login observed:** this subagent cannot drive a live browser. Web login was verified at the HTTP level only (login endpoint 201 with the same credentials the UI uses, preview serves 200, CORS open). In-browser login + page rendering still needs a browser check.
- **Pre-existing Step 5 note, unchanged:** registering a device as `super.admin` (company-less user) logs `invalid input syntax for type uuid: ""` on Postgres flush and the row is not persisted. Left for Step 6 hardening.

## 6. Files changed in Step 4

- Backend: `src/visits/visits.controller.ts`, `src/sync/sync.controller.ts`, `src/devices/devices.controller.ts`, `src/doctors/doctors.controller.ts`, `test/api.spec.ts` (+4 tests).
- Mobile: `lib/models/models.dart`, `lib/services/api_client.dart`, `lib/services/demo_api.dart`, `lib/state/app_state.dart`, `test/core_test.dart`, `test/live_api_test.dart` (new).
- Web: `src/api/service.ts`, `src/types.ts`, `src/pages/Approvals.tsx`.
- No business rules or RLS changed. No new npm dependencies.

## 7. Debug APK — NOT attempted, awaiting user approval for Android SDK + JDK install

As instructed: **no Android SDK or JDK was installed, `flutter build apk` was never run, and no `android/` (or `ios/`) platform folders were generated.** `mobile/` contains only `lib/`, `test/`, `pubspec.yaml`, `pubspec.lock`, `README.md`, `analysis_options.yaml` and `build/` (flutter-test artefacts only: `test_cache`, `unit_test_assets`). The Flutter app was verified against the live API via `flutter test` (including the new live-API test) only. Building a debug APK still requires the user's explicit approval to install the Android SDK + JDK.

## 8. State at end of Step 4

- Backend server and web preview server stopped (ports 3000 / 4173 free). PostgreSQL left running (`mrep_dev` freshly reset + seeded; note the live-API test started mr.ali's day in it).
- No GitHub push in this step (per instructions). Local `git status` shows uncommitted work from Steps 1–5 plus Step 4.
- Step 4 is complete except the APK (blocked on user approval). Step 6 may proceed when instructed.
