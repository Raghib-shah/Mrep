import 'dart:convert';

import 'package:http/http.dart' as http;

import '../config/app_config.dart';
import 'pinned_http_client.dart';
import '../models/models.dart';

/// Typed error for every API failure (CONTRACT.md error shape).
class ApiException implements Exception {
  ApiException(this.code, this.message, {this.statusCode});

  final String code;
  final String message;
  final int? statusCode;

  @override
  String toString() => 'ApiException($code): $message';
}

/// Abstract API surface — one interface, two implementations:
/// [HttpApiClient] (real backend) and [DemoApiClient] (seed data, offline).
/// Screens and state depend only on this interface.
/// Outcome of a refresh-token exchange. The distinction matters for
/// persistent login: [revoked] (explicit 401/403 — token revoked,
/// account disabled, device revoked) ends the stored session;
/// [transportFailure] (offline/DNS/timeout/5xx) keeps the cached session
/// and retries later.
enum RefreshResult { success, revoked, transportFailure, noToken }

abstract class ApiClient {
  Future<({AppUser user, String accessToken, String refreshToken})> login(
    String loginId,
    String password,
  );

  Future<void> changePassword(String currentPassword, String newPassword);

  Future<AppUser> getMe();

  /// Registers this phone with the server (DEV-1..DEV-4). The server — not
  /// the app — decides whether the device is approved. Returns the server
  /// device id and whether it is already APPROVED (a fresh registration is
  /// PENDING until a manager approves it).
  ///
  /// [publicKey] is base64 SubjectPublicKeyInfo DER for EC P-256,
  /// [keyAlgorithm] is 'ES256', [keyStorage] is 'hardware'|'software'
  /// (honest: StrongBox/TEE/Secure Enclave vs software key).
  Future<({String deviceId, bool approved})> registerDevice({
    required String publicKey,
    required String attestationToken,
    required String platform,
    String keyAlgorithm = 'ES256',
    String keyStorage = 'software',
  });

  /// Refreshes the access token with the stored refresh token, rotating
  /// the refresh token on success.
  Future<RefreshResult> refreshSession();

  /// Server-side logout: revokes the refresh token.
  Future<void> logout();

  Future<Policy> getPolicy();

  Future<List<Doctor>> getDoctors();

  Future<List<TourPlanEntry>> getTourPlan(String month);

  Future<List<Visit>> getVisits();

  Future<AttendanceDay?> getTodayAttendance();

  // Field actions take the COMPLETE device-signed payload map (see
  // payload_signing.dart) and send it verbatim — reconstructing a
  // different body here would break the server's signature check.
  Future<AttendanceDay> startDay(Map<String, dynamic> payload);

  Future<AttendanceDay> endDay(Map<String, dynamic> payload);

  Future<Visit> startVisit(Map<String, dynamic> payload);

  Future<Visit> endVisit({
    required String visitId,
    required Map<String, dynamic> payload,
  });

  Future<void> submitDcr({
    required String visitId,
    required Map<String, dynamic> payload,
  });

  /// Signed clinic.request payload; must carry the real capture burst in
  /// `readings` (never fabricated).
  Future<ClinicRequest> requestClinic(Map<String, dynamic> payload);

  Future<void> requestVisitReview({
    required String visitId,
    required Map<String, dynamic> payload,
  });

  /// Planned-visit Request Review (OPS-9): no visit id exists yet, so the
  /// server creates the FLAGGED review record directly
  /// (POST /visits/planned-review).
  Future<void> requestPlannedReview(Map<String, dynamic> payload);

  /// Batch sync (CONTRACT.md POST /sync). Payloads are the signed outbox
  /// rows verbatim. Returns per-record verdicts.
  Future<Map<String, String>> syncBatch({
    required List<Map<String, dynamic>> attendance,
    required List<Map<String, dynamic>> visits,
    required List<Map<String, dynamic>> dcrs,
    required List<Map<String, dynamic>> tracking,
  });

  Future<List<AppNotification>> getNotifications();

  // ---- Leave (Paid + Weather) ----
  /// Signed leave.request payload (offline outbox replay sends the same
  /// map verbatim). Returns the created request.
  Future<LeaveRequest> applyLeave(Map<String, dynamic> payload);

  Future<List<LeaveRequest>> getMyLeave();

  /// Manager queue (pending team requests). Empty for non-managers.
  Future<List<LeaveRequest>> getTeamLeave();

