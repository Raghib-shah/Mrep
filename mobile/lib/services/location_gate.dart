import 'package:flutter/foundation.dart' show kReleaseMode;
import 'package:geolocator/geolocator.dart' as geo;

import '../config/app_config.dart';
import '../models/models.dart';
import 'device_hardening.dart';
import 'geolocator_location_service.dart';

/// TESTING ONLY: may the emulator verdict be skipped?
///
/// True ONLY when the developer explicitly built with
/// `--dart-define=ALLOW_EMULATOR=true` AND this is not a release
/// build. A release build ignores the define completely — an
/// emulator always blocks there, no exceptions. Kept as a pure
/// function so the release behaviour is unit-testable (kReleaseMode
/// itself is a compile-time constant tests cannot flip).
bool emulatorBypassAllowed({
  required bool defineValue,
  required bool releaseMode,
}) =>
    defineValue && !releaseMode;

/// App-open location integrity gate (user requirement, 2026-12-12).
///
/// Runs at app launch — BEFORE login/home — and again every time the app
/// returns to the foreground, fully client-side (no backend, no network).
///
/// Live mode blocks on ALL of these:
///   * location services switched off → offer to turn Location on;
///   * location permission denied / permanently denied → ask, or send the
///     user to app settings;
///   * a mocked fix ([geo.Position.isMocked]) → fake location detected,
///     the user cannot proceed until the mock setup is switched off;
///   * no GPS fix in the capture window → cannot verify, try again.
///
/// Demo mode: the gate still requires location services on and permission
/// granted (the user asked for the turn-on prompt at launch), but it does
/// NOT block on a mocked fix or a missing fix — demo mode deliberately
/// uses simulated coordinates and has no backend to verify against. At
/// launch the mode is not known yet, so the launch check always runs
/// with live rules; the demo exemption only applies to re-checks after a
/// demo login (see [AppState.runLocationGate]).
///
/// A rooted device with a kernel-level spoofer that hides the mock flag
/// can still evade this client-side check — that needs Play Integrity /
/// App Attest (real accounts, outstanding). The server re-checks every
/// reading, so the gate is a first line of defence, never the verdict.

/// Gate outcome. Every value except [passed] (and the transient
/// [checking]) blocks the user from reaching login/home.
enum LocationGateStatus {
  checking,
  passed,
  locationOff,
  permissionDenied,
  permissionPermanentlyDenied,
  mockDetected,
  noFix,

  /// HARDENING (2026-12-12): device-integrity verdicts. All block live
  /// mode; none blocks demo mode (see [LocationGate.check]).
  rootedDevice,
  emulatorDevice,
  tamperedApp,
  hookDetected,
  networkMismatch,
}

/// What the primary/secondary button on the gate screen should do.
enum LocationGateAction {
  /// Open the system Location settings.
  openLocationSettings,

  /// Open this app's Settings page (permissions).
  openAppSettings,

  /// Re-run the gate (re-requests permission when it was denied).
  requestPermission,

  /// Re-run the gate.
  checkAgain,

  none,
}

/// One gate verdict: status + the exact words and buttons the screen shows.
class LocationGateResult {
  const LocationGateResult({
    required this.status,
    required this.title,
    required this.message,
    this.primaryLabel,
    this.primaryAction = LocationGateAction.none,
    this.secondaryLabel,
    this.secondaryAction = LocationGateAction.none,
  });

  final LocationGateStatus status;
  final String title;
  final String message;
  final String? primaryLabel;
  final LocationGateAction primaryAction;
  final String? secondaryLabel;
  final LocationGateAction secondaryAction;

  bool get blocks =>
      status != LocationGateStatus.passed &&
      status != LocationGateStatus.checking;

  static const LocationGateResult checking = LocationGateResult(
    status: LocationGateStatus.checking,
    title: 'Checking location…',
    message: 'Verifying that location is on and real before you sign in.',
  );

  static const LocationGateResult passed = LocationGateResult(
    status: LocationGateStatus.passed,
    title: 'Location OK',
    message: 'Location is on and the GPS fix is real.',
  );

  static const LocationGateResult locationOff = LocationGateResult(
    status: LocationGateStatus.locationOff,
    title: 'Location is off',
    message:
        'M-REP needs Location (GPS) turned on to verify your visits at the '
        'clinic. Turn it on, then tap Check Again.',
    primaryLabel: 'Turn on Location',
    primaryAction: LocationGateAction.openLocationSettings,
    secondaryLabel: 'Check Again',
    secondaryAction: LocationGateAction.checkAgain,
  );

