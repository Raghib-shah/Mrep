import 'dart:async';

import 'package:geolocator/geolocator.dart' as geo;
import 'package:mrep_mobile/services/geolocator_location_service.dart';

/// Fake geolocator backend shared by the location tests: no platform
/// channels, no real device needed. Mutable fields let a test flip the
/// device state mid-test (e.g. clean fix first, mocked fix on resume).
class FakeGeolocatorAdapter implements GeolocatorAdapter {
  FakeGeolocatorAdapter({
    this.serviceEnabled = true,
    this.permission = geo.LocationPermission.whileInUse,
    this.requestResult,
    this.positions = const <geo.Position>[],
    this.throwOnPosition,
  });

  bool serviceEnabled;
  geo.LocationPermission permission;
  geo.LocationPermission? requestResult;
  List<geo.Position> positions;
  Object? throwOnPosition;
  int requestPermissionCalls = 0;
  int positionCalls = 0;

  static geo.Position position({
    required double lat,
    required double lng,
    double accuracy = 8,
    bool mocked = false,
    DateTime? timestamp,
  }) =>
      geo.Position(
        latitude: lat,
        longitude: lng,
        timestamp: timestamp ?? DateTime.utc(2026, 12, 12, 4, 30),
        accuracy: accuracy,
        altitude: 0,
        altitudeAccuracy: 0,
        heading: 0,
        headingAccuracy: 0,
        speed: 0,
        speedAccuracy: 0,
        isMocked: mocked,
      );

  @override
  Future<bool> isLocationServiceEnabled() async => serviceEnabled;

  @override
  Future<geo.LocationPermission> checkPermission() async => permission;

  @override
  Future<geo.LocationPermission> requestPermission() async {
    requestPermissionCalls++;
    final geo.LocationPermission result =
        requestResult ?? geo.LocationPermission.whileInUse;
    permission = result;
    return result;
  }

  @override
  Future<geo.Position> getCurrentPosition({
    required geo.LocationAccuracy desiredAccuracy,
    Duration? timeLimit,
  }) async {
    positionCalls++;
    if (throwOnPosition != null) throw throwOnPosition!;
    if (positions.isEmpty) throw TimeoutException('no fix', timeLimit);
    return positions[(positionCalls - 1) % positions.length];
  }
}
