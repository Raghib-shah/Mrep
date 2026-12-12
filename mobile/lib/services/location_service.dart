import 'dart:async';
import 'dart:math' as math;

import '../models/models.dart';
import '../models/seed_data.dart';

/// Location capture abstraction (SRS §9.3/§10, OPS-6, TRK-3).
///
/// Real implementation (platform channels / geolocator) is swapped in
/// without touching screens: they only see [LocationService].
/// High accuracy is used only for 10-15 s bursts at Start Day / Start Visit /
/// End Visit / End Day; between events only balanced-power readings run.
abstract class LocationService {
  /// Collects several GPS readings over [captureSeconds] (10-15 s) and
  /// returns them all; callers keep the most accurate (LOC-1).
  Future<List<GpsReading>> captureBurst({int captureSeconds = 12});

  /// One balanced-power reading (background tracking, TRK-3).
  Future<GpsReading?> currentReading();

  /// True when location services are switched off on the phone (OPS-3).
  Future<bool> get isLocationEnabled;
}

/// Simulated GPS for demo mode and tests ONLY.
///
/// In demo mode the simulated position sits AT the requested clinic, so the
/// demo visit flow can run end-to-end. [simulateMockLocation] flips the
/// mock flag on — the visit must then be Flagged, never Verified (SEC-4).
/// Live flows must NEVER use this class: [GeolocatorLocationService] reads
/// the real device GPS, and [resolveLocationService] enforces the choice
/// (demo → simulated, live → real). A live visit built on simulated
/// coordinates is exactly the M13 failure.
class SimulatedLocationService implements LocationService {
  SimulatedLocationService({this.clinic, this.simulateMockLocation = false});

  /// Clinic to simulate being at; null = a fixed Karachi point.
  final Clinic? clinic;
  final bool simulateMockLocation;
  final math.Random _random = math.Random(7);

  GpsReading _readingAt(double lat, double lon) => GpsReading(
        latitude: lat + (_random.nextDouble() - 0.5) * 0.00008,
        longitude: lon + (_random.nextDouble() - 0.5) * 0.00008,
        accuracyM: 6 + _random.nextDouble() * 8,
        timestampUtc: DateTime.now().toUtc(),
        mockLocation: simulateMockLocation,
      );

  @override
  Future<List<GpsReading>> captureBurst({int captureSeconds = 12}) async {
    // Demo burst: emit a short burst quickly (real device: one reading
    // per second for `captureSeconds` seconds). The burst still returns
    // several readings and the caller keeps the most accurate.
    final double lat = clinic?.latitude ?? 24.8130;
    final double lon = clinic?.longitude ?? 67.0350;
    final List<GpsReading> readings = <GpsReading>[];
    for (int i = 0; i < 5; i++) {
      readings.add(_readingAt(lat, lon));
      await Future<void>.delayed(const Duration(milliseconds: 350));
    }
    return readings;
  }

  @override
  Future<GpsReading?> currentReading() async {
    final double lat = clinic?.latitude ?? 24.8130;
    final double lon = clinic?.longitude ?? 67.0350;
    return _readingAt(lat, lon);
  }

  @override
  Future<bool> get isLocationEnabled async => true;
}

/// Demo-mode helper: the simulated position for a doctor's clinic.
SimulatedLocationService simulatedAtClinic(Doctor doctor) =>
    SimulatedLocationService(clinic: doctor.clinic);

/// Fixed demo position used before a doctor is chosen.
GpsReading demoReadingAt(Doctor doctor) => GpsReading(
      latitude: doctor.clinic.latitude,
      longitude: doctor.clinic.longitude,
      accuracyM: 8,
      timestampUtc: DateTime.now().toUtc(),
    );

/// Battery-aware tracking interval (TRK-7): the interval grows as the
/// battery falls; below 10% only events are recorded; below 5% only
/// essential actions run. Pure function, unit-testable.
({int intervalMinutes, bool eventsOnly, bool essentialsOnly, String note})
    batteryTrackingPolicy(int batteryPercent) {
  if (batteryPercent < 5) {
    return (
      intervalMinutes: 0,
      eventsOnly: true,
      essentialsOnly: true,
      note:
          'Battery below 5% — only essential actions run. Please charge your phone.',
    );
  }
  if (batteryPercent < 10) {
    return (
      intervalMinutes: 0,
      eventsOnly: true,
      essentialsOnly: false,
      note:
          'Battery below 10% — only attendance and visit events are recorded.',
    );
  }
  if (batteryPercent < 20) {
    return (
      intervalMinutes: 30,
      eventsOnly: false,
      essentialsOnly: false,
      note: 'Battery below 20% — tracking interval increased to 30 minutes.',
    );
  }
  return (
    intervalMinutes: 15,
    eventsOnly: false,
    essentialsOnly: false,
    note: 'Tracking every 15 minutes during duty.',
  );
}

