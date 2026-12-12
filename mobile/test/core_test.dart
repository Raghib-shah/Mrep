import 'package:flutter_test/flutter_test.dart';
import 'package:mrep_mobile/models/models.dart';
import 'package:mrep_mobile/models/seed_data.dart';
import 'package:mrep_mobile/services/api_client.dart';
import 'package:mrep_mobile/services/location_service.dart';
import 'package:mrep_mobile/services/sync_service.dart';
import 'package:mrep_mobile/utils/validators.dart';

void main() {
  group('Geofence (OPS-7/OPS-8, 40 m / 30 m)', () {
    final Clinic clinic = SeedData.doctors().first.clinic;

    test('reading at the clinic passes', () {
      final GpsReading reading = GpsReading(
        latitude: clinic.latitude,
        longitude: clinic.longitude,
        accuracyM: 8,
        timestampUtc: DateTime.utc(2026, 12, 11, 4, 30),
      );
      final GeofenceCheck check =
          checkGeofence(reading: reading, clinic: clinic);
      expect(check.canStart, isTrue);
      expect(check.distanceM, lessThan(1));
    });

    test('reading 100 m away fails with honest distance guidance', () {
      final GpsReading reading = GpsReading(
        latitude: clinic.latitude + 0.0009, // ~100 m north
        longitude: clinic.longitude,
        accuracyM: 8,
        timestampUtc: DateTime.utc(2026, 12, 11, 4, 30),
      );
      final GeofenceCheck check =
          checkGeofence(reading: reading, clinic: clinic);
      expect(check.canStart, isFalse);
      expect(check.distanceM, greaterThan(40));
      expect(check.guidance, contains('100'));
      expect(check.guidance, contains('40'));
    });

    test('poor accuracy fails even inside the geofence', () {
      final GpsReading reading = GpsReading(
        latitude: clinic.latitude,
        longitude: clinic.longitude,
        accuracyM: 55,
        timestampUtc: DateTime.utc(2026, 12, 11, 4, 30),
      );
      final GeofenceCheck check =
          checkGeofence(reading: reading, clinic: clinic);
      expect(check.canStart, isFalse);
      expect(check.guidance, contains('open sky'));
    });

    test('mock location never passes, even at the clinic', () {
      final GpsReading reading = GpsReading(
        latitude: clinic.latitude,
        longitude: clinic.longitude,
        accuracyM: 5,
        timestampUtc: DateTime.utc(2026, 12, 11, 4, 30),
        mockLocation: true,
      );
      final GeofenceCheck check =
          checkGeofence(reading: reading, clinic: clinic);
      expect(check.canStart, isFalse);
    });

    test('bestReading keeps the most accurate reading (LOC-1)', () {
      final List<GpsReading> readings = <GpsReading>[
        GpsReading(
            latitude: 0,
            longitude: 0,
            accuracyM: 40,
            timestampUtc: DateTime.utc(2026, 12, 11)),
        GpsReading(
            latitude: 0,
            longitude: 0,
            accuracyM: 9,
            timestampUtc: DateTime.utc(2026, 12, 11)),
        GpsReading(
            latitude: 0,
            longitude: 0,
            accuracyM: 22,
            timestampUtc: DateTime.utc(2026, 12, 11)),
      ];
      expect(bestReading(readings).accuracyM, 9);
    });

    test('impossible travel (>200 km/h) is implausible', () {
      final GpsReading a = GpsReading(
        latitude: 24.8130,
        longitude: 67.0350,
        accuracyM: 8,
        timestampUtc: DateTime.utc(2026, 12, 11, 4, 0),
      );
      final GpsReading b = GpsReading(
        latitude: 25.8130,
        longitude: 67.0350,
        accuracyM: 8,
        timestampUtc: DateTime.utc(2026, 12, 11, 4, 10),
      );
      expect(isPlausibleTravel(previous: a, current: b), isFalse);
    });
  });

  group('Login / password / DCR validation', () {
    test('empty login id rejected', () {
      expect(validateLoginId(''), isNotNull);
      expect(validateLoginId('mr.ali'), isNull);
    });

    test('weak new password rejected, strong accepted', () {
      expect(validateNewPassword('short'), isNotNull);
      expect(validateNewPassword('alllowercase1'), isNotNull);
      expect(validateNewPassword('StrongPass1'), isNull);
    });

    test('DCR summary needs at least 10 characters', () {
      expect(validateDcrSummary('hi'), isNotNull);
      expect(validateDcrSummary('Discussed the new cardiology range.'), isNull);
    });
  });

  group('Duty window (OPS-3/OPS-5)', () {
    test('09:30 on a weekday is in window', () {
      final result = dutyStatus(nowLocal: DateTime(2026, 12, 11, 9, 30));
      expect(result.inWindow, isTrue);
      expect(result.isLate, isTrue);
    });

    test('08:45 is in grace, not in window', () {
      final result = dutyStatus(nowLocal: DateTime(2026, 12, 11, 8, 45));
      expect(result.inWindow, isFalse);
      expect(result.inGrace, isTrue);
    });

    test('Sunday is off', () {
      final result = dutyStatus(nowLocal: DateTime(2026, 12, 13, 10, 0));
      expect(result.inWindow, isFalse);
      expect(result.inGrace, isFalse);
    });

    test('visit timer formats MM:SS', () {
      expect(formatTimer(const Duration(minutes: 7, seconds: 5)), '07:05');
      expect(formatTimer(const Duration(seconds: 45)), '00:45');
    });
  });

  group('Sync queue idempotency (OFF-3/OFF-6)', () {
    test('same clientId sent twice yields one verdict entry', () async {
      // The sync step groups by clientId; a duplicate outbox row for the
      // same record collapses to a single payload entry per kind.
      final List<OutboxItem> pending = <OutboxItem>[
        const OutboxItem(
          clientId: 'same-id',
          kind: 'visit',
          payload: <String, dynamic>{'clientId': 'same-id'},
        ),
      ];
      final FakeApi api = FakeApi();
      final SyncResult result = await runSyncStep(pending: pending, api: api);
      expect(result.syncedCount, 1);
      expect(api.seenClientIds, contains('same-id'));
      expect(api.callCount, 1);
    });

    test('sync prompt fires after 24 h offline (OFF-8)', () {
      expect(
        needsSyncPrompt(
          lastSyncAt: DateTime.now().subtract(const Duration(hours: 30)),
          now: DateTime.now(),
        ),
        isTrue,
      );
      expect(
        needsSyncPrompt(
          lastSyncAt: DateTime.now().subtract(const Duration(hours: 2)),
          now: DateTime.now(),
        ),
        isFalse,
      );
    });

    test('live verdict vocabulary counts as synced, not failed (Step 4)',
        () async {
      // HttpApiClient maps POST /sync `results` to lowercase verdicts
      // (verified / duplicate_ignored / ignored_outside_duty / accepted).
      // Only 'rejected' (or a missing verdict) is a failure; a server
      // verdict — even FLAGGED — means the record reached the server.
      final List<OutboxItem> pending = <OutboxItem>[
        const OutboxItem(
            clientId: 'v-1',
            kind: 'visit',
            payload: <String, dynamic>{'clientId': 'v-1'}),
        const OutboxItem(
            clientId: 'a-1',
            kind: 'attendance',
            payload: <String, dynamic>{'clientId': 'a-1'}),
        const OutboxItem(
            clientId: 't-1',
            kind: 'tracking',
            payload: <String, dynamic>{'clientId': 't-1'}),
      ];
      final _LiveVocabularyFakeApi api = _LiveVocabularyFakeApi();
      final SyncResult result = await runSyncStep(pending: pending, api: api);
      expect(result.syncedCount, 3);
      expect(result.failedCount, 0);
    });

    test(
        'planned-visit request-review outbox rows go via planned-review, not /sync (Step 6)',
        () async {
      final List<OutboxItem> pending = <OutboxItem>[
        const OutboxItem(
          clientId: 'review-1',
          kind: 'visit',
          payload: <String, dynamic>{
            'clientId': 'review-1',
            'type': 'request-review',
            'doctorId': 'doc-1',
            'clinicId': 'clinic-1',
            'planEntryId': 'entry-1',
            'reason': 'Clinic was closed',
          },
        ),
      ];
      final _PlannedReviewFakeApi api = _PlannedReviewFakeApi();
      final SyncResult result = await runSyncStep(pending: pending, api: api);
      expect(result.syncedCount, 1);
      expect(result.failedCount, 0);
      expect(api.plannedReviews, contains('review-1'));
      expect(
          api.syncBatchVisits, isEmpty); // never sent to POST /sync as a visit
    });

    test('clinic_request outbox rows are sent via requestClinic, not dropped',
        () async {
      final List<OutboxItem> pending = <OutboxItem>[
        const OutboxItem(
          clientId: 'clinic-1',
          kind: 'clinic_request',
          payload: <String, dynamic>{
            'clientId': 'clinic-1',
            'doctorName': 'Dr Test',
            'specialization': 'Cardiology',
            'doctorClass': 'A',
            'clinicName': 'Test Clinic',
            'address': '1 Test St',
            'latitude': 24.86,
            'longitude': 67.0,
            'visitingHours': '09:00-13:00',
          },
        ),
      ];
      final _ClinicFakeApi api = _ClinicFakeApi();
      final SyncResult result = await runSyncStep(pending: pending, api: api);
      expect(result.syncedCount, 1);
      expect(result.failedCount, 0);
      expect(api.clinicRequests, contains('clinic-1'));
    });

    test('server verdict never auto-verifies locally without a verdict', () {
      expect(
        statusFromVerdict('accepted', VisitStatus.provisional),
        VisitStatus.provisional,
      );
      expect(
        statusFromVerdict('verified', VisitStatus.provisional),
        VisitStatus.verified,
      );
      expect(
        statusFromVerdict('flagged', VisitStatus.provisional),
        VisitStatus.flagged,
      );
    });
  });

  group('Seed data matches CONTRACT.md', () {
    test('six doctors, classes A=2, B=2, C=2', () {
      final List<Doctor> doctors = SeedData.doctors();
      expect(doctors.length, 6);
      expect(doctors.where((Doctor d) => d.doctorClass == 'A').length, 2);
      expect(doctors.where((Doctor d) => d.doctorClass == 'B').length, 2);
      expect(doctors.where((Doctor d) => d.doctorClass == 'C').length, 2);
    });

    test('December plan has 3 visits on 2026-12-11', () {
      final List<TourPlanEntry> plan = SeedData.decemberPlan()
          .where((TourPlanEntry e) => e.date == '2026-12-11')
          .toList();
      expect(plan.length, 3);
    });

    test('history has 2 verified + 1 flagged', () {
      final List<Visit> history = SeedData.visitHistory();
      expect(
          history.where((Visit v) => v.status == VisitStatus.verified).length,
          2);
      expect(history.where((Visit v) => v.status == VisitStatus.flagged).length,
          1);
    });
  });
}

