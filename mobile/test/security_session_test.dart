// Persistent login + device signing + encrypted storage + pinning tests.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:cryptography/cryptography.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart' as geo;
import 'package:google_fonts/google_fonts.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:mrep_mobile/main.dart';
import 'package:mrep_mobile/models/models.dart';
import 'package:mrep_mobile/services/api_client.dart';
import 'package:mrep_mobile/services/cert_pinning.dart';
import 'package:mrep_mobile/services/device_trust.dart';
import 'package:mrep_mobile/services/local_crypto.dart';
import 'package:mrep_mobile/services/local_database.dart';
import 'package:mrep_mobile/services/p256.dart';
import 'package:mrep_mobile/services/payload_signing.dart';
import 'package:mrep_mobile/services/secure_store.dart';
import 'package:mrep_mobile/services/session_store.dart';
import 'package:mrep_mobile/state/app_state.dart';
import 'package:sqflite_common_ffi/sqflite_ffi.dart';

import 'fake_geolocator_adapter.dart';

const AppUser _ali = AppUser(
  id: 'u-ali',
  loginId: 'mr.ali',
  name: 'Ali Khan',
  role: 'MR',
  territory: 'Clifton',
  companyName: 'Nova Pharma',
);

class FakeApi implements ApiClient {
  RefreshResult refreshResult = RefreshResult.success;
  AppUser loginUser = _ali;
  bool loggedOut = false;
  int refreshCalls = 0;

  @override
  Future<({AppUser user, String accessToken, String refreshToken})> login(
          String loginId, String password) async =>
      (user: loginUser, accessToken: 'access-1', refreshToken: 'refresh-1');
  @override
  Future<void> changePassword(String c, String n) async {}
  @override
  Future<AppUser> getMe() async => loginUser;
  @override
  Future<({String deviceId, bool approved})> registerDevice(
          {required String publicKey,
          required String attestationToken,
          required String platform,
          String keyAlgorithm = 'ES256',
          String keyStorage = 'software'}) async =>
      (deviceId: 'device-1', approved: true);
  @override
  Future<RefreshResult> refreshSession() async {
    refreshCalls++;
    return refreshResult;
  }

  @override
  Future<void> logout() async => loggedOut = true;
  @override
  Future<Policy> getPolicy() async => Policy.defaults();
  @override
  Future<List<Doctor>> getDoctors() async => <Doctor>[];
  @override
  Future<List<TourPlanEntry>> getTourPlan(String month) async =>
      <TourPlanEntry>[];
  @override
  Future<List<Visit>> getVisits() async => <Visit>[];
  @override
  Future<AttendanceDay?> getTodayAttendance() async => null;
  @override
  Future<AttendanceDay> startDay(Map<String, dynamic> p) =>
      throw UnimplementedError();
  @override
  Future<AttendanceDay> endDay(Map<String, dynamic> p) =>
      throw UnimplementedError();
  @override
  Future<Visit> startVisit(Map<String, dynamic> p) =>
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
  Future<ClinicRequest> requestClinic(Map<String, dynamic> p) =>
      throw UnimplementedError();
  @override
  Future<void> requestVisitReview(
          {required String visitId, required Map<String, dynamic> payload}) =>
      throw UnimplementedError();
  @override
  Future<void> requestPlannedReview(Map<String, dynamic> p) =>
      throw UnimplementedError();
  @override
  Future<Map<String, String>> syncBatch(
          {required List<Map<String, dynamic>> attendance,
          required List<Map<String, dynamic>> visits,
          required List<Map<String, dynamic>> dcrs,
          required List<Map<String, dynamic>> tracking}) async =>
      <String, String>{};
  @override
  Future<List<AppNotification>> getNotifications() async => <AppNotification>[];
  @override
  Future<LeaveRequest> applyLeave(Map<String, dynamic> payload) =>
      throw UnimplementedError();
  @override
  Future<List<LeaveRequest>> getMyLeave() async => <LeaveRequest>[];
  @override
  Future<List<LeaveRequest>> getTeamLeave() async => <LeaveRequest>[];
  @override
  Future<LeaveRequest> cancelLeave(String id) => throw UnimplementedError();
  @override
  Future<LeaveRequest> decideLeave(String id,
          {required bool approve, String? reason}) =>
      throw UnimplementedError();
}