  static const LocationGateResult permissionDenied = LocationGateResult(
    status: LocationGateStatus.permissionDenied,
    title: 'Location permission needed',
    message: 'M-REP needs permission to use your location so visits can be '
        'verified at the clinic. Allow location access, then continue.',
    primaryLabel: 'Allow Location Access',
    primaryAction: LocationGateAction.requestPermission,
    secondaryLabel: 'Open App Settings',
    secondaryAction: LocationGateAction.openAppSettings,
  );

  static const LocationGateResult permissionPermanentlyDenied =
      LocationGateResult(
    status: LocationGateStatus.permissionPermanentlyDenied,
    title: 'Location permission is blocked',
    message:
        'Location permission was permanently denied. Open Settings → Apps → '
        'M-REP → Permissions → Location, allow it, then tap Check Again.',
    primaryLabel: 'Open App Settings',
    primaryAction: LocationGateAction.openAppSettings,
    secondaryLabel: 'Check Again',
    secondaryAction: LocationGateAction.checkAgain,
  );

  static const LocationGateResult mockDetected = LocationGateResult(
    status: LocationGateStatus.mockDetected,
    title: 'Fake location detected',
    message: 'This phone is reporting a fake (mock) location. M-REP cannot '
        'continue while any fake-location setup is active — a visit recorded '
        'with fake location can never be trusted.\n\n'
        'Switch it off first: close or uninstall the fake-GPS / mock '
        'location app, or in Developer options set “Select mock location '
        'app” to None. Then tap Check Again.',
    primaryLabel: 'Open Location Settings',
    primaryAction: LocationGateAction.openLocationSettings,
    secondaryLabel: 'Check Again',
    secondaryAction: LocationGateAction.checkAgain,
  );

  static const LocationGateResult noFix = LocationGateResult(
    status: LocationGateStatus.noFix,
    title: 'Could not get a GPS fix',
    message: 'Location is on, but no GPS fix was found in time. Move to open '
        'sky, away from buildings, and tap Check Again.',
    primaryLabel: 'Check Again',
    primaryAction: LocationGateAction.checkAgain,
  );

  static const LocationGateResult rootedDevice = LocationGateResult(
    status: LocationGateStatus.rootedDevice,
    title: 'Rooted phone not allowed',
    message: 'This phone looks rooted (Android) or jailbroken (iPhone). '
        'M-REP cannot verify visits on a rooted phone, because location '
        'and app checks can be faked there.\n\n'
        'Please use a non-rooted phone and contact your manager.',
    primaryLabel: 'Check Again',
    primaryAction: LocationGateAction.checkAgain,
  );

  static const LocationGateResult emulatorDevice = LocationGateResult(
    status: LocationGateStatus.emulatorDevice,
    title: 'Emulator not allowed',
    message: 'This looks like an emulator, not a real phone. Field visits '
        'must be recorded on a real phone.\n\n'
        'Please use a real phone and contact your manager.',
    primaryLabel: 'Check Again',
    primaryAction: LocationGateAction.checkAgain,
  );

  static const LocationGateResult tamperedApp = LocationGateResult(
    status: LocationGateStatus.tamperedApp,
    title: 'App was modified',
    message: 'This copy of M-REP was not signed with the official key — it '
        'may have been modified or repackaged. M-REP cannot continue.\n\n'
        'Uninstall it and install the official app, or contact your '
        'manager.',
    primaryLabel: 'Check Again',
    primaryAction: LocationGateAction.checkAgain,
  );

  static const LocationGateResult hookDetected = LocationGateResult(
    status: LocationGateStatus.hookDetected,
    title: 'Tampering tool detected',
    message: 'A hooking / tampering tool (for example Frida or Xposed) was '
        'detected on this phone. M-REP cannot continue while it is '
        'active.\n\n'
        'Remove it, restart the phone, then tap Check Again. If this '
        'keeps happening, contact your manager.',
    primaryLabel: 'Check Again',
    primaryAction: LocationGateAction.checkAgain,
  );

  static const LocationGateResult networkMismatch = LocationGateResult(
    status: LocationGateStatus.networkMismatch,
    title: 'Location does not match',
    message: 'GPS says one place, but the mobile network / Wi-Fi position '
        'says somewhere far away. This can happen with fake-location '
        'or GPS-spoofing setups, so M-REP cannot continue.\n\n'
        'Switch off any fake-location setup, move to open sky, then '
        'tap Check Again.',
    primaryLabel: 'Open Location Settings',
    primaryAction: LocationGateAction.openLocationSettings,
    secondaryLabel: 'Check Again',
    secondaryAction: LocationGateAction.checkAgain,
  );
}