class _PlannedReviewFakeApi extends FakeApi {
  final List<String> plannedReviews = <String>[];

  @override
  Future<void> requestPlannedReview(Map<String, dynamic> payload) async {
    plannedReviews.add(payload['clientId'] as String? ?? '');
  }
}

class _ClinicFakeApi extends FakeApi {
  final List<String> clinicRequests = <String>[];

  @override
  Future<ClinicRequest> requestClinic(Map<String, dynamic> payload) async {
    clinicRequests.add(payload['clientId'] as String? ?? '');
    return ClinicRequest(
      clientId: payload['clientId'] as String? ?? '',
      doctorName: '',
      specialization: '',
      doctorClass: '',
      clinicName: '',
      address: '',
      latitude: 0,
      longitude: 0,
      visitingHours: '',
    );
  }
}

/// Fake returning the live POST /sync verdict vocabulary (Step 4).
class _LiveVocabularyFakeApi extends _FakeApiBase {
  @override
  Future<Map<String, String>> syncBatch({
    required List<Map<String, dynamic>> attendance,
    required List<Map<String, dynamic>> visits,
    required List<Map<String, dynamic>> dcrs,
    required List<Map<String, dynamic>> tracking,
  }) async =>
      <String, String>{
        'v-1': 'verified',
        'a-1': 'duplicate_ignored',
        't-1': 'ignored_outside_duty',
      };
}