  Future<LeaveRequest> cancelLeave(String id);

  Future<LeaveRequest> decideLeave(String id, {required bool approve, String? reason});
}

/// Real HTTP implementation against CONTRACT.md endpoints.
///
/// When an SPKI pin is configured (AppConfig.apiCertSha256 /
/// --dart-define=API_CERT_SHA256) the underlying client enforces it for
/// the API host; unset keeps platform CA validation (debug/demo).
class HttpApiClient implements ApiClient {
  HttpApiClient({http.Client? httpClient, String? baseUrl, String? certPin})
      : _baseUrl = baseUrl ?? AppConfig.apiUrl,
        _http = httpClient ??
            createPinnedHttpClient(
              pin: certPin ?? AppConfig.apiCertSha256,
              apiHost: Uri.parse(baseUrl ?? AppConfig.apiUrl).host,
            ) ??
            http.Client();

  final http.Client _http;
  final String _baseUrl;
  String? _accessToken;
  String? _refreshToken;
  String? _deviceId;

  /// Called with every rotated refresh token (login + refresh) so the
  /// owner can persist it. Access tokens are never persisted.
  void Function(String refreshToken)? onRefreshTokenRotated;

  /// Called when the server explicitly revokes the session (refresh
  /// 401/403). Transport failures never trigger this.
  void Function(String message)? onSessionRevoked;

  void setToken(String token) => _accessToken = token;

  /// Restores a persisted session on launch: refresh token + server
  /// device id. No access token exists yet — the first request (or the
  /// silent background refresh) mints one.
  void restoreSession({required String refreshToken, String? deviceId}) {
    _refreshToken = refreshToken;
    _accessToken = null;
    if (deviceId != null && deviceId.isNotEmpty) _deviceId = deviceId;
  }

  bool get hasRefreshToken =>
      _refreshToken != null && _refreshToken!.isNotEmpty;

  /// The server device id (from registerDevice). Sent as X-Device-Id so the
  /// server can enforce device binding on field actions.
  void setDeviceId(String id) => _deviceId = id;

  Map<String, String> get _headers => <String, String>{
        'Content-Type': 'application/json',
        if (_accessToken != null) 'Authorization': 'Bearer $_accessToken',
        if (_deviceId != null) 'X-Device-Id': _deviceId!,
      };

  /// One request, with a single automatic refresh-and-retry on 401.
  /// SECURITY-AUDIT fix: sessions no longer die on the first expired token.
  Future<http.Response> _send(Future<http.Response> Function() call) async {
    http.Response res = await call().timeout(const Duration(seconds: 15));
    if (res.statusCode == 401 && _refreshToken != null) {
      final RefreshResult fresh = await refreshSession();
      if (fresh == RefreshResult.success) {
        res = await call().timeout(const Duration(seconds: 15));
      }
    }
    return res;
  }

  Future<Map<String, dynamic>> _post(
    String path,
    Map<String, dynamic> body,
  ) async {
    final http.Response res = await _send(
      () => _http.post(Uri.parse('$_baseUrl$path'),
          headers: _headers, body: jsonEncode(body)),
    );
    return _decode(res);
  }

  Future<Map<String, dynamic>> _get(String path) async {
    final http.Response res = await _send(
      () => _http.get(Uri.parse('$_baseUrl$path'), headers: _headers),
    );
    return _decode(res);
  }

  /// GET endpoints that return a raw JSON array (e.g. /tour-plans/:id/entries,
  /// /reports/flagged) instead of the usual {data, meta} envelope.
  Future<List<dynamic>> _getList(String path) async {
    final http.Response res = await _send(
      () => _http.get(Uri.parse('$_baseUrl$path'), headers: _headers),
    );
    final dynamic decoded = jsonDecode(res.body);
    if (res.statusCode >= 200 && res.statusCode < 300) {
      if (decoded is List<dynamic>) return decoded;
      if (decoded is Map<String, dynamic>) {
        return decoded['data'] as List<dynamic>? ?? <dynamic>[];
      }
      return <dynamic>[];
    }
    final Map<String, dynamic> err =
        (decoded as Map<String, dynamic>?)?['error'] as Map<String, dynamic>? ??
            <String, dynamic>{};
    throw ApiException(
      err['code'] as String? ?? 'UNKNOWN_ERROR',
      err['message'] as String? ?? 'Request failed (${res.statusCode})',
      statusCode: res.statusCode,
    );
  }

