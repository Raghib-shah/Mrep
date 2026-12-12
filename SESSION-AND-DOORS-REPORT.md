# M-REP — Persistent Login + Remaining Security Doors Report

Date: 2026-12-12. User requirements: (1) an employee/manager stays logged in until he explicitly logs out; (2) close the remaining code-fixable doors listed after the security audit (M15 offline outbox, signature verification, M9 encrypted local storage, M8 SSL pinning).

**Nothing was pushed to GitHub and nothing was published.** All code changes and the rebuilt debug APK are local only.

## Honest verdict first

The listed doors are now closed in code and covered by tests, including a live cross-client test where Dart-signed payloads were verified by the NestJS backend. This still does **not** make the system “non-hackable”:

- A rooted phone that hides root can lie to client-side checks and may extract/use keys depending on key storage.
- `keyStorage: "hardware"` is client-claimed until Play Integrity / App Attest proves device/app integrity (paid store accounts still outstanding).
- A repackaged app that removes checks, or a good SDR GPS spoofer, remains outside what code alone can prove.
- Android/iOS hardware-key behaviour and the iOS Swift channel were not verified on a real phone / Xcode in this VM.

## 1. Persistent login — how it behaves

- Launch order is unchanged: **location/integrity gate first**, then session restore, then home/login. A restoring splash prevents a login flash.
- Secure storage (`flutter_secure_storage`, Android Keystore / iOS Keychain backed) holds only:
  - rotating refresh token,
  - minimal user JSON,
  - server device id,
  - demo-mode flag.
- Password and access token are **never persisted** (tested).
- Backend rotating refresh-token lifetime increased from 7 days to **180 days** (JWT expiry, stored expiry, and refresh cookie `Max-Age=15552000`). Every refresh rotates the token and the mobile app persists the replacement immediately.
- If a stored session exists, the app goes straight home with the cached user and refreshes silently in the background. App restarts, phone reboots and ordinary offline periods do not force a new login.
- Offline/transport failure at launch keeps the cached session/home and retries later.
- Explicit logout calls the server logout/revoke endpoint best-effort, clears session secure-storage keys, and returns to login.
- Explicit revocation ends the session with a clear login message when refresh returns 401/403, including:
  - refresh token revoked/expired,
  - account suspended/archived/exit-approved,
  - company suspended,
  - device blocked,
  - replacement device approved by a manager (old refresh tokens revoked; first-ever device approval does not log the employee out).
- Change-password clears the stored session and returns to login with a “sign in again” message because the backend revokes refresh tokens on password change.
- Demo sessions persist/restore only when demo mode is allowed by the build.
- Local records are owner-partitioned (`live:<loginId>` / `demo:<loginId>`). A different user logging in wipes the prior user’s local rows; demo rows cannot drain live rows.
- Ordinary logout deliberately does **not** wipe the device identity key or local DB encryption key. Wiping the device key on every logout would break the approved 1-user/1-phone binding and force manager re-approval after every logout. Session keys are cleared; device identity remains bound to the phone.

## 2. Real device key + server signature verification

### Protocol v1

- Device registration sends:
  - `publicKey`: base64 SubjectPublicKeyInfo DER for EC P-256,
  - `keyAlgorithm: "ES256"`,
  - `keyStorage: "hardware" | "software"`.
- Every signed field payload carries `deviceSignature` (base64 raw ECDSA `r||s`, 64 bytes), `signatureVersion: 1`, `signedAt`, and a positive monotonic `sequence`. Legacy `signature` may mirror `deviceSignature`, but the server never trusts it.
- Signed bytes are UTF-8:

  ```text
  mrep-v1
  <KIND>
  <canonical-json>
  ```

- Canonical JSON recursively sorts keys, preserves array order, includes explicit nulls, excludes only top-level `deviceSignature`/`signature`, and includes `signedAt`/`sequence`/`signatureVersion`. Integral numbers canonicalise as integers in both Dart and JavaScript.
- Kinds include attendance start/end, visit start/end/DCR/request-review/planned-review, clinic request, sync attendance/visit/DCR/tracking, and live tracking batch/location-off.

### Mobile key storage

- Android: Keystore EC P-256 alias `mrep_device_key_v1`; StrongBox attempted first on API 28+, then TEE/software Keystore fallback; `SHA256withECDSA`; DER signature converted to raw `r||s`; SPKI public key exported; hardware/software reported from `KeyInfo` where determinable. Kotlin compile was verified before the full APK build, and the final debug APK built successfully.
- iOS: CryptoKit Secure Enclave P-256 where available, encrypted key representation in Keychain (`ThisDeviceOnly`), software P-256 fallback in Keychain. Swift was **not compile-verified** here (no iOS toolchain).
- Desktop/tests/software fallback: pure-Dart P-256 with RFC 6979 deterministic `k`, low-s signatures, private seed only in secure storage. It was verified against a Node/OpenSSL vector. The old stub hash signature is gone from the production path.
- Every outbox row is signed at enqueue with the kind it will be replayed as. Merged attendance/visit payloads are re-signed as the complete merged payload. Live API calls send exactly the signed payload map. DCR, clinic pin, planned review, visit review and tracking are included.