/// Runs one gate check against real device GPS.
///
/// Takes the real [GeolocatorLocationService] (never the simulated one)
/// plus the two settings openers as injectable callbacks so tests can
/// record them without platform channels. The openers are NOT called by
/// [check] — the screen calls them from the buttons.
class LocationGate {
  LocationGate({
    required GeolocatorLocationService service,
    required this.openLocationSettings,
    required this.openAppSettings,
    DeviceHardeningService? hardening,
    bool? allowEmulatorForTesting,
  })  : _service = service,
        _hardening = hardening ?? SafeDeviceHardeningService(),
        _allowEmulatorForTesting = allowEmulatorForTesting ??
            emulatorBypassAllowed(
              defineValue: AppConfig.allowEmulatorDefine,
              releaseMode: kReleaseMode,
            );

  final GeolocatorLocationService _service;
  final DeviceHardeningService _hardening;

  /// Testing-only emulator bypass (see [emulatorBypassAllowed]).
  /// Injectable for tests; production value comes from the
  /// ALLOW_EMULATOR dart-define and can never be true in release.
  final bool _allowEmulatorForTesting;
  final Future<bool> Function() openLocationSettings;
  final Future<bool> Function() openAppSettings;

  /// Runs the check. [demoMode] skips only the mock / no-fix verdicts
  /// (see the file doc comment); location-off and permission still block.
  /// [requestPermission] controls whether a denied permission is
  /// re-requested: true on launch / explicit Check Again, false on
  /// automatic resume re-checks (so the system dialog does not pop up
  /// on every return to the app).
  Future<LocationGateResult> check({
    required bool demoMode,
    bool requestPermission = true,
  }) async {
    // HARDENING: device-integrity verdicts first, before any GPS work.
    // Live mode blocks on rooted/jailbroken, emulator, a re-signed
    // (repackaged) app, and hooking tools. Demo mode never hard-blocks
    // on these (demo data only, nothing to verify) — but at launch the
    // mode is not known yet, so the launch check runs with live rules
    // and the demo exemption applies to re-checks after a demo login,
    // exactly like the mock-location verdict. Developer mode / USB
    // debugging alone do NOT block (common and legitimate; mock
    // location itself is already blocked). A debugger blocks only in
    // release builds — debug/profile builds are expected to have one.
    if (!demoMode) {
      try {
        final DeviceHardeningSignals signals = await _hardening.check();
        if (signals.signatureMismatch) {
          return LocationGateResult.tamperedApp;
        }
        if (signals.rootedOrJailbroken) {
          return LocationGateResult.rootedDevice;
        }
        // Emulator blocks live mode — except a developer's own
        // non-release test build with ALLOW_EMULATOR=true (never in
        // release; see emulatorBypassAllowed). All other verdicts
        // above/below still apply on an emulator exactly as before.
        if (signals.emulator && !_allowEmulatorForTesting) {
          return LocationGateResult.emulatorDevice;
        }
        if (signals.hookDetected ||
            (kReleaseMode && signals.debuggerAttached)) {
          return LocationGateResult.hookDetected;
        }
      } catch (_) {
        // A broken hardening check must not crash the gate; the GPS
        // verdicts below still run. (safe_device itself fails open on
        // error — documented in HARDENING-REPORT.md.)
      }
    }
    try {
      final GpsReading? reading = await _service.currentReading(
        requestPermission: requestPermission,
      );
      if (reading == null) {
        // No fix in the window. Demo mode does not need a real fix.
        return demoMode ? LocationGateResult.passed : LocationGateResult.noFix;
      }
      if (reading.mockLocation && !demoMode) {
        return LocationGateResult.mockDetected;
      }
      // HARDENING: GPS-vs-network cross-check tripwire. Only a positive
      // large disagreement blocks; missing network position never does.
      if (reading.networkMismatch && !demoMode) {
        return LocationGateResult.networkMismatch;
      }
      return LocationGateResult.passed;
    } on GpsServiceDisabledException {
      return LocationGateResult.locationOff;
    } on GpsPermissionDeniedException catch (e) {
      return e.permanentlyDenied
          ? LocationGateResult.permissionPermanentlyDenied
          : LocationGateResult.permissionDenied;
    } on GpsTimeoutException {
      return demoMode ? LocationGateResult.passed : LocationGateResult.noFix;
    }
  }
}
