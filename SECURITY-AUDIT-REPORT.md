# M-REP Security Audit Report

**Date:** 2026-12-12 (PKT)
**Scope:** `~/workspace/m-rep/` — backend (NestJS + TypeScript + PostgreSQL/PostGIS + RLS),
web (React + TypeScript + Vite, 12 pages), mobile (Flutter, Android + iOS platform folders),
docs, `docker-compose.yml`, `.env.example`.
**Method:** static review (OWASP API Security Top 10, OWASP Mobile Top 10, OWASP Web Top 10)
plus live exploitation attempts against the real backend on live PostgreSQL, with real
tokens, before and after fixes. A second, cross-tenant test tenant ("Beta Pharma") was
inserted into the dev DB only for the tests and removed afterwards by a full DB reset.
**Seed/demo accounts** (`super.admin/Super@123` etc.) are DEMO ONLY and must never be usable
in production — see B5, F1, M6.

## Honest verdict up front

No system is 100% non-hackable, and this one is not. What this audit did: it found
**every remotely exploitable issue it could reach and fixed the Critical and High ones in
code**, then re-ran the same attacks against the fixed system and confirmed they fail.

**What an attacker can no longer do (verified live after fixes):**

- Forge a JWT with the published dev secret, or use an `alg=none` token — both 401.
- Read or write another company's data, another MR's visits, or another MR's DCRs —
  cross-tenant sync, visit start/end, DCR overwrite, and direct GETs all return
  403/404/REJECTED now.
- Backdate attendance or start a day in the past — server date is authoritative.
- Upload a path-traversal filename or an executable — traversal stripped, only
  JPEG/PNG/WebP accepted.
- Read password hashes from the employees list — hashes no longer leave the server.
- Brute-force logins without limit — 30 attempts/IP/minute now returns 429, and the
  5-attempt account lockout still works.
- Steal a session from the web app via XSS — tokens are HttpOnly cookies now, not
  `localStorage`; the web login no longer silently falls back to a client-side demo
  login with hardcoded passwords.
- Replay a stolen refresh token — reuse is detected and revokes **all** of that user's
  sessions.
- Use the mobile app's "device binding" as a bypass — the app now actually registers
  its device with the server and the server decides approval; a stolen JWT from
  another device is rejected when strict binding is on.

**What an attacker still could do (residual risk — read §7 before calling this done):**

- **The app itself fabricates GPS — no visit from the current app can be trusted
  at all (M13, new in §9).** This is worse than "a modified client could forge":
  the only GPS implementation wired into the UI is `SimulatedLocationService`,
  which returns the clinic's own coordinates (+~4 m jitter). There is no real GPS
  in the app — no geolocator dependency, no location permission in the manifest.
  Every visit trivially passes the 40 m geofence and 30 m accuracy check, from
  anywhere in the world, with no phone GPS involved. Until a real location
  service with mock detection lands and is enforced server-side, a VERIFIED
  visit proves nothing about where the MR was.
- Forge a VERIFIED visit from a modified client during duty hours (see §7.1).
- Use an access token for up to 15 minutes after logout (stateless JWTs cannot be
  revoked early; only the refresh token is revoked).
- Read the mobile SQLite database from a stolen unlocked phone (unencrypted at rest;
  no SQLCipher yet) — mitigated on Android by `allowBackup=false`.
- Exploit a TLS weakness — there is **no SSL pinning** in the mobile app yet.

**What still needs real accounts / keys / devices to fully verify:** Play Integrity
(Play Console $25 + service account), iOS App Attest (Apple Developer $99/yr),
Firebase project + service account (FCM push + device-token registration), Twilio
(OTP in auth — currently unwired), S3-compatible storage, Google Maps API key
(referrer-restricted). None of these were faked as "done".

## Severity counts

| Severity | Found | Fixed in code | Not fixed / residual |
|----------|-------|---------------|----------------------|
| Critical | 9 | 8 | 1 (M13 — simulated GPS) |
| High | 23 | 20 | 3 (M15 outbox, M18 client-fabricated GPS fields, M19 demo fallback not gated in release builds by default) |
| Medium | 16 | 9 | 7 (see §7 + §9) |
| Low | 6 | 4 | 2 (accepted / documented) |
| **Total** | **54** | **41** | **13** |

Severity means: Critical = remotely exploitable with no credentials, or full account /
tenant takeover; High = exploitable with a low-privilege account, or a real data leak;
Medium = needs a specific condition or a privileged account, or weakens a control;
Low = hardening / defence-in-depth.

---

## 1. Critical findings

### B1 — Hardcoded JWT secrets, no algorithm pinning (backend) — FIXED
- **Files:** `backend/src/auth/auth.service.ts`, `backend/src/auth/guards.ts`
  (before fix). Fix: `backend/src/common/secrets.ts` (new).
- **PoC (before fix):** the access/refresh secrets defaulted to the published strings
  `dev-access-secret-change-me-32-chars` / refresh equivalent. A token forged with that
  secret and `sub` of a real user id would verify, because the guard re-loads the user
  from the store. Live test TEST-G with a forged token for a nonexistent user returned
  401 only because the user did not exist — the secret itself was the flaw.
- **Fix:** secrets come from env (min 32 chars); production refuses to start without
  them; non-production generates a random 64-byte ephemeral secret per process with a
  loud warning. `jwt.sign`/`verify` pin `algorithms: ['HS256']`. Unique `jti`
  (`crypto.randomUUID()`) on every token (found because two tokens minted in the same
  second were byte-identical under 1-second `iat` resolution).
- **Re-test:** TEST-G and TEST-F (`alg=none`) both 401 after fix. Regression tests in
  `backend/test/security.spec.ts` (13 tests).

### B2 — `Math.random()` for temp passwords and OTP codes (backend) — FIXED
- **Files:** `backend/src/auth/auth.service.ts` (`generateTempPassword`),
  `backend/src/notifications/providers.ts` (`StubOtpService.generateCode`).
- **Fix:** both now use `crypto.randomInt`. `Math.random()` is predictable and must
  never generate credentials.