### Backend enforcement

- Registration rejects stub/RSA/P-384/trailing-garbage keys, wrong algorithm and unknown key storage. Approving a legacy pending stub-key device is refused.
- `keyAlgorithm`/`keyStorage` are stored in types, Postgres mapping and idempotent migration `004_device_key_metadata.sql`.
- Signature verification runs before idempotency/duplicate and outside-duty shortcuts. Missing/invalid/tampered signatures and legacy invalid approved keys are rejected live (403) or per-record `REJECTED` in sync — never `DUPLICATE_IGNORED`, `IGNORED_OUTSIDE_DUTY`, or silently verified.
- Applied to live attendance start/end, visit start/end, DCR, clinic request, planned/request review, live tracking batch/location-off, and every sync attendance/visit/DCR/tracking record.
- Manager ending another user’s visit from web remains exempt under existing role + tenant rules; an employee ending their own visit must sign.
- Seed no longer creates approved fake-key devices. Seeded MRs must register a real key and receive manager approval before field actions. Existing local `mrep_dev` legacy approved seed devices will be rejected until replaced; no DB reset was performed.
- `sequence` is signature-covered and validated as a positive integer, but strict server monotonicity is deliberately not enforced: offline retries legitimately resend sequences and sync categories can arrive out of capture order. Replay protection rests on signed payload + clientId idempotency + verification before duplicate shortcuts.

## 3. M15 offline outbox + M9 encrypted local storage

- Local storage now uses field-level **AES-256-GCM** encryption with the key in secure storage. Schema v2 stores one encrypted JSON payload per row; only clientId/kind/attempts/createdAt/owner remain plaintext metadata.
- Existing v1 plaintext `mrep.db` migrates in `onUpgrade`: attendance, visits, DCRs, clinic requests, outbox and meta rows are re-stored encrypted, then plaintext tables are dropped. Migration failure throws loudly instead of silently discarding pending work.
- Tests prove stored DB bytes do not contain known plaintext, ciphertext decrypts correctly, and a real v1 DB file migrates with pending outbox preserved.
- Demo sync no longer drains the queue silently. Live/demo use one verdict path; rows are deleted only on explicit per-record verdicts. A no-verdict row stays pending (tested).
- Residual: field encryption leaves metadata visible (row counts, kinds, timestamps, clientIds, owner partition). SQLCipher would hide more metadata, but field AES-GCM was chosen for testability and to avoid a native-library migration risk in this build.

## 4. M8 SSL pinning (config-gated)

- `AppConfig.apiCertSha256` is supplied at build time:

  ```sh
  flutter build apk --release \
    --dart-define=DEMO_MODE=false \
    --dart-define=API_URL=https://your-server.example/api/v1 \
    --dart-define=API_CERT_SHA256=<base64-or-hex-SPKI-SHA256>
  ```

- Unset pin preserves current debug/demo behaviour.
- Set pin uses an `IOClient` with a no-trusted-roots `SecurityContext` and `badCertificateCallback` accepting only the exact SPKI SHA-256 pin for the API host. Mismatch fails the connection.
- Pin parsing/decision/SPKI extraction are unit-tested.
- Residual: pin-match alone does not check certificate expiry; the pin must be rotated with the server key. A real HTTPS server/certificate is still required before this can be enabled in production.

## 5. Tests — all green

### Backend

- `npm run build`: **PASS**
- `npm test`: **110/110 PASS** (7 suites; was 96)
- `npm run test:pg`: **7/7 PASS**
- New/updated coverage includes canonical-byte pinning, valid/tampered/missing/legacy signatures, sync tampered replay rejected vs exact replay duplicate, tracking signature ordering, registration key validation, manager-end exemption, 180-day refresh, disabled user/company refresh rejection, first vs replacement device approval, and live tracking/location-off signatures.

### Mobile

- `flutter analyze --no-fatal-infos`: **0 errors, 0 warnings, 30 info notices** (pre-existing deprecation/style infos).
- Non-live mobile tests: **87/87 PASS**.
- Live API test against a locally started in-memory backend: **1/1 PASS**. It logs in, registers a real software EC device key, manager-approves it, starts the day with a Dart-signed payload, and syncs a signed tracking point — proving Dart canonicalisation/signing matches backend verification.
- New mobile coverage includes session restore/logout/revoked/offline/change-password/different-user wipe, refresh rotation callbacks, canonical JSON/sign/tamper/wrong-kind/sequence/P-256 vector, AES-GCM ciphertext and DB migration, demo-sync no-discard, and pinning logic.

