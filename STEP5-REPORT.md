# M-REP — Step 5 Report: Real Providers Behind the Stub Interfaces

Date: 2026-12-11 (UTC). Scope: Step 5 ONLY — wire real providers behind
the stub interfaces where possible WITHOUT keys, and document exactly
what still needs keys/accounts. No Flutter work (Step 3 blocked), no
end-to-end/APK (Step 4), no GitHub push, no publish/deploy anywhere.
No business rules, geofence/accuracy/duration defaults, verification
engine, RLS, or UI changed — except the small wiring/config changes
listed in §3. No real credentials were used or invented; no paid service
was called.

## Result: PASS — real clients implemented and tested; 2 of 5 providers fully usable once configured, 3 blocked on missing pieces that are NOT keys

- `npm run build` (backend, TypeScript strict) — PASS, zero errors.
- `npm test` (backend) — **56 passed / 0 failed** (39 before Step 5 + 17 new provider tests, 5 suites).
- Web `npm run build` — PASS (53 modules, 268 KB JS) after the Maps wiring.
- Live smoke test — PASS (see §5): default env → all providers `stub`,
  uploads return the stub URL; with fake S3 env vars → health shows
  `storage: s3 (ready)` and `/uploads/sign-url` returns a real SigV4
  presigned PUT URL. No AWS call was made (presigning is local crypto).

## 1. Audit — every Stub* provider, where it is used, what it needs

| # | Provider | Where it is used | What it did as a stub | What it needs to be real |
|---|---|---|---|---|
| 1 | Push — FCM / APNs | `NotificationsService.create()` on every in-app notification (`src/notifications/notifications.service.ts`) | Logged `[STUB FCM/APNs] … not actually sent`, returned `delivered: false` | Firebase project + service-account JSON + **an FCM device token per user — which does not exist anywhere in the API or DB** (see §2) |
| 2 | OTP — SMS / WhatsApp | **Nowhere.** `StubOtpService` is registered in `AppModule` but no auth endpoint calls it — the v1.0 auth flow has no OTP step (SRS ACC-5 says OTP is required "when enabled") | Logged the code, returned `sent: false` | Twilio account (SID + auth token + sender number) + an OTP challenge wired into first login / recovery |
| 3 | Attestation — Play Integrity / App Attest | `DevicesController.register()` — every device registration | Passed only the demo token `stub-valid` | Android: Google Play Console app + service account with Play Integrity role + Android package name. iOS: a proper App Attest server verifier (CBOR + x5c) — not a key alone |
| 4 | Object storage — S3 | `UploadsController POST /uploads/sign-url` (signboard photos) | Returned a fake URL `https://stub-storage.local/…?signature=stub` | S3-compatible endpoint + bucket + access key + secret key |
| 5 | Maps | Web: CSS placeholder in `DoctorsClinics.tsx`. Mobile: coordinates only (Flutter untouched in Step 5) | Placeholder grid + pin + geofence circle | Google Maps API key (web) / `google_maps_flutter` + keys in AndroidManifest + Info.plist (mobile, Step 3/4) |
| — | Mobile device key / integrity | `mobile/lib/services/device_trust.dart` (`StubDeviceKeyService`, `StubAttestationService`, `StubIntegrityService`) | In-memory key, demo signature, demo attestation token, "clean" integrity | Native modules via platform channels (Android Keystore / Secure Enclave, Play Integrity / App Attest SDKs, mock/root/emulator detection) — Step 3/4 work, Flutter untouched here |

## 2. What was implemented (real clients, env-driven, stub = default)

All in `backend/src/providers/` (new, ~940 lines incl. tests). No new
npm dependencies — Node built-ins (`https`, `crypto`) + `jsonwebtoken`
(already a dependency). No provider makes a network call at startup or
without its full config; the factory (`factory.ts`) selects the real
client only when every required env var is present.

