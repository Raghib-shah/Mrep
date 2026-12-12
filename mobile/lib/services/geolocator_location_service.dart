import 'dart:async';

import 'package:geolocator/geolocator.dart' as geo;

import '../models/models.dart';
import 'device_hardening.dart';
import 'location_service.dart';

/// M13 fix — the real GPS implementation (the app previously shipped with
/// NO real location at all: only [SimulatedLocationService], which returned
/// the clinic's own coordinates from anywhere in the world).
///
/// Fail-closed by design: every failure mode throws a [GpsException] and
/// the caller (AppState) fails the action with a clear message. Live mode
/// NEVER falls back to simulated coordinates — a visit or Start Day that
/// cannot get a real fix does not happen.
///
/// Mock detection: [geo.Position.isMocked] is surfaced on every reading as
/// [GpsReading.mockLocation]; the client-side geofence check and the server
/// both reject mocked readings (SEC-4). This catches the common mock-location
/// apps; a rooted device with a kernel-level spoofer can still fool it —
/// that needs Play Integrity / App Attest (real accounts, outstanding).
/// The server re-checks every reading, so client-side detection is a
/// first line of defence, never the verdict.

/// Typed GPS failure. [message] is user-facing.
abstract class GpsException implements Exception {
  const GpsException(this.message);

  final String message;

  @override
  String toString() => 'GpsException: $message';
}

/// Location services (GPS) are switched off on the phone.
class GpsServiceDisabledException extends GpsException {
  const GpsServiceDisabledException(super.message);
}

/// The user denied location permission (or it is permanently denied).
class GpsPermissionDeniedException extends GpsException {
  const GpsPermissionDeniedException(super.message,
      {required this.permanentlyDenied});

  final bool permanentlyDenied;
}

/// No GPS fix could be obtained in the capture window.
class GpsTimeoutException extends GpsException {
  const GpsTimeoutException(super.message);
}

/// Thin seam over the geolocator plugin so tests can inject a fake without
/// platform channels. Production code always uses [RealGeolocatorAdapter].
abstract class GeolocatorAdapter {
  Future<bool> isLocationServiceEnabled();

  Future<geo.LocationPermission> checkPermission();

  Future<geo.LocationPermission> requestPermission();

  Future<geo.Position> getCurrentPosition({
    required geo.LocationAccuracy desiredAccuracy,
    Duration? timeLimit,
  });
}

class RealGeolocatorAdapter implements GeolocatorAdapter {
  @override
  Future<bool> isLocationServiceEnabled() =>
      geo.Geolocator.isLocationServiceEnabled();

  @override
  Future<geo.LocationPermission> checkPermission() =>
      geo.Geolocator.checkPermission();

  @override
  Future<geo.LocationPermission> requestPermission() =>
      geo.Geolocator.requestPermission();

  @override
  Future<geo.Position> getCurrentPosition({
    required geo.LocationAccuracy desiredAccuracy,
    Duration? timeLimit,
  }) =>
      geo.Geolocator.getCurrentPosition(
        locationSettings: geo.LocationSettings(
          accuracy: desiredAccuracy,
          timeLimit: timeLimit,
        ),
      );
}

/// Real device GPS via the geolocator plugin.
class GeolocatorLocationService implements LocationService {
  GeolocatorLocationService({
    GeolocatorAdapter? adapter,
    DeviceHardeningService? hardening,
  })  : _adapter = adapter ?? RealGeolocatorAdapter(),
        _hardening = hardening ?? SafeDeviceHardeningService();

  final GeolocatorAdapter _adapter;
  final DeviceHardeningService _hardening;

  /// HARDENING: attach the independent cell/Wi-Fi (NETWORK_PROVIDER)
  /// position to each reading as a GPS-spoofing tripwire. Best-effort:
  /// no network position (indoors, iOS, tests) leaves readings
  /// untouched and never blocks. A stale network fix (>10 min from the
  /// GPS fix) is dropped — the user may legitimately have travelled.
  Future<List<GpsReading>> _withNetworkCrossCheck(
    List<GpsReading> readings,
  ) async {
    if (readings.isEmpty) return readings;
    final NetworkPosition? net = await _hardening.networkPosition();
    if (net == null) return readings;
    return readings.map((GpsReading r) {
      final DateTime? nts = net.timestampUtc;
      if (nts != null &&
          nts.difference(r.timestampUtc).abs() > const Duration(minutes: 10)) {
        return r;
      }
      return r.withNetworkPosition(
        latitude: net.latitude,
        longitude: net.longitude,
        accuracyM: net.accuracyM,
        timestampUtc: net.timestampUtc,
        mockLocation: net.mockLocation,
      );
    }).toList();
  }