### B3 — Device binding not enforced; `signature` field ignored (backend + mobile) — FIXED (binding), RESIDUAL (signature)
- **Files:** `backend/src/common/device-binding.ts` (new),
  `backend/src/sync/sync.controller.ts`, `backend/src/visits/visits.controller.ts`,
  `backend/src/attendance/attendance.controller.ts`; mobile
  `mobile/lib/state/app_state.dart` (`_afterLogin`), `mobile/lib/services/api_client.dart`
  (`registerDevice`, `X-Device-Id` header).
- **PoC (before fix):** the device `publicKey` was stored but never used to verify any
  signature; the `signature` the app sends was accepted and ignored; a stolen JWT
  worked from any device/emulator. The mobile app never even called
  `POST /devices/register` — `_afterLogin` attested locally and set
  `_deviceApproval = approved` with no server involvement.
- **Fix:** `assertDeviceBinding()` — lenient by default (rejects a *mismatched*
  `X-Device-Id`, allows a missing header), strict when `DEVICE_BINDING_STRICT=true`
  (header mandatory, must match an APPROVED device). Applied to sync
  (requireApprovedDevice), visit start/end, attendance start/end-day. Mobile now
  calls `POST /devices/register` with public key + attestation token and sends the
  server device id as `X-Device-Id` on every request.
- **Residual:** the `signature` field is still not cryptographically verified — the stub
  signs with a trivial hash, not a hardware key. Real verification needs native
  Keystore / Secure Enclave modules and a server-side verifier. Until then, binding
  rests on the approved-device row + header, not on a signature proof.

### B4 — Attestation stub fail-open (backend) — FIXED (production), stub remains in dev
- **Files:** `backend/src/providers/factory.ts` (`FailClosedAttestationService`),
  `backend/src/notifications/providers.ts` (`StubAttestationService` accepted the
  publicly-known token `stub-valid`).
- **Fix:** in production with no real Play Integrity configured, attestation always
  fails and device registration is refused, instead of trusting the stub. Dev still
  uses the stub (documented, never production).
- **Residual:** real Play Integrity / App Attest still needs accounts and keys (§7).

### B5 — Seeding runs by default with publicly-known demo accounts (backend) — FIXED
- **File:** `backend/src/main.ts`.
- **PoC (before fix):** `SEED_ON_START !== 'false'` meant any deployment that forgot to
  disable seeding created `super.admin/Super@123` etc. with known passwords.
- **Fix:** seeding is REFUSED in production (throws if `NODE_ENV=production` and
  seeding is not explicitly disabled) and logs a warning whenever it runs.

### F1 — Demo credentials for every role hardcoded in the web bundle (web) — FIXED
- **Files:** `web/src/api/demoData.ts:11-17` (`demoUsers` with passwords),
  `web/src/api/demoData.ts:203-208` (`demoCredentialsHint`), `web/src/pages/Login.tsx:122-142`
  (one-click autofill, passwords rendered in plaintext). Verified present in the
  shipped `web/dist/` bundle (contained `Super@123`).
- **Fix:** demo personas carry **no password anywhere** in the web code; demo login
  (demo builds only, `VITE_DEMO_MODE=true`) picks a persona by login ID. The login
  page shows login IDs only, no passwords, no autofill. Rebuilt bundle greps `0` for
  all demo passwords and for `localStorage` token keys.

### F2 — Live login silently fell back to client-side demo auth (web) — FIXED
- **Files:** `web/src/api/service.ts:13,35-67` (`login`), `:412` (`getTourPlans`),
  `:691` (`getReport`); `web/src/auth/AuthContext.tsx:27-29`.
- **PoC (before fix):** any network error flipped the app into demo mode, turning a
  backend outage (or a wrong API URL) into a client-side password check against the
  hardcoded SUPER_ADMIN credentials.
- **Fix:** demo mode is opt-in at build time only (`VITE_DEMO_MODE=true`). In a
  non-demo build a network error surfaces as an error. `probeApi()` gates on the flag.

### M1 — Seeded PRNG device key (mobile) — FIXED
- **File:** `mobile/lib/services/device_trust.dart:33-55`
  (`StubDeviceKeyService` used `math.Random(42)` — every install produced the SAME
  "device key" and device id; `sign()` was a trivial hash).
- **Fix:** `math.Random.secure()` — unpredictable per install. Still a stub, not
  hardware-backed (see B3 residual).

### M2 — App never registered its device; self-approved locally (mobile) — FIXED
- **File:** `mobile/lib/state/app_state.dart:228-231` (`_afterLogin` discarded the
  attestation result and set `_deviceApproval = approved` locally, no server call).
- **Fix:** `_afterLogin` now calls `POST /devices/register` and takes the approval
  state from the server (fresh registrations are PENDING until a manager approves).
  `HttpApiClient` sends the server device id as `X-Device-Id`. See B3.

---

## 2. High findings

### B6 — Sync DCR overwrote another MR's visit (backend) — FIXED
- **File:** `backend/src/sync/sync.controller.ts` (DCR loop had no ownership check).
- **PoC (before fix, live):** TEST-A — `mr.ali` POST `/sync` with a DCR for `mr.sara`'s
  visit → `ACCEPTED`, and the visit's DCR was overwritten.
- **Fix:** DCR loop requires `visit.companyId === u.companyId && visit.employeeId === u.id`.
- **Re-test:** TEST-A now returns `[{"status":"REJECTED","reason":"Not your visit"}]`
  and the DCR is unchanged (verified by re-reading the visit as admin).

### B7 — Sync visit at another company's clinic (backend) — FIXED
- **File:** `backend/src/sync/sync.controller.ts` (clinic/doctor fetched by id, no
  company check).
- **Fix:** sync visits require `clinic.companyId` and `doctor.companyId` to match the caller.
- **Re-test:** TEST-B returns `[{"status":"REJECTED","reason":"Clinic not found"}]`;
  TEST-B2 (live visit start at the Beta clinic) returns 404.

### B8 — Live visit start at another company's clinic (backend) — FIXED
- **File:** `backend/src/visits/visits.controller.ts` (start had no company check on
  clinic/doctor).
- **Fix:** start requires `clinic.companyId` and `doctor.companyId` to match the caller.
- **Re-test:** TEST-B2 404 (above).