| Provider | Real client | Status |
|---|---|---|
| Push | `fcm.provider.ts` — **FCM HTTP v1** (`FcmNotificationProvider`). Service-account JWT → OAuth2 token (`google-auth.ts`, cached, RS256), POST to `fcm.googleapis.com/v1/projects/{id}/messages:send` with notification + Android HIGH priority + APNs sound. | **Ready, but delivery blocked** — there is no FCM device token stored for any user (no `pushToken` field in the API, the `Device` type, or the DB). With config set, the provider honestly returns `delivered: false, provider: 'fcm-no-device-token'` and makes NO call. Adding token registration (`POST /devices/:id/push-token` + a `push_token` column) is a small Step 4/6 change; after that, delivery works with no change to this class. APNs needs no server code — the APNs key (.p8) is uploaded in Firebase Console → Cloud Messaging → Apple app config. |
| OTP | `twilio.provider.ts` — **Twilio Messages API** (`TwilioOtpProvider`). HTTPS POST with Basic auth; SMS, or WhatsApp when `OTP_PROVIDER=whatsapp` (`whatsapp:`-prefixed To/From). 201 = sent, anything else = failure (never reported as sent). | **Ready, but nothing calls it** — no auth endpoint has an OTP step yet. Wiring an OTP challenge into first login / recovery is Step 6 work, not a provider change. Exercised by unit tests only. |
| Attestation (Android) | `play-integrity.provider.ts` — **Google Play Integrity API** (`PlayIntegrityAttestationProvider`). `decodeIntegrityToken`, then accepts ONLY when Google reports package match + `MEETS_DEVICE_INTEGRITY` + `PLAY_RECOGNIZED`. Stub/demo tokens are rejected locally without calling Google (fail-closed). | **Ready** — needs Play Console app + service account + package name (checklist §6). |
| Attestation (iOS) | — | **NOT implemented, by design.** Correct App Attest server verification needs CBOR parsing + x5c chain validation against Apple's root. A half-built version would be a security hole. iOS stays on the stub (passes only `stub-valid` in dev). Needs a proper verifier library in Step 6. |
| Storage | `storage.provider.ts` — **S3-compatible SigV4 presigned PUT** (`S3StorageProvider`). Real AWS Signature v4, 900 s expiry, path-style or virtual-hosted. Works with AWS S3, MinIO, Wasabi, DigitalOcean Spaces. | **Ready and verified end-to-end** (§5 smoke test). The only provider that is fully usable the moment its env vars are set. |
| Maps (web) | `web/src/api/maps.ts` + `DoctorsClinics.tsx` — Google Maps JS API loader. No key → `loadGoogleMaps()` returns false immediately, placeholder stays, no request to Google. With a key → live map with pin + geofence circle. | **Ready** — needs only the browser API key (§6). |
| Maps / device trust (mobile) | — | **Not touched.** Flutter is blocked in Step 3; mobile needs `google_maps_flutter` + native keystore/attestation/integrity modules in Step 3/4. |

Shared helper: `google-auth.ts` — service-account JSON (file path or
JSON string) → signed JWT → OAuth2 access token, cached until 60 s
before expiry. Used by FCM and Play Integrity. A configured-but-broken
credential throws loudly at startup instead of silently falling back
to the stub.

Wiring: `AppModule` now provides `NOTIFICATION_PROVIDER` /
`OTP_PROVIDER` / `ATTESTATION_PROVIDER` / `STORAGE_PROVIDER` tokens
from `createProviders()`; `NotificationsService`, `DevicesController`
and `UploadsController` inject the interfaces instead of the concrete
stub classes. `GET /api/v1/health` now reports `providers: { push,
otp, attestationAndroid, attestationIos, storage }` so the live state
is always visible. The one user-facing change: device-registration
failure now returns the provider's detail
(`Device attestation failed. … (detail)`) instead of the hardcoded
stub message.

## 3. Files changed