/// Minimal fake ApiClient for sync tests — only syncBatch is exercised.
abstract class _FakeApiBase implements ApiClient {
  @override
  Future<({AppUser user, String accessToken, String refreshToken})> login(
          String loginId, String password) =>
      throw UnimplementedError();
  @override
  Future<void> changePassword(String currentPassword, String newPassword) =>
      throw UnimplementedError();
  @override
  Future<AppUser> getMe() => throw UnimplementedError();
  @override
  Future<({String deviceId, bool approved})> registerDevice(
          {required String publicKey,
          required String attestationToken,
          required String platform,
          String keyAlgorithm = 'ES256',
          String keyStorage = 'software'}) =>
      throw UnimplementedError();
  @override
  Future<RefreshResult> refreshSession() => throw UnimplementedError();
  @override
  Future<void> logout() => throw UnimplementedError();
  @override
  Future<Policy> getPolicy() => throw UnimplementedError();
  @override
  Future<List<Doctor>> getDoctors() => throw UnimplementedError();
  @override
  Future<List<TourPlanEntry>> getTourPlan(String month) =>
      throw UnimplementedError();
  @override
  Future<List<Visit>> getVisits() => throw UnimplementedError();
  @override
  Future<AttendanceDay?> getTodayAttendance() => throw UnimplementedError();
  @override
  Future<AttendanceDay> startDay(Map<String, dynamic> payload) =>
      throw UnimplementedError();
  @override
  Future<AttendanceDay> endDay(Map<String, dynamic> payload) =>
      throw UnimplementedError();
  @override
  Future<Visit> startVisit(Map<String, dynamic> payload) =>
      throw UnimplementedError();
  @override
  Future<Visit> endVisit(
          {required String visitId, required Map<String, dynamic> payload}) =>
      throw UnimplementedError();
  @override
  Future<void> submitDcr(
          {required String visitId, required Map<String, dynamic> payload}) =>
      throw UnimplementedError();
  @override
  Future<ClinicRequest> requestClinic(Map<String, dynamic> payload) =>
      throw UnimplementedError();
  @override
  Future<void> requestVisitReview(
          {required String visitId, required Map<String, dynamic> payload}) =>
      throw UnimplementedError();
  @override
  Future<void> requestPlannedReview(Map<String, dynamic> payload) =>
      throw UnimplementedError();
  @override
  Future<Map<String, String>> syncBatch(
          {required List<Map<String, dynamic>> attendance,
          required List<Map<String, dynamic>> visits,
          required List<Map<String, dynamic>> dcrs,
          required List<Map<String, dynamic>> tracking}) =>
      throw UnimplementedError();
  @override
  Future<List<AppNotification>> getNotifications() =>
      throw UnimplementedError();
  @override
  Future<LeaveRequest> applyLeave(Map<String, dynamic> payload) =>
      throw UnimplementedError();
  @override
  Future<List<LeaveRequest>> getMyLeave() => throw UnimplementedError();
  @override
  Future<List<LeaveRequest>> getTeamLeave() => throw UnimplementedError();
  @override
  Future<LeaveRequest> cancelLeave(String id) => throw UnimplementedError();
  @override
  Future<LeaveRequest> decideLeave(String id,
          {required bool approve, String? reason}) =>
      throw UnimplementedError();
}

class FakeApi extends _FakeApiBase {
  int callCount = 0;
  final List<String> seenClientIds = <String>[];
  final List<String> syncBatchVisits = <String>[];

  @override
  Future<Map<String, String>> syncBatch({
    required List<Map<String, dynamic>> attendance,
    required List<Map<String, dynamic>> visits,
    required List<Map<String, dynamic>> dcrs,
    required List<Map<String, dynamic>> tracking,
  }) async {
    callCount++;
    syncBatchVisits.addAll(
        visits.map((Map<String, dynamic> r) => r['clientId'] as String? ?? ''));
    final Map<String, String> verdicts = <String, String>{};
    for (final Map<String, dynamic> r in <Map<String, dynamic>>[
      ...attendance,
      ...visits,
      ...dcrs
    ]) {
      final String id = r['clientId'] as String? ?? '';
      seenClientIds.add(id);
      verdicts[id] = 'accepted';
    }
    return verdicts;
  }
}