  Map<String, dynamic> _decode(http.Response res) {
    final Map<String, dynamic> json =
        jsonDecode(res.body) as Map<String, dynamic>;
    if (res.statusCode >= 200 && res.statusCode < 300) return json;
    final Map<String, dynamic> err =
        json['error'] as Map<String, dynamic>? ?? <String, dynamic>{};
    throw ApiException(
      err['code'] as String? ?? 'UNKNOWN_ERROR',
      err['message'] as String? ?? 'Request failed (${res.statusCode})',
      statusCode: res.statusCode,
    );
  }

  @override
  Future<({AppUser user, String accessToken, String refreshToken})> login(
    String loginId,
    String password,
  ) async {
    final Map<String, dynamic> json = await _post(
      '/auth/login',
      <String, dynamic>{'loginId': loginId, 'password': password},
    );
    _accessToken = json['accessToken'] as String?;
    _refreshToken = json['refreshToken'] as String?;
    if (_refreshToken != null) onRefreshTokenRotated?.call(_refreshToken!);
    final AppUser user = AppUser.fromJson(
      json['user'] as Map<String, dynamic>,
    );
    return (
      user: user,
      accessToken: json['accessToken'] as String? ?? '',
      refreshToken: json['refreshToken'] as String? ?? '',
    );
  }

  @override
  Future<({String deviceId, bool approved})> registerDevice({
    required String publicKey,
    required String attestationToken,
    required String platform,
    String keyAlgorithm = 'ES256',
    String keyStorage = 'software',
  }) async {
    final Map<String, dynamic> json =
        await _post('/devices/register', <String, dynamic>{
      'publicKey': publicKey,
      'attestationToken': attestationToken,
      'platform': platform,
      'keyAlgorithm': keyAlgorithm,
      'keyStorage': keyStorage,
    });
    final String id = json['id'] as String? ?? '';
    final bool approved = (json['status'] as String?) == 'APPROVED';
    if (id.isNotEmpty) _deviceId = id;
    return (deviceId: id, approved: approved);
  }

  @override
  Future<RefreshResult> refreshSession() async {
    final String? token = _refreshToken;
    if (token == null || token.isEmpty) return RefreshResult.noToken;
    try {
      final http.Response res = await _http
          .post(
            Uri.parse('$_baseUrl/auth/refresh'),
            headers: <String, String>{'Content-Type': 'application/json'},
            body: jsonEncode(<String, dynamic>{'refreshToken': token}),
          )
          .timeout(const Duration(seconds: 15));
      if (res.statusCode == 401 || res.statusCode == 403) {
        // Explicit revocation: refresh token dead / account disabled /
        // device revoked. End the stored session.
        _accessToken = null;
        _refreshToken = null;
        String message = 'Your session has ended. Please sign in again.';
        try {
          final Map<String, dynamic> err = (jsonDecode(res.body)
                  as Map<String, dynamic>)['error'] as Map<String, dynamic>? ??
              <String, dynamic>{};
          if (err['message'] is String) message = err['message'] as String;
        } catch (_) {}
        onSessionRevoked?.call(message);
        return RefreshResult.revoked;
      }
      if (res.statusCode < 200 || res.statusCode >= 300) {
        // 5xx / proxy error: keep the token, retry later.
        return RefreshResult.transportFailure;
      }
      final Map<String, dynamic> json =
          jsonDecode(res.body) as Map<String, dynamic>;
      _accessToken = json['accessToken'] as String?;
      final String? rotated = json['refreshToken'] as String?;
      if (rotated != null && rotated.isNotEmpty) {
        _refreshToken = rotated;
        onRefreshTokenRotated?.call(rotated);
      }
      return RefreshResult.success;
    } catch (_) {
      // Offline / DNS / timeout / TLS: keep the cached session.
      return RefreshResult.transportFailure;
    }
  }

  @override
  Future<void> logout() async {
    try {
      await _post('/auth/logout', <String, dynamic>{
        if (_refreshToken != null) 'refreshToken': _refreshToken,
      });
    } catch (_) {
      // Logout is best-effort: local tokens are cleared either way.
    } finally {
      _accessToken = null;
      _refreshToken = null;
      _deviceId = null;
    }
  }

