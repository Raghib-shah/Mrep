# M-REP — Code-Only Security Hardening Report

Date: 2026-12-12. User approved: "Han, code wali hardening karo".
No paid accounts are available, so this is everything that can be done
in code for free. **Nothing was pushed to GitHub and nothing was
published** — all changes and both APKs are local only.

## Honest verdict first

Code running on a phone the attacker controls can be lied to. This
hardening stops casual attacks — common root/jailbreak, emulators,
common hooking tools, an app re-signed with a different key, naive GPS
spoofing, and impossible-travel fabrication. It does **not** stop:

- a rooted device that hides root (Magisk + Shamiko/Zygisk denylist)
  and lies to every check below;
- a repackaged app that also removes these checks;
- a good SDR GPS signal spoofer (fake satellite signal), especially on
  a phone that yields no network position to cross-check against.

Those need Play Integrity (Android) / App Attest (iOS) verified
server-side, plus hardware-backed device keys with server-side
signature verification. That needs a Play Console account ($25 once)
and an Apple Developer account ($99/yr) — still outstanding.

## 1. Root / jailbreak / emulator / tamper detection (launch gate)

- Added `safe_device: ^1.4.1` (installed and verified with
  `flutter pub get` + analyze on Flutter 3.50.3 / Dart 3.14.3).
- New `mobile/lib/services/device_hardening.dart`:
  `DeviceHardeningService` seam (tests inject fakes),
  `SafeDeviceHardeningService` production implementation.
- Integrated into the existing app-open gate
  (`location_gate.dart` + `location_gate_screen.dart`, same
  non-dismissible full-screen pattern, re-checked on every resume).
  New blocking verdicts in **live mode**: `rootedDevice`,
  `emulatorDevice`, `tamperedApp`, `hookDetected`,
  `networkMismatch`.
- **Demo mode never hard-blocks** on these verdicts. At launch the mode
  is not known yet, so the launch check runs with live rules and the
  demo exemption applies to re-checks after a demo login — exactly
  like the existing mock-location verdict. Consequence: a rooted phone
  or emulator cannot reach the login screen to enter demo mode either.
- Developer mode / USB debugging alone do **not** block (common and
  legitimate; mock location itself is already blocked).
- Debugger attached blocks only in release builds (`kReleaseMode`) —
  debug/profile builds are expected to have a debugger.
- Frida/Xposed/LSPosed: native traces in `MainActivity.kt`
  (`mrep/security` channel) — Xposed/LSPosed/Substrate bridge classes
  loaded in-process, `frida`/`xposed`/`lsposed`/`substrate` in
  `/proc/self/maps`, common Frida server paths. Only positive traces
  count; absence proves nothing.
- Known package limit: `safe_device` getters fail open internally
  (return false on platform-channel error). The native channel signals
  are a second, independent line; neither is proof.

## 2. Signature self-check (repackaged-app detection)

- Native channel returns the signing certificate's SHA-256
  (PackageManager `GET_SIGNING_CERTIFICATES`, API 28+, fallback
  `GET_SIGNATURES`).
- Expected hash is baked in at build time
  (`EXPECTED_SIGNING_SHA256` dart-define in `device_hardening.dart`;
  comma-separated list accepted). Default is this workspace's debug
  keystore hash, so both APKs below pass their own check — verified
  with `apksigner`: signer SHA-256
  `18831267be11dc53df20ed23c1b11994401491179a6e3b4c8aaebf4668e690a7`
  matches the baked-in default.
- Mismatch = blocking "App was modified" screen (live mode).
- iOS has no equivalent self-signature check: signature is null there
  and never blocks on absence. Anyone building on another machine has
  a different debug keystore and must pass their own hash.
- Release keystore update (exact steps in `device_hardening.dart`):

  ```sh
  keytool -list -v -keystore release.jks -alias <alias>   # copy SHA256
  flutter build apk --release --obfuscate \
    --split-debug-info=build/symbols \
    --extra-gen-snapshot-options=--strip \
    --dart-define=EXPECTED_SIGNING_SHA256=<sha256-hex-no-colons> \
    --dart-define=DEMO_MODE=false \
    --dart-define=API_URL=https://your-server/api/v1
  ```

## 3. Obfuscation — which APK is which

Obfuscation is not available for debug builds, so two APKs were built:

| APK | What it is | Size | SHA-1 |
|---|---|---|---|
| `mobile/build/app/outputs/flutter-apk/app-debug.apk` | **Install/test this one.** Debug build, demo mode on, all hardening checks active, not obfuscated | 224,028,487 bytes (~213.7 MiB) | `4472db161dd397a2d943011bc1173ef17c7690b4` |
| `mobile/build/app/outputs/flutter-apk/app-release.apk` | Obfuscated (`--obfuscate --split-debug-info=build/symbols --extra-gen-snapshot-options=--strip`), `DEMO_MODE=false`, **still debug-signed** (audit M14 — real release signing needs the release keystore). No demo login; needs a real server via `API_URL` | 50,497,618 bytes (~48.2 MiB) | `114eec8064080e727eb23a15fbfde64d2a014429` |

- Symbol files are in `mobile/build/symbols/` (3 ABI files), kept
  locally only — `build/` is gitignored; symbols were not published
  or committed. Keep them: without them, obfuscated crash stacks
  cannot be de-obfuscated.
- Verified: no DWARF debug sections in the release `libapp.so`;
  location permissions present; signer hash matches the baked-in
  expected hash in both APKs.
- Obfuscation renames Dart symbols; UI strings remain readable in the
  binary (normal — strings are not secrets).

## 4. Cell/Wi-Fi cross-check (GPS-spoofing tripwire)

