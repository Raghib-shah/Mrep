# M-REP — Final Quality Report (Step 6)

Date: 2026-12-11 (UTC). Scope: Step 6 ONLY — final pilot-gate check, the two
known remaining fixes, full re-verification of backend + web + mobile, and
the GitHub push. No Android SDK / JDK install, no `flutter build apk`, no
`android/` platform folders — the debug APK is explicitly excluded from this
step and remains awaiting user approval (see §6).

Source of truth: M-REP SRS v1.0 and the Architecture & Tech Plan.
Prior reports: STEP1–STEP5-REPORT.md, QUALITY.md (original build report —
several of its limitations are now resolved; see §5).

## 1. Verdict

**Pilot gate: PASS (46/46 checks). Final test totals: backend 63/63,
mobile 28/28 (27 offline + 1 live-API), web build PASS + preview HTTP 200.**
Both known remaining items from Step 4/5 are fixed with tests. Nothing was
published or deployed anywhere — local build + the GitHub repo only.

## 2. Pilot gate — 46/46 PASS (live backend + live Postgres, real HTTP)

Script: `/tmp/pilot_gate.py` (not committed — a throwaway driver; the flows
it exercises are covered by the committed test suites). One company
(Nova Pharma), one ASM (asm.ahmed), three MRs (mr.ali, mr.sara, mr.bilal),
December 2026 — plan to visit to approval to report.

| Flow | Result |
|---|---|
| Health: live PostgreSQL, seed counts 1 company / 6 users / 3 visits | PASS |
| Login all 6 demo users (Super Admin, Admin, ASM, 3 MRs) | PASS |
| 3 Dec 2026 tour plans, 14 entries (A=4, B=2, C=1 per doctor) | PASS |
| Joiner: ASM requests MR → Admin approves → 48 h temp password login → password changed (single-use) | PASS |
| New MR device register PENDING → ASM approves → APPROVED | PASS |
| Clinic pin request (MR) → ASM approves with radius override 60 m → clinic listed APPROVED | PASS |
| Start Day for all 3 MRs; duplicate Start Day → 409 | PASS |
| Live visit in-geofence starts; immediate end → FLAGGED VISIT_TOO_SHORT (0.00 min < 5 min) | PASS |
| DCR on the flagged visit; ASM review → VERIFIED | PASS |
| Out-of-geofence live start → 400; mock-location live start → 400 | PASS |
| Offline sync 10-min visit per MR → VERIFIED; retry → DUPLICATE_IGNORED | PASS |
| Sync mock visit → REJECTED | PASS |
| Planned review live (new endpoint) → FLAGGED record | PASS |
| Planned review offline via /sync → FLAGGED (not REJECTED) | PASS |
| End Day for all 3 MRs | PASS |
| Visits report for Dec (total 10), plan-compliance report, ASM dashboard, audit log | PASS |
| MR cannot read outside own company scope; unauthenticated request rejected | PASS |

Notes on two checks (not failures):
- The sync mock visit was REJECTED with reasons `MOCK_LOCATION_DETECTED`
  **and** `DUPLICATE_VISIT` — it reused the same doctor/time window as that
  MR's verified sync visit minutes earlier, so the duplicate rule also fired.
  Correct behaviour; the mock rule alone is proven by the committed tests.
- `GET /companies` as an MR returns 200 (not 403): the endpoint returns the
  MR's own company only. Scope is enforced by filtering, not by blocking the
  call — as designed.

## 3. Step 6 fixes (both known remaining items)

### 3a. Planned-visit Request Review now has a working offline path
**Problem (Step 4):** a planned visit that could never start has no visit id
and no readings. The mobile app enqueued a `visit` outbox item
(`type: 'request-review'`, no clinicId/times) and called
`POST /visits/<local-UUID>/request-review` live — `/sync` rejected it as
`Clinic not found` forever, the live call 404d.
**Fix (small, clean):** new backend endpoint `POST /visits/planned-review`
(`backend/src/visits/visits.controller.ts`, shared `createPlannedReview`
helper) — body `{ doctorId, clinicId?, planEntryId?, reason, clientId? }`,
resolves the clinic from the doctor's approved clinic when `clinicId` is
omitted, creates a FLAGGED review record (never Verified), idempotent by
`clientId`, audits + notifies managers. `POST /sync` routes
`type: 'request-review'` visit items to the same helper instead of the
normal visit path. Mobile: new `ApiClient.requestPlannedReview`
(HTTP + demo implementations), `runSyncStep` partitions review items to it
(same pattern as `clinic_request`), `AppState.requestReviewForPlanned`
sends `clinicId` + `planEntryId` and calls the new endpoint live.
Documented in `docs/CONTRACT.md`.
**Tests:** backend +3 (live endpoint incl. idempotency, via /sync without
clinicId incl. retry, plus §3b below); mobile +1 (sync test: review item
goes via `requestPlannedReview`, never to `/sync` as a visit). Pilot §2
exercises both paths live.