  @override
  Future<void> changePassword(
      String currentPassword, String newPassword) async {
    await _post('/auth/change-password', <String, dynamic>{
      'currentPassword': currentPassword,
      'newPassword': newPassword,
    });
    // The backend revokes refresh tokens on password change; drop the
    // local copies too so nothing stale is replayed. AppState clears
    // the stored session and returns to login.
    _accessToken = null;
    _refreshToken = null;
  }

  @override
  Future<AppUser> getMe() async {
    final Map<String, dynamic> json = await _get('/me');
    return AppUser.fromJson(json);
  }

  @override
  Future<Policy> getPolicy() async {
    final Map<String, dynamic> json = await _get('/me/policy');
    return Policy.fromJson(json);
  }

  @override
  Future<List<Doctor>> getDoctors() async {
    final Map<String, dynamic> json = await _get('/doctors?limit=100');
    final List<dynamic> data = json['data'] as List<dynamic>? ?? <dynamic>[];
    // Step 4 fix: the live API returns doctors WITHOUT an embedded clinic;
    // clinics are a separate list keyed by doctorId. Join them here so
    // Doctor.clinic carries the real coordinates (previously lat/lng 0,0).
    final Map<String, Clinic> byDoctor = <String, Clinic>{};
    try {
      final Map<String, dynamic> clinicsJson = await _get('/clinics?limit=100');
      final List<dynamic> clinics =
          clinicsJson['data'] as List<dynamic>? ?? <dynamic>[];
      for (final dynamic c in clinics) {
        final Map<String, dynamic> m = c as Map<String, dynamic>;
        final String doctorId = m['doctorId'] as String? ?? '';
        if (doctorId.isNotEmpty) byDoctor[doctorId] = Clinic.fromJson(m);
      }
    } catch (_) {
      // Clinics list is best-effort; doctors still load without it.
    }
    return data.map((dynamic e) {
      final Map<String, dynamic> m = e as Map<String, dynamic>;
      final Doctor d = Doctor.fromJson(m);
      final Clinic? clinic = byDoctor[d.id];
      if (clinic == null) return d;
      return Doctor(
        id: d.id,
        name: d.name,
        specialization: d.specialization,
        doctorClass: d.doctorClass,
        clinic: clinic,
        status: d.status,
        visitFrequencyPerMonth: d.visitFrequencyPerMonth,
      );
    }).toList();
  }

  @override
  Future<List<TourPlanEntry>> getTourPlan(String month) async {
    // Step 4 fix: the live API returns plans WITHOUT entries (entries come
    // from GET /tour-plans/:id/entries, with doctorId/clinicId — not
    // embedded doctor objects). The old code read a missing 'entries' field
    // and always returned [].
    final Map<String, dynamic> json =
        await _get('/tour-plans?month=$month&limit=100');
    final List<dynamic> data = json['data'] as List<dynamic>? ?? <dynamic>[];
    if (data.isEmpty) return <TourPlanEntry>[];
    final List<Doctor> doctors = await getDoctors();
    final Map<String, Doctor> byId = <String, Doctor>{
      for (final Doctor d in doctors) d.id: d,
    };
    final List<TourPlanEntry> entries = <TourPlanEntry>[];
    for (final dynamic plan in data) {
      final Map<String, dynamic> p = plan as Map<String, dynamic>;
      final String planId = p['id'] as String? ?? '';
      if (planId.isEmpty) continue;
      final List<dynamic> planEntries =
          await _getList('/tour-plans/$planId/entries?limit=100');
      for (final dynamic e in planEntries) {
        final Map<String, dynamic> m = e as Map<String, dynamic>;
        final Doctor? doctor = byId[m['doctorId'] as String? ?? ''];
        if (doctor == null) continue;
        entries.add(TourPlanEntry(
          id: m['id'] as String? ?? '',
          clientId: m['clientId'] as String? ?? '',
          date: _datePart(m['date'] as String? ?? ''),
          startTime: _timePart(m['startTime'] as String? ?? ''),
          endTime: _timePart(m['endTime'] as String? ?? ''),
          doctor: doctor,
          purpose: m['purpose'] as String? ?? 'Routine visit',
          priority: m['priority'] as String? ?? 'B',
          status:
              VisitStatusLabel.fromString(m['status'] as String? ?? 'planned'),
          onLeave: m['onLeave'] as bool? ?? false,
          leaveType: m['leaveType'] as String?,
        ));
      }
    }
    return entries;
  }

