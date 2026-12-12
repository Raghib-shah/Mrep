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

  /// Demo leave store — STATIC on purpose: a fresh DemoApiClient is
  /// created per login, and the demo flow is "apply as mr.ali, log out,
  /// log in as asm.ahmed, approve". The store must survive persona
  /// switches like a real server would. Seeded once with a pending
  /// Paid leave (Sara) so the manager queue is never empty in demo.
  static final List<LeaveRequest> _leaveStore = _seedLeave();

  static List<LeaveRequest> _seedLeave() {
    String d(int plus) => DateTime.now()
        .add(Duration(days: plus))
        .toIso8601String()
        .substring(0, 10);
    return <LeaveRequest>[
      LeaveRequest(
        id: 'demo-leave-1',
        employeeId: 'user-mr.sara',
        employeeName: 'Sara Malik',
        type: LeaveType.paid,
        startDate: d(3),
        endDate: d(5),
        reason: 'Family function in Lahore',
      ),
      LeaveRequest(
        id: 'demo-leave-2',
        employeeId: 'user-mr.bilal',
        employeeName: 'Bilal Hussain',
        type: LeaveType.weather,
        startDate: d(-2),
        endDate: d(-2),
        reason: 'Roads flooded in Korangi',
        status: LeaveStatus.approved,
      ),
    ];
  }

  bool get isDemo => true;

  /// Restores a persisted demo session on launch (persistent login).
  void restoreUser(AppUser user) => _currentUser = user;

  @override
  Future<({AppUser user, String accessToken, String refreshToken})> login(
    String loginId,
    // SECURITY-AUDIT fix: the password argument is ignored in demo mode —
    // demo personas have no password anywhere in the app (see seed_data).
    // A demo login picks a local persona by login ID only.
    String password,
  ) async {
    await Future<void>.delayed(const Duration(milliseconds: 500));
    final Map<String, String>? seed =
        SeedData.demoUsers[loginId.trim().toLowerCase()];
    if (seed == null) {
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
  Future<({String deviceId, bool approved})> registerDevice({
    required String publicKey,
    required String attestationToken,
    required String platform,
    String keyAlgorithm = 'ES256',
    String keyStorage = 'software',
  }) async {
    await Future<void>.delayed(const Duration(milliseconds: 200));
    // Demo: the device is "registered" locally and treated as approved —
    // demo data is local only, no server is involved.
    return (deviceId: 'demo-device-${_uuid.v4()}', approved: true);
  }

  @override
  Future<RefreshResult> refreshSession() async {
    await Future<void>.delayed(const Duration(milliseconds: 100));
    return _currentUser == null ? RefreshResult.noToken : RefreshResult.success;
  }

  @override
  Future<void> logout() async {
    await Future<void>.delayed(const Duration(milliseconds: 100));
    _currentUser = null;
  }

  @override
  Future<void> changePassword(
      String currentPassword, String newPassword) async {
    await Future<void>.delayed(const Duration(milliseconds: 300));
    if (currentPassword.isEmpty || newPassword.length < 8) {
      throw ApiException(
          'VALIDATION_ERROR', 'New password does not meet the policy.');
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
  Future<List<Visit>> getVisits() async => List<Visit>.unmodifiable(_visits);

  @override
  Future<AttendanceDay?> getTodayAttendance() async => null;

  @override
  Future<AttendanceDay> startDay(Map<String, dynamic> payload) async {
    final List<GpsReading> readings = _readingsFrom(payload);
    if (readings.any((GpsReading r) => r.mockLocation)) {
      throw ApiException(
          'POLICY_VIOLATION', 'Mock location detected. Start Day is blocked.');
    }
    return AttendanceDay(
      clientId: payload['clientId'] as String? ?? '',
      date: DateTime.now().toUtc().toIso8601String().substring(0, 10),
      startedAtUtc: DateTime.now().toUtc(),
      syncState: SyncState.synced,
      policyVersion: payload['policyVersion'] as String? ?? 'v1.0',
    );
  }

  @override
  Future<AttendanceDay> endDay(Map<String, dynamic> payload) async {
    return AttendanceDay(
      clientId: payload['clientId'] as String? ?? '',
      date: DateTime.now().toUtc().toIso8601String().substring(0, 10),
      startedAtUtc: DateTime.now().toUtc().subtract(const Duration(hours: 8)),
      endedAtUtc: DateTime.now().toUtc(),
      syncState: SyncState.synced,
    );
  }

  @override
  Future<Visit> startVisit(Map<String, dynamic> payload) async {
    final String clientId = payload['clientId'] as String? ?? '';
    final String doctorId = payload['doctorId'] as String? ?? '';
    final List<GpsReading> readings = _readingsFrom(payload);
    final String? outsidePlanReason = payload['outsidePlanReason'] as String?;
    final Doctor doctor = SeedData.doctors().firstWhere(
      (Doctor d) => d.id == doctorId,
      orElse: () => SeedData.doctors().first,
    );
    final GpsReading best = bestReading(readings);
    final GeofenceCheck check =
        checkGeofence(reading: best, clinic: doctor.clinic);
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
    required Map<String, dynamic> payload,
  }) async {
    final String clientId = payload['clientId'] as String? ?? '';
    final List<GpsReading> readings = _readingsFrom(payload);
    final int index = _visits.indexWhere((Visit v) => v.id == visitId);
    final Visit existing = index >= 0
        ? _visits[index]
        : _visits.firstWhere((Visit v) => v.id == clientId);
    final GpsReading best = bestReading(readings);
    final GeofenceCheck check =
        checkGeofence(reading: best, clinic: existing.doctor.clinic);
    final Duration duration =
        DateTime.now().toUtc().difference(existing.startedAtUtc);
    final List<String> reasons = <String>[];
    VisitStatus status = VisitStatus.verified;
    if (best.mockLocation) {
      status = VisitStatus.flagged;
      reasons.add('Mock location detected during visit');
    } else if (!check.insideGeofence) {
      status = VisitStatus.flagged;
      reasons.add(
          'End-of-visit location ${check.distanceM.round()} m from clinic (limit ${check.radiusM} m)');
    }
    if (duration.inMinutes < 5) {
      status = VisitStatus.flagged;
      reasons.add(
          'Visit shorter than minimum 5 minutes (${duration.inMinutes} min)');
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
  Future<void> submitDcr({
    required String visitId,
    required Map<String, dynamic> payload,
  }) async {
    final int index = _visits.indexWhere((Visit v) => v.id == visitId);
    if (index >= 0) {
      _visits[index] = _visits[index].copyWith(
        dcr: Dcr(
          clientId: payload['clientId'] as String? ?? '',
          summary: payload['summary'] as String? ?? '',
          productsDiscussed:
              (payload['productsDiscussed'] as List<dynamic>? ?? <dynamic>[])
                  .map((dynamic e) => e.toString())
                  .toList(),
          samplesGiven: payload['samplesGiven'] as String? ?? '',
          doctorFeedback: payload['doctorFeedback'] as String? ?? '',
          nextFollowUp: payload['nextFollowUpDate'] as String?,
          outcome: payload['outcome'] as String? ?? '',
        ),
      );
    }
  }

  @override
  Future<ClinicRequest> requestClinic(Map<String, dynamic> payload) async {
    final ClinicRequest request = ClinicRequest(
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
    _clinicRequests.add(request);
    return request;
  }

  @override
  Future<void> requestVisitReview({
    required String visitId,
    required Map<String, dynamic> payload,
  }) async {
    final int index = _visits.indexWhere((Visit v) => v.id == visitId);
    if (index >= 0) {
      _visits[index] = _visits[index].copyWith(
        status: VisitStatus.flagged,
        reasons: <String>[..._visits[index].reasons, 'Review requested'],
      );
    }
  }

  @override
  Future<void> requestPlannedReview(Map<String, dynamic> payload) async {
    final String clientId = payload['clientId'] as String? ?? '';
    final String doctorId = payload['doctorId'] as String? ?? '';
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
        reasons: <String>['Review requested: ${payload['reason'] ?? ''}'],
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
    // Demo server verdicts: every record sent here gets an explicit
    // 'accepted' verdict (visits resolve to Provisional in real life —
    // demo never labels them Verified). AppState deletes an outbox row
    // ONLY on a verdict like this one, in demo exactly as in live mode;
    // there is no silent demo drain (audit M15).
    final Map<String, String> verdicts = <String, String>{};
    for (final Map<String, dynamic> r in <Map<String, dynamic>>[
      ...attendance,
      ...visits,
      ...dcrs,
      ...tracking,
    ]) {
      verdicts[r['clientId'] as String? ?? ''] = 'accepted';
    }
    return verdicts;
  }

  @override
  Future<LeaveRequest> applyLeave(Map<String, dynamic> payload) async {
    await Future<void>.delayed(const Duration(milliseconds: 200));
    final AppUser? user = _currentUser;
    if (user == null) throw ApiException('UNAUTHORIZED', 'Not signed in.');
    final String? clientId = payload['clientId'] as String?;
    if (clientId != null) {
      for (final LeaveRequest l in _leaveStore) {
        if (l.clientId == clientId) return l;
      }
    }
    final LeaveRequest rec = LeaveRequest(
      id: 'demo-leave-${_uuid.v4()}',
      employeeId: user.id,
      employeeName: user.name,
      type: LeaveTypeLabel.fromString(payload['type'] as String? ?? 'PAID'),
      startDate: payload['startDate'] as String? ?? '',
      endDate: payload['endDate'] as String? ?? '',
      reason: payload['reason'] as String? ?? '',
      clientId: clientId,
    );
    // Demo mirrors the server overlap rule for approved leave.
    final bool overlap = _leaveStore.any((LeaveRequest l) =>
        l.employeeId == user.id &&
        l.status == LeaveStatus.approved &&
        rec.startDate.compareTo(l.endDate) <= 0 &&
        l.startDate.compareTo(rec.endDate) <= 0);
    if (overlap) {
      throw ApiException(
          'CONFLICT', 'Overlaps your approved leave for those dates.');
    }
    _leaveStore.insert(0, rec);
    return rec;
  }

  @override
  Future<List<LeaveRequest>> getMyLeave() async {
    final AppUser? user = _currentUser;
    if (user == null) return <LeaveRequest>[];
    return _leaveStore
        .where((LeaveRequest l) => l.employeeId == user.id)
        .toList();
  }

  @override
  Future<List<LeaveRequest>> getTeamLeave() async {
    final AppUser? user = _currentUser;
    if (user == null ||
        !<String>['ASM', 'RSM', 'GM', 'MD', 'COMPANY_ADMIN']
            .contains(user.role)) {
      return <LeaveRequest>[];
    }
    return _leaveStore
        .where((LeaveRequest l) => l.status == LeaveStatus.pending)
        .toList();
  }

  @override
  Future<LeaveRequest> cancelLeave(String id) async {
    final int i = _leaveStore.indexWhere((LeaveRequest l) => l.id == id);
    if (i < 0) throw ApiException('NOT_FOUND', 'Leave request not found.');
    if (_leaveStore[i].employeeId != _currentUser?.id) {
      throw ApiException(
          'FORBIDDEN', 'Only the applicant can cancel this leave request.');
    }
    if (_leaveStore[i].status != LeaveStatus.pending) {
      throw ApiException('CONFLICT', 'Only a pending request can be cancelled.');
    }
    _leaveStore[i] =
        _leaveStore[i].copyWith(status: LeaveStatus.cancelled);
    return _leaveStore[i];
  }

  @override
  Future<LeaveRequest> decideLeave(String id,
      {required bool approve, String? reason}) async {
    final int i = _leaveStore.indexWhere((LeaveRequest l) => l.id == id);
    if (i < 0) throw ApiException('NOT_FOUND', 'Leave request not found.');
    if (_leaveStore[i].employeeId == _currentUser?.id) {
      throw ApiException('FORBIDDEN',
          'Self-approval is not allowed: you cannot approve your own leave request.');
    }
    if (_leaveStore[i].status != LeaveStatus.pending) {
      throw ApiException('CONFLICT', 'Leave request already decided.');
    }
    _leaveStore[i] = _leaveStore[i].copyWith(
      status: approve ? LeaveStatus.approved : LeaveStatus.rejected,
      decisionReason: reason,
    );
    return _leaveStore[i];
  }

  @override
  Future<List<AppNotification>> getNotifications() async =>
      SeedData.notifications();

  List<GpsReading> _readingsFrom(Map<String, dynamic> payload) =>
      (payload['readings'] as List<dynamic>? ?? <dynamic>[])
          .map((dynamic e) =>
              GpsReading.fromJson(Map<String, dynamic>.from(e as Map)))
          .toList();
}