- Native channel returns one Android `NETWORK_PROVIDER`
  (cell/Wi-Fi) position: fresh fix (API 30+ `getCurrentLocation`,
  5 s timeout), else last-known ≤10 min old, else null.
- `GeolocatorLocationService` attaches it to every GPS reading
  (burst + single) when fresh (≤10 min from the GPS fix; stale network
  fixes are dropped — the user may legitimately have travelled).
- `GpsReading` carries `networkLat/Lng/Accuracy/Timestamp/Mock` in the
  payload (live + offline outbox + sync). **Missing network position
  never blocks** (indoors it is often absent; iOS returns null).
- Positive disagreement only: GPS-vs-network distance beyond
  1 km + both accuracy radii = `networkMismatch`.
  - Client: launch gate blocks (`networkMismatch` screen); visit
    start with mismatch is recorded **Flagged** (never Verified) like
    mock location; visit end adds a Flagged reason.
  - Server: `VerificationService.networkMismatchReason()` recomputes
    the distance from raw coordinates (client claims ignored) and
    flags visits and attendance with `NETWORK_LOCATION_MISMATCH`;
    malformed network fields are rejected by reading validation.
- Not verified on a real phone (no device/KVM emulator here):
  network-provider behaviour, fix latency and accuracy radii need a
  real-device check. Unit tests use fakes behind the adapter seam.

## 5. Server-side anomaly checks (impossible travel)

- Threshold tightened 200 → **150 km/h** sustained between consecutive
  field points; same-timestamp points >0.5 km apart also flag; a
  future previous point never counts.
- Previous point (`backend/src/common/anomaly.ts`) is now the latest
  consecutive field event for the same user — visit start/end **and**
  attendance start/end — strictly before the event being judged (was:
  only the last VERIFIED visit's first reading).
- Applies to visit judgement (live end + sync), attendance start-day
  (live + sync) and end-day. Verdict is **FLAGGED** with reason code
  `IMPOSSIBLE_TRAVEL: … (> 150 km/h)`, never silently verified.
- Manager visibility: visit reasons (existing), attendance
  `anomalyReasons` (new column, migration
  `003_attendance_anomaly.sql`, idempotent; reset script updated),
  audit-log entries, and manager notifications
  (`FLAGGED_ATTENDANCE` / `FLAGGED_VISIT`).
- Business rules unchanged: 40 m geofence, 30 m accuracy, 5-min
  visit, offline Provisional, server-side final verification, no
  self-approval.

## 6. Tests — all green

- Mobile: `flutter test` **66/66 PASS** (was 54; +12 new in
  `test/hardening_test.dart`: rooted/emulator/signature/hook block
  live mode, demo exemption, developer-mode does not block,
  network disagreement blocks / agreement passes / missing never
  blocks / stale dropped, payload round-trip). Run against a live
  in-memory backend so the live-API test passes too.
- Mobile: `flutter analyze` **0 errors, 0 warnings**, 29 info
  (pre-existing deprecation notices).
- Backend: build PASS, `npm test` **96/96 PASS** (was 88; +8 new:
  network mismatch flag/agree/missing/mocked/malformed, impossible
  travel >150 incl. the 160 km/h band the old 200 threshold missed,
  attendance travel+network flag, previous-field-point selection).
- Backend: `test:pg` **7/7 PASS** (PostgreSQL 16 + PostGIS had been
  lost in a VM replacement; reinstalled, cluster started, dev DB
  reset with migrations 001+002+003).
- Build environment note: the egress proxy CA had rotated; the JDK
  truststore (`~/.jdk17`) was updated with the current
  `/etc/ssl/certs/hatch-egress-ca.pem`, after which Gradle could
  download safe_device's AGP artifact. `flutter doctor
  --android-licenses`: all licenses accepted.

## 7. Files changed (local only, NOT pushed)

Mobile: `pubspec.yaml`/`pubspec.lock` (safe_device 1.4.1), new
`lib/services/device_hardening.dart`, `lib/services/location_gate.dart`,
`lib/screens/location_gate_screen.dart`,
`lib/services/geolocator_location_service.dart`,
`lib/models/models.dart`, `lib/services/location_service.dart`
(150 km/h mirror), `lib/state/app_state.dart`,
`android/.../MainActivity.kt` (security channel), new
`test/hardening_test.dart`.

Backend: new `src/common/anomaly.ts`,
`src/verification/verification.service.ts`,
`src/visits/visits.controller.ts`,
`src/attendance/attendance.controller.ts`,
`src/sync/sync.controller.ts`, `src/store/types.ts`,
`src/store/pg-store.ts`, new `migrations/003_attendance_anomaly.sql`,
`scripts/reset-dev-db.sh`, `test/verification.spec.ts`.

## 8. Residual limits (plain words)

1. Rooted phone that hides root (Magisk/Shamiko) can lie to every
   check here. Needs Play Integrity / App Attest.
2. Repackaged app that also removes the checks passes the signature
   self-check by construction. Needs Play Integrity app-recognition +
   server-side signature verification with hardware-backed keys.
3. SDR GPS spoofing: only caught when a network position exists and
   disagrees. No network fix = no cross-check.
4. iOS: no signature self-check, no network cross-check; jailbreak
   detection is safe_device-only. Needs App Attest.
5. safe_device fails open on platform-channel errors.
6. Release APK is still debug-signed (M14) and package name is still
   `com.example.mrep_mobile` — real keystore + rebrand before any
   store release, and pass the release hash via
   `EXPECTED_SIGNING_SHA256` or the app will block itself.
7. Nothing here was verified on a real phone. Real-device checks
   still needed: rooted/emulator blocking, Fake GPS + network
   cross-check behaviour, permission prompts, fix times.
