# M-REP — App-Open Location Integrity Gate

Date: 2026-12-12 (UTC). User requirement (verbatim, Roman Urdu): if a fake
location / any location-changing setup is active, the app must catch it AS
SOON AS it opens — whether the backend is reachable or not — show an alert
immediately and NOT let the user proceed until the fake-location setup is
turned off. And if location is OFF when the app opens, the app must offer
to turn location on right there at launch.

## 1. Result

The gate is implemented, tested, and shipped in a rebuilt debug APK.

| Item | Result |
|---|---|
| Debug APK | **BUILT** — `mobile/build/app/outputs/flutter-apk/app-debug.apk` |
| APK size | 160,199,821 bytes (~152.8 MiB) |
| APK SHA-1 | `a43579ff515832643a2bca59c8c8f4f84c303738` (matches `app-debug.apk.sha1`) |
| Package | `com.example.mrep_mobile`, versionName `1.0.0`, versionCode `1` |
| Permissions in APK | `INTERNET`, `ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION` (verified via `aapt2 dump badging`) |
| Flutter tests | **54/54 PASS** (was 39; +12 gate tests, +3 widget tests) |
| Flutter analyze | 0 errors, 0 warnings, 29 info (28 pre-existing + 1 same deprecation notice for the new screen's `material.dart` import, matching every other screen) |
| Backend | Untouched — no backend change was needed (gate is fully client-side) |
| Published / deployed | Nothing. APK is a local file only; no store upload, no public link. Nothing pushed to GitHub. |

## 2. How the gate behaves

Runs at app launch — BEFORE login/home — and again every time the app
returns to the foreground. Fully client-side: no backend, no network.

| Situation at launch / on resume | What the user sees | Can they proceed? |
|---|---|---|
| Location services OFF | "Location is off" screen + **Turn on Location** button (opens system Location settings) + Check Again | **No** — blocked until Location is on |
| Location permission denied | "Location permission needed" + **Allow Location Access** (re-asks permission) + Open App Settings | **No** |
| Permission permanently denied | "Location permission is blocked" + **Open App Settings** (Settings → Apps → M-REP → Permissions → Location) + Check Again | **No** |
| Fake / mock location active (`Position.isMocked`) | "Fake location detected" screen: close/uninstall the fake-GPS app or set Developer options → "Select mock location app" to None, then Check Again | **No** — the app stays on this screen until the mock setup is off |
| Location on but no GPS fix in time | "Could not get a GPS fix" + Check Again (move to open sky) | **No** (fail closed) |
| Clean real fix | Gate passes silently | **Yes** — login screen appears |

Details:

- **Non-dismissible.** The gate is a full screen behind `PopScope(canPop:
  false)` — no back button, no tap-away dialog. It sits above the login
  screen in the root router, so nothing else in the app is reachable while
  it blocks.
- **Resume re-check.** `didChangeAppLifecycleState(resumed)` re-runs the
  gate, so a user who passes the gate and then enables a mock location app
  is blocked again the moment the app comes back to the foreground.
- **No repeated permission popups.** Resume re-checks pass
  `requestPermission: false`, so the system dialog does not appear on
  every return to the app. Launch and explicit Check Again pass `true`.
- **Checking state first.** The initial gate state is `checking`, so the
  login screen never flashes before the verdict.

## 3. Demo mode decision (documented)

At launch the mode is not known yet (demo fallback only happens at login,
when the API is unreachable), so **the launch check always runs with live
rules**. After a demo login, re-checks apply the demo exemption: a mocked
fix or a missing fix does NOT block demo mode (demo deliberately uses
simulated coordinates and has no backend to verify against). Location-off
and permission-denied STILL block in demo mode, so the turn-on prompt the
user asked for appears in both modes.

## 4. What changed (local only, NOT pushed)

New:

- `mobile/lib/services/location_gate.dart` — `LocationGate`,
  `LocationGateResult`, `LocationGateStatus`, `LocationGateAction`. Pure
  logic over the real `GeolocatorLocationService` (never the simulated
  one); settings openers injected as callbacks for testability.
- `mobile/lib/screens/location_gate_screen.dart` — blocking gate screen,
  navy `#0F2A44` + teal `#0D9488`, Inter, same layout as the existing
  integrity block screen.
- `mobile/test/location_gate_test.dart` — 12 tests (see §5).
- `mobile/test/fake_geolocator_adapter.dart` — the fake adapter moved out
  of `location_service_test.dart` so both test files share it.

Edited:

- `mobile/lib/state/app_state.dart` — injectable `GeolocatorAdapter`
  (constructor param, defaults to real); gate state
  (`locationGateStatus` / `locationGateResult` / `locationGatePassed`),
  `runLocationGate({requestPermission})`, `openLocationSettings()`,
  `openAppSettings()`; `locationService()` now passes the injected
  adapter through.
- `mobile/lib/services/geolocator_location_service.dart` — `_ensureReady`
  and `currentReading` accept `requestPermission` (default `true`, so all
  existing callers are unchanged). No behaviour change in visit/day
  flows.
- `mobile/lib/main.dart` — `MRepApp({appState})` for widget tests;
  `_RootState` is now a `WidgetsBindingObserver`: runs the gate on launch
  (post-frame) and re-runs it on every resume; the gate screen is first
  in the root router, ahead of the integrity block and login.
- `mobile/test/widget_test.dart` — 3 new widget tests pumping the real
  `MRepApp` with a fake adapter (mock → gate screen, clean → login,
  location off → turn-on screen).
- `mobile/test/location_service_test.dart` — fake adapter import only.

## 5. Tests

`flutter test` **54/54 PASS** (run against a live in-memory backend so
the live-API test passes too; the backend was stopped afterwards):

- Gate unit tests (12): location-off blocks with the turn-on action;
  mocked fix blocks live mode; clean fix passes; denied permission asks
  once then blocks; denied-then-granted passes; permanently denied
  directs to app settings; no fix blocks live mode; resume re-check
  blocks when mock appears after a clean pass; resume re-check does not
  re-request a denied permission; demo mode skips mock and no-fix
  blocks but still blocks on location-off.
- Widget tests (3 new): mocked fix → "Fake location detected" shown,
  "Sign in" absent; clean fix → login shown; location off → "Location is
  off" + "Turn on Location" shown, "Sign in" absent.
- All 39 pre-existing tests still pass unchanged.

## 6. Build notes

Rebuilt with the APK-REPORT.md §5 setup (android-env.sh, sdkproxy.env,
localproxy.py on 127.0.0.1:8899, `JAVA_TOOL_OPTIONS=
-Djava.net.preferIPv4Stack=true`). `flutter doctor --android-licenses`:
"All SDK package licenses accepted"; Android toolchain ✓ SDK 36.0.0.
Gradle `assembleDebug` took ~125 s (artifacts cached). Proxy and backend
stopped afterwards; no servers left running.

## 7. Honest residual limits

1. **A rooted device with a kernel-level spoofer that hides the mock
   flag can still evade this client-side check.** `Position.isMocked`
   catches the common mock-location apps (Fake GPS etc.) and the
   Developer-options mock selection. It cannot catch a spoofer that
   injects coordinates below the OS mock flag. Stopping that needs Play
   Integrity / App Attest (real accounts/keys) plus hardware-backed
   device keys with server-side signature verification — still
   outstanding. The server re-checks every reading, so the gate is a
   first line of defence, never the verdict.
2. **No "mock provider enabled" signal exists on modern Android** — there
   is no public API to ask whether a mock app is selected before a fix
   is taken. The gate therefore detects mock from a real fix
   (`isMocked`); a mock app that is installed but not currently
   producing fixes is not detected until it does. The screen text tells
   the user exactly what to switch off.
3. **No real-device verification yet.** The gate is verified by unit +
   widget tests with a fake adapter, not by running on a phone (no KVM
   emulator in this VM, no phone here). On a real phone Raghib should
   check: location off → turn-on screen at launch; Fake GPS app on →
   "Fake location detected" at launch and again after enabling it
   mid-session; clean GPS → login appears.
4. **Indoor/slow GPS.** The gate waits up to ~10 s for one fix; a phone
   deep indoors may show "Could not get a GPS fix" and need Check Again
   near a window / open sky. That is fail-closed by design.
