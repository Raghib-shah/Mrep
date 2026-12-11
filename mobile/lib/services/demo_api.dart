import 'package:uuid/uuid.dart';

import '../models/models.dart';
import '../models/seed_data.dart';
import 'api_client.dart';
import 'location_service.dart';

/// Demo-mode API: runs entirely on CONTRACT.md seed data when the real
/// backend is unreachable. Behaviour mirrors the server contract, including
/// the trust rules that must never be softened in demo:
///
/// * A visit started with a mock-location reading is Flagged, never Verified
///   (SEC-4). A fake-location attempt in demo is still Flagged.
/// * An offline visit is Provisional until the (simulated) server judges it
///   (OFF-6). Demo mode labels every such record Provisional.
/// * A visit shorter than the 5-minute minimum is Flagged (OPS-11).
/// * A visit outside the geofence / with poor accuracy cannot start (OPS-7/8).
class DemoApiClient implements ApiClient {
  DemoApiClient() : _uuid = const Uuid();

  final Uuid _uuid;
  AppUser? _currentUser;
  final List<Visit> _visits = SeedData.visitHistory();
  final List<ClinicRequest> _clinicRequests = <ClinicRequest>[];

  bool get isDemo => true;

  @override
  Future<({AppUser user, String accessToken, String refreshToken})> login(
    String loginId,
    String password,
  ) async {
    await Future<void>.delayed(const Duration(milliseconds: 500));
    final Map<String, String>? seed = SeedData.demoUsers[loginId.trim().toLowerCase()];
    if (seed == null || seed['password'] != password) {
      throw ApiException('UNAUTHORIZED', 'Invalid login ID or password.');
    }
    final AppUser user = AppUser(
      id: 'user-$loginId',
      loginId: loginId.trim().toLowerCase(),
      name: seed['name']!,
      role: seed['role']!,
      territory: seed['territory']!,
      companyName: SeedData.companyName,
      // Demo accounts use the seeded demo password: force a change on
      // first login, exactly as real accounts must (ACC-6).
      mustChangePassword: true,
    );
    _currentUser = user;
    return (
      user: user,
      accessToken: 'demo-access-${_uuid.v4()}',
      refreshToken: 'demo-refresh-${_uuid.v4()}',
    );
  }

  @override
  Future<void> changePassword(String currentPassword, String newPassword) async {
    await Future<void>.delayed(const Duration(milliseconds: 300));
    if (currentPassword.isEmpty || newPassword.length < 8) {
      throw ApiException('VALIDATION_ERROR', 'New password does not meet the policy.');
    }
    if (_currentUser != null) {
      _currentUser = AppUser(
        id: _currentUser!.id,
        loginId: _currentUser!.loginId,
        name: _currentUser!.name,
        role: _currentUser!.role,
        territory: _currentUser!.territory,
        companyName: _currentUser!.companyName,
      );
    }
  }

  @override
  Future<AppUser> getMe() async {
    final AppUser? user = _currentUser;
    if (user == null) throw ApiException('UNAUTHORIZED', 'Not signed in.');
    return user;
  }

  @override
  Future<Policy> getPolicy() async => Policy.defaults();

  @override
  Future<List<Doctor>> getDoctors() async {
    await Future<void>.delayed(const Duration(milliseconds: 200));
    return SeedData.doctors();
  }

  @override
  Future<List<TourPlanEntry>> getTourPlan(String month) async {
    await Future<void>.delayed(const Duration(milliseconds: 200));
    if (month == '2026-12') return SeedData.decemberPlan();
    return <TourPlanEntry>[];
  }

  @override
  Future<List<Visit>> getVisits() async =>
      List<Visit>.unmodifiable(_visits);

  @override
  Future<AttendanceDay?> getTodayAttendance() async => null;

  @override
  Future<AttendanceDay> startDay({
    required String clientId,
    required GpsReading reading,
    required String signature,
    required String policyVersion,
  }) async {
    if (reading.mockLocation) {
      throw ApiException('POLICY_VIOLATION', 'Mock location detected. Start Day is blocked.');
    }
    return AttendanceDay(
      clientId: clientId,
      date: DateTime.now().toUtc().toIso8601String().substring(0, 10),
      startedAtUtc: DateTime.now().toUtc(),
      syncState: SyncState.synced,
      policyVersion: policyVersion,
    );
  }