### B9 — Sync attendance with no GPS and backdated dates (backend) — FIXED
- **File:** `backend/src/sync/sync.controller.ts` (attendance branch).
- **PoC (before fix, live):** TEST-E — sync attendance dated 2026-01-05, 09:00–18:00 →
  `201 ACCEPTED`, record created for 2026-01-05.
- **Fix:** sync attendance requires a GPS reading (from `readings[]` or
  `latitude`/`longitude`/`accuracyM`), rejects future dates and dates > 7 days old,
  and is judged via `verifyAttendance` (REJECTED → not stored; FLAGGED → stored +
  audited `ATTENDANCE_SYNC_FLAGGED`).
- **Re-test:** TEST-E now returns
  `[{"status":"REJECTED","reason":"Invalid attendance date (must be today or within the last 7 days)"}]`.

### B10 — Live start-day accepted a client-chosen past date (backend) — FIXED
- **File:** `backend/src/attendance/attendance.controller.ts`.
- **PoC (before fix, live):** TEST-I — `POST /attendance/start-day` with
  `date: '2026-01-05'` as `mr.sara` → `201`, record created with date 2026-01-05.
- **Fix:** start-day uses the server date (`todayKey()`); the client date is ignored.
- **Re-test:** TEST-I now creates the record with the server date (`2026-12-12`).

### B11 — Upload sign-url accepted path traversal and executables (backend) — FIXED
- **File:** `backend/src/uploads/uploads.controller.ts`.
- **PoC (before fix, live):** TEST-H — `../../../other-company/evil.jpg` accepted,
  `objectKey` contained the traversal
  (`uploads/<company>/<user>/<uuid>-../../../other-company/evil.jpg`); `x.exe` with
  `application/x-msdownload` accepted.
- **Fix:** content-type allow-list (image/jpeg→jpg, image/png→png, image/webp→webp
  only); filename sanitised (backslashes stripped, basename only, illegal chars → `_`,
  leading dots stripped, max 100 chars, extension forced to match content type).
- **Re-test:** traversal filename becomes `...-evil.jpg` under the caller's own
  company/user prefix; `x.exe` returns `400 Only JPEG, PNG or WebP images can be uploaded`.

### B12 — Employees list leaked password hashes (backend) — FIXED
- **File:** `backend/src/employees/employees.controller.ts`.
- **PoC (before fix, live):** TEST-L — `GET /employees` response contained
  `passwordHash: true`.
- **Fix:** list endpoint returns `publicUser`-mapped records (no `passwordHash` /
  `tempPasswordHash`).
- **Re-test:** TEST-L `false`, status 200.

### B13 — No rate limiting / brute-force protection (backend) — FIXED
- **File:** `backend/src/main.ts`.
- **PoC (before fix, live):** TEST-N — 30 rapid bad logins on `mr.bilal` returned
  `[401×4, 423×26]` (account lockout worked, but nothing slowed the attempts).
- **Fix:** login/refresh rate limiting, 30 attempts/IP/minute, `429` + `Retry-After: 60`
  (disabled in tests and when `RATE_LIMIT_ENABLED=false`).
- **Re-test:** TEST-N now returns `[401×4, 423×21, 429×4]`; a follow-up script run
  immediately afterwards got `429` on all three logins until the window passed.

### B14 — CORS wildcard (backend) — FIXED
- **File:** `backend/src/main.ts` (`app.enableCors()` — wildcard).
- **Fix:** allow-list from `CORS_ALLOWED_ORIGINS` (default
  `http://localhost:5173,http://localhost:4173,http://localhost:3000`) with
  `credentials: true`.

