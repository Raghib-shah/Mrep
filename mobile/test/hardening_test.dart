import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart' as geo;
import 'package:mrep_mobile/models/models.dart';
import 'package:mrep_mobile/services/device_hardening.dart';
import 'package:mrep_mobile/services/geolocator_location_service.dart';
import 'package:mrep_mobile/services/location_gate.dart';

import 'fake_geolocator_adapter.dart';

/// Fake hardening backend: no platform channels, no real device.
/// Mutable so a test can flip signals mid-test.
class FakeHardeningService implements DeviceHardeningService {
  FakeHardeningService({
    this.signals = DeviceHardeningSignals.clean,
    this.network,
  });

  DeviceHardeningSignals signals;
  NetworkPosition? network;

  @override
  Future<DeviceHardeningSignals> check() async => signals;

  @override
  Future<NetworkPosition?> networkPosition() async => network;
}

LocationGate _gate(
  FakeGeolocatorAdapter adapter, {
  DeviceHardeningService? hardening,
  bool? allowEmulatorForTesting,
}) =>
    LocationGate(
      service: GeolocatorLocationService(
        adapter: adapter,
        hardening: hardening ?? FakeHardeningService(),
      ),
      hardening: hardening ?? FakeHardeningService(),
      openLocationSettings: () async => true,
      openAppSettings: () async => true,
      allowEmulatorForTesting: allowEmulatorForTesting,
    );

FakeGeolocatorAdapter _cleanAdapter() => FakeGeolocatorAdapter(
      positions: <geo.Position>[
        FakeGeolocatorAdapter.position(
          lat: 24.81305,
          lng: 67.03505,
          accuracy: 8,
          timestamp: DateTime.now().toUtc(),
        ),
      ],
    );

