import 'dart:convert';

import 'package:http/http.dart' as http;

import '../config/app_config.dart';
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
abstract class ApiClient {
  Future<({AppUser user, String accessToken, String refreshToken})> login(
    String loginId,
    String password,
  );

  Future<void> changePassword(String currentPassword, String newPassword);

  Future<AppUser> getMe();

  Future<Policy> getPolicy();

  Future<List<Doctor>> getDoctors();

  Future<List<TourPlanEntry>> getTourPlan(String month);

  Future<List<Visit>> getVisits();

  Future<AttendanceDay?> getTodayAttendance();

  Future<AttendanceDay> startDay({
    required String clientId,
    required GpsReading reading,
    required String signature,
    required String policyVersion,
  });

  Future<AttendanceDay> endDay({
    required String clientId,
    required GpsReading reading,
    required String signature,
  });

  Future<Visit> startVisit({
    required String clientId,
    required String doctorId,
    // Step 4 fix: the live API requires clinicId (400 without it); the old
    // client sent none.
    required String clinicId,
    required List<GpsReading> readings,
    required String signature,
    String? outsidePlanReason,
  });

  Future<Visit> endVisit({
    required String visitId,
    required String clientId,
    required List<GpsReading> readings,
    required String signature,
  });

  Future<void> submitDcr({required String visitId, required Dcr dcr});

  Future<ClinicRequest> requestClinic(ClinicRequest request);

  Future<void> requestVisitReview({
    required String visitId,
    required String reason,
  });

  /// Planned-visit Request Review (OPS-9, Step 6): no visit id exists yet,
  /// so the server creates the FLAGGED review record directly
  /// (POST /visits/planned-review) instead of 404ing on a local UUID.
  Future<void> requestPlannedReview({
    required String doctorId,
    String? clinicId,
    String? planEntryId,
    required String reason,
    required String clientId,
  });

  /// Batch sync (CONTRACT.md POST /sync). Returns per-record verdicts.
  Future<Map<String, String>> syncBatch({
    required List<Map<String, dynamic>> attendance,
    required List<Map<String, dynamic>> visits,
    required List<Map<String, dynamic>> dcrs,
    required List<Map<String, dynamic>> tracking,
  });

  Future<List<AppNotification>> getNotifications();
}

/// Real HTTP implementation against CONTRACT.md endpoints.
class HttpApiClient implements ApiClient {
  HttpApiClient({http.Client? httpClient, String? baseUrl})
      : _http = httpClient ?? http.Client(),
        _baseUrl = baseUrl ?? AppConfig.apiUrl;

  final http.Client _http;
  final String _baseUrl;
  String? _accessToken;

  void setToken(String token) => _accessToken = token;

  Map<String, String> get _headers => <String, String>{
        'Content-Type': 'application/json',
        if (_accessToken != null) 'Authorization': 'Bearer $_accessToken',
      };

  Future<Map<String, dynamic>> _post(
    String path,
    Map<String, dynamic> body,
  ) async {
    final http.Response res = await _http
        .post(Uri.parse('$_baseUrl$path'), headers: _headers, body: jsonEncode(body))
        .timeout(const Duration(seconds: 15));
    return _decode(res);
  }

  Future<Map<String, dynamic>> _get(String path) async {
    final http.Response res = await _http
        .get(Uri.parse('$_baseUrl$path'), headers: _headers)
        .timeout(const Duration(seconds: 15));
    return _decode(res);
  }

