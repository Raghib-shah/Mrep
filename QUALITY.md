# M-REP — Quality Report

> **Status update (Step 6, 2026-12-11):** most limitations below are now
> resolved — live PostgreSQL + RLS (Steps 1–2), Flutter SDK + analyze 0
> errors + tests (Step 3), end-to-end live pass (Step 4), real providers
> behind env config (Step 5), pilot gate 46/46 (Step 6). Final numbers:
> backend **63/63**, mobile **28/28**, web build PASS. See
> [FINAL-QUALITY-REPORT.md](FINAL-QUALITY-REPORT.md) for the current,
> fully re-verified status and the remaining honest limitations (debug APK
> not built, no real device/GPS/attestation, providers need keys).
> The rest of this file is the original build report, kept for history.

Verified by the build coordinator on 2026-12-11, after the three
builders (backend, web, mobile) reported done. Every check below was
re-run by the coordinator — builder claims were not taken on trust.

## ✅ Passed (verified by coordinator)

| Check | Result |
|---|---|
| Backend `npm run build` (TypeScript strict) | PASS, zero errors |
| Backend `npm test` | **32 passed / 0 failed** (3 suites: verification, policy, API e2e) |
| Backend live smoke test | PASS — server booted, 82 routes; `GET /health` → `{"status":"ok", companies:1, users:6, visits:3}`; login `super.admin` → 271-char token; `GET /me` → Super Admin; `GET /companies` → Nova Pharma; wrong password → `UNAUTHORIZED` |
| Web `npm run build` (tsc + Vite) | PASS — 52 modules, 267 KB JS (78 KB gzip), 11 KB CSS |
| Web preview smoke test | PASS — `GET /` → HTTP 200 |
| Mobile pure-Dart core tests | **19/19 passed** (geofence 40 m/30 m boundaries, mock rejection, best-reading, impossible travel, duty window/grace, validators, sync idempotency, seed-data contract) — re-run by coordinator in the scratch package |
| Mobile `dart format` parse check | PASS — all 23 Dart files parse cleanly |
| No TODO / FIXME / lorem in business code | PASS — `grep` clean across `backend/src`, `web/src`, `mobile/lib` |

### Test coverage highlights (backend, 32 tests)
- Verification boundaries: 39 m vs 41 m geofence, 29 m vs 31 m accuracy,
  4:59 vs 5:00 duration, mock ⇒ Rejected, duplicate ⇒ Rejected,
  outside-duty, clock drift > 5 min, impossible travel > 200 km/h,
  clinic radius override, best-reading selection.
- Policy resolver: defaults, versioning, min/max clamps, duty window +
  grace, late-minute computation.
- API e2e: health, 401 error shape, cross-company scope 403, role guard,
  self-approval ban (joiner + device), temp-password single-use flow,
  5-attempt lockout, out-of-geofence refusal, sync idempotency
  (`DUPLICATE_IGNORED`, never a duplicate), unapproved-clinic plan
  entry rejection, reports/dashboard.

## 🐛 Bug found and fixed by the coordinator (integration)
**Seed data did not reach the running server.** `npm run seed` seeded a
throwaway process, so the server started with an empty store and every
login failed (`UNAUTHORIZED`). Fixed: seed logic was extracted into an
exported `seedStore()` in `backend/src/seed.ts`, and `backend/src/main.ts`
now seeds the server's own store on startup (dev default,
`SEED_ON_START=false` disables it). Rebuilt, retested (32/32 still pass)
and re-smoke-tested — login now works and the demo company is present.
The backend README documents this behaviour.

## ⚠️ Honest limitations — what was NOT verified
- **No live PostgreSQL/Redis on this machine** (no Docker, no Postgres
  installed). Dev/tests use the in-memory `Store` with the exact entity
  shapes of `backend/migrations/001_init.sql` + `002_rls.sql`. The RLS
  policies are real SQL files but have **not** been executed against a
  live PostgreSQL instance. Before production: apply migrations and
  swap in a Postgres adapter (see README "PostgreSQL status").
- **No Flutter SDK on this machine.** `flutter analyze`, `flutter test`
  and `flutter build` could **not** run. A full `dart analyze` over the
  Flutter tree reports 1,622 errors — **all** of them are unresolved
  `package:flutter/*` URIs because `flutter pub get` never ran, not
  logic errors (the pure-Dart core is verified 19/19 above). The two
  remaining `dart analyze` warnings are in test files and are false
  positives caused by the same unresolved imports. **Must run on a
  Flutter machine before release:** `flutter pub get && flutter analyze
  && flutter test`.
- **No live backend↔web↔mobile integration test.** Web and mobile were
  verified in demo mode; both clients follow `docs/CONTRACT.md`
  exactly, and the backend's endpoints were smoke-tested live, but a
  full end-to-end run (web login against live API, mobile sync against
  live API) has not been done on one machine.
- **Maps are placeholders** (styled pin + geofence circle with real
  coordinates/radius) — the maps provider is a procurement decision.
- **Providers are stubs, by design:** FCM/APNs, SMS/WhatsApp OTP,
  Play Integrity/App Attest, S3 signed URLs — explicit `Stub*`
  interfaces, never faked as real. Real GPS, hardware keystore and
  tamper detection need a real device build.
- **Battery figure (TRK-10)** is a target to measure on real low-cost
  Android phones, not a measured value.

## Remaining work (next phase)
1. Run `flutter analyze && flutter test` on a Flutter machine; fix any
   real findings; build a debug APK for a real phone.
2. Apply migrations to PostgreSQL 16 + PostGIS; build the Postgres
   adapter; re-run the full suite against live Postgres (incl. RLS
   cross-tenant probes).
3. End-to-end pass: web + mobile against the live API (login, Start Day,
   geofenced visit, DCR, sync, flagged review).
4. Wire real providers behind the stub interfaces (FCM, OTP, Maps, S3,
   Play Integrity/App Attest) and run the Phase-6 pilot gate: one
   company, one ASM, 5–10 MRs, one full month.