  @override
  Future<List<Visit>> getVisits() async {
    final Map<String, dynamic> json = await _get('/visits?limit=50');
    final List<dynamic> data = json['data'] as List<dynamic>? ?? <dynamic>[];
    // Step 4 fix: the live API returns startTime/endTime (not
    // startedAt/endedAt), doctorId (not an embedded doctor), UPPERCASE
    // status and a numeric policyVersion. The old mapping read none of
    // these, so every live visit showed as Planned with a wrong start time.
    final List<Doctor> doctors = await getDoctors();
    final Map<String, Doctor> byId = <String, Doctor>{
      for (final Doctor d in doctors) d.id: d,
    };
    const Doctor unknownDoctor = Doctor(
      id: '',
      name: '',
      specialization: '',
      doctorClass: 'C',
      clinic: Clinic(id: '', name: '', address: '', latitude: 0, longitude: 0),
    );
    return data.map((dynamic e) {
      final Map<String, dynamic> m = e as Map<String, dynamic>;
      return Visit(
        id: m['id'] as String? ?? '',
        clientId: m['clientId'] as String? ?? '',
        doctor: byId[m['doctorId'] as String? ?? ''] ?? unknownDoctor,
        startedAtUtc: DateTime.parse(
          m['startTime'] as String? ?? DateTime.now().toIso8601String(),
        ),
        endedAtUtc: m['endTime'] == null
            ? null
            : DateTime.parse(m['endTime'] as String),
        status: VisitStatusLabel.fromString(
          m['status'] as String? ?? m['verdict'] as String? ?? 'provisional',
        ),
        distanceM: (m['distanceM'] as num?)?.toDouble(),
        accuracyM: (m['accuracyM'] as num?)?.toDouble(),
        policyVersion: m['policyVersion']?.toString() ?? 'v1.0',
        reasons: (m['reasons'] as List<dynamic>? ?? <dynamic>[])
            .map((dynamic r) => r.toString())
            .toList(),
        syncState: SyncState.synced,
      );
    }).toList();
  }

  @override
  Future<AttendanceDay?> getTodayAttendance() async {
    final Map<String, dynamic> json = await _get('/attendance/today');
    // Step 4 fix: the API returns {status: 'NOT_STARTED'} when the day has
    // not begun, and startTime/endTime/late/earlyDeparture (not
    // startedAt/endedAt/isLate/isEarlyDeparture).
    if (json['status'] == 'NOT_STARTED' || json['startTime'] == null) {
      return null;
    }
    return AttendanceDay(
      clientId: json['clientId'] as String? ?? '',
      date: _datePart(json['date'] as String? ?? ''),
      startedAtUtc: json['startTime'] == null
          ? null
          : DateTime.parse(json['startTime'] as String),
      endedAtUtc: json['endTime'] == null
          ? null
          : DateTime.parse(json['endTime'] as String),
      isLate: json['late'] as bool? ?? false,
      isEarlyDeparture: json['earlyDeparture'] as bool? ?? false,
      autoClosed: json['autoClosed'] as bool? ?? false,
      syncState: SyncState.synced,
      policyVersion: json['policyVersion']?.toString() ?? 'v1.0',
    );
  }

  @override
  Future<AttendanceDay> startDay(Map<String, dynamic> payload) async {
    // Sends the signed payload verbatim (attendance.start-day).
    final Map<String, dynamic> json =
        await _post('/attendance/start-day', payload);
    return AttendanceDay(
      clientId: payload['clientId'] as String? ?? '',
      date: _datePart(
          json['date'] as String? ?? DateTime.now().toIso8601String()),
      startedAtUtc: DateTime.parse(
          json['startTime'] as String? ?? DateTime.now().toIso8601String()),
      isLate: json['late'] as bool? ?? false,
      syncState: SyncState.synced,
    );
  }

  @override
  Future<AttendanceDay> endDay(Map<String, dynamic> payload) async {
    final Map<String, dynamic> json =
        await _post('/attendance/end-day', payload);
    return AttendanceDay(
      clientId: payload['clientId'] as String? ?? '',
      date: _datePart(
          json['date'] as String? ?? DateTime.now().toIso8601String()),
      startedAtUtc: json['startTime'] == null
          ? null
          : DateTime.parse(json['startTime'] as String),
      endedAtUtc: DateTime.parse(
          json['endTime'] as String? ?? DateTime.now().toIso8601String()),
      isLate: json['late'] as bool? ?? false,
      isEarlyDeparture: json['earlyDeparture'] as bool? ?? false,
      syncState: SyncState.synced,
    );
  }