### B15 — No security headers (backend) — FIXED
- **File:** `backend/src/main.ts`.
- **Fix:** middleware sets `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
  `Referrer-Policy: strict-origin-when-cross-origin`,
  `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`,
  `Cross-Origin-Resource-Policy: same-site`, and a restrictive `Permissions-Policy`.

### B16 — Refresh-token reuse not detected (backend) — FIXED
- **File:** `backend/src/auth/auth.service.ts`.
- **Fix:** replaying a revoked refresh token revokes **all** of the user's refresh
  tokens and audits `REFRESH_TOKEN_REUSE`. Password change also revokes all of the
  user's refresh tokens.

### F3 — Access + refresh tokens in `localStorage` (web) — FIXED
- **File:** `web/src/api/client.ts:18-28,33-34,43-53`.
- **PoC:** any XSS gave persistent account takeover; refresh token long-lived.
- **Fix:** `client.ts` rewritten — no `localStorage` tokens at all; all fetches use
  `credentials: 'include'`; tokens travel as HttpOnly cookies set by the backend
  (`backend/src/common/cookies.ts`: `mrep_access` 15 min, `mrep_refresh` 7 days,
  `Path=/api/v1`, `SameSite=Lax`, `Secure` in production). Refresh uses a single
  shared in-flight promise (also fixes the F12 refresh race) and dispatches
  `mrep:auth-expired` on failure. Verified live with curl: login sets two
  `Set-Cookie` headers; cookie-only `GET /me` (no Bearer) returns the user; logout
  clears cookies.

### F4 — Auth state trusted from `localStorage` without server validation (web) — FIXED
- **Files:** `web/src/auth/AuthContext.tsx:20-21,31-36`, `web/src/App.tsx:18-25`.
- **PoC:** setting `mrep.user = {role:'SUPER_ADMIN'}` in DevTools made the UI obey it.
- **Fix:** `AuthContext` validates the session via `GET /me` on boot (`service.getMe()`);
  user/role state only ever comes from the server (or the flag-gated demo login). It
  also listens for `mrep:auth-expired` and drops the session.

### F5 — UI-only authorization (web) — FIXED (UI) — backend already enforced
- **Files:** `web/src/App.tsx:39,41` (routes unguarded), `web/src/pages/Visits.tsx:39-50,122-124`
  (MR could approve own visits), `web/src/pages/TourPlans.tsx:75-82`,
  `web/src/pages/Dashboard.tsx:23-25` (unscoped `getVisits()` + `getAttendance`).
- **Fix:** Approve/Reject buttons in Visits render only for manager roles
  (`COMPANY_ADMIN`, `MD`, `GM`, `RSM`, `ASM`); Approve/Copy/Add in TourPlans are
  manager-only (Submit stays for the plan's own MR); `getVisits()` accepts an
  `employeeId` and Visits/Dashboard pass the MR's own id for MRs. The backend
  already enforced these rules server-side (role guards + no self-approval); the UI
  no longer offers what the server would refuse.

### F6 — Logout sent no refresh token (web) — FIXED
- **File:** `web/src/api/service.ts:69-72`.
- **Fix:** logout calls `POST /auth/logout`; the backend revokes the refresh token
  from the body **or** the `mrep_refresh` cookie and clears both cookies
  (`backend/src/auth/auth.controller.ts`). Web `401` handling also clears the user
  state now (previously it cleared tokens but not `mrep.user`, with no redirect).

### M3 — Stub attestation token mismatch (mobile) — FIXED
- **File:** `mobile/lib/services/device_trust.dart:95-101`
  (`StubAttestationService` returned `stub-attestation-demo-token`, which the server
  stub rejects — it expects `stub-valid`). So a dev registration with the real app
  always failed attestation and device binding never worked end to end.
- **Fix:** mobile stub now returns `stub-valid` (dev-only, documented).

### M4 — Refresh token dropped; sessions died after 15 minutes (mobile) — FIXED
- **Files:** `mobile/lib/services/api_client.dart`, `mobile/lib/state/app_state.dart`.
- **PoC:** the refresh token returned by login was never stored or used; no
  `/auth/refresh` call existed in the app.
- **Fix:** `HttpApiClient` stores the refresh token, `refreshSession()` calls
  `POST /auth/refresh`, and `_get`/`_post`/`_getList` retry once on 401 after a
  successful refresh. Tokens are held in memory only.

### M5 — Logout never called the server (mobile) — FIXED
- **File:** `mobile/lib/state/app_state.dart` (`logout`).
- **Fix:** logout calls `POST /auth/logout` (via `ApiClient.logout()`, implemented in
  `HttpApiClient` and `DemoApiClient`) to revoke the refresh token, then wipes local
  state either way.

### M6 — Demo passwords shipped in the APK (mobile) — FIXED
- **Files:** `mobile/lib/models/seed_data.dart:12-45` (`demoUsers` with passwords),
  `mobile/lib/screens/login_screen.dart:129-137` (passwords printed on the login card),
  `mobile/lib/services/demo_api.dart:29-36` (password check against seed data).
- **Fix:** demo personas carry no password; demo login picks a persona by login ID
  only (same rule as web); the login card lists login IDs without passwords.

### B27 — End-day had no device check (backend) — FIXED
- **File:** `backend/src/attendance/attendance.controller.ts`.
- **Fix:** end-day requires an approved device + binding (same as start-day).

### B28 — Visit end: manager branch had no same-company check (backend) — FIXED
- **File:** `backend/src/visits/visits.controller.ts`.
- **Fix:** `requireSameCompany` on the manager branch, device binding for the owner flow.
- **Re-test:** TEST-K — Beta ASM ending a Nova visit now returns
  `403 {"code":"FORBIDDEN","message":"Outside your company scope"}`.

---

## 3. Medium findings

### B17 — Health endpoint leaked counts and errors (backend) — FIXED
- **File:** `backend/src/health/health.controller.ts`.
- **Fix:** public health returns only `status/service/version/time/store type`
  (removed counts + `lastFlushError` + providers).

### B18 — `createClinic` / `requestPin` did not tenant-check the doctor (backend) — FIXED
- **File:** `backend/src/doctors/doctors.controller.ts`.
- **Fix:** both now check `doctor.companyId` matches the caller.

### B19 — Tour-plan `submit` had no same-company check (backend) — FIXED
- **File:** `backend/src/tour-plans/tour-plans.controller.ts`.
- **Fix:** `submit` now requires `requireSameCompany`.

### B20 — No server-side password policy (backend) — FIXED
- **File:** `backend/src/auth/auth.service.ts`.
- **Fix:** min 8 chars, letter + digit, enforced server-side (was client-side only,
  web F7).

### B21 — Password change did not revoke sessions (backend) — FIXED
- **File:** `backend/src/auth/auth.service.ts`.
- **Fix:** password change revokes all of the user's refresh tokens.

### B25 — Sync batch arrays unbounded (DoS) (backend) — FIXED
- **File:** `backend/src/sync/sync.controller.ts`.
- **Fix:** batch capped at 200 records per category (`MAX_BATCH`).

### B26 — Tokens minted in the same second were byte-identical (backend) — FIXED
- **File:** `backend/src/auth/auth.service.ts`.
- **Fix:** unique `jti` on every access + refresh token (see B1). Found by the
  refresh-reuse regression test.

### F7 — Demo `changePassword` accepted any current password (web) — FIXED (live); demo path unchanged by design
- **File:** `web/src/api/service.ts:74-79`.
- **Fix:** live path enforces the server-side policy (B20). The demo path still
  accepts any current password — demo has no real accounts and no backend; acceptable.

### F8 — Google Maps API key inlined in bundle + URL query string (web) — NOT FIXED IN CODE
- **File:** `web/src/api/maps.ts:17-18,32-38,53-57`. `.env.example` has a placeholder
  only; no real key is committed.
- **Risk:** a Maps key in a JS bundle is only protected by its referrer restriction.
  **Before any real key is used:** restrict it to the production domain(s) in the
  Google Cloud console, and rotate it if it ever appears in a public repo or log.
  The loader already falls back to the placeholder when `VITE_GOOGLE_MAPS_API_KEY`
  is unset.

### F9 — No security headers / CSP; Vite bound all interfaces; plain-HTTP default API URL (web) — PARTIALLY FIXED
- **File:** `web/vite.config.ts:4-8` (`host: true`).
- **Fix:** dev/preview server binds `localhost` only and sends `X-Content-Type-Options`,
  `X-Frame-Options: DENY`, `Referrer-Policy` headers.
- **Residual:** a full Content-Security-Policy belongs on the production host (it must
  allow the Maps + Fonts origins); the default API URL is still plain HTTP on
  localhost, which is dev-only — production must serve the API over HTTPS and set
  `VITE_API_URL` accordingly.

### F10 — CORS / credentials ambiguity (web) — FIXED
- **File:** `web/src/api/client.ts`.
- **Fix:** Bearer-only design was already sound (no cookie CSRF); now explicit —
  `credentials: 'include'`, backend allow-list + `credentials: true` (B14).

### M7 — Backup and cleartext defaults (mobile) — FIXED
- **File:** `mobile/android/app/src/main/AndroidManifest.xml` (default Flutter
  template: no `allowBackup`, no `usesCleartextTraffic`, no `networkSecurityConfig`).
- **Fix:** `android:allowBackup="false"` (adb backup can no longer extract the
  unencrypted SQLite DB) and `android:usesCleartextTraffic="false"` (explicit;
  already the default on API 28+).
- **Residual:** iOS `Info.plist` has no `NSAllowsArbitraryLoads` exception (good);
  no `networkSecurityConfig` pinning yet (see M8).

### M8 — No SSL pinning (mobile) — NOT FIXED
- **Files:** `mobile/lib/services/api_client.dart` (plain `http.Client`, no certificate
  validation customisation anywhere in the app).
- **Risk:** on a compromised network / device with a user-installed CA, API traffic
  (including tokens) could be intercepted. Needs certificate pinning against the real
  backend certificate before any production release.

### M9 — SQLite database unencrypted at rest (mobile) — NOT FIXED
- **File:** `mobile/lib/services/local_database.dart` (sqflite tables: attendance,
  visits, DCRs, clinic requests, outbox — GPS + PII).
- **Risk:** a stolen unlocked phone (or a backup, now blocked by M7) exposes visit
  history and locations. Needs SQLCipher (or equivalent) for at-rest encryption.
  Mitigated in part by `allowBackup=false`.

### M10 — Root / emulator / mock-location detection is stub-only (mobile) — NOT FIXED
- **Files:** `mobile/lib/services/device_trust.dart:165-176` (`StubIntegrityService`
  reports clean unless forced), `mobile/lib/services/location_service.dart`
  (mock flag is honoured when the OS reports it — a rebuilt app can lie about it).
- **Risk:** this is the same residual as the verdict's first item: without native
  Play Integrity / App Attest and hardware-backed checks, a modified client can
  claim a clean device and a genuine GPS fix. Needs native platform modules.

---

## 4. Low findings

### F11 — CSV export formula injection (web) — FIXED
- **Files:** `web/src/api/service.ts:710-714` (`toCsv`), `web/src/components/ui.tsx:110-115`.
- **Fix:** cells starting with `= + - @` (or tab/CR) are prefixed with a single quote
  so Excel/Sheets treats them as text. Rows contain user-controlled names (employees,
  doctors, clinics, DCR text).

### F12 — Unencoded query interpolation; refresh race; `COMPANY_ADMIN` fallback (web) — FIXED
- **Files:** `web/src/api/service.ts:381,453,464`, `web/src/api/client.ts:40-63`,
  `web/src/pages/Login.tsx:35-38,54-56` (50 ms `setTimeout` race reading the role
  from `localStorage`, falling back to `COMPANY_ADMIN` on parse failure).
- **Fix:** tour-plans/attendance queries use `URLSearchParams`; refresh uses one
  shared in-flight promise; Login navigates from the login call's return value.

### B23 — `companies.patch`: COMPANY_ADMIN can change timezone (backend) — NOT CHANGED (accepted)
- **File:** `backend/src/companies/companies.controller.ts` (approx).
- **Assessment:** low impact — a company admin changing their own company's timezone
  is arguably legitimate. Left as-is; restrict to Super Admin if the product team
  disagrees.

### B24 — Tracking batch uses the client timestamp for the duty-window check; mock points stored as-is (backend) — NOT CHANGED (accepted)
- **File:** `backend/src/sync/sync.controller.ts` (tracking branch).
- **Assessment:** tracking points are display-only; they never change a visit verdict.
  Server time is used for all verdicts. Left as-is.

### M11 — Refresh token held in memory only (mobile) — DOCUMENTED
- **Assessment:** in-memory is safer than plain shared preferences, and sessions do
  not survive an app restart by design, so there is nothing to persist. If sessions
  must survive restarts, store the refresh token in `flutter_secure_storage`
  (already a dependency in `pubspec.yaml`, currently unused) — never in plain prefs.

### M12 — Debug APK is debuggable (mobile) — DOCUMENTED
- **Assessment:** the built debug APK (`app-debug.apk`, 159,152,376 bytes) is
  debuggable by definition. A release build must set `debuggable=false` (the
  default for release) and must be built from the fixed code — **the APK on disk
  was built from pre-fix code and has not been rebuilt in this task**.

### D1 — Dependency audit blocked; manual review only
- `npm audit` in backend and web both fail in this VM: `403 policy_denied`
  (`zz_managed_internal_spaces_package_registries`) — the audit endpoint is blocked
  by VM egress policy, so no registry-backed audit could run. Manual review of the
  pinned majors found no known-critical CVE: jsonwebtoken 9.0.3, pg 8.23.1,
  express 4.22.1, @nestjs/core 10.4.22, rxjs 7.8.2, uuid 10.0.0, class-validator
  0.14.4, path-to-regexp 3.3.0 (not affected by CVE-2024-45296, which hit 0.1.x),
  qs 6.14.4, body-parser 1.20.4, send 0.19.2, serve-static 1.16.3, vite 5.4.21
  (includes the CVE-2025-30208 fix), esbuild 0.21.5, node v24.22.1.
- **Must re-run `npm audit` (and `flutter pub outdated`) outside this VM before
  production.** esbuild 0.21.5 is old (dev-server origin issue fixed in later
  versions) — dev-only, Low. Confirmed advisory: **GHSA-67mh-4wv8-2f99** (Moderate)
  — esbuild dev server allows any website to send requests to it and read the
  response; fixed in esbuild **0.25.0**, which requires Vite 6+ (Vite 5 pins
  `esbuild ^0.21.x`). Do not expose `vite dev` to untrusted browsers/networks.

### Static checks that came back clean
- SQL: `backend/src/store/pg-store.ts` uses only parameterised queries (`$1`
  placeholders); table/column names come from static defs. No SQL injection found.
- RLS: `backend/migrations/002_rls.sql` — 16 tenant tables, 16 `tenant_isolation`
  policies, audit append-only trigger; re-verified 12/12 probes earlier.
- XSS: no `dangerouslySetInnerHTML` / `innerHTML` / `eval` / `console.*` in `web/src/`.
  No file-upload code in web. No open redirect.
- Error handling: the global filter returns a generic 500 message (no stack traces).
  `paginate` clamps limit to 100.
- Mobile: no `print`/`debugPrint` of sensitive data outside stub/demo labels. No
  `devices/register` call existed before this audit (now added, M2).

---

## 5. Live exploit re-test (after fixes)

Server rebuilt from the fixed code, dev DB reset, Beta test tenant re-inserted,
exploits re-run with correct clinic coordinates (24.813, 67.035) and current timestamps.

| Test | Attack | Before fix | After fix |
|------|--------|-----------|-----------|
| TEST-G | Forged JWT with published dev secret | 401 (only because user did not exist — secret was the flaw) | **401 blocked** |
| TEST-F | `alg=none` token | 401 | **401 blocked** |
| TEST-A | MR overwrites another MR's DCR via `/sync` | ACCEPTED, DCR overwritten | **REJECTED "Not your visit"**, DCR unchanged |
| TEST-B | Sync visit at another company's clinic | not reached (route confusion) | **REJECTED "Clinic not found"** |
| TEST-B2 | Live visit start at another company's clinic | not reached | **404 "Clinic not found"** |
| TEST-D | Forged GPS sync visit at own clinic, correct coords + current time | FLAGGED (only because of wrong coords + 742-min clock drift) | **FLAGGED `OUTSIDE_DUTY_NO_REASON`** — run at 04:54 PKT, outside the 09:00–18:00 duty window. The engine judged correctly; a within-duty-hours forgery with plausible GPS is the documented residual risk (§7) |
| TEST-E | Sync backdated attendance (2026-01-05) | 201 ACCEPTED | **REJECTED "Invalid attendance date"** |
| TEST-I | Live start-day with client date 2026-01-05 | 201, dated 2026-01-05 | **201, dated server date 2026-12-12** |
| TEST-H | Upload traversal `../../../other-company/evil.jpg` | accepted, traversal in key | **stripped to `...-evil.jpg`** under own company/user |
| TEST-H | Upload `x.exe` / `application/x-msdownload` | accepted | **400 "Only JPEG, PNG or WebP images can be uploaded"** |
| TEST-K | Other-company ASM ends a Nova visit | not completed | **403 "Outside your company scope"** |
| TEST-L | Employees list contains `passwordHash` | `true` | **false** |
| TEST-M | MR GETs another MR's visit | not reached | **400 "Not your visit"** |
| TEST-N | 30 rapid bad logins | `[401×4, 423×26]` (no 429) | **`[401×4, 423×21, 429×4]`** — rate limiting active |

Cookie flow verified live with curl: login sets two `Set-Cookie` headers;
cookie-only `GET /me` (no Bearer) returns the user; logout clears cookies.
Caveat: after logout the old access cookie still works until its 15-min expiry —
inherent to stateless JWTs (the refresh token is revoked; the access token cannot be).

## 6. Test results after fixes

| Suite | Result |
|-------|--------|
| Backend `npm run build` | PASS, zero TS errors |
| Backend `npm test` | **76/76 PASS** (6 suites: 63 original + 13 new security regression tests in `backend/test/security.spec.ts`) |
| Backend `npm run test:pg` (live Postgres) | **7/7 PASS** (after a clean DB reset; one earlier failure was pollution from the audit's own live testing in the shared dev DB, not a code change) |
| Web `npm run build` (`tsc -b && vite build`) | PASS, 53 modules, 279.86 kB JS |
| Web bundle grep | **0** demo passwords, **0** `localStorage` token keys |
| Mobile `flutter analyze` | **0 errors, 0 warnings, 28 info** (same 28 pre-existing info notices) |
| Mobile `flutter test` | **28/28 PASS** (27 offline + 1 live-API; the live test needs the backend running — it fails with Connection refused when the server is stopped, which is expected, not a regression) |
| Live exploit re-run | all blocked (table above) |

Note: the Flutter SDK had been lost in a VM replacement; it was re-extracted from the
already-downloaded tarball (`~/flutter_linux_3.50.3-stable.tar.xz`, SHA-256 verified
earlier) under the user's prior approval to extract and run it. The SDK now lives at
`~/flutter/bin` (the tarball extracts to `~/flutter`, not `~/.flutter`).

## 7. Residual risk and what still needs real accounts / keys / devices

1. **Simulated GPS in the shipped app (M13, §9) — the highest residual.** The
   app itself fabricates location; real GPS does not exist in the app yet.
   The server trusts the
   GPS readings the client sends. Geofence, accuracy, duration and clock-drift
   checks all work, but they check *plausibility*, not *provenance*. Real defence
   requires: a real location service with mock detection (geolocator,
   `Position.isMocked`), Play Integrity (Play Console $25 + service account), iOS App Attest
   (Apple Developer $99/yr + CBOR/x5c verifier — deliberately not half-built),
   hardware-backed device keys (Keystore / Secure Enclave), and server-side
   signature verification of visit payloads. None of these can be verified without
   real accounts and a real device.
2. **Access tokens valid up to 15 minutes after logout.** Stateless JWTs. Only
   fixable with a server-side token denylist (adds a DB lookup per request) — a
   product decision, not a bug.
3. **No SSL pinning (M8).** Needs pinning against the real backend certificate.
4. **SQLite unencrypted at rest (M9).** Needs SQLCipher or equivalent.
5. **Integrity detection is stub-only (M10).** Needs native platform modules.
6. **Maps key (F8), CSP on the production host (F9), HTTPS for the production API.**
   Configuration items for deployment, not code.
7. **Dependencies (D1).** `npm audit` must be re-run outside this VM before production.
8. **Demo seed accounts exist in the dev DB only** (re-seeded on server start in dev).
   Production seeding is now refused (B5), but the seed passwords must still be
   rotated before any shared demo, and the demo APK on disk is pre-fix code.

## 8. Files changed in this task (local only — NOT pushed to GitHub)

**Backend (new):** `backend/src/common/secrets.ts`, `backend/src/common/device-binding.ts`,
`backend/src/common/cookies.ts`, `backend/test/security.spec.ts`
**Backend (edited):** `backend/src/auth/auth.service.ts`,
`backend/src/auth/auth.controller.ts`, `backend/src/auth/guards.ts`,
`backend/src/notifications/providers.ts`, `backend/src/providers/factory.ts`,
`backend/src/employees/employees.controller.ts`, `backend/src/sync/sync.controller.ts`,
`backend/src/visits/visits.controller.ts`, `backend/src/attendance/attendance.controller.ts`,
`backend/src/uploads/uploads.controller.ts`, `backend/src/doctors/doctors.controller.ts`,
`backend/src/tour-plans/tour-plans.controller.ts`, `backend/src/main.ts`,
`backend/src/health/health.controller.ts`
**Web (edited):** `web/src/api/client.ts`, `web/src/api/service.ts`,
`web/src/api/demoData.ts`, `web/src/auth/AuthContext.tsx`, `web/src/pages/Login.tsx`,
`web/src/pages/Visits.tsx`, `web/src/pages/TourPlans.tsx`, `web/src/pages/Dashboard.tsx`,
`web/vite.config.ts`
**Mobile (edited):** `mobile/lib/services/api_client.dart`,
`mobile/lib/services/demo_api.dart`, `mobile/lib/services/device_trust.dart`,
`mobile/lib/state/app_state.dart`, `mobile/lib/models/seed_data.dart`,
`mobile/lib/screens/login_screen.dart`, `mobile/lib/config/app_config.dart`,
`mobile/android/app/src/main/AndroidManifest.xml`,
`mobile/test/core_test.dart`

**End state:** audit backend server stopped; dev DB reset to a clean migrated state
(Beta test tenant removed; next dev server start re-seeds Nova Pharma). No servers
left running on ports 3000/4173. Nothing published or deployed. Nothing pushed to
GitHub — all fixes are local, awaiting the user's approval to push.

---

## 9. Addendum — reviewer findings received after the first pass

Two focused reviewer subagents (dependencies/secrets, mobile) completed after the
first version of this report. Their findings were **verified by direct code reads**
before being added here — every file:line below was confirmed in the repo, not taken
on trust. Two of them were fixed in code (M16, M19); the rest are new residual
risks. Counts in the table at the top include this section.

### M13 — CRITICAL — The only GPS implementation is simulated, pinned to the clinic (mobile) — NOT FIXED
- **Files:** `mobile/lib/services/location_service.dart:31-65`
  (`SimulatedLocationService._readingAt` returns the clinic's coordinates + ~4 m
  jitter, accuracy 6–14 m, `math.Random(7)`); call sites
  `mobile/lib/screens/home_today.dart:211,227` (start/end day),
  `mobile/lib/screens/visit_flow_screen.dart:68,88` (start/end visit),
  `mobile/lib/screens/doctors_screen.dart:160` (clinic pinning burst).
- **Proof of absence:** no `geolocator`/`location` dependency in `pubspec.yaml`,
  no `ACCESS_FINE_LOCATION`/`ACCESS_COARSE_LOCATION` permission in
  `android/app/src/main/AndroidManifest.xml`, no platform-channel location code
  anywhere. `SimulatedLocationService` is the only `LocationService` implementation
  in the tree. `mockLocation` is always `false` unless the caller explicitly passes
  `simulateMockLocation: true` — and no production call site does.
- **Impact:** every visit trivially passes the 40 m geofence and 30 m accuracy
  check from anywhere in the world, with no phone GPS involved. This defeats the
  product's core purpose (verify the visit really happened at the clinic). Until a
  real location service lands, **no visit record from this app can be trusted as
  evidence that a visit happened** — this supersedes the softer "modified client
  could forge" wording in the first version of this report.
- **Fix required:** real `LocationService` (geolocator, `LocationAccuracy.best`,
  `isMocked` from `Position.isMocked` / `Location.isFromMockProvider`), runtime
  location permission, delete or flag-gate `SimulatedLocationService` so a release
  build cannot compile with it wired in, and server-side re-check of
  geofence/accuracy/mock from raw readings. Needs a real device to verify.

### M15 — HIGH — Offline outbox is unsigned plaintext JSON; queued visits can be edited before sync (mobile) — NOT FIXED
- **Files:** `mobile/lib/services/local_database.dart:55-57,221-228` (outbox:
  `clientId`, `kind`, `payload TEXT` plain JSON; `ConflictAlgorithm.replace` on the
  `clientId` primary key, so a row can be overwritten in place),
  `mobile/lib/services/sync_service.dart:36-80` (replays `item.payload` verbatim
  into `POST /sync`; verdicts keyed only by `clientId`).
- **Impact:** with the plaintext DB (M9) a rooted device or anyone with the DB file
  can change lat/lng, times, duration, doctor or DCR text in a queued visit before
  it syncs, and the server has no way to detect the edit. Also `syncNow()`'s demo
  branch (`app_state.dart:804-816`) deletes every pending outbox row without any
  server verdict and reports the count as 0 — in demo mode unsynced work is
  silently discarded while the UI shows it as synced.
- **Fix required:** sign each outbox payload at enqueue time with the hardware
  device key over a canonical JSON encoding (including a monotonic sequence number
  and the original capture timestamp), verify server-side, reject mismatches;
  store an HMAC/hash-chain for tamper evidence; never delete outbox rows as
  "synced" in demo mode.

### M18 — HIGH — Client fabricates GPS trust fields; signatures cover only an ID string (mobile) — NOT FIXED
- **Files:** `mobile/lib/services/api_client.dart:491-499` (clinic request invents
  a reading: accuracy 10, `mock: false`, current timestamp),
  `mobile/lib/state/app_state.dart:493` (signature binds only
  `visit-start:<clientId>`), `mobile/lib/models/models.dart:269-297`
  (`GpsReading.toJson()` emits client-supplied lat/lng/accuracy/timestamp/mock).
- **Impact:** the per-event signature does not cover readings, times, doctor/clinic
  IDs or DCR content, so a tampered outbox payload (M15) keeps a valid signature.
- **Fix required:** sign the canonical payload (readings + timestamps + IDs) with
  the hardware key (B3) and verify server-side; never synthesise readings — capture
  a real burst or reject the request. Depends on M13 + B3.

### M19 — HIGH — Mobile demo fallback is not build-gated by default; default API URL is cleartext (mobile) — PARTIALLY FIXED
- **Files:** `mobile/lib/state/app_state.dart:186-216` (any non-`UNAUTHORIZED`
  `ApiException`, and any other exception — timeout, DNS, TLS error, 500, captive
  portal — triggered `_DemoFallback` and a full demo login),
  `mobile/lib/config/app_config.dart:8-12` (default API URL
  `http://localhost:3000/api/v1`, plain `package:http`, no pinning, no
  `networkSecurityConfig`).