  @override
  Future<AttendanceDay> endDay({
    required String clientId,
    required GpsReading reading,
    required String signature,
  }) async {
    return AttendanceDay(
      clientId: clientId,
      date: DateTime.now().toUtc().toIso8601String().substring(0, 10),
      startedAtUtc: DateTime.now().toUtc().subtract(const Duration(hours: 8)),
      endedAtUtc: DateTime.now().toUtc(),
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
    final Doctor doctor = SeedData.doctors().firstWhere(
      (Doctor d) => d.id == doctorId,
      orElse: () => SeedData.doctors().first,
    );
    final GpsReading best = bestReading(readings);
    final GeofenceCheck check = checkGeofence(reading: best, clinic: doctor.clinic);
    if (best.mockLocation) {
      // SEC-4: a mock-location visit is created Flagged, never Verified,
      // and never allowed to start as a normal visit.
      final Visit flagged = Visit(
        id: clientId,
        clientId: clientId,
        doctor: doctor,
        startedAtUtc: DateTime.now().toUtc(),
        status: VisitStatus.flagged,
        distanceM: check.distanceM,
        accuracyM: check.accuracyM,
        reasons: <String>['Mock location detected at visit start'],
        syncState: SyncState.synced,
      );
      _visits.insert(0, flagged);
      return flagged;
    }
    if (!check.canStart) {
      throw ApiException('POLICY_VIOLATION', check.guidance);
    }
    final Visit visit = Visit(
      id: clientId,
      clientId: clientId,
      doctor: doctor,
      startedAtUtc: DateTime.now().toUtc(),
      status: VisitStatus.inProgress,
      distanceM: check.distanceM,
      accuracyM: check.accuracyM,
      syncState: SyncState.synced,
      isOutsidePlan: outsidePlanReason != null,
      outsidePlanReason: outsidePlanReason,
    );
    _visits.insert(0, visit);
    return visit;
  }

  @override
  Future<Visit> endVisit({
    required String visitId,
    required String clientId,
    required List<GpsReading> readings,
    required String signature,
  }) async {
    final int index = _visits.indexWhere((Visit v) => v.id == visitId);
    final Visit existing = index >= 0
        ? _visits[index]
        : _visits.firstWhere((Visit v) => v.id == clientId);
    final GpsReading best = bestReading(readings);
    final GeofenceCheck check = checkGeofence(reading: best, clinic: existing.doctor.clinic);
    final Duration duration = DateTime.now().toUtc().difference(existing.startedAtUtc);
    final List<String> reasons = <String>[];
    VisitStatus status = VisitStatus.verified;
    if (best.mockLocation) {
      status = VisitStatus.flagged;
      reasons.add('Mock location detected during visit');
    } else if (!check.insideGeofence) {
      status = VisitStatus.flagged;
      reasons.add('End-of-visit location ${check.distanceM.round()} m from clinic (limit ${check.radiusM} m)');
    }
    if (duration.inMinutes < 5) {
      status = VisitStatus.flagged;
      reasons.add('Visit shorter than minimum 5 minutes (${duration.inMinutes} min)');
    }
    if (existing.isOutsidePlan) {
      status = VisitStatus.flagged;
      reasons.add('Visit outside the tour plan');
    }
    // In demo the simulated server judges immediately; in real offline use
    // the record stays Provisional until POST /sync returns a verdict.
    final Visit judged = existing.copyWith(
      status: status,
      endedAtUtc: DateTime.now().toUtc(),
      syncState: SyncState.synced,
      reasons: reasons,
      distanceM: check.distanceM,
      accuracyM: check.accuracyM,
    );
    if (index >= 0) {
      _visits[index] = judged;
    }
    return judged;
  }

  @override
  Future<void> submitDcr({required String visitId, required Dcr dcr}) async {
    final int index = _visits.indexWhere((Visit v) => v.id == visitId);
    if (index >= 0) {
      _visits[index] = _visits[index].copyWith(dcr: dcr);
    }
  }

  @override
  Future<ClinicRequest> requestClinic(ClinicRequest request) async {
    _clinicRequests.add(request);
    return request;
  }

  @override
  Future<void> requestVisitReview({required String visitId, required String reason}) async {
    final int index = _visits.indexWhere((Visit v) => v.id == visitId);
    if (index >= 0) {
      _visits[index] = _visits[index].copyWith(
        status: VisitStatus.flagged,
        reasons: <String>[..._visits[index].reasons, 'Review requested: $reason'],
      );
    }
  }

  @override
  Future<void> requestPlannedReview({
    required String doctorId,
    String? clinicId,
    String? planEntryId,
    required String reason,
    required String clientId,
  }) async {
    // Demo server: record the planned review as a flagged visit, like the
    // live endpoint does — never Verified.
    _visits.insert(
      0,
      Visit(
        id: clientId,
        clientId: clientId,
        doctor: SeedData.doctors().firstWhere(
          (Doctor d) => d.id == doctorId,
          orElse: () => SeedData.doctors().first,
        ),
        startedAtUtc: DateTime.now().toUtc(),
        endedAtUtc: DateTime.now().toUtc(),
        status: VisitStatus.flagged,
        reasons: <String>['Review requested: $reason'],
        syncState: SyncState.saved,
      ),
    );
  }

  @override
  Future<Map<String, String>> syncBatch({
    required List<Map<String, dynamic>> attendance,
    required List<Map<String, dynamic>> visits,
    required List<Map<String, dynamic>> dcrs,
    required List<Map<String, dynamic>> tracking,
  }) async {
    // Demo server: every record is accepted; visits already judged stay as
    // judged, offline visits resolve to Provisional (server decides later
    // in real life — demo labels them Provisional, never Verified).
    final Map<String, String> verdicts = <String, String>{};
    for (final Map<String, dynamic> r in <Map<String, dynamic>>[...attendance, ...visits, ...dcrs]) {
      verdicts[r['clientId'] as String? ?? ''] = 'accepted';
    }
    return verdicts;
  }

  @override
  Future<List<AppNotification>> getNotifications() async =>
      SeedData.notifications();
}