| File | Change |
|---|---|
| `backend/src/providers/google-auth.ts` (new) | Service-account loader + JWT→OAuth2 token provider, injectable transport |
| `backend/src/providers/fcm.provider.ts` (new) | FCM HTTP v1 client |
| `backend/src/providers/twilio.provider.ts` (new) | Twilio SMS/WhatsApp OTP client |
| `backend/src/providers/play-integrity.provider.ts` (new) | Play Integrity verifier (Android); iOS explicitly not implemented |
| `backend/src/providers/storage.provider.ts` (new) | `StorageProvider` interface + `StubStorageProvider` + `S3StorageProvider` (SigV4) |
| `backend/src/providers/factory.ts` (new) | `createProviders()` + `providerStatus()` — stub-vs-real selection, all env-driven |
| `backend/src/providers/providers.spec.ts` (new, 17 tests) | Factory selection, S3 presign determinism, Twilio/FCM/Play Integrity request shapes via fake transports, Google token exchange + caching, stub behaviour preserved |
| `backend/src/app.module.ts` | Provider tokens via factory; stub classes kept registered |
| `backend/src/notifications/notifications.service.ts` | Injects `NOTIFICATION_PROVIDER` interface instead of the stub class |
| `backend/src/devices/devices.controller.ts` | Injects `ATTESTATION_PROVIDER` interface; attestation failure message now uses the provider detail |
| `backend/src/uploads/uploads.controller.ts` | Injects `STORAGE_PROVIDER`; returns real presigned URL when S3 is configured |
| `backend/src/health/health.controller.ts` | Health now includes `providers` status |
| `backend/.env.example` | Full provider section rewritten (legacy `FCM_SERVER_KEY`/`APNS_KEY_ID` removed — the legacy FCM server key is deprecated and is NOT used) |
| `backend/README.md` | Provider section updated to Step 5 |
| `web/src/api/maps.ts` (new) | Google Maps loader + `initClinicMap` (pin + geofence circle) |
| `web/src/pages/DoctorsClinics.tsx` | Live map when `VITE_GOOGLE_MAPS_API_KEY` is set, placeholder otherwise |
| `web/src/index.css` | `.map-live` style (260 px, same card treatment as the placeholder) |
| `web/.env.example` | `VITE_GOOGLE_MAPS_API_KEY` documented |

Not changed: `docs/CONTRACT.md`, migrations, `pg-store.ts`, verification
engine, policy defaults, RLS, any business rule, any mobile file
(Flutter untouched), no GitHub push.

## 4. Test results (all re-run by me, not taken on trust)

| Check | Result |
|---|---|
| Backend `npm run build` (TypeScript strict) | PASS, zero errors (one fix during the step: provider files initially imported the interfaces from `./providers` instead of `../notifications/providers` — fixed, rebuild clean) |
| Backend `npm test` | **56 passed / 0 failed** (5 suites: 39 pre-existing + 17 new provider tests) |
| Web `npm run build` | PASS (53 modules, 268 KB JS) |

New provider tests (`src/providers/providers.spec.ts`, 17 tests — all
with fake transports, zero network): factory selects all stubs with an
empty env; stub attestation still passes only `stub-valid`; S3 presign
is deterministic, well-formed (`X-Amz-Signature` = 64 hex chars) and
changes with the secret; factory selects S3/Twilio/FCM/Play Integrity
only when the full config is present; Twilio SMS + WhatsApp request
shapes (URL, Basic auth, `whatsapp:` prefixes) and non-201 = failure;
FCM message shape + `fcm-no-device-token` makes NO network call;
Play Integrity passes only on Google's full verdict, rejects stub
tokens without calling Google, and never passes iOS; Google token
exchange signs a JWT, exchanges once, caches the token.

The example AWS credentials in the S3 tests (`AKIDEXAMPLE` /
`wJalrXUtnFEMI/...`) are AWS's own published documentation examples,
not real secrets.

## 5. Live smoke test (real server, `node dist/main.js`, Postgres live)

Default env (no provider config):
- `GET /api/v1/health` → `store: postgresql (live)`, `providers: { push: 'stub', otp: 'stub', attestationAndroid: 'stub', attestationIos: 'stub (app-attest server verification not implemented)', storage: 'stub' }`
- Login `super.admin` → 271-char token; `POST /uploads/sign-url` → stub URL, `provider: 'stub'`; `POST /devices/register` with `attestationToken: 'stub-valid'` → PENDING, `provider: 'stub-play-integrity'` (unchanged demo behaviour).

With fake S3 env vars only (no real AWS account, no network call —
presigning is local crypto):
- Health → `storage: 's3 (ready)'`, everything else still `stub`.
- `POST /uploads/sign-url` → real presigned URL `https://s3.ap-south-1.amazonaws.com/mrep-dev/uploads/…?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIDEXAMPLE%2F20261211%2F…&X-Amz-Signature=bf7e29…`, `provider: 's3'`.

Server left stopped (port 3000 free, verified). Postgres left running.

