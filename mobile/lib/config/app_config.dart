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