- **Fix applied:** the fallback is now gated on `AppConfig.demoModeAllowed`
  (`bool.fromEnvironment('DEMO_MODE', defaultValue: true)`). Release builds MUST
  be built with `--dart-define=DEMO_MODE=false`; with the flag off a transport
  failure shows "Server unreachable" and never logs in. Default is `true` so local
  dev keeps working.
- **Residual:** the default API URL is still cleartext `http://localhost:3000`
  (dev only — on a real phone `localhost` is the phone itself, so an unconfigured
  release build cannot reach a server and, with the flag off, cannot log in at
  all, which is fail-closed but not useful). Release builds MUST pass
  `--dart-define=API_URL=https://…`; add `networkSecurityConfig` forbidding
  cleartext and certificate pinning before any production release (see M8).

### M16 — MEDIUM — Silent fallback to fake seed data on any API error, even for a logged-in live user (mobile) — FIXED
- **File:** `mobile/lib/state/app_state.dart:281-335` (`_refreshAll()`).
- **PoC (before fix):** every fetch was try/catch with a seed fallback —
  `_doctors = SeedData.doctors()`, `_plan = SeedData.decemberPlan()`,
  `_visits = SeedData.visitHistory()` (2 "Verified" + 1 Flagged),
  `_notifications = SeedData.notifications()`. A live user whose API call failed
  (including a MITM/TLS failure) was shown fabricated doctors, a fabricated tour
  plan and fabricated "Verified" history with no clear indication it was fake.