### Pre-existing observation (NOT a Step 5 regression)
During the smoke test, registering a device as `super.admin`
(created a device with `companyId: ''`, because a Super Admin has no
company) made the Postgres flush log `invalid input syntax for type
uuid: ""` — the row was not persisted (`SELECT count(*) FROM devices
WHERE public_key='pk-smoke'` → 0). This predates Step 5: the controller
has always set `companyId: u.companyId ?? ''`, and the flush failure
is logged, never fatal (Step 2 design). It only bites when a
company-less user registers a device — not a real flow (MRs always
have a company). Not fixed here (out of scope for Step 5); it belongs
on the Step 6 hardening list: reject device registration for users
without a company, or store NULL instead of `''`.

## 6. Checklist — exactly what the user still needs to provide

Nothing below is needed to keep developing locally; each item unlocks
one provider. **Never send passwords or keys in chat** — put them in
`backend/.env` / `web/.env` (both gitignored) or the secure vault.

| Provider | Account / key needed | Where to get it | Env vars to set |
|---|---|---|---|
| **Push (FCM)** | Firebase project (free tier is enough for pilot) + service-account JSON with Firebase Cloud Messaging role | Firebase Console → project → Project settings → Service accounts → Generate new private key | `FCM_PROJECT_ID`, `FCM_SERVICE_ACCOUNT_JSON` (file path or the JSON itself). Then ALSO needed before any push can actually deliver: **device-token registration** — the mobile app must send its FCM token to the server (new endpoint + DB column, Step 4/6). Until then FCM is ready but cannot deliver. |
| **Push (APNs / iOS)** | Apple Developer account ($99/year) + APNs key (.p8) | Apple Developer → Certificates, Identifiers & Profiles → Keys → create key with Apple Push Notifications service | None on the server. Upload the .p8 in **Firebase Console → Project settings → Cloud Messaging → Apple app configuration**. iOS push then flows through FCM. |
| **OTP (Twilio)** | Twilio account + a sender phone number (SMS) and/or a WhatsApp sender (WhatsApp Business via Twilio) | twilio.com → Console → Account SID / Auth Token; Phone Numbers → buy/verify a sender number; for WhatsApp, Messaging → WhatsApp senders | `OTP_PROVIDER=twilio` (or `whatsapp`), `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`. Then ALSO needed: an OTP challenge in first login / recovery (Step 6 auth change). |
| **Play Integrity (Android)** | Google Play Console account ($25 one-time) + an app published (at least in internal testing) + a service account with the Play Integrity API role | Play Console → Setup → App integrity → Play Integrity API → link a Google Cloud project → create service account, grant it the Play Integrity role, download JSON | `PLAY_INTEGRITY_PACKAGE_NAME` (e.g. `com.mrep.app` — must match the Flutter app's `applicationId`), `PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON`. |
| **App Attest (iOS)** | Apple Developer account ($99/year) + App ID with App Attest enabled | Apple Developer → Identifiers → App ID → enable App Attest | **No env var yet.** Server verification needs a CBOR/x5c verifier library added in Step 6 — a key alone does not enable it. |
| **Object storage (S3)** | Any S3-compatible account: AWS S3 (pay-as-you-go), or MinIO (self-hosted, free), Wasabi / DigitalOcean Spaces | AWS Console → IAM → access key; or the provider's own console | `S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` (`S3_PATH_STYLE=true` for MinIO-style stores). This one works the moment the vars are set — verified in §5. |
| **Maps (web)** | Google Cloud project + Maps JavaScript API key | Google Cloud Console → APIs & Services → enable Maps JavaScript API → Credentials → create API key | `VITE_GOOGLE_MAPS_API_KEY` in `web/.env`. **Restrict the key** (HTTP referrer + Maps JavaScript API only) — a browser key is visible in page source. |
| **Maps (mobile)** | Same Google Cloud key, with Android/iOS restrictions | Google Cloud Console → same key, add Android app + iOS app restrictions | Android `AndroidManifest.xml` meta-data + iOS `AppDelegate`/Info.plist — native work in Step 3/4, not in this step. |

## 7. What is NOT done (next steps, not started)

- Step 6: pilot gate, final quality report, GitHub push (no push was
  made in this step — all Step 5 changes are local in
  `~/workspace/m-rep/`).
- Still open from this step's findings: FCM device-token registration
  endpoint + `push_token` storage; OTP challenge in auth; App Attest
  server verifier library; Super Admin device-registration edge
  (§5, pre-existing).
- Step 3 (Flutter) and Step 4 (end-to-end + APK) remain blocked as
  before; nothing in this step changes their status.