  @override
  Future<Visit> startVisit(Map<String, dynamic> payload) async {
    final Map<String, dynamic> json = await _post('/visits/start', payload);
    return Visit(
      id: json['id'] as String? ?? payload['clientId'] as String? ?? '',
      clientId: payload['clientId'] as String? ?? '',
      doctor: _doctorRef(
          json['doctorId'] as String? ?? payload['doctorId'] as String? ?? ''),
      startedAtUtc: DateTime.parse(
          json['startTime'] as String? ?? DateTime.now().toIso8601String()),
      status: VisitStatusLabel.fromString(
          json['status'] as String? ?? 'inProgress'),
      distanceM: (json['distanceM'] as num?)?.toDouble(),
      accuracyM: (json['accuracyM'] as num?)?.toDouble(),
      policyVersion: json['policyVersion']?.toString() ?? 'v1.0',
      syncState: SyncState.synced,
    );
  }

  @override
  Future<Visit> endVisit({
    required String visitId,
    required Map<String, dynamic> payload,
  }) async {
    final Map<String, dynamic> json =
        await _post('/visits/$visitId/end', payload);
    return Visit(
      id: visitId,
      clientId: payload['clientId'] as String? ?? '',
      // The server returns doctorId/clinicId, not an embedded doctor; the
      // caller (AppState) keeps its local doctor object (see startVisit).
      doctor: _doctorRef(json['doctorId'] as String? ?? ''),
      startedAtUtc: DateTime.parse(
          json['startTime'] as String? ?? DateTime.now().toIso8601String()),
      endedAtUtc: DateTime.parse(
          json['endTime'] as String? ?? DateTime.now().toIso8601String()),
      status: VisitStatusLabel.fromString(
          json['status'] as String? ?? 'provisional'),
      distanceM: (json['distanceM'] as num?)?.toDouble(),
      accuracyM: (json['accuracyM'] as num?)?.toDouble(),
      reasons: (json['reasons'] as List<dynamic>? ?? <dynamic>[])
          .map((dynamic r) => r.toString())
          .toList(),
      syncState: SyncState.synced,
    );
  }

  @override
  Future<void> submitDcr({
    required String visitId,
    required Map<String, dynamic> payload,
  }) async {
    await _post('/visits/$visitId/dcr', payload);
  }

  @override
  Future<ClinicRequest> requestClinic(Map<String, dynamic> payload) async {
    // M13/M18 fix: the pinning request must carry the REAL capture burst.
    // Without real readings the request fails closed instead of lying.
    final Object? readings = payload['readings'];
    if (readings is! List || readings.isEmpty) {
      throw ApiException(
        'LOCATION_REQUIRED',
        'Pin the clinic location first — stand at the clinic and tap Pin Location.',
      );
    }
    await _post('/clinics/requests', payload);
    return ClinicRequest(
      clientId: payload['clientId'] as String? ?? '',
      doctorName: payload['doctorName'] as String? ?? '',
      specialization: payload['specialization'] as String? ?? '',
      doctorClass: payload['doctorClass'] as String? ?? '',
      clinicName: payload['clinicName'] as String? ?? '',
      address: payload['address'] as String? ?? '',
      latitude: (payload['latitude'] as num?)?.toDouble() ?? 0,
      longitude: (payload['longitude'] as num?)?.toDouble() ?? 0,
      visitingHours: payload['visitingHours'] as String? ?? '',
    );
  }

  @override
  Future<void> requestVisitReview({
    required String visitId,
    required Map<String, dynamic> payload,
  }) async {
    await _post('/visits/$visitId/request-review', payload);
  }

  @override
  Future<void> requestPlannedReview(Map<String, dynamic> payload) async {
    await _post('/visits/planned-review', payload);
  }