  /// GET endpoints that return a raw JSON array (e.g. /tour-plans/:id/entries,
  /// /reports/flagged) instead of the usual {data, meta} envelope.
  Future<List<dynamic>> _getList(String path) async {
    final http.Response res = await _http
        .get(Uri.parse('$_baseUrl$path'), headers: _headers)
        .timeout(const Duration(seconds: 15));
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
  Future<void> changePassword(String currentPassword, String newPassword) async {
    await _post('/auth/change-password', <String, dynamic>{
      'currentPassword': currentPassword,
      'newPassword': newPassword,
    });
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
      final Map<String, dynamic> clinicsJson =
          await _get('/clinics?limit=100');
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
          status: VisitStatusLabel.fromString(m['status'] as String? ?? 'planned'),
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
  Future<AttendanceDay> startDay({
    required String clientId,
    required GpsReading reading,
    required String signature,
    required String policyVersion,
  }) async {
    // Step 4 fix: the live API requires a `readings` array (400 without it);
    // the old client sent latitude/longitude/accuracyM top-level. It also
    // returns startTime/late (not startedAt/isLate).
    final Map<String, dynamic> json = await _post('/attendance/start-day', <String, dynamic>{
      'clientId': clientId,
      'readings': <Map<String, dynamic>>[reading.toJson()],
      'signature': signature,
      'policyVersion': policyVersion,
      'deviceTime': DateTime.now().toUtc().toIso8601String(),
    });
    return AttendanceDay(
      clientId: clientId,
      date: _datePart(json['date'] as String? ?? DateTime.now().toIso8601String()),
      startedAtUtc: DateTime.parse(json['startTime'] as String? ?? DateTime.now().toIso8601String()),
      isLate: json['late'] as bool? ?? false,
      syncState: SyncState.synced,
    );
  }

  @override
  Future<AttendanceDay> endDay({
    required String clientId,
    required GpsReading reading,
    required String signature,
  }) async {
    final Map<String, dynamic> json = await _post('/attendance/end-day', <String, dynamic>{
      'clientId': clientId,
      'readings': <Map<String, dynamic>>[reading.toJson()],
      'signature': signature,
      'deviceTime': DateTime.now().toUtc().toIso8601String(),
    });
    return AttendanceDay(
      clientId: clientId,
      date: _datePart(json['date'] as String? ?? DateTime.now().toIso8601String()),
      startedAtUtc: json['startTime'] == null ? null : DateTime.parse(json['startTime'] as String),
      endedAtUtc: DateTime.parse(json['endTime'] as String? ?? DateTime.now().toIso8601String()),
      isLate: json['late'] as bool? ?? false,
      isEarlyDeparture: json['earlyDeparture'] as bool? ?? false,
      syncState: SyncState.synced,
    );
  }

  @override
  Future<Visit> startVisit({
    required String clientId,
    required String doctorId,
    required String clinicId,
    required List<GpsReading> readings,
    required String signature,
    String? outsidePlanReason,
  }) async {
    final Map<String, dynamic> json = await _post('/visits/start', <String, dynamic>{
      'clientId': clientId,
      'doctorId': doctorId,
      'clinicId': clinicId,
      'readings': readings.map((GpsReading r) => r.toJson()).toList(),
      'signature': signature,
      'deviceTime': DateTime.now().toUtc().toIso8601String(),
      if (outsidePlanReason != null) 'outsidePlanReason': outsidePlanReason,
    });
    return Visit(
      id: json['id'] as String? ?? clientId,
      clientId: clientId,
      doctor: _doctorRef(json['doctorId'] as String? ?? doctorId),
      startedAtUtc: DateTime.parse(json['startTime'] as String? ?? DateTime.now().toIso8601String()),
      status: VisitStatusLabel.fromString(json['status'] as String? ?? 'inProgress'),
      distanceM: (json['distanceM'] as num?)?.toDouble(),
      accuracyM: (json['accuracyM'] as num?)?.toDouble(),
      policyVersion: json['policyVersion']?.toString() ?? 'v1.0',
      syncState: SyncState.synced,
    );
  }

  @override
  Future<Visit> endVisit({
    required String visitId,
    required String clientId,
    required List<GpsReading> readings,
    required String signature,
  }) async {
    final Map<String, dynamic> json = await _post('/visits/$visitId/end', <String, dynamic>{
      'clientId': clientId,
      'readings': readings.map((GpsReading r) => r.toJson()).toList(),
      'signature': signature,
      'deviceTime': DateTime.now().toUtc().toIso8601String(),
    });
    return Visit(
      id: visitId,
      clientId: clientId,
      // The server returns doctorId/clinicId, not an embedded doctor; the
      // caller (AppState) keeps its local doctor object (see startVisit).
      doctor: _doctorRef(json['doctorId'] as String? ?? ''),
      startedAtUtc: DateTime.parse(json['startTime'] as String? ?? DateTime.now().toIso8601String()),
      endedAtUtc: DateTime.parse(json['endTime'] as String? ?? DateTime.now().toIso8601String()),
      status: VisitStatusLabel.fromString(json['status'] as String? ?? 'provisional'),
      distanceM: (json['distanceM'] as num?)?.toDouble(),
      accuracyM: (json['accuracyM'] as num?)?.toDouble(),
      reasons: (json['reasons'] as List<dynamic>? ?? <dynamic>[]).map((dynamic r) => r.toString()).toList(),
      syncState: SyncState.synced,
    );
  }

  @override
  Future<void> submitDcr({required String visitId, required Dcr dcr}) async {
    await _post('/visits/$visitId/dcr', dcr.toJson());
  }

  @override
  Future<ClinicRequest> requestClinic(ClinicRequest request) async {
    // Step 4 fix: the live API requires a `readings` array (400 without
    // it); the old client sent latitude/longitude top-level.
    await _post('/clinics/requests', <String, dynamic>{
      'clientId': request.clientId,
      'doctorName': request.doctorName,
      'specialization': request.specialization,
      'doctorClass': request.doctorClass,
      'clinicName': request.clinicName,
      'address': request.address,
      'readings': <Map<String, dynamic>>[
        <String, dynamic>{
          'lat': request.latitude,
          'lng': request.longitude,
          'accuracy': 10,
          'timestamp': DateTime.now().toUtc().toIso8601String(),
          'mock': false,
        },
      ],
      'visitingHours': request.visitingHours,
    });
    return request;
  }

  @override
  Future<void> requestVisitReview({required String visitId, required String reason}) async {
    await _post('/visits/$visitId/request-review', <String, dynamic>{'reason': reason});
  }

  @override
  Future<void> requestPlannedReview({
    required String doctorId,
    String? clinicId,
    String? planEntryId,
    required String reason,
    required String clientId,
  }) async {
    await _post('/visits/planned-review', <String, dynamic>{
      'doctorId': doctorId,
      if (clinicId != null && clinicId.isNotEmpty) 'clinicId': clinicId,
      if (planEntryId != null && planEntryId.isNotEmpty) 'planEntryId': planEntryId,
      'reason': reason,
      'clientId': clientId,
    });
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
        final String id = (m['clientId'] as String?) ?? (m['visitId'] as String?) ?? '';
        if (id.isEmpty) continue;
        verdicts[id] = toVerdict(m);
      }
    }
    take('attendance', (Map<String, dynamic> m) =>
        (m['status'] as String? ?? 'accepted').toLowerCase());
    take('visits', (Map<String, dynamic> m) =>
        (m['verdict'] as String? ?? m['status'] as String? ?? 'provisional').toLowerCase());
    take('dcrs', (Map<String, dynamic> m) =>
        (m['status'] as String? ?? 'accepted').toLowerCase());
    take('tracking', (Map<String, dynamic> m) =>
        (m['status'] as String? ?? 'accepted').toLowerCase());
    return verdicts;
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
        createdAtUtc: DateTime.parse(m['createdAt'] as String? ?? DateTime.now().toIso8601String()),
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
      clinic: const Clinic(id: '', name: '', address: '', latitude: 0, longitude: 0),
    );
