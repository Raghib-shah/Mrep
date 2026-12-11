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
    return data
        .map((dynamic e) => Doctor.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  @override
  Future<List<TourPlanEntry>> getTourPlan(String month) async {
    // The backend returns plan entries; mapping to TourPlanEntry requires
    // doctor objects embedded in the response (see backend contract).
    final Map<String, dynamic> json =
        await _get('/tour-plans?month=$month&limit=100');
    final List<dynamic> data = json['data'] as List<dynamic>? ?? <dynamic>[];
    final List<TourPlanEntry> entries = <TourPlanEntry>[];
    for (final dynamic plan in data) {
      final List<dynamic> planEntries =
          (plan as Map<String, dynamic>)['entries'] as List<dynamic>? ??
              <dynamic>[];
      for (final dynamic e in planEntries) {
        final Map<String, dynamic> m = e as Map<String, dynamic>;
        entries.add(TourPlanEntry(
          id: m['id'] as String? ?? '',
          clientId: m['clientId'] as String? ?? '',
          date: _datePart(m['date'] as String? ?? ''),
          startTime: _timePart(m['startTime'] as String? ?? ''),
          endTime: _timePart(m['endTime'] as String? ?? ''),
          doctor: Doctor.fromJson(m['doctor'] as Map<String, dynamic>),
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
    // Visits are hydrated by AppState from the local store + demo seed;
    // the HTTP mapping below covers the fields the API returns.
    return data.map((dynamic e) {
      final Map<String, dynamic> m = e as Map<String, dynamic>;
      return Visit(
        id: m['id'] as String? ?? '',
        clientId: m['clientId'] as String? ?? '',
        doctor: Doctor.fromJson(m['doctor'] as Map<String, dynamic>? ?? <String, dynamic>{}),
        startedAtUtc: DateTime.parse(m['startedAt'] as String? ?? DateTime.now().toIso8601String()),
        endedAtUtc: m['endedAt'] == null ? null : DateTime.parse(m['endedAt'] as String),
        status: VisitStatusLabel.fromString(m['status'] as String? ?? 'provisional'),
        distanceM: (m['distanceM'] as num?)?.toDouble(),
        accuracyM: (m['accuracyM'] as num?)?.toDouble(),
        policyVersion: m['policyVersion'] as String? ?? 'v1.0',
        reasons: (m['reasons'] as List<dynamic>? ?? <dynamic>[]).cast<String>(),
        syncState: SyncState.synced,
      );
    }).toList();
  }

  @override
  Future<AttendanceDay?> getTodayAttendance() async {
    final Map<String, dynamic> json = await _get('/attendance/today');
    if (json.isEmpty) return null;
    return AttendanceDay(
      clientId: json['clientId'] as String? ?? '',
      date: _datePart(json['date'] as String? ?? ''),
      startedAtUtc: json['startedAt'] == null ? null : DateTime.parse(json['startedAt'] as String),
      endedAtUtc: json['endedAt'] == null ? null : DateTime.parse(json['endedAt'] as String),
      isLate: json['isLate'] as bool? ?? false,
      isEarlyDeparture: json['isEarlyDeparture'] as bool? ?? false,
      autoClosed: json['autoClosed'] as bool? ?? false,
      syncState: SyncState.synced,
      policyVersion: json['policyVersion'] as String? ?? 'v1.0',
    );
  }

  @override
  Future<AttendanceDay> startDay({
    required String clientId,
    required GpsReading reading,
    required String signature,
    required String policyVersion,
  }) async {
    final Map<String, dynamic> json = await _post('/attendance/start-day', <String, dynamic>{
      'clientId': clientId,
      'latitude': reading.latitude,
      'longitude': reading.longitude,
      'accuracyM': reading.accuracyM,
      'signature': signature,
      'policyVersion': policyVersion,
      'deviceTime': DateTime.now().toUtc().toIso8601String(),
    });
    return AttendanceDay(
      clientId: clientId,
      date: DateTime.now().toUtc().toIso8601String().substring(0, 10),
      startedAtUtc: DateTime.parse(json['startedAt'] as String? ?? DateTime.now().toIso8601String()),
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
      'latitude': reading.latitude,
      'longitude': reading.longitude,
      'accuracyM': reading.accuracyM,
      'signature': signature,
      'deviceTime': DateTime.now().toUtc().toIso8601String(),
    });
    return AttendanceDay(
      clientId: clientId,
      date: DateTime.now().toUtc().toIso8601String().substring(0, 10),
      startedAtUtc: DateTime.parse(json['startedAt'] as String? ?? DateTime.now().toIso8601String()),
      endedAtUtc: DateTime.parse(json['endedAt'] as String? ?? DateTime.now().toIso8601String()),
      syncState: SyncState.synced,
    );
  }

  @override
  Future<Visit> startVisit({
    required String clientId,
    required String doctorId,
    required List<GpsReading> readings,
    required String signature,
    String? outsidePlanReason,
  }) async {
    final Map<String, dynamic> json = await _post('/visits/start', <String, dynamic>{
      'clientId': clientId,
      'doctorId': doctorId,
      'readings': readings.map((GpsReading r) => r.toJson()).toList(),
      'signature': signature,
      if (outsidePlanReason != null) 'outsidePlanReason': outsidePlanReason,
    });
    return Visit(
      id: json['id'] as String? ?? clientId,
      clientId: clientId,
      doctor: Doctor.fromJson(json['doctor'] as Map<String, dynamic>? ?? <String, dynamic>{}),
      startedAtUtc: DateTime.parse(json['startedAt'] as String? ?? DateTime.now().toIso8601String()),
      status: VisitStatusLabel.fromString(json['status'] as String? ?? 'inProgress'),
      distanceM: (json['distanceM'] as num?)?.toDouble(),
      accuracyM: (json['accuracyM'] as num?)?.toDouble(),
      policyVersion: json['policyVersion'] as String? ?? 'v1.0',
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
    });
    return Visit(
      id: visitId,
      clientId: clientId,
      doctor: const Doctor(
        id: '',
        name: '',
        specialization: '',
        doctorClass: 'C',
        clinic: Clinic(id: '', name: '', address: '', latitude: 0, longitude: 0),
      ),
      startedAtUtc: DateTime.parse(json['startedAt'] as String? ?? DateTime.now().toIso8601String()),
      endedAtUtc: DateTime.parse(json['endedAt'] as String? ?? DateTime.now().toIso8601String()),
      status: VisitStatusLabel.fromString(json['status'] as String? ?? 'provisional'),
      distanceM: (json['distanceM'] as num?)?.toDouble(),
      accuracyM: (json['accuracyM'] as num?)?.toDouble(),
      reasons: (json['reasons'] as List<dynamic>? ?? <dynamic>[]).cast<String>(),
      syncState: SyncState.synced,
    );
  }

  @override
  Future<void> submitDcr({required String visitId, required Dcr dcr}) async {
    await _post('/visits/$visitId/dcr', dcr.toJson());
  }

  @override
  Future<ClinicRequest> requestClinic(ClinicRequest request) async {
    await _post('/clinics/requests', <String, dynamic>{
      'clientId': request.clientId,
      'doctorName': request.doctorName,
      'specialization': request.specialization,
      'doctorClass': request.doctorClass,
      'clinicName': request.clinicName,
      'address': request.address,
      'latitude': request.latitude,
      'longitude': request.longitude,
      'visitingHours': request.visitingHours,
    });
    return request;
  }

  @override
  Future<void> requestVisitReview({required String visitId, required String reason}) async {
    await _post('/visits/$visitId/request-review', <String, dynamic>{'reason': reason});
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
    final Map<String, dynamic> verdicts =
        json['verdicts'] as Map<String, dynamic>? ?? <String, dynamic>{};
    return verdicts.map((String k, dynamic v) => MapEntry<String, String>(k, v.toString()));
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