/// Seed doctors helper for screens that need a clinic without an API call.
List<Doctor> seedDoctors() => SeedData.doctors();

/// ---- Pure-Dart location maths (no platform dependency, unit-testable) ----

/// Haversine distance (metres) between two WGS-84 coordinates.
double haversineDistanceM(
  double lat1,
  double lon1,
  double lat2,
  double lon2,
) {
  const double earthRadiusM = 6371000;
  final double dLat = _toRadians(lat2 - lat1);
  final double dLon = _toRadians(lon2 - lon1);
  final double a = math.sin(dLat / 2) * math.sin(dLat / 2) +
      math.cos(_toRadians(lat1)) *
          math.cos(_toRadians(lat2)) *
          math.sin(dLon / 2) *
          math.sin(dLon / 2);
  final double c = 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a));
  return earthRadiusM * c;
}

double _toRadians(double degrees) => degrees * math.pi / 180;

/// Result of the on-phone geofence check (OPS-7/OPS-8).
/// This is an EARLY check for user feedback only — the server re-runs it
/// and makes the final decision (ARC-2, SEC-6). Never Verified client-side.
class GeofenceCheck {
  const GeofenceCheck({
    required this.distanceM,
    required this.accuracyM,
    required this.radiusM,
    required this.maxAccuracyM,
    required this.mockLocation,
  });

  final double distanceM;
  final double accuracyM;
  final int radiusM;
  final int maxAccuracyM;
  final bool mockLocation;

  bool get insideGeofence => distanceM <= radiusM;
  bool get accuracyOk => accuracyM <= maxAccuracyM;
  bool get canStart => insideGeofence && accuracyOk && !mockLocation;

  /// Honest, actionable message shown when the visit cannot start (OPS-8).
  String get guidance {
    if (mockLocation) {
      return 'Fake location detected. Turn off the mock location app, then try again. '
          'A visit started with fake location can never be Verified.';
    }
    if (!insideGeofence && !accuracyOk) {
      return 'You are ${distanceM.round()} m from the clinic (limit $radiusM m) and '
          'GPS accuracy is ${accuracyM.round()} m (limit $maxAccuracyM m). '
          'Move closer to the clinic and into open sky, then try again.';
    }
    if (!insideGeofence) {
      return 'You are ${distanceM.round()} m from the clinic (limit $radiusM m). '
          'Please move closer to the clinic entrance and try again.';
    }
    return 'GPS accuracy is ${accuracyM.round()} m (limit $maxAccuracyM m). '
        'Move to open sky, away from buildings, and try again.';
  }
}

GeofenceCheck checkGeofence({
  required GpsReading reading,
  required Clinic clinic,
  int radiusM = 40,
  int maxAccuracyM = 30,
}) {
  final double distance = haversineDistanceM(
    reading.latitude,
    reading.longitude,
    clinic.latitude,
    clinic.longitude,
  );
  return GeofenceCheck(
    distanceM: distance,
    accuracyM: reading.accuracyM,
    radiusM: clinic.radiusM > 0 ? clinic.radiusM : radiusM,
    maxAccuracyM: maxAccuracyM,
    mockLocation: reading.mockLocation,
  );
}

/// Picks the most accurate reading from a capture burst (LOC-1 / OPS-6).
GpsReading bestReading(List<GpsReading> readings) {
  if (readings.isEmpty) {
    throw ArgumentError('Cannot pick the best reading from an empty list.');
  }
  return readings.reduce(
    (GpsReading a, GpsReading b) => a.accuracyM <= b.accuracyM ? a : b,
  );
}

/// Travel-speed plausibility (server rule mirrored for display only):
/// speed from the previous verified point above 200 km/h is Flagged.
bool isPlausibleTravel({
  required GpsReading previous,
  required GpsReading current,
}) {
  final double seconds = current.timestampUtc
      .difference(previous.timestampUtc)
      .inSeconds
      .toDouble();
  if (seconds <= 0) return false;
  final double distanceM = haversineDistanceM(
    previous.latitude,
    previous.longitude,
    current.latitude,
    current.longitude,
  );
  final double kmh = distanceM / seconds * 3.6;
  return kmh <= 150;
}