  Future<void> _ensureReady({bool requestPermission = true}) async {
    if (!await _adapter.isLocationServiceEnabled()) {
      throw const GpsServiceDisabledException(
        'Location services are switched off. Turn on Location (GPS) in '
        'Settings, then try again.',
      );
    }
    geo.LocationPermission permission = await _adapter.checkPermission();
    if (permission == geo.LocationPermission.denied && requestPermission) {
      permission = await _adapter.requestPermission();
    }
    if (permission == geo.LocationPermission.denied) {
      throw const GpsPermissionDeniedException(
        'Location permission was denied. Allow location access so visits '
        'can be verified at the clinic.',
        permanentlyDenied: false,
      );
    }
    if (permission == geo.LocationPermission.deniedForever) {
      throw const GpsPermissionDeniedException(
        'Location permission is permanently denied. Open Settings → Apps → '
        'M-REP → Permissions → Location and allow it, then try again.',
        permanentlyDenied: true,
      );
    }
  }

  GpsReading _toReading(geo.Position p) => GpsReading(
        latitude: p.latitude,
        longitude: p.longitude,
        accuracyM: p.accuracy,
        timestampUtc: p.timestamp.toUtc(),
        mockLocation: p.isMocked,
      );

  /// One fix, with plugin exceptions converted to [GpsException].
  Future<geo.Position> _fix({
    required geo.LocationAccuracy accuracy,
    required Duration timeLimit,
  }) async {
    try {
      return await _adapter.getCurrentPosition(
        desiredAccuracy: accuracy,
        timeLimit: timeLimit,
      );
    } on geo.LocationServiceDisabledException {
      throw const GpsServiceDisabledException(
        'Location services are switched off. Turn on Location (GPS) in '
        'Settings, then try again.',
      );
    } on geo.PermissionDeniedException {
      throw const GpsPermissionDeniedException(
        'Location permission was denied. Allow location access so visits '
        'can be verified at the clinic.',
        permanentlyDenied: false,
      );
    }
  }

  @override
  Future<List<GpsReading>> captureBurst({int captureSeconds = 12}) async {
    await _ensureReady();
    final List<GpsReading> readings = <GpsReading>[];
    final DateTime deadline =
        DateTime.now().add(Duration(seconds: captureSeconds));
    while (DateTime.now().isBefore(deadline)) {
      try {
        readings.add(_toReading(await _fix(
          accuracy: geo.LocationAccuracy.best,
          timeLimit: const Duration(seconds: 10),
        )));
      } on TimeoutException {
        // One timed-out fix does not fail the burst; keep polling until
        // the deadline. A fix that never arrives fails below.
        continue;
      }
      if (readings.length >= 5) break; // enough fixes for LOC-1 best-pick
      if (DateTime.now().isBefore(deadline)) {
        await Future<void>.delayed(const Duration(seconds: 1));
      }
    }
    if (readings.isEmpty) {
      throw GpsTimeoutException(
        'Could not get a GPS fix in $captureSeconds seconds. Move to open '
        'sky and try again.',
      );
    }
    return _withNetworkCrossCheck(readings);
  }

  @override
  Future<GpsReading?> currentReading({bool requestPermission = true}) async {
    await _ensureReady(requestPermission: requestPermission);
    try {
      final GpsReading reading = _toReading(await _fix(
        accuracy: geo.LocationAccuracy.medium,
        timeLimit: const Duration(seconds: 10),
      ));
      final List<GpsReading> enriched =
          await _withNetworkCrossCheck(<GpsReading>[reading]);
      return enriched.first;
    } on TimeoutException {
      return null;
    }
  }

  @override
  Future<bool> get isLocationEnabled => _adapter.isLocationServiceEnabled();
}

/// Which location service a flow should use.
///
/// Demo mode keeps the simulated service (clinic coordinates, demo data
/// only — the demo has no real server to verify against). Live mode ALWAYS
/// uses real device GPS. There is no third option and no silent fallback:
/// live + no GPS = the action fails.
LocationService resolveLocationService({
  required bool demoMode,
  Clinic? clinic,
  GeolocatorAdapter? adapter,
  DeviceHardeningService? hardening,
}) =>
    demoMode
        ? SimulatedLocationService(clinic: clinic)
        : GeolocatorLocationService(adapter: adapter, hardening: hardening);
