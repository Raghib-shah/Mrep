/// Compile-time configuration for the M-REP mobile app.
///
/// The API base URL is supplied at build/run time:
///   flutter run --dart-define=API_URL=https://api.example.com/api/v1
/// Default matches CONTRACT.md (local backend).
class AppConfig {
  const AppConfig._();

  static const String apiUrl = String.fromEnvironment(
    'API_URL',
    defaultValue: 'http://localhost:3000/api/v1',
  );

  /// Demo mode is entered automatically at runtime when the API is
  /// unreachable (see [ApiClient] / [AppState]); it is never forced here.
  ///
  /// SECURITY-AUDIT fix (mobile F4): the automatic demo fallback used to be
  /// unconditional — airplane mode, a firewall rule or a server outage logged
  /// anyone into a fully working app with published seed credentials. The
  /// fallback is now build-gated: release builds MUST be built with
  /// `--dart-define=DEMO_MODE=false` (default is true so local dev keeps
  /// working). With the flag off, a transport failure shows "server
  /// unreachable" and never logs in.
  static const bool demoModeAllowed = bool.fromEnvironment(
    'DEMO_MODE',
    defaultValue: true,
  );

  /// SSL pinning (audit M8): SPKI SHA-256 pin for the API host, base64
  /// or hex — see lib/services/cert_pinning.dart for how to obtain it.
  /// Unset (default) = platform CA validation only (debug/demo).
  /// Release builds SHOULD pass:
  ///   --dart-define=API_CERT_SHA256=<base64-or-hex-pin>
  static const String apiCertSha256 = String.fromEnvironment(
    'API_CERT_SHA256',
    defaultValue: '',
  );

  /// TESTING ONLY (2026-12-14): lets a developer run the app on an
  /// Android emulator / iOS simulator for local testing, e.g.
  ///   flutter run --dart-define=ALLOW_EMULATOR=true \
  ///     --dart-define=API_URL=http://10.0.2.2:3000/api/v1
  ///
  /// This define ALONE never weakens a shipped build: the gate only
  /// honours it in non-release builds (debug/profile). In a release
  /// build (kReleaseMode) it is ignored completely and an emulator
  /// always blocks — see emulatorBypassAllowed() in
  /// lib/services/location_gate.dart. Every other gate check (mock
  /// location, rooted device, re-signed app, hooks) still applies
  /// exactly as before, emulator or not.
  static const bool allowEmulatorDefine = bool.fromEnvironment(
    'ALLOW_EMULATOR',
    defaultValue: false,
  );

  static const String appName = 'M-REP';
  static const String companyName = 'Nova Pharma (Pvt) Ltd';
  static const String appVersion = '1.0.0';

  // Policy defaults (CONTRACT.md / SRS §4.4). These are DISPLAY values only:
  // the server's versioned policy is authoritative (POL-1) and every record
  // stores the policy version it was judged under (POL-3).
  static const int geofenceRadiusM = 40;
  static const int maxGpsAccuracyM = 30;
  static const int minVisitMinutes = 5;
  static const int graceMinutes = 30;
  static const int planTimeToleranceMinutes = 30;
  static const int syncPromptAfterHours = 24;
  static const int maxAutoRecoveryPer30Days = 3;
  static const String dutyStart = '09:00';
  static const String dutyEnd = '18:00';
  static const String timezone = 'Asia/Karachi';
}
