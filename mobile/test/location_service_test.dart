import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart' as geo;
import 'package:mrep_mobile/models/models.dart';
import 'package:mrep_mobile/models/seed_data.dart';
import 'package:mrep_mobile/services/geolocator_location_service.dart';
import 'package:mrep_mobile/services/location_service.dart';

import 'fake_geolocator_adapter.dart';

void main() {
  group('GeolocatorLocationService (M13 — real GPS)', () {
    final Clinic clinic = SeedData.doctors().first.clinic;

    test('captureBurst returns real fixes with accuracy and timestamps',
        () async {
      final FakeGeolocatorAdapter adapter = FakeGeolocatorAdapter(
        positions: <geo.Position>[
          FakeGeolocatorAdapter.position(
              lat: 24.81305, lng: 67.03505, accuracy: 12),
          FakeGeolocatorAdapter.position(
              lat: 24.81306, lng: 67.03506, accuracy: 7),
        ],
      );
      final GeolocatorLocationService svc =
          GeolocatorLocationService(adapter: adapter);
      final List<GpsReading> readings =
          await svc.captureBurst(captureSeconds: 12);
      expect(readings, isNotEmpty);
      expect(readings.first.latitude, closeTo(24.81305, 0.0001));
      expect(readings.first.mockLocation, isFalse);
      // Best reading is the most accurate one (LOC-1).
      expect(bestReading(readings).accuracyM, 7);
    });

    test('a mocked fix is surfaced as mockLocation=true (never hidden)',
        () async {
      final FakeGeolocatorAdapter adapter = FakeGeolocatorAdapter(
        positions: <geo.Position>[
          FakeGeolocatorAdapter.position(
            lat: clinic.latitude,
            lng: clinic.longitude,
            accuracy: 5,
            mocked: true,
          ),
        ],
      );
      final GeolocatorLocationService svc =
          GeolocatorLocationService(adapter: adapter);
      final List<GpsReading> readings =
          await svc.captureBurst(captureSeconds: 12);
      expect(readings.first.mockLocation, isTrue);
      // The client-side geofence check refuses it even at the clinic.
      expect(
        checkGeofence(reading: readings.first, clinic: clinic).canStart,
        isFalse,
      );
    });

    test('disabled location services fail closed', () async {
      final GeolocatorLocationService svc = GeolocatorLocationService(
        adapter: FakeGeolocatorAdapter(serviceEnabled: false),
      );
      await expectLater(
        svc.captureBurst(),
        throwsA(isA<GpsServiceDisabledException>()),
      );
    });

    test('denied permission asks once, then fails closed', () async {
      final FakeGeolocatorAdapter adapter = FakeGeolocatorAdapter(
        permission: geo.LocationPermission.denied,
        requestResult: geo.LocationPermission.denied,
      );
      final GeolocatorLocationService svc =
          GeolocatorLocationService(adapter: adapter);
      await expectLater(
        svc.captureBurst(),
        throwsA(isA<GpsPermissionDeniedException>()),
      );
      expect(adapter.requestPermissionCalls, 1);
    });

    test('permanently denied permission is reported as such', () async {
      final GeolocatorLocationService svc = GeolocatorLocationService(
        adapter: FakeGeolocatorAdapter(
          permission: geo.LocationPermission.deniedForever,
        ),
      );
      try {
        await svc.captureBurst();
        fail('should have thrown');
      } on GpsPermissionDeniedException catch (e) {
        expect(e.permanentlyDenied, isTrue);
        expect(e.message, contains('Settings'));
      }
    });

    test('no fix in the capture window throws (never returns fake data)',
        () async {
      final GeolocatorLocationService svc = GeolocatorLocationService(
        adapter: FakeGeolocatorAdapter(
          positions: const <geo.Position>[],
          throwOnPosition:
              TimeoutException('no fix', const Duration(seconds: 1)),
        ),
      );
      await expectLater(
        svc.captureBurst(captureSeconds: 2),
        throwsA(isA<GpsTimeoutException>()),
      );
    });

    test('currentReading returns one real fix', () async {
      final GeolocatorLocationService svc = GeolocatorLocationService(
        adapter: FakeGeolocatorAdapter(
          positions: <geo.Position>[
            FakeGeolocatorAdapter.position(
                lat: 24.81305, lng: 67.03505, accuracy: 9),
          ],
        ),
      );
      final GpsReading? reading = await svc.currentReading();
      expect(reading, isNotNull);
      expect(reading!.accuracyM, 9);
      expect(reading.mockLocation, isFalse);
    });

    test('isLocationEnabled reflects the device switch', () async {
      expect(
        await GeolocatorLocationService(
          adapter: FakeGeolocatorAdapter(serviceEnabled: true),
        ).isLocationEnabled,
        isTrue,
      );
      expect(
        await GeolocatorLocationService(
          adapter: FakeGeolocatorAdapter(serviceEnabled: false),
        ).isLocationEnabled,
        isFalse,
      );
    });
  });

  group('resolveLocationService (M13 — no silent fallback)', () {
    final Clinic clinic = SeedData.doctors().first.clinic;

    test('demo mode uses the simulated service (clinic coordinates)', () {
      final LocationService svc =
          resolveLocationService(demoMode: true, clinic: clinic);
      expect(svc, isA<SimulatedLocationService>());
    });

    test('live mode uses real GPS, never the simulated service', () {
      final LocationService svc = resolveLocationService(
        demoMode: false,
        clinic: clinic,
        adapter: FakeGeolocatorAdapter(),
      );
      expect(svc, isA<GeolocatorLocationService>());
      expect(svc, isNot(isA<SimulatedLocationService>()));
    });
  });

  group('GpsReading JSON round-trip (outbox replay)', () {
    test('toJson/fromJson preserves lat/lng/accuracy/timestamp/mock', () {
      final GpsReading original = GpsReading(
        latitude: 24.81305,
        longitude: 67.03505,
        accuracyM: 8,
        timestampUtc: DateTime.utc(2026, 12, 12, 4, 30),
        mockLocation: true,
      );
      final GpsReading restored = GpsReading.fromJson(original.toJson());
      expect(restored.latitude, original.latitude);
      expect(restored.longitude, original.longitude);
      expect(restored.accuracyM, original.accuracyM);
      expect(restored.timestampUtc, original.timestampUtc);
      expect(restored.mockLocation, isTrue);
    });
  });
}
