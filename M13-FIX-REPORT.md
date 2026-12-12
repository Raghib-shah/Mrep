# M-REP — M13 Fix Report (Real GPS)

Date: 2026-12-12. Scope: fix M13 (Critical, SECURITY-AUDIT-REPORT.md §9) — the
app had NO real GPS; the only location implementation was
`SimulatedLocationService`, which returned the clinic's own coordinates from
anywhere in the world. Also fixed the two related High findings that depended
on it: M18 (client fabricated GPS trust fields) and the clinic-pinning
fabrication. All fixes are local only — NOT pushed to GitHub.

## 1. What was wrong

- `mobile/lib/services/location_service.dart` — `SimulatedLocationService`
  was the only `LocationService` in the tree. No geolocator dependency, no
  location permission in the Android manifest, no platform-channel location
  code. Every visit trivially passed the 40 m geofence / 30 m accuracy check.
- `mobile/lib/services/api_client.dart` (`requestClinic`) invented a GPS
  reading (accuracy 10, `mock: false`, "now") for every clinic-pinning
  request — the pinned clinic location, the anchor every later geofence
  check trusts, was a fabricated fix.
- Backend `POST /visits/start` accepted an **empty readings array**: `best`
  was null (geofence/accuracy checks skipped) and `[].some(mock)` is false,
  so a visit could start with NO GPS at all.
- No server-side validation of reading shape/freshness anywhere: any
  lat/lng/accuracy/timestamp the client sent was judged as if real.

## 2. Mobile — real GPS

- `mobile/pubspec.yaml`: added `geolocator: ^13.0.2`.
- `mobile/lib/services/geolocator_location_service.dart` (new):
  - `GeolocatorLocationService implements LocationService` — real device GPS
    via the geolocator plugin (`LocationAccuracy.best` bursts,
    `Position.isMocked` surfaced as `GpsReading.mockLocation`).
  - Fail-closed: service disabled, permission denied / permanently denied,
    or no fix in the capture window all throw a typed `GpsException` with a
    user-facing message. The action (Start Day / Start Visit / End Visit /
    End Day / pinning) fails instead of using fake coordinates.
  - `GeolocatorAdapter` seam so tests inject a fake without platform
    channels; `RealGeolocatorAdapter` uses the non-deprecated
    `locationSettings` API.
  - `resolveLocationService({demoMode, clinic})`: demo mode → simulated
    service (demo data only); live mode → real GPS. No third option, no
    silent fallback.
- Permissions: `ACCESS_FINE_LOCATION` + `ACCESS_COARSE_LOCATION` in
  `android/app/src/main/AndroidManifest.xml`; `NSLocationWhenInUseUsageDescription`
  in `ios/Runner/Info.plist`.