### 3b. Company-less device registration no longer corrupts the DB
**Problem (Step 5 note):** registering a device as `super.admin`
(company-less) stored `companyId: ''` — an invalid UUID that made the
Postgres flush log `invalid input syntax for type uuid: ""` and silently
dropped the row (`devices.company_id` is `UUID NOT NULL`).
**Fix:** `POST /devices/register` now rejects users without a company
early (`400 No company: only company employees can register a field
device`); the two construction sites use the guarded `companyId`.
Field devices belong to company employees only — a Super Admin never
needs one. **Test:** backend test registers as `super.test` → 400 and
`GET /devices/mine` shows nothing created.

## 4. Final verification numbers (all re-run in Step 6, not taken on trust)

| Check | Result |
|---|---|
| Backend `npm run build` (TypeScript strict) | PASS, zero errors |
| Backend `npm test` (5 suites, clean DB reset first) | **63 passed / 0 failed** (was 60 in Step 4; +3 Step 6 tests) |
| Backend live smoke (server `node dist/main.js`) | PASS — health `postgresql (live)`, counts 1/6/3; login, `/me`, wrong-password 401, cross-company 403; seeded DB verified after final reset |
| Mobile `flutter analyze` (Flutter 3.50.3 / Dart 3.14.3) | **0 errors, 0 warnings, 28 info** (pre-existing deprecation notices, unchanged since Step 3) |
| Mobile `flutter test` (offline: core + widget) | **27 passed / 0 failed** (was 25 in Step 3; +1 sync-vocabulary Step 4, +1 planned-review Step 6) |
| Mobile `flutter test test/live_api_test.dart` (live API) | **1 passed / 0 failed** (server running; login, policy, doctors, tour plan, visits, attendance, sync verdict) |
| Web `npm run build` (`tsc -b && vite build`) | PASS — 53 modules, 280.89 KB JS (82.71 KB gzip), 11.33 KB CSS |
| Web preview (`vite preview` :4173) | PASS — `GET /` HTTP 200 |
| Pilot gate (live, §2) | **46 passed / 0 failed** |

Environment: Ubuntu 24.04.5, PostgreSQL 16.16 + PostGIS 3.4.2
(`mrep_dev`, cluster 16/main :5432), Node v24.22.1, Flutter 3.50.3 /
Dart 3.14.3. No servers left running at the end (ports 3000/4173 free);
PostgreSQL left running. Delivered DB state: freshly reset + seeded
(Nova Pharma, 6 users, 6 doctors/clinics, Dec 2026 plans, 2 Verified +
1 Flagged visits) — verified by the final health check.

## 5. What changed since the original QUALITY.md

| Original limitation | Status now |
|---|---|
| No live PostgreSQL/RLS | RESOLVED — Steps 1–2 (+ redo after VM replacement): live PG 16 + PostGIS, migrations applied, RLS 12/12 probes, adapter 7/7 live tests, re-verified 39/39 |
| No Flutter SDK / 1,622 import errors | RESOLVED — Step 3: Flutter 3.50.3 installed, `pub get` clean, analyze 0 errors, tests pass |
| No live backend↔web↔mobile integration test | RESOLVED — Step 4 E2E 48/48 + live-API test + Step 6 pilot gate 46/46 |
| Providers are stubs | PARTLY — Step 5: real S3, FCM, Twilio OTP, Play Integrity clients behind env config (verified); iOS App Attest still stub by design; delivery still needs device-token registration + OTP auth step (see §6) |
| Battery figure TRK-10 | UNCHANGED — still a target to measure on real low-cost Android phones |