  @override
  Future<Map<String, String>> syncBatch({
    required List<Map<String, dynamic>> attendance,
    required List<Map<String, dynamic>> visits,
    required List<Map<String, dynamic>> dcrs,
    required List<Map<String, dynamic>> tracking,
  }) async {
    final Map<String, dynamic> json = await _post('/sync', <String, dynamic>{
      'attendance': attendance,
      'visits': visits,
      'dcrs': dcrs,
      'tracking': tracking,
    });
    // Step 4 fix: the live API returns {syncedAt, results: {attendance,
    // visits, dcrs, tracking}} — there is NO `verdicts` key. The old code
    // read json['verdicts'], got {}, and runSyncStep counted every synced
    // record as failed. Map each result list to a per-clientId verdict.
    final Map<String, dynamic> results =
        json['results'] as Map<String, dynamic>? ?? <String, dynamic>{};
    final Map<String, String> verdicts = <String, String>{};
    void take(String key, String Function(Map<String, dynamic>) toVerdict) {
      final List<dynamic> list = results[key] as List<dynamic>? ?? <dynamic>[];
      for (final dynamic e in list) {
        final Map<String, dynamic> m = e as Map<String, dynamic>;
        final String id =
            (m['clientId'] as String?) ?? (m['visitId'] as String?) ?? '';
        if (id.isEmpty) continue;
        verdicts[id] = toVerdict(m);
      }
    }

    take(
        'attendance',
        (Map<String, dynamic> m) =>
            (m['status'] as String? ?? 'accepted').toLowerCase());
    take(
        'visits',
        (Map<String, dynamic> m) =>
            (m['verdict'] as String? ?? m['status'] as String? ?? 'provisional')
                .toLowerCase());
    take(
        'dcrs',
        (Map<String, dynamic> m) =>
            (m['status'] as String? ?? 'accepted').toLowerCase());
    take(
        'tracking',
        (Map<String, dynamic> m) =>
            (m['status'] as String? ?? 'accepted').toLowerCase());
    return verdicts;
  }

  @override
  Future<LeaveRequest> applyLeave(Map<String, dynamic> payload) async {
    final Map<String, dynamic> json = await _post('/leave-requests', payload);
    return LeaveRequest.fromJson(json);
  }

  @override
  Future<List<LeaveRequest>> getMyLeave() async {
    final Map<String, dynamic> json = await _get('/leave-requests/mine?limit=50');
    final List<dynamic> data = json['data'] as List<dynamic>? ?? <dynamic>[];
    return data
        .map((dynamic e) => LeaveRequest.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  @override
  Future<List<LeaveRequest>> getTeamLeave() async {
    final Map<String, dynamic> json = await _get('/leave-requests/team?limit=50');
    final List<dynamic> data = json['data'] as List<dynamic>? ?? <dynamic>[];
    return data
        .map((dynamic e) => LeaveRequest.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  @override
  Future<LeaveRequest> cancelLeave(String id) async {
    final Map<String, dynamic> json =
        await _post('/leave-requests/$id/cancel', <String, dynamic>{});
    return LeaveRequest.fromJson(json);
  }

  @override
  Future<LeaveRequest> decideLeave(String id,
      {required bool approve, String? reason}) async {
    final Map<String, dynamic> json = await _post(
      '/leave-requests/$id/${approve ? 'approve' : 'reject'}',
      <String, dynamic>{if (reason != null) 'reason': reason},
    );
    return LeaveRequest.fromJson(json);
  }

  @override
  Future<List<AppNotification>> getNotifications() async {
    final Map<String, dynamic> json = await _get('/notifications?limit=20');
    final List<dynamic> data = json['data'] as List<dynamic>? ?? <dynamic>[];
    return data.map((dynamic e) {
      final Map<String, dynamic> m = e as Map<String, dynamic>;
      return AppNotification(
        id: m['id'] as String? ?? '',
        title: m['title'] as String? ?? '',
        body: m['body'] as String? ?? '',
        createdAtUtc: DateTime.parse(
            m['createdAt'] as String? ?? DateTime.now().toIso8601String()),
        isRead: m['isRead'] as bool? ?? false,
      );
    }).toList();
  }
}

/// Accepts both "HH:mm" and ISO-8601 datetime strings for plan times.
String _timePart(String value) {
  if (value.length >= 16 && value.contains('T')) return value.substring(11, 16);
  if (value.length >= 5) return value.substring(0, 5);
  return value;
}

/// Accepts both "yyyy-MM-dd" and ISO-8601 datetime strings for plan dates.
String _datePart(String value) {
  if (value.length >= 10) return value.substring(0, 10);
  return value;
}

/// Placeholder doctor carrying only an id: the live API returns doctorId,
/// not an embedded doctor. Callers that already hold the real doctor
/// (AppState) keep it and only adopt status/times from the server payload.
Doctor _doctorRef(String id) => Doctor(
      id: id,
      name: '',
      specialization: '',
      doctorClass: 'C',
      clinic: const Clinic(
          id: '', name: '', address: '', latitude: 0, longitude: 0),
    );
