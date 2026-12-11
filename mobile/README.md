# M-REP Mobile (Flutter)

Offline-first field-sales app for Medical Representatives. Part of the M-REP
multi-tenant SaaS (see `../docs/CONTRACT.md` — the shared contract — and
`../docs/DESIGN.md` for the design tokens used here).

## What it is

- **Stack:** Flutter (Dart, null-safe), `provider` state, SQLite (`sqflite`)
  + outbox queue, `http` typed API client, `google_fonts` Inter.
- **Trust model (SRS §11, arch §7):** the server makes every final decision.
  The phone runs early checks for good UX and can **never** mark its own
  visit Verified. Offline visits are **Provisional** until the server judges
  them on sync (OFF-6). A mock-location visit is **Flagged, never Verified**
  (SEC-4) — including in demo mode.

## Screens / flows

| Screen | What it does |
|---|---|
| Login | Login ID + password; forced password change on first login (ACC-6); 5-attempt lockout note |
| Today | Today's visits with time slots + status, attendance status, pending DCRs, Start Day / End Day, active-visit banner |
| Visit flow | Pick planned doctor → 10–15 s GPS capture → geofence check (40 m / 30 m, honest distance messaging) → live timer → DCR form (summary, products, samples, feedback, follow-up, outcome) → End Visit with re-check; Request Review path after repeated GPS failures (OPS-9) |
| Doctors | List + detail + visit history; request new doctor/clinic with 15 s pin capture (LOC-1) |
| Tour Plan | December 2026 month list grouped by date; class targets A=4, B=2, C=1 per month |
| Sync status | Every record shows Saved / Syncing / Synced; Sync now; 24 h offline prompt (OFF-8); server-plan-wins conflict notice (OFF-9) |
| Profile / Device | Device approval state, device key, attestation, policy version, duty window, geofence values |
| Integrity block | Full-screen block with fix guidance (SEC-1), Check Again (SEC-2), manager notified on 3rd attempt (SEC-3) |
| Battery & diagnostics | Battery-level tracking policy (TRK-7), tracking mode, API/storage info |
| First-run setup | Battery-optimisation steps for Xiaomi, Oppo, Vivo, Infinix, Tecno, Samsung (TRK-8) + prominent tracking disclosure (TRK-11) |

## Offline-first

Every action is saved to SQLite + the outbox **first**, then synced in the
background with retry, in insertion order. Every record carries a
client-generated UUID (`clientId`) so retries never duplicate (OFF-3).
`POST /sync` returns per-record verdicts; the UI applies a `verified`
verdict only when the server says so.

## Demo mode

When the API at `API_URL` is unreachable, the app falls back to the
CONTRACT.md seed tenant (Nova Pharma; `mr.ali` / `Mr@123`, `mr.sara` /
`Mr@123`, `mr.bilal` / `Mr@123`) and shows a **Demo mode** badge in the app
bar. GPS is simulated at the clinic so the visit flow can be tried
end-to-end. A fake-location attempt in demo is still Flagged, never Verified.

## Run

```sh
cd mobile
flutter pub get
# against a local backend (default http://localhost:3000/api/v1):
flutter run --dart-define=API_URL=http://localhost:3000/api/v1
# or Android emulator (backend on host):
flutter run --dart-define=API_URL=http://10.0.2.2:3000/api/v1
```

## Verify

```sh
flutter analyze        # must be clean
flutter test           # core + widget tests
dart analyze lib/utils lib/services/location_service.dart lib/services/sync_service.dart
```

Pure-Dart logic (`lib/utils/`, `lib/services/location_service.dart`,
`lib/services/sync_service.dart`) is covered by `test/core_test.dart`:
geofence boundaries (40 m / 30 m), mock-location rejection, best-reading
selection, impossible-travel detection, duty-window/grace maths, login /
password / DCR validation, sync-queue idempotency, and the seed-data
contract. `test/widget_test.dart` covers login validation, the demo login,
and the status/sync chips.

## Provider stubs (explicit interfaces, real impls later)

| Concern | Interface | Stub (current) | Real implementation |
|---|---|---|---|
| Device key | `DeviceKeyService` | `StubDeviceKeyService` (in-memory key, demo signature) | Android Keystore / iOS Secure Enclave via platform channels |
| Attestation | `AttestationService` | `StubAttestationService` (demo token) | Play Integrity / App Attest |
| Integrity | `IntegrityService` | `StubIntegrityService` (clean unless forced) | Mock-flag / emulator / root / hook detection via platform channels |
| Location | `LocationService` | `SimulatedLocationService` (demo) | geolocator / platform channels, 10–15 s bursts |

Stub implementations are labelled in code and in the Profile screen. They
must be replaced by platform-channel implementations before a pilot on real
devices; the screens and `AppState` depend only on the interfaces, so the
swap touches no UI code.

## What is NOT done (and why)

- **No Flutter build / `flutter analyze` run on this machine:** Flutter is
  not installed here and there is no Android SDK. The Dart SDK standalone
  was installed to run `dart analyze` on the pure-Dart files; run
  `flutter analyze` + `flutter test` on a machine with Flutter before
  release (see Verification notes in the handoff).
- **No real GPS / keystore / attestation:** platform channels need a real
  device build; the interfaces + stubs above are the seam for them.
- **No FCM push:** notifications are in-app seed/local for now; wire FCM /
  APNs behind the same `AppNotification` model when the backend ships.
- **No maps SDK:** clinic pins are shown as coordinates + distance text;
  add a maps provider SDK for the pin map in the doctor-request flow.
- **No photo capture for signboards:** the request flow records the GPS pin
  and address; photo upload goes through `POST /uploads/sign-url` once the
  backend issues signed URLs.