- `mobile/lib/state/app_state.dart`:
  - `locationService({clinic})` resolver; all four flows
    (`startDay`/`endDay`/`startVisit`/`endVisit`) catch `GpsException` and
    fail the action, and use `_bestOrThrow` (an empty burst can never start
    a day/visit).
  - Screens (`home_today.dart`, `visit_flow_screen.dart`,
    `doctors_screen.dart`) now call `state.locationService(...)` instead of
    `SimulatedLocationService()` / `simulatedAtClinic(...)`.
  - M18 (partial): `_signEvent` signs a canonical encoding of the event
    (kind + clientId + every reading's lat/lng/accuracy/timestamp/mock)
    instead of only an ID string. The server does NOT verify signatures yet
    — the device key is a stub (random per install, not a hardware keypair),
    so there is no real public key to verify against. Real verification
    needs Android Keystore / iOS Secure Enclave keys + server-side ECDSA
    verification (still outstanding).
  - `requestClinic(request, {readings})`: the real capture burst travels
    with the request (live call + offline outbox). `sync_service.dart`
    replays the exact stored burst (`GpsReading.fromJson`, new in
    `models.dart`) instead of rebuilding the request from lat/lng.
- `SimulatedLocationService` is now documented demo/test-only; live flows
  cannot reach it (enforced by `resolveLocationService`).

## 3. Backend — server-side enforcement (never trust the client)

`backend/src/verification/verification.service.ts` — new `validateReadings()`:
shape/freshness validation, called everywhere readings are judged.

- Non-empty array (max 60); lat in [-90, 90], lng in [-180, 180]; accuracy
  finite and in (0, 1000] m; `mock` boolean when present; timestamp
  parseable, not > 2 min in the future, not older than the allowed window.
- `verify()`: invalid readings are a hard REJECT (`INVALID_GPS_READINGS`).
  The freshness window is the visit itself (start..end + 10 min), so long
  offline visits synced hours later still validate — readings are judged
  against the EVENT time, never against "now".
- `verify()`: a burst of ≥ 3 readings spanning > 500 m is flagged
  (`IMPLAUSIBLE_GPS_BURST`) — a real 10–15 s capture is taken standing
  still.
- `verifyAttendance()`: invalid readings are REJECTED. Live calls validate
  against server time (15 min window); synced attendance validates against
  the event device time (60 min window).
- `POST /visits/start`: validates readings before the geofence check —
  closes the empty-readings hole (a visit can no longer start with no GPS).
- `POST /attendance/end-day`: validates readings when supplied and rejects
  mocked readings (previously stored with no checks at all).
- `POST /clinics/requests`: validates reading shape/freshness (in addition
  to the existing mock rejection) — the pinned location is the geofence
  anchor, so it gets the same treatment as a visit.
- `POST /sync` (attendance): validates against the event time (60 min).
  Synced visits are judged by `verify()` as before — now with validation.
- Client-claimed trust fields were already ignored server-side (distance /
  accuracy are recomputed from raw readings everywhere); verified again
  during this fix — no endpoint reads a client-supplied `distanceM` /
  `inGeofence` claim.

Deliberately NOT added: an identical-timestamps check. A real burst can
repeat a cached fix timestamp, and a fabricator can vary timestamps by 1 s
for free — it would only produce false rejects.

## 4. Tests

- Backend: build PASS; `npm test` **88/88** (was 76/76; +12 new:
  `test/verification.spec.ts` validation cases + `test/api.spec.ts` live
  endpoint cases — empty readings 400, fabricated readings 400, mocked
  sync visit REJECTED); `test:pg` **7/7**.
- Mobile: `flutter analyze` 0 errors / 0 warnings / 28 info (pre-existing
  deprecation notices, unchanged); `flutter test` **39/39** (was 28/28;
  +11 new in `test/location_service_test.dart`: real-fix mapping, mocked
  fix surfaced + geofence-refused, service-disabled / permission-denied /
  permanently-denied fail-closed, no-fix timeout, resolver demo→simulated /
  live→real, `GpsReading` JSON round-trip).
- Web: build PASS (279.86 kB JS; untouched by this fix).
- Live proof (Postgres-backed backend, real HTTP): empty readings → 400
  `NO_GPS_READINGS`; accuracy 0 + future timestamp → 400
  `INVALID_GPS_READING: accuracy…; GPS_READING_FROM_FUTURE`; mocked
  reading → 400 mock detected; valid reading → 201 `IN_PROGRESS`.

## 5. Debug APK (rebuilt with the fix)

- APK: `mobile/build/app/outputs/flutter-apk/app-debug.apk`
- Size: 183,979,078 bytes (~175.5 MiB; debug build, up from 151.8 MiB —
  geolocator + Play Services location added)
- SHA-1: `31a596d92a5d1853afe9d9437964960124950b07` (matches
  `app-debug.apk.sha1`)
- Package `com.example.mrep_mobile`, v1.0.0, minSdk 24, targetSdk 36.
- Verified in the APK: `ACCESS_FINE_LOCATION` +
  `ACCESS_COARSE_LOCATION` permissions present (`aapt2 dump badging`),
  `play-services-location.properties` present (geolocator's location
  engine).
- Local file only — NOT published, NOT committed to GitHub.
- Demo mode is ON by default in this debug build (`DEMO_MODE` defaults to
  true), so the demo login works without a server. A release build MUST be
  built with `--dart-define=DEMO_MODE=false --dart-define=API_URL=https://…`.

## 6. Residual risk — read this before trusting a visit

1. **A rooted device with a sophisticated mock can still fool client-side
   checks.** `Position.isMocked` catches common mock-location apps, not a
   kernel-level spoofer or a modified OS. What the server CAN catch:
   malformed/stale/impossible readings, mock flags the OS reports, and
   bursts that do not look like a real capture. What it CANNOT prove from
   readings alone: that the coordinates are genuine. That needs Play
   Integrity (Android) / App Attest (iOS) with real accounts and keys, plus
   hardware-backed device keys with server-side signature verification —
   all still outstanding (see SECURITY-AUDIT-REPORT.md §6 / M18).
2. **No real-device verification yet.** The emulator cannot boot in this VM
   (no KVM) and there is no phone here. Real GPS behaviour (permission
   prompts, fix time in the open sky, `isMocked` on a real mock app) is
   verified by code + unit tests with a fake adapter, NOT by running on a
   phone. Install the APK on a real Android phone and check: Start Day
   asks for location permission, a visit starts at the clinic, and a visit
   started away from the clinic is refused.
3. **End-day without readings is still accepted.** End Day validates
   readings when supplied but does not require them (pre-existing
   behaviour kept to avoid breaking the flow). The day was already started
   with a validated fix.
4. **Tracking points** (`POST /sync` tracking) accept mocked points and
   store them as-is. They are background telemetry, not evidence, and are
   never used by the verification engine — noted, not changed.
5. **Demo mode is fail-open by default in debug builds.** `DEMO_MODE`
   defaults to true so local dev/demo keeps working; release builds must
   pass `--dart-define=DEMO_MODE=false` (see §5).