void main() {
  group('HARDENING gate verdicts (live mode blocks, demo does not)', () {
    test('rooted device blocks live mode', () async {
      final LocationGateResult r = await _gate(
        _cleanAdapter(),
        hardening: FakeHardeningService(
          signals: const DeviceHardeningSignals(rootedOrJailbroken: true),
        ),
      ).check(demoMode: false);
      expect(r.status, LocationGateStatus.rootedDevice);
      expect(r.blocks, isTrue);
    });

    test('rooted device does NOT hard-block demo mode', () async {
      final LocationGateResult r = await _gate(
        _cleanAdapter(),
        hardening: FakeHardeningService(
          signals: const DeviceHardeningSignals(rootedOrJailbroken: true),
        ),
      ).check(demoMode: true);
      expect(r.status, LocationGateStatus.passed);
    });

    test('emulator blocks live mode, not demo mode', () async {
      final FakeHardeningService h = FakeHardeningService(
        signals: const DeviceHardeningSignals(emulator: true),
      );
      expect(
        (await _gate(_cleanAdapter(), hardening: h).check(demoMode: false))
            .status,
        LocationGateStatus.emulatorDevice,
      );
      expect(
        (await _gate(_cleanAdapter(), hardening: h).check(demoMode: true))
            .status,
        LocationGateStatus.passed,
      );
    });

    test('emulator passes live mode ONLY with the testing bypass', () async {
      final FakeHardeningService h = FakeHardeningService(
        signals: const DeviceHardeningSignals(emulator: true),
      );
      // Default (no ALLOW_EMULATOR define): still blocks.
      expect(
        (await _gate(_cleanAdapter(), hardening: h).check(demoMode: false))
            .status,
        LocationGateStatus.emulatorDevice,
      );
      // Non-release build + ALLOW_EMULATOR=true: emulator verdict is
      // skipped and the (clean) GPS verdicts decide.
      expect(
        (await _gate(_cleanAdapter(),
                hardening: h, allowEmulatorForTesting: true)
            .check(demoMode: false))
            .status,
        LocationGateStatus.passed,
      );
    });

    test('emulator bypass never weakens the other gate checks', () async {
      // Emulator + rooted: rooted still blocks even with the bypass.
      final LocationGateResult rooted = await _gate(
        _cleanAdapter(),
        hardening: FakeHardeningService(
          signals: const DeviceHardeningSignals(
            emulator: true,
            rootedOrJailbroken: true,
          ),
        ),
        allowEmulatorForTesting: true,
      ).check(demoMode: false);
      expect(rooted.status, LocationGateStatus.rootedDevice);
      expect(rooted.blocks, isTrue);

      // Emulator + re-signed app: tampered still blocks.
      final LocationGateResult tampered = await _gate(
        _cleanAdapter(),
        hardening: FakeHardeningService(
          signals: const DeviceHardeningSignals(
            emulator: true,
            signatureSha256:
                '0000000000000000000000000000000000000000000000000000000000000000',
          ),
        ),
        allowEmulatorForTesting: true,
      ).check(demoMode: false);
      expect(tampered.status, LocationGateStatus.tamperedApp);
      expect(tampered.blocks, isTrue);
    });

    test('release build can never bypass the emulator block', () {
      // Decision logic directly: the define is honoured only outside
      // release builds, whatever value it carries.
      expect(
        emulatorBypassAllowed(defineValue: true, releaseMode: true),
        isFalse,
      );
      expect(
        emulatorBypassAllowed(defineValue: false, releaseMode: true),
        isFalse,
      );
      expect(
        emulatorBypassAllowed(defineValue: true, releaseMode: false),
        isTrue,
      );
      expect(
        emulatorBypassAllowed(defineValue: false, releaseMode: false),
        isFalse,
      );
    });

    test('signature mismatch (repackaged app) blocks live mode', () async {
      final LocationGateResult r = await _gate(
        _cleanAdapter(),
        hardening: FakeHardeningService(
          signals: const DeviceHardeningSignals(
            signatureSha256:
                '0000000000000000000000000000000000000000000000000000000000000000',
          ),
        ),
      ).check(demoMode: false);
      expect(r.status, LocationGateStatus.tamperedApp);
      expect(r.blocks, isTrue);
    });

    test('expected debug signature passes; absent signature never blocks',
        () async {
      final LocationGateResult ok = await _gate(
        _cleanAdapter(),
        hardening: FakeHardeningService(
          signals: const DeviceHardeningSignals(
            signatureSha256: kExpectedSigningSha256,
          ),
        ),
      ).check(demoMode: false);
      expect(ok.status, LocationGateStatus.passed);

      final LocationGateResult absent = await _gate(
        _cleanAdapter(),
        hardening: FakeHardeningService(),
      ).check(demoMode: false);
      expect(absent.status, LocationGateStatus.passed);
    });

    test('hook detection blocks live mode', () async {
      final LocationGateResult r = await _gate(
        _cleanAdapter(),
        hardening: FakeHardeningService(
          signals: const DeviceHardeningSignals(
            hookDetected: true,
            hookDetails: 'maps:frida',
          ),
        ),
      ).check(demoMode: false);
      expect(r.status, LocationGateStatus.hookDetected);
      expect(r.blocks, isTrue);
    });

    test('developer mode / USB debugging alone do NOT block', () async {
      final LocationGateResult r = await _gate(
        _cleanAdapter(),
        hardening: FakeHardeningService(
          signals: const DeviceHardeningSignals(
            developerMode: true,
            usbDebugging: true,
          ),
        ),
      ).check(demoMode: false);
      expect(r.status, LocationGateStatus.passed);
    });
  });

  group('HARDENING network cross-check', () {
    test('GPS vs network disagreement >1 km blocks the gate', () async {
      // GPS in Karachi, network position ~25 km away.
      final LocationGateResult r = await _gate(
        _cleanAdapter(),
        hardening: FakeHardeningService(
          network: NetworkPosition(
            latitude: 25.05,
            longitude: 67.30,
            accuracyM: 100,
            timestampUtc: DateTime.now().toUtc(),
          ),
        ),
      ).check(demoMode: false);
      expect(r.status, LocationGateStatus.networkMismatch);
      expect(r.blocks, isTrue);
    });

    test('agreeing network position passes', () async {
      final LocationGateResult r = await _gate(
        _cleanAdapter(),
        hardening: FakeHardeningService(
          network: NetworkPosition(
            latitude: 24.814,
            longitude: 67.036,
            accuracyM: 200,
            timestampUtc: DateTime.now().toUtc(),
          ),
        ),
      ).check(demoMode: false);
      expect(r.status, LocationGateStatus.passed);
    });

    test('missing network position never blocks', () async {
      final LocationGateResult r =
          await _gate(_cleanAdapter()).check(demoMode: false);
      expect(r.status, LocationGateStatus.passed);
    });

    test('stale network position is dropped, not flagged', () async {
      final LocationGateResult r = await _gate(
        _cleanAdapter(),
        hardening: FakeHardeningService(
          network: NetworkPosition(
            latitude: 25.05,
            longitude: 67.30,
            accuracyM: 100,
            timestampUtc:
                DateTime.now().toUtc().subtract(const Duration(hours: 2)),
          ),
        ),
      ).check(demoMode: false);
      expect(r.status, LocationGateStatus.passed);
    });

    test('reading carries network fields into the payload', () {
      final GpsReading reading = GpsReading(
        latitude: 24.81305,
        longitude: 67.03505,
        accuracyM: 8,
        timestampUtc: DateTime.utc(2026, 12, 12, 4, 30),
      ).withNetworkPosition(
        latitude: 25.05,
        longitude: 67.30,
        accuracyM: 100,
        timestampUtc: DateTime.utc(2026, 12, 12, 4, 30),
        mockLocation: false,
      );
      expect(reading.networkMismatch, isTrue);
      final Map<String, dynamic> json = reading.toJson();
      expect(json['networkLat'], 25.05);
      expect(json['networkMismatch'], isTrue);
      expect(json['networkCrossCheckDistanceM'], greaterThan(1000));
      final GpsReading roundTrip = GpsReading.fromJson(json);
      expect(roundTrip.networkLatitude, 25.05);
      expect(roundTrip.networkMismatch, isTrue);
    });
  });
}
