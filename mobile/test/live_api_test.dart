// Step 4 live-API test (temporary, not part of the shipped suite):
// drives the real HttpApiClient against the live backend on localhost:3000.
// Run: flutter test test/live_api_test.dart   (backend must be running)
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:mrep_mobile/models/models.dart';
import 'package:mrep_mobile/services/api_client.dart';
import 'package:mrep_mobile/services/device_trust.dart';
import 'package:mrep_mobile/services/payload_signing.dart';
import 'package:mrep_mobile/services/secure_store.dart';

void main() {
  test('HttpApiClient against live API', () async {
    final HttpApiClient api = HttpApiClient(
      baseUrl: 'http://localhost:3000/api/v1',
    );
    final ({String accessToken, String refreshToken, AppUser user}) res =
        await api.login('mr.ali', 'Mr@123');
    expect(res.user.loginId, 'mr.ali');
    expect(res.accessToken.isNotEmpty, true);

    final AppUser me = await api.getMe();
    expect(me.loginId, 'mr.ali');

    // getPolicy must not throw on the real {version: int, settings: {...}} shape.
    final Policy policy = await api.getPolicy();
    expect(policy.geofenceRadiusM, 40);
    expect(policy.minVisitMinutes, 5);

    final List<Doctor> doctors = await api.getDoctors();
    expect(doctors.length, greaterThanOrEqualTo(2)); // mr.ali's own doctors
    // (2 seeded; more if a clinic pin was approved for him in the meantime)
    expect(doctors.first.name.isNotEmpty, true);
    expect(doctors.first.clinic.name.isNotEmpty, true);

    // Tour plan must actually return entries from the live API.
    final List<TourPlanEntry> plan = await api.getTourPlan('2026-12');
    expect(plan.isNotEmpty, true);
    expect(plan.first.doctor.name.isNotEmpty, true);

    // Visits must map real fields (startTime/endTime, VERIFIED status).
    final List<Visit> visits = await api.getVisits();
    expect(visits.isNotEmpty, true);
    expect(
      visits.any((Visit v) => v.status == VisitStatus.verified),
      true,
    );

    // Today attendance must map startTime/late from the real record. The
    // day may not be started yet in a freshly seeded DB — start it first
    // (in-geofence reading, mr.ali's seed device is approved).
    // Device key + registration, then signed payloads (protocol v1).
    final InMemorySecureStore store = InMemorySecureStore();
    final SoftwareDeviceKeyService keys = SoftwareDeviceKeyService(store);
    final PayloadSigner signer =
        PayloadSigner(deviceKeys: keys, secureStore: store);
    final ({String deviceId, bool approved}) registration =
        await api.registerDevice(
      publicKey: await keys.ensureKeyPair(),
      attestationToken: 'stub-valid',
      platform: 'android',
      keyAlgorithm: 'ES256',
      keyStorage: await keys.keyStorage,
    );
    // Seed no longer creates fake approved devices: a manager must approve
    // this real registration before field actions (1 user = 1 phone).
    if (!registration.approved) {
      final HttpApiClient manager = HttpApiClient(
        baseUrl: 'http://localhost:3000/api/v1',
      );
      final ({String accessToken, String refreshToken, AppUser user}) mgr =
          await manager.login('admin.nova', 'Admin@123');
      final http.Response approve = await http.post(
        Uri.parse(
          'http://localhost:3000/api/v1/devices/${registration.deviceId}/approve',
        ),
        headers: <String, String>{
          'Authorization': 'Bearer ${mgr.accessToken}',
          'Content-Type': 'application/json',
        },
        body: jsonEncode(<String, dynamic>{}),
      );
      expect(approve.statusCode, 201, reason: approve.body);
    }

    AttendanceDay? today = await api.getTodayAttendance();
    if (today == null) {
      final GpsReading reading = GpsReading(
        latitude: 24.813,
        longitude: 67.035,
        accuracyM: 8,
        timestampUtc: DateTime.now().toUtc(),
      );
      today = await api.startDay(
        await signer
            .signPayload(PayloadKind.attendanceStartDay, <String, dynamic>{
          'clientId': 'live-api-test-day-1',
          'type': 'start-day',
          'date': DateTime.now().toIso8601String().substring(0, 10),
          'startTime': DateTime.now().toUtc().toIso8601String(),
          'readings': <Map<String, dynamic>>[reading.toJson()],
          'policyVersion': policy.version,
          'deviceTime': DateTime.now().toUtc().toIso8601String(),
        }),
      );
      today = await api.getTodayAttendance();
    }
    expect(today, isNotNull);
    expect(today!.startedAtUtc, isNotNull);

    // syncBatch must return per-record verdicts from the real /sync shape.
    final Map<String, String> verdicts = await api.syncBatch(
      attendance: <Map<String, dynamic>>[],
      visits: <Map<String, dynamic>>[],
      dcrs: <Map<String, dynamic>>[],
      tracking: <Map<String, dynamic>>[
        await signer.signPayload('sync.tracking', <String, dynamic>{
          'clientId': 'live-api-test-tracking-1',
          'lat': 24.813,
          'lng': 67.035,
          'accuracy': 8,
          'timestamp': DateTime.now().toUtc().toIso8601String(),
        }),
      ],
    );
    expect(verdicts['live-api-test-tracking-1'], isNotNull);
  });
}