## 6. Rebuilt debug APK

- Path: `mobile/build/app/outputs/flutter-apk/app-debug.apk`
- Size: **224,512,191 bytes** (~214.1 MiB)
- SHA-1: `43bbcfcdd0013cfcd3faccd91c1ad59d01642768` (matches `app-debug.apk.sha1` and `sha1sum`)
- Package: `com.example.mrep_mobile`, versionName `1.0.0`, versionCode `1`
- minSdk 24, targetSdk 36, compileSdk 36
- Permissions verified in APK: INTERNET, ACCESS_FINE_LOCATION, ACCESS_COARSE_LOCATION
- Signer certificate SHA-256: `18831267be11dc53df20ed23c1b11994401491179a6e3b4c8aaebf4668e690a7` (debug keystore; matches the existing signature self-check default)
- Local file only. **Not published, not committed to GitHub.**

## 7. Files changed

### Backend

New:

- `src/common/device-signature.ts`
- `src/common/session.ts`
- `migrations/004_device_key_metadata.sql`
- `test/device-signature.spec.ts`
- `test/device-signing.ts`

Edited:

- `src/auth/auth.service.ts`
- `src/common/cookies.ts`
- `src/common/errors.ts`
- `src/devices/devices.controller.ts`
- `src/attendance/attendance.controller.ts`
- `src/visits/visits.controller.ts`
- `src/doctors/doctors.controller.ts`
- `src/sync/sync.controller.ts`
- `src/tracking/tracking.controller.ts`
- `src/store/types.ts`
- `src/store/pg-store.ts`
- `src/seed.ts`
- `scripts/reset-dev-db.sh`
- `.env.example`
- `test/api.spec.ts`
- `test/security.spec.ts`
- `test/postgres.spec.ts`
- `test/device-signature.spec.ts`

### Mobile

New:

- `lib/services/secure_store.dart`
- `lib/services/session_store.dart`
- `lib/services/payload_signing.dart`
- `lib/services/p256.dart`
- `lib/services/local_crypto.dart`
- `lib/services/cert_pinning.dart`
- `lib/services/pinned_http_client.dart`
- `lib/services/pinned_http_client_io.dart`
- `lib/services/pinned_http_client_stub.dart`
- `test/security_session_test.dart`

Edited:

- `lib/state/app_state.dart`
- `lib/services/api_client.dart`
- `lib/services/demo_api.dart`
- `lib/services/device_trust.dart`
- `lib/services/local_database.dart`
- `lib/services/sync_service.dart`
- `lib/config/app_config.dart`
- `lib/main.dart`
- `lib/models/models.dart`
- `lib/screens/login_screen.dart`
- `android/app/src/main/kotlin/com/example/mrep_mobile/MainActivity.kt`
- `ios/Runner/AppDelegate.swift`
- `pubspec.yaml` / `pubspec.lock`
- `test/core_test.dart`
- `test/widget_test.dart`
- `test/live_api_test.dart`

Packages added: `cryptography: ^2.9.0`; dev dependency `sqflite_common_ffi: ^2.4.8`.

Note: `dart format` was run over mobile `lib`/`test`, so some already-dirty files also contain formatting-only changes. Prior worktree content was preserved; nothing was pushed.

## 8. Residual limits / still outstanding

1. **Play Integrity / App Attest still outstanding** (Play Console / Apple Developer accounts and real-device verification). Until then, hardware-backing claims and rooted-device hiding cannot be proven server-side.
2. **Real-phone verification still needed**: persistent login across reboot, Android StrongBox/TEE key behaviour, iOS Secure Enclave/Keychain behaviour, location gate + session restore together, encrypted DB migration on an existing install.
3. **iOS Swift channel not compile-verified** in this VM.
4. **Software P-256 fallback is not constant-time** and is reported honestly as `software`; hardware keys are preferred wherever available.
5. **Field-level DB encryption leaves metadata visible.** SQLCipher/full-file encryption would hide more.
6. **SSL pinning is code-ready but not enabled** until a real HTTPS API certificate/SPKI pin exists.
7. **Attestation remains the stub token** in dev; production attestation already fails closed without real Play Integrity configuration.
8. **Release identity still outstanding**: debug signing, `com.example.mrep_mobile`, app label/rebrand, release keystore and `EXPECTED_SIGNING_SHA256` update before store release.
9. **Legacy local DB devices**: existing `mrep_dev` approved seed devices with fake keys are now rejected for field actions until replaced with real registered keys.