- **Fix:** seed fallbacks now apply only when `_demoMode` is true; in live mode a
  failed fetch keeps the previous value instead of inventing records.

### M17 — MEDIUM — Integrity is checked only at Start Day / Start Visit (mobile) — NOT FIXED
- **Files:** `mobile/lib/state/app_state.dart:152-184,339-343,404,452-460,577`,
  `mobile/lib/main.dart:40-47`.
- **Detail:** `runIntegrityCheck()` runs only in `startDay()` and `startVisit()`,
  never at login, app launch, `endDay()`, `endVisit()`, DCR submit, clinic
  request or sync. The "manager notified on third failure" is a local-only
  `AppNotification` insert — no server call. `unblockAfterFix()` is a public
  setter that clears the block flag.
- **Fix required:** check at login and app start, re-check before every
  trust-sensitive action, send the failure (device id, reason, timestamp) to the
  server on the first failure. Moot until native checks exist (M10).

### M14 — MEDIUM — Release build is signed with debug keys and ships the example application ID (mobile) — NOT FIXED
- **Files:** `mobile/android/app/build.gradle.kts:19,36`
  (`applicationId = "com.example.mrep_mobile"`; release
  `signingConfig = signingConfigs.getByName("debug")` — "Signing with the debug
  keys for now, so `flutter run --release` works."),
  `mobile/android/app/src/main/AndroidManifest.xml:3`.
- **Impact:** the debug keystore is public/known; anyone can build a
  byte-identical-package app signed with the same debug key, breaking update trust
  and Play Store signing guarantees; `com.example.*` is not a real, ownable
  package identity.
- **Fix required:** dedicated release keystore (outside the repo, in CI secrets),
  `signingConfigs.release`, a real application ID, R8/minification +
  `shrinkResources` for release. Do this before any release build is distributed.

### D2 — MEDIUM — Committed dev credentials in `docker-compose.yml` — NOT FIXED (deployment action)
- **Files:** `docker-compose.yml:13` (`POSTGRES_PASSWORD: mrep_dev_only`),
  `:44` (`JWT_SECRET: dev_only_change_me`), `:45` (`SEED_ON_START: "true"`).
  The file is tracked in git and in the GitHub sync list.
- **Detail:** low risk while local-only, but the values must never be reused in
  staging/prod. Note `JWT_SECRET` is dead config — no occurrence of `JWT_SECRET`
  exists in `backend/src/` (code uses `JWT_ACCESS_SECRET`/`JWT_REFRESH_SECRET`).
  `sdkproxy.sh` also writes proxy options (including password) to `/tmp/sdkproxy.env`,
  and `localproxy.py` holds a base64 proxy `Authorization` in memory — not
  committed, but a world-readable `/tmp` file on a shared VM.
- **Fix required before any shared/staging use:** move both passwords to env vars
  with no committed defaults, rotate them, set `SEED_ON_START=false` outside dev,
  and delete the dead `JWT_SECRET` line. Not rotated unilaterally here — rotating
  them would break the local compose setup without the user present.

### Addendum verification note
- Mobile re-test after the M16 + M19 fixes: `flutter analyze` 0 errors / 0 warnings /
  28 info; `flutter test` **28/28** (27 offline + 1 live-API against a briefly
  restarted backend; server stopped and DB reset again afterwards).
- The dependencies reviewer also confirmed: no `AKIA…`, `AIza…`, `ghp_…`, `sk-…` or
  private-key material in source; `.env.local` is gitignored and was never
  committed; both `.env.example` files contain placeholders only; no `*.jks`,
  `*.keystore`, `*.pem`, `*.p12`, `google-services.json` or `GoogleService-Info.plist`
  in the repo. Backend transitive versions checked against known advisories were
  the fixed versions for their CVEs (express 4.22.1, qs 6.14.4, send 0.19.2,
  cookie 0.7.2, form-data 4.0.7, multer 2.0.2, validator 13.15.35, micromatch
  4.0.8, brace-expansion 1.1.22, cross-spawn 7.1.2, @babel/helpers 7.29.17,
  semver 6.3.2); web vite 5.4.21 includes the CVE-2025-30208 and CVE-2025-46565
  fixes. `npm audit` itself remains blocked by VM egress policy — re-run it
  outside this VM before production.
