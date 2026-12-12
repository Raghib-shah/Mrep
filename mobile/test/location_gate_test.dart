import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart' as geo;
import 'package:mrep_mobile/services/geolocator_location_service.dart';
import 'package:mrep_mobile/services/location_gate.dart';

import 'fake_geolocator_adapter.dart';

LocationGate _gate(
  FakeGeolocatorAdapter adapter, {
  List<String>? opened,
}) =>
    LocationGate(
      service: GeolocatorLocationService(adapter: adapter),
      openLocationSettings: () async {
        opened?.add('location');
        return true;
      },
      openAppSettings: () async {
        opened?.add('app');
        return true;
      },
    );

void main() {
  group('LocationGate — app-open integrity gate', () {
    test('location services off blocks with the turn-on action', () async {
      final LocationGateResult result = await _gate(
        FakeGeolocatorAdapter(serviceEnabled: false),
      ).check(demoMode: false);
      expect(result.status, LocationGateStatus.locationOff);
      expect(result.blocks, isTrue);
      expect(result.primaryAction, LocationGateAction.openLocationSettings);
      expect(result.primaryLabel, 'Turn on Location');
      expect(result.secondaryAction, LocationGateAction.checkAgain);
    });

    test('a mocked fix blocks live mode (never reaches login)', () async {
      final LocationGateResult result = await _gate(
        FakeGeolocatorAdapter(
          positions: <geo.Position>[
            FakeGeolocatorAdapter.position(
              lat: 24.81305,
              lng: 67.03505,
              accuracy: 5,
              mocked: true,
            ),
          ],
        ),
      ).check(demoMode: false);
      expect(result.status, LocationGateStatus.mockDetected);
      expect(result.blocks, isTrue);
      expect(result.title, contains('Fake location'));
      expect(result.message, contains('mock location app'));
    });

    test('a clean real fix passes', () async {
      final LocationGateResult result = await _gate(
        FakeGeolocatorAdapter(
          positions: <geo.Position>[
            FakeGeolocatorAdapter.position(
              lat: 24.81305,
              lng: 67.03505,
              accuracy: 8,
            ),
          ],
        ),
      ).check(demoMode: false);
      expect(result.status, LocationGateStatus.passed);
      expect(result.blocks, isFalse);
    });

    test('denied permission asks once, then blocks', () async {
      final FakeGeolocatorAdapter adapter = FakeGeolocatorAdapter(
        permission: geo.LocationPermission.denied,
        requestResult: geo.LocationPermission.denied,
      );
      final LocationGateResult result =
          await _gate(adapter).check(demoMode: false);
      expect(result.status, LocationGateStatus.permissionDenied);
      expect(result.blocks, isTrue);
      expect(result.primaryAction, LocationGateAction.requestPermission);
      expect(adapter.requestPermissionCalls, 1);
    });

    test('denied permission that is then granted passes', () async {
      final LocationGateResult result = await _gate(
        FakeGeolocatorAdapter(
          permission: geo.LocationPermission.denied,
          requestResult: geo.LocationPermission.whileInUse,
          positions: <geo.Position>[
            FakeGeolocatorAdapter.position(
              lat: 24.81305,
              lng: 67.03505,
              accuracy: 8,
            ),
          ],
        ),
      ).check(demoMode: false);
      expect(result.status, LocationGateStatus.passed);
    });

    test('permanently denied permission directs to app settings', () async {
      final LocationGateResult result = await _gate(
        FakeGeolocatorAdapter(
          permission: geo.LocationPermission.deniedForever,
        ),
      ).check(demoMode: false);
      expect(
        result.status,
        LocationGateStatus.permissionPermanentlyDenied,
      );
      expect(result.blocks, isTrue);
      expect(result.primaryAction, LocationGateAction.openAppSettings);
    });

    test('no fix in the window blocks live mode (fail closed)', () async {
      final LocationGateResult result = await _gate(
        FakeGeolocatorAdapter(positions: const <geo.Position>[]),
      ).check(demoMode: false);
      expect(result.status, LocationGateStatus.noFix);
      expect(result.blocks, isTrue);
    });

    test('resume re-check blocks when mock appears after a clean pass',
        () async {
      final FakeGeolocatorAdapter adapter = FakeGeolocatorAdapter(
        positions: <geo.Position>[
          FakeGeolocatorAdapter.position(
            lat: 24.81305,
            lng: 67.03505,
            accuracy: 8,
          ),
        ],
      );
      final LocationGate gate = _gate(adapter);
      // Launch: clean fix → pass.
      expect(
        (await gate.check(demoMode: false)).status,
        LocationGateStatus.passed,
      );
      // User enables a mock location app, app returns to foreground.
      adapter.positions = <geo.Position>[
        FakeGeolocatorAdapter.position(
          lat: 24.81305,
          lng: 67.03505,
          accuracy: 5,
          mocked: true,
        ),
      ];
      final LocationGateResult again = await gate.check(
        demoMode: false,
        requestPermission: false,
      );
      expect(again.status, LocationGateStatus.mockDetected);
      expect(again.blocks, isTrue);
    });

    test('resume re-check does not re-request a denied permission', () async {
      final FakeGeolocatorAdapter adapter = FakeGeolocatorAdapter(
        permission: geo.LocationPermission.denied,
        requestResult: geo.LocationPermission.denied,
      );
      final LocationGate gate = _gate(adapter);
      await gate.check(demoMode: false);
      expect(adapter.requestPermissionCalls, 1);
      // Resume: the system dialog must NOT pop up again.
      final LocationGateResult again = await gate.check(
        demoMode: false,
        requestPermission: false,
      );
      expect(again.status, LocationGateStatus.permissionDenied);
      expect(adapter.requestPermissionCalls, 1);
    });

    group('demo mode exemption', () {
      test('a mocked fix does NOT block demo mode', () async {
        final LocationGateResult result = await _gate(
          FakeGeolocatorAdapter(
            positions: <geo.Position>[
              FakeGeolocatorAdapter.position(
                lat: 24.81305,
                lng: 67.03505,
                accuracy: 5,
                mocked: true,
              ),
            ],
          ),
        ).check(demoMode: true);
        expect(result.status, LocationGateStatus.passed);
      });

      test('no fix does NOT block demo mode', () async {
        final LocationGateResult result = await _gate(
          FakeGeolocatorAdapter(positions: const <geo.Position>[]),
        ).check(demoMode: true);
        expect(result.status, LocationGateStatus.passed);
      });

      test('location services off STILL blocks demo mode (turn-on prompt)',
          () async {
        final LocationGateResult result = await _gate(
          FakeGeolocatorAdapter(serviceEnabled: false),
        ).check(demoMode: true);
        expect(result.status, LocationGateStatus.locationOff);
        expect(result.blocks, isTrue);
      });
    });
  });
}