## 6. Honest limitations — what was NOT verified / what is still outstanding

- **Debug APK: NOT built (explicitly excluded from Step 6).** No Android
  SDK or JDK was installed, `flutter build apk` was never run, and no
  `android/` (or `ios/`) platform folders exist. Awaiting user approval
  to install the Android SDK + JDK, then `flutter create .` + build.
- **No real device, GPS, hardware keystore, or attestation.** Play
  Integrity / App Attest are verified only against the stub/demo token
  and (for Android) the real verifier class with fake transports. Real
  GPS accuracy, mock/root/emulator detection on hardware, and background
  tracking on low-cost Android brands (Xiaomi/Oppo/Vivo/Infinix/Tecno/
  Samsung) need a real phone + debug APK.
- **No in-browser login observed.** Web login is verified at the HTTP
  level only (login endpoint + preview serving 200 + CORS). A live
  browser check of the dashboard UI is still outstanding.
- **Maps are placeholders** on web unless `VITE_GOOGLE_MAPS_API_KEY` is
  set (live loader ready); mobile maps untouched (needs
  `google_maps_flutter` + native keys).
- **Providers need keys/accounts** (full checklist in STEP5-REPORT.md):
  Firebase service account (FCM), Twilio SID/token/number (OTP), Play
  Console + service account (Play Integrity), Apple Developer (APNs/App
  Attest), S3-compatible credentials, Google Maps key. None were provided
  or used in this build.
- **Still not implemented (needs decisions/work, not keys alone):**
  FCM device-token registration endpoint + `push_token` storage (push
  cannot deliver until then); OTP challenge wired into first login /
  recovery; iOS App Attest server verifier (CBOR + x5c chain validation);
  battery-use figure (TRK-10) measured on real phones.
- **Known engine behaviour (by design, not a bug):** the verification
  engine judges clock drift on the device end time vs server time, so an
  offline visit synced days later will flag `CLOCK_DRIFT` — same-day sync
  verifies (proven in the pilot); multi-day-late sync is expected to flag
  for manager review. The 40 m / 30 m defaults are policy values to tune
  in the pilot, per the Architecture Plan.
- **PgStore adapter is single-instance** (full-state flush per mutating
  request, ~90 ms at demo scale; no cross-process cache invalidation).
  Fine for dev/pilot; production needs a proper repository layer.
- **28 info-level Flutter analyze notices** (deprecations, mostly
  `material.dart` → `material_ui` in Flutter 3.50) deliberately left;
  migrating is a large refactor for info-level notices.

## 7. GitHub push

- Repo: `Raghib-shah/Mrep`, branch `main`.
- Procedure: snapshot push per `snapshot-push.md` (manifest from
  `git ls-files`, sync-base comparison against the recorded commit,
  `github push-files`, sync record updated).
- **Commit: `34699d64346aec718f7df355bf70e323be8ca0d1`** (2026-12-11).
  Message: "M-REP Step 6: live Postgres adapter, Flutter verified, E2E +
  pilot gate 46/46, providers wired, planned-review + device fixes
  (backend 63/63, mobile 28/28)". Verified by reading back from GitHub:
  repo head is this commit, `FINAL-QUALITY-REPORT.md` and
  `backend/src/visits/visits.controller.ts` (contains `planned-review`)
  read back successfully. Sync record:
  `~/workspace/m-rep.muse-github-snapshot-sync.json` (129 paths).
- Nothing published or deployed anywhere else. Local + GitHub only.

## 8. Files changed in Step 6

- Backend: `src/visits/visits.controller.ts` (planned-review endpoint +
  shared helper), `src/sync/sync.controller.ts` (request-review routing),
  `src/devices/devices.controller.ts` (company-less guard),
  `test/api.spec.ts` (+3 tests).
- Mobile: `lib/services/api_client.dart` (`requestPlannedReview`, HTTP),
  `lib/services/demo_api.dart` (demo implementation),
  `lib/services/sync_service.dart` (review partitioning),
  `lib/state/app_state.dart` (planned-review payload + live call),
  `test/core_test.dart` (+1 test, fake updates).
- Docs: `docs/CONTRACT.md` (planned-review endpoint), this report,
  `QUALITY.md` (status banner — see that file).