Future<
    ({
      AppState state,
      InMemorySecureStore store,
      LocalDatabase db,
      Directory dir
    })> _makeState(FakeApi api) async {
  final InMemorySecureStore store = InMemorySecureStore();
  final Directory dir = await Directory.systemTemp.createTemp('mrep-test-');
  final LocalDatabase db = LocalDatabase(
    secureStore: store,
    databaseFactory: databaseFactoryFfi,
    databasePath: '${dir.path}/mrep.db',
  );
  final AppState state = AppState(
    api: api,
    localDatabase: db,
    secureStore: store,
    deviceKeyService: SoftwareDeviceKeyService(store),
  );
  return (state: state, store: store, db: db, dir: dir);
}

void main() {
  sqfliteFfiInit();
  GoogleFonts.config.allowRuntimeFetching = false;

  group('Persistent login', () {
    test('stored session restores straight home, refresh in background',
        () async {
      final FakeApi api = FakeApi();
      final env = await _makeState(api);
      await SessionStore(env.store).save(const StoredSession(
        refreshToken: 'refresh-1',
        user: _ali,
        demo: false,
        deviceId: 'device-1',
      ));
      await env.state.restoreSession();
      expect(env.state.isLoggedIn, isTrue);
      expect(env.state.user?.loginId, 'mr.ali');
      expect(env.state.restoringSession, isFalse);
      await Future<void>.delayed(const Duration(milliseconds: 100));
      expect(api.refreshCalls, greaterThanOrEqualTo(1));
      expect(env.state.isLoggedIn, isTrue);
      await env.db.close();
    });

    test('no stored session goes to login', () async {
      final env = await _makeState(FakeApi());
      await env.state.restoreSession();
      expect(env.state.isLoggedIn, isFalse);
      expect(env.state.restoringSession, isFalse);
      await env.db.close();
    });

    test('revoked refresh clears session and returns to login', () async {
      final FakeApi api = FakeApi()..refreshResult = RefreshResult.revoked;
      final env = await _makeState(api);
      await SessionStore(env.store).save(const StoredSession(
        refreshToken: 'refresh-dead',
        user: _ali,
        demo: false,
        deviceId: 'device-1',
      ));
      await env.state.restoreSession();
      await Future<void>.delayed(const Duration(milliseconds: 100));
      expect(env.state.isLoggedIn, isFalse);
      expect(env.state.error, contains('session has ended'));
      expect(await SessionStore(env.store).load(), isNull);
      await env.db.close();
    });

    test('offline at launch keeps cached session/home', () async {
      final FakeApi api = FakeApi()
        ..refreshResult = RefreshResult.transportFailure;
      final env = await _makeState(api);
      await SessionStore(env.store).save(const StoredSession(
        refreshToken: 'refresh-1',
        user: _ali,
        demo: false,
        deviceId: 'device-1',
      ));
      await env.state.restoreSession();
      await Future<void>.delayed(const Duration(milliseconds: 100));
      expect(env.state.isLoggedIn, isTrue);
      expect(await SessionStore(env.store).load(), isNotNull);
      await env.db.close();
    });

    test('login persists session; logout clears only session keys', () async {
      final FakeApi api = FakeApi();
      final env = await _makeState(api);
      expect(await env.state.login('mr.ali', 'Mr@123'), isTrue,
          reason: 'error: ${env.state.error}');
      final StoredSession? stored = await SessionStore(env.store).load();
      expect(stored?.refreshToken, 'refresh-1');
      expect(stored?.deviceId, 'device-1');
      expect(stored?.demo, isFalse);
      // No password / access token anywhere in secure storage.
      expect(env.store.values.values.join(), isNot(contains('Mr@123')));
      expect(env.store.values.values.join(), isNot(contains('access-1')));

      await env.state.logout();
      expect(api.loggedOut, isTrue);
      expect(env.state.isLoggedIn, isFalse);
      expect(await SessionStore(env.store).load(), isNull);
      // Device identity key + DB encryption key survive ordinary logout.
      expect(env.store.values.keys, contains('mrep.device.softwareKey.v1'));
      expect(env.store.values.keys, contains('mrep.db.key.v1'));
      await env.db.close();
    });

    test('change password clears session and returns to login', () async {
      final env = await _makeState(FakeApi());
      await env.state.login('mr.ali', 'Mr@123');
      expect(await env.state.changePassword('Mr@123', 'NewPass123'), isTrue);
      expect(env.state.isLoggedIn, isFalse);
      expect(env.state.error, contains('sign in again'));
      expect(await SessionStore(env.store).load(), isNull);
      await env.db.close();
    });

    test('different user login wipes prior user local rows', () async {
      final FakeApi api = FakeApi();
      final env = await _makeState(api);
      await env.state.login('mr.ali', 'Mr@123');
      await env.db.enqueue(
        const OutboxItem(
          clientId: 'row-1',
          kind: 'visit',
          payload: <String, dynamic>{'clientId': 'row-1'},
        ),
        owner: 'live:mr.ali',
      );
      expect(await env.db.pendingCount(owner: 'live:mr.ali'), 1);
      await env.state.logout();
      api.loginUser = const AppUser(
        id: 'u-sara',
        loginId: 'mr.sara',
        name: 'Sara Malik',
        role: 'MR',
        territory: 'Gulshan',
        companyName: 'Nova Pharma',
      );
      await env.state.login('mr.sara', 'Mr@123');
      expect(await env.db.pendingCount(), 0);
      await env.db.close();
    });

    testWidgets('gate pass + stored session shows home, not login',
        (WidgetTester tester) async {
      final FakeApi api = FakeApi();
      // Real IO (temp DB) must run outside the fake-async zone.
      final env = await tester.runAsync(() async {
        final e = await _makeState(api);
        await SessionStore(e.store).save(const StoredSession(
          refreshToken: 'refresh-1',
          user: _ali,
          demo: false,
          deviceId: 'device-1',
        ));
        return e;
      });
      final AppState state = AppState(
        api: api,
        localDatabase: env!.db,
        secureStore: env.store,
        deviceKeyService: SoftwareDeviceKeyService(env.store),
        geolocatorAdapter: FakeGeolocatorAdapter(
          positions: <geo.Position>[
            FakeGeolocatorAdapter.position(
                lat: 24.81305, lng: 67.03505, accuracy: 8),
          ],
        ),
      );
      // GoogleFonts (home theme) throws async when fetching is disabled
      // in tests; swallow only that, rethrow anything else.
      await runZonedGuarded(() async {
        await tester.pumpWidget(MRepApp(appState: state));
      }, (Object e, StackTrace st) {
        if (!e.toString().contains('GoogleFonts') &&
            !e.toString().contains('Inter-Regular')) {
          throw e;
        }
      });
      // Gate + restore involve real async (DB); let it run, then pump.
      await tester.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 500)));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 100));
      expect(find.text('Sign in'), findsNothing);
      expect(find.text('Today'), findsWidgets);
      // Home theme uses GoogleFonts; font fetching is disabled in tests
      // and surfaces as an async exception — drain it, it is unrelated
      // to session routing.
      await tester.pump(const Duration(seconds: 1));
      tester.takeException();
      await tester.runAsync(() => env.db.close());
    });
  });

  group('HttpApiClient refresh semantics', () {
    test('rotation persists via callback', () async {
      final HttpApiClient client = HttpApiClient(
        baseUrl: 'https://api.example.com/api/v1',
        httpClient: MockClient((http.Request req) async => http.Response(
              jsonEncode(<String, String>{
                'accessToken': 'access-2',
                'refreshToken': 'refresh-2',
              }),
              200,
            )),
      );
      String? rotated;
      client.onRefreshTokenRotated = (String t) => rotated = t;
      client.restoreSession(refreshToken: 'refresh-1', deviceId: 'd1');
      expect(await client.refreshSession(), RefreshResult.success);
      expect(rotated, 'refresh-2');
    });

    test('401 is revoked, transport error keeps token', () async {
      final HttpApiClient revoked = HttpApiClient(
        baseUrl: 'https://api.example.com/api/v1',
        httpClient: MockClient((http.Request req) async => http.Response(
              jsonEncode(<String, dynamic>{
                'error': <String, String>{
                  'code': 'UNAUTHORIZED',
                  'message': 'Refresh token revoked',
                },
              }),
              401,
            )),
      );
      String? message;
      revoked.onSessionRevoked = (String m) => message = m;
      revoked.restoreSession(refreshToken: 'refresh-1');
      expect(await revoked.refreshSession(), RefreshResult.revoked);
      expect(message, 'Refresh token revoked');
      expect(revoked.hasRefreshToken, isFalse);

      final HttpApiClient offline = HttpApiClient(
        baseUrl: 'https://api.example.com/api/v1',
        httpClient: MockClient(
            (http.Request req) async => throw http.ClientException('offline')),
      );
      offline.restoreSession(refreshToken: 'refresh-1');
      expect(await offline.refreshSession(), RefreshResult.transportFailure);
      expect(offline.hasRefreshToken, isTrue);
    });
  });

  group('Canonical JSON + device signing', () {
    test('canonical JSON sorts keys, keeps nulls, JS numbers', () {
      expect(
        canonicalJson(<String, dynamic>{
          'b': 24.0,
          'a': null,
          'c': <dynamic>[1, 24.81305, 'x'],
          'd': <String, dynamic>{'z': true, 'y': -0.0},
        }),
        '{"a":null,"b":24,"c":[1,24.81305,"x"],"d":{"y":0,"z":true}}',
      );
    });

    test('signed bytes exclude signature fields, include sequence', () {
      final List<int> bytes =
          canonicalSignedBytes('visit.start', <String, dynamic>{
        'clientId': 'v1',
        'sequence': 7,
        'signatureVersion': 1,
        'signedAt': '2026-12-12T00:00:00.000Z',
        'deviceSignature': 'AAA',
        'signature': 'AAA',
      });
      expect(
        utf8.decode(bytes),
        'mrep-v1\nvisit.start\n{"clientId":"v1","sequence":7,'
        '"signatureVersion":1,"signedAt":"2026-12-12T00:00:00.000Z"}',
      );
    });

    test('sign + verify; tampering fails; sequence is monotonic', () async {
      final InMemorySecureStore store = InMemorySecureStore();
      final SoftwareDeviceKeyService keys = SoftwareDeviceKeyService(store);
      final PayloadSigner signer =
          PayloadSigner(deviceKeys: keys, secureStore: store);
      final Map<String, dynamic> payload = <String, dynamic>{
        'clientId': 'v1',
        'type': 'start',
        'readings': <Map<String, dynamic>>[
          <String, dynamic>{'lat': 24.81305, 'lng': 67.03505, 'accuracy': 8.0},
        ],
      };
      final Map<String, dynamic> signed =
          await signer.signPayload('sync.visit.start', payload);
      expect(signed['signatureVersion'], 1);
      expect(signed['sequence'], 1);
      expect(base64Decode(signed['deviceSignature'] as String).length, 64);
      expect(signed['signature'], signed['deviceSignature']);

      final String publicKey = await keys.ensureKeyPair();
      expect(base64Decode(publicKey).length, 91); // SPKI DER P-256
      expect(await keys.keyStorage, 'software');
      expect(
        await verifySignedPayload(
          kind: 'sync.visit.start',
          payload: signed,
          publicKeySpkiBase64: publicKey,
        ),
        isTrue,
      );
      final Map<String, dynamic> tampered = Map<String, dynamic>.from(signed);
      tampered['readings'] = <Map<String, dynamic>>[
        <String, dynamic>{'lat': 25.0, 'lng': 67.03505, 'accuracy': 8.0},
      ];
      expect(
        await verifySignedPayload(
          kind: 'sync.visit.start',
          payload: tampered,
          publicKeySpkiBase64: publicKey,
        ),
        isFalse,
      );
      // Wrong kind also fails.
      expect(
        await verifySignedPayload(
          kind: 'visit.start',
          payload: signed,
          publicKeySpkiBase64: publicKey,
        ),
        isFalse,
      );
      // Sequence survives a new signer over the same store.
      final PayloadSigner signer2 =
          PayloadSigner(deviceKeys: keys, secureStore: store);
      final Map<String, dynamic> signed2 =
          await signer2.signPayload('sync.visit.start', payload);
      expect(signed2['sequence'], 2);
    });

    test('P-256 matches independent Node/OpenSSL vector', () {
      List<int> hex(String h) => <int>[
            for (int i = 0; i < h.length; i += 2)
              int.parse(h.substring(i, i + 2), radix: 16),
          ];
      final List<int> d =
          hex('1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcd');
      final ({List<int> x, List<int> y}) point = P256.publicPoint(d);
      expect(
        point.x,
        hex('2d562a617e9dfb0437d6613a0386fbb9c2418e8e8957d4d7a9fd7b151888327a'),
      );
      expect(
        spkiBase64FromPoint(point.x, point.y),
        'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAELVYqYX6d+wQ31mE6A4b7ucJBjo6JV9TXqf17FRiIMno47NfZtrFmdG2FuXT7imuf0rqzi5pA7dtgCKOA0Hhszw==',
      );
      // Signature produced by Node crypto (ECDSA/SHA-256, ieee-p1363).
      final List<int> nodeSig = hex(
          'd86637c967f5f42d546e507435aaed4808736421b367303a171a1b552d0c8006f4b242e3e0d0ccea1057c685e2bc44c1eb765d29f43b29febdc004dc7ba010ef');
      expect(
        P256.verify(
          x: point.x,
          y: point.y,
          message: utf8.encode('mrep-test-vector'),
          signature: nodeSig,
        ),
        isTrue,
      );
      // Our deterministic signature verifies and is stable.
      final List<int> sig1 = P256.sign(d, utf8.encode('mrep-test-vector'));
      final List<int> sig2 = P256.sign(d, utf8.encode('mrep-test-vector'));
      expect(sig1, sig2);
      expect(
        P256.verify(
          x: point.x,
          y: point.y,
          message: utf8.encode('mrep-test-vector'),
          signature: sig1,
        ),
        isTrue,
      );
    });

    test('sync kind mapping', () {
      expect(
          PayloadKind.syncKindFor(
              'attendance', <String, dynamic>{'type': 'start-day'}),
          'sync.attendance.start-day');
      expect(
          PayloadKind.syncKindFor('visit', <String, dynamic>{'type': 'visit'}),
          'sync.visit.visit');
      expect(
          PayloadKind.syncKindFor(
              'visit', <String, dynamic>{'type': 'request-review'}),
          'visit.planned-review');
      expect(PayloadKind.syncKindFor('dcr', <String, dynamic>{}), 'sync.dcr');
      expect(PayloadKind.syncKindFor('tracking', <String, dynamic>{}),
          'sync.tracking');
      expect(PayloadKind.syncKindFor('clinic_request', <String, dynamic>{}),
          'clinic.request');
      expect(PayloadKind.syncKindFor('visit_review', <String, dynamic>{}),
          'visit.request-review');
    });
  });

  group('Encrypted local storage (M9/M15)', () {
    test('AES-GCM ciphertext hides plaintext and round-trips', () async {
      final LocalCrypto crypto = LocalCrypto(InMemorySecureStore());
      const String secret = 'Dr Secret, lat 24.81305, DCR: discussed X';
      final String stored = await crypto.encryptString(secret, aad: 'outbox');
      expect(stored, startsWith('enc:v1:'));
      expect(stored, isNot(contains('Secret')));
      expect(stored, isNot(contains('24.81305')));
      expect(await crypto.decryptString(stored, aad: 'outbox'), secret);
      // Tamper: flip a ciphertext character.
      final String tampered = '${stored.substring(0, stored.length - 4)}AAAA';
      expect(
        () => crypto.decryptString(tampered, aad: 'outbox'),
        throwsA(anything),
      );
    });

    test('outbox rows are encrypted in the DB file', () async {
      final env = await _makeState(FakeApi());
      await env.db.enqueue(
        const OutboxItem(
          clientId: 'row-secret',
          kind: 'dcr',
          payload: <String, dynamic>{
            'clientId': 'row-secret',
            'summary': 'SECRET-DCR-TEXT',
          },
        ),
        owner: 'live:mr.ali',
      );
      final List<Map<String, Object?>> raw =
          await (await env.db.database).query('outbox');
      final String storedPayload = raw.first['payload'] as String;
      expect(storedPayload, startsWith('enc:v1:'));
      expect(storedPayload, isNot(contains('SECRET-DCR-TEXT')));
      final List<OutboxItem> pending =
          await env.db.pendingOutbox(owner: 'live:mr.ali');
      expect(pending.single.payload['summary'], 'SECRET-DCR-TEXT');
      // Owner partition: another owner sees nothing.
      expect(await env.db.pendingOutbox(owner: 'demo:mr.ali'), isEmpty);
      await env.db.close();
    });

    test('v1 plaintext DB migrates without losing pending outbox', () async {
      final Directory dir =
          await Directory.systemTemp.createTemp('mrep-migrate-');
      final String path = '${dir.path}/mrep.db';
      final Database old = await databaseFactoryFfi.openDatabase(
        path,
        options: OpenDatabaseOptions(
          version: 1,
          onCreate: (Database db, int v) async {
            await db.execute(
                'CREATE TABLE attendance(clientId TEXT PRIMARY KEY, date TEXT, startedAt TEXT, endedAt TEXT, isLate INTEGER, isEarly INTEGER, autoClosed INTEGER, syncState TEXT, policyVersion TEXT)');
            await db.execute(
                'CREATE TABLE visits(clientId TEXT PRIMARY KEY, id TEXT, doctorId TEXT, doctorName TEXT, specialization TEXT, doctorClass TEXT, clinicName TEXT, clinicLat REAL, clinicLon REAL, startedAt TEXT, endedAt TEXT, status TEXT, distanceM REAL, accuracyM REAL, policyVersion TEXT, reasons TEXT, syncState TEXT, isOutsidePlan INTEGER, outsidePlanReason TEXT)');
            await db.execute(
                'CREATE TABLE dcrs(clientId TEXT PRIMARY KEY, visitId TEXT, summary TEXT, products TEXT, samples TEXT, feedback TEXT, nextFollowUp TEXT, outcome TEXT)');
            await db.execute(
                'CREATE TABLE clinic_requests(clientId TEXT PRIMARY KEY, doctorName TEXT, specialization TEXT, doctorClass TEXT, clinicName TEXT, address TEXT, latitude REAL, longitude REAL, visitingHours TEXT, status TEXT)');
            await db.execute(
                'CREATE TABLE outbox(clientId TEXT PRIMARY KEY, kind TEXT, payload TEXT, attempts INTEGER, lastError TEXT, createdAt TEXT)');
            await db
                .execute('CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT)');
          },
        ),
      );
      await old.insert('outbox', <String, Object?>{
        'clientId': 'legacy-1',
        'kind': 'visit',
        'payload': jsonEncode(<String, dynamic>{
          'clientId': 'legacy-1',
          'type': 'visit',
          'doctorId': 'doc-1',
        }),
        'attempts': 2,
        'lastError': null,
        'createdAt': '2026-12-11T00:00:00.000Z',
      });
      await old.close();

      final LocalDatabase db = LocalDatabase(
        secureStore: InMemorySecureStore(),
        databaseFactory: databaseFactoryFfi,
        databasePath: path,
      );
      final List<OutboxItem> pending = await db.pendingOutbox();
      expect(pending.single.clientId, 'legacy-1');
      expect(pending.single.payload['doctorId'], 'doc-1');
      expect(pending.single.attempts, 2);
      final List<Map<String, Object?>> raw =
          await (await db.database).query('outbox');
      expect(raw.single['payload'] as String, startsWith('enc:v1:'));
      expect(raw.single['payload'] as String, isNot(contains('doc-1')));
      await db.close();
    });
  });

  group('Demo sync never discards without a verdict (M15)', () {
    test('verdict rows drain, no-verdict rows stay pending', () async {
      final env = await _makeState(FakeApi());
      await SessionStore(env.store).save(const StoredSession(
        refreshToken: 'demo-refresh',
        user: _ali,
        demo: true,
        deviceId: 'demo-device',
      ));
      await env.state.restoreSession();
      await Future<void>.delayed(const Duration(milliseconds: 300));
      expect(env.state.demoMode, isTrue);

      await env.db.enqueue(
        const OutboxItem(
          clientId: 'demo-visit',
          kind: 'visit',
          payload: <String, dynamic>{'clientId': 'demo-visit', 'type': 'visit'},
        ),
        owner: 'demo:mr.ali',
      );
      await env.db.enqueue(
        const OutboxItem(
          clientId: 'demo-unknown',
          kind: 'mystery',
          payload: <String, dynamic>{'clientId': 'demo-unknown'},
        ),
        owner: 'demo:mr.ali',
      );
      await env.state.syncNow();
      final List<OutboxItem> pending =
          await env.db.pendingOutbox(owner: 'demo:mr.ali');
      // DemoApiClient gave a verdict for the visit (drained); the
      // unknown kind got NO verdict and must remain, not be discarded.
      expect(
          pending.map((OutboxItem i) => i.clientId), contains('demo-unknown'));
      expect(pending.map((OutboxItem i) => i.clientId),
          isNot(contains('demo-visit')));
      await env.db.close();
    });
  });

  group('SSL pinning config (M8)', () {
    test('pin parsing: unset, hex, base64, invalid', () {
      expect(parseCertPin(''), isNull);
      expect(parseCertPin('not-a-pin'), isNull);
      final List<int> bytes = List<int>.generate(32, (int i) => i);
      final String hex =
          bytes.map((int b) => b.toRadixString(16).padLeft(2, '0')).join();
      expect(parseCertPin(hex), bytes);
      expect(parseCertPin(base64Encode(bytes)), bytes);
    });

    test('pin decision: unset allows, set requires exact match + host', () {
      final List<int> pin = List<int>.generate(32, (int i) => i);
      final String pinB64 = base64Encode(pin);
      expect(
        pinDecision(
            configuredPin: '',
            host: 'api.example.com',
            apiHost: 'api.example.com',
            certSpkiSha256: null),
        isTrue,
      );
      expect(
        pinDecision(
            configuredPin: pinB64,
            host: 'api.example.com',
            apiHost: 'api.example.com',
            certSpkiSha256: pin),
        isTrue,
      );
      expect(
        pinDecision(
            configuredPin: pinB64,
            host: 'api.example.com',
            apiHost: 'api.example.com',
            certSpkiSha256: List<int>.filled(32, 9)),
        isFalse,
      );
      expect(
        pinDecision(
            configuredPin: pinB64,
            host: 'evil.example.com',
            apiHost: 'api.example.com',
            certSpkiSha256: pin),
        isFalse,
      );
      expect(
        pinDecision(
            configuredPin: pinB64,
            host: 'api.example.com',
            apiHost: 'api.example.com',
            certSpkiSha256: null),
        isFalse,
      );
    });

    test('SPKI extraction from synthetic certificate DER', () async {
      List<int> tlv(int tag, List<int> content) {
        if (content.length < 128) return <int>[tag, content.length, ...content];
        return <int>[tag, 0x81, content.length, ...content];
      }

      final List<int> spki = tlv(0x30, <int>[1, 2, 3, 4, 5]);
      final List<int> tbs = tlv(0x30, <int>[
        ...tlv(0xA0, tlv(0x02, <int>[2])), // version [0]
        ...tlv(0x02, <int>[1]), // serial
        ...tlv(0x30, <int>[0]), // signature
        ...tlv(0x30, <int>[0]), // issuer
        ...tlv(0x30, <int>[0]), // validity
        ...tlv(0x30, <int>[0]), // subject
        ...spki,
      ]);
      final List<int> cert = tlv(0x30, <int>[
        ...tbs,
        ...tlv(0x30, <int>[0]),
        ...tlv(0x03, <int>[0, 9]),
      ]);
      expect(extractSubjectPublicKeyInfo(cert), spki);
      final Hash hash = await Sha256().hash(spki);
      expect(spkiSha256Sync(cert), hash.bytes);
      expect(await certMatchesPin(cert, hash.bytes), isTrue);
      expect(await certMatchesPin(cert, List<int>.filled(32, 0)), isFalse);
      expect(extractSubjectPublicKeyInfo(<int>[1, 2, 3]), isNull);
    });
  });
}
