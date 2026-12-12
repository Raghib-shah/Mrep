/// Domain models for M-REP mobile. Field names match CONTRACT.md.
/// All timestamps are ISO-8601 UTC strings; money/ids are strings.
library;

import 'dart:math' as math;

double _cos(double x) => math.cos(x);
double _asin(double x) => math.asin(x);
double _sqrt(double x) => math.sqrt(x);

enum VisitStatus {
  planned,
  inProgress,
  provisional,
  verified,
  flagged,
  rejected,
  missed,
  cancelled,
}

extension VisitStatusLabel on VisitStatus {
  String get label {
    switch (this) {
      case VisitStatus.planned:
        return 'Planned';
      case VisitStatus.inProgress:
        return 'In Progress';
      case VisitStatus.provisional:
        return 'Provisional';
      case VisitStatus.verified:
        return 'Verified';
      case VisitStatus.flagged:
        return 'Flagged';
      case VisitStatus.rejected:
        return 'Rejected';
      case VisitStatus.missed:
        return 'Missed';
      case VisitStatus.cancelled:
        return 'Cancelled';
    }
  }

  // Step 4 fix: the live API returns UPPERCASE statuses (VERIFIED,
  // IN_PROGRESS, ...). Match case-insensitively and ignore '_'/' ' so every
  // server status maps to a real enum value instead of falling back to
  // Planned for every live visit.
  static VisitStatus fromString(String value) {
    final String norm = value.toLowerCase().replaceAll(RegExp(r'[_\s]'), '');
    return VisitStatus.values.firstWhere(
      (VisitStatus s) => s.name.toLowerCase() == norm,
      orElse: () => VisitStatus.planned,
    );
  }
}

enum SyncState { saved, syncing, synced }

extension SyncStateLabel on SyncState {
  String get label {
    switch (this) {
      case SyncState.saved:
        return 'Saved';
      case SyncState.syncing:
        return 'Syncing';
      case SyncState.synced:
        return 'Synced';
    }
  }
}

enum DeviceApproval { pending, approved, rejected, blocked }

class AppUser {
  const AppUser({
    required this.id,
    required this.loginId,
    required this.name,
    required this.role,
    required this.territory,
    required this.companyName,
    this.mustChangePassword = false,
  });

  factory AppUser.fromJson(Map<String, dynamic> json) => AppUser(
        id: json['id'] as String? ?? '',
        loginId: json['loginId'] as String? ?? '',
        name: json['name'] as String? ?? '',
        role: json['role'] as String? ?? 'MR',
        territory: json['territory'] as String? ?? '',
        companyName: json['companyName'] as String? ?? '',
        mustChangePassword: json['mustChangePassword'] as bool? ?? false,
      );

  final String id;
  final String loginId;
  final String name;
  final String role;
  final String territory;
  final String companyName;
  final bool mustChangePassword;

  /// Minimal JSON persisted with the stored session (secure storage only).
  /// Never contains a password or token.
  Map<String, dynamic> toJson() => <String, dynamic>{
        'id': id,
        'loginId': loginId,
        'name': name,
        'role': role,
        'territory': territory,
        'companyName': companyName,
        'mustChangePassword': mustChangePassword,
      };

  String get initials {
    final List<String> parts = name.trim().split(RegExp(r'\s+'));
    if (parts.isEmpty) return '?';
    if (parts.length == 1) return parts.first[0].toUpperCase();
    return (parts.first[0] + parts.last[0]).toUpperCase();
  }
}

class Policy {
  const Policy({
    required this.version,
    this.dutyStart = '09:00',
    this.dutyEnd = '18:00',
    this.graceMinutes = 30,
    this.geofenceRadiusM = 40,
    this.maxGpsAccuracyM = 30,
    this.minVisitMinutes = 5,
    this.planTimeToleranceMinutes = 30,
    this.trackingIntervalMinutes = 15,
    this.outsideDutyVisit = 'ALLOWED_WITH_REASON',
  });

  // Step 4 fix: the live API returns {version: <int>, settings: {...}} —
  // version is a number (the old `as String?` cast threw at runtime) and
  // every policy value lives under `settings`. The flat shape is still
  // accepted so the demo client keeps working.
  factory Policy.fromJson(Map<String, dynamic> json) {
    final Map<String, dynamic> s =
        json['settings'] as Map<String, dynamic>? ?? json;
    String dutyStart = s['dutyStart'] as String? ?? '09:00';
    String dutyEnd = s['dutyEnd'] as String? ?? '18:00';
    final Map<String, dynamic>? windows =
        s['dutyWindows'] as Map<String, dynamic>?;
    if (windows != null && windows.isNotEmpty) {
      final List<dynamic>? first = (windows.values.first as List<dynamic>?);
      if (first != null && first.isNotEmpty) {
        final Map<String, dynamic> w = first.first as Map<String, dynamic>;
        dutyStart = w['start'] as String? ?? dutyStart;
        dutyEnd = w['end'] as String? ?? dutyEnd;
      }
    }
    return Policy(
      version: json['version']?.toString() ?? 'v1.0',
      dutyStart: dutyStart,
      dutyEnd: dutyEnd,
      graceMinutes: (s['graceMinutes'] as num?)?.toInt() ?? 30,
      geofenceRadiusM: (s['geofenceRadiusM'] as num?)?.toInt() ?? 40,
      maxGpsAccuracyM: (s['maxGpsAccuracyM'] as num?)?.toInt() ?? 30,
      minVisitMinutes: (s['minVisitMinutes'] as num?)?.toInt() ?? 5,
      planTimeToleranceMinutes:
          (s['planTimeToleranceMinutes'] as num?)?.toInt() ?? 30,
      trackingIntervalMinutes:
          (s['trackingIntervalMinutes'] as num?)?.toInt() ?? 15,
      outsideDutyVisit:
          s['outsideDutyVisit'] as String? ?? 'ALLOWED_WITH_REASON',
    );
  }

  factory Policy.defaults() => const Policy(version: 'v1.0');

  final String version;
  final String dutyStart;
  final String dutyEnd;
  final int graceMinutes;
  final int geofenceRadiusM;
  final int maxGpsAccuracyM;
  final int minVisitMinutes;
  final int planTimeToleranceMinutes;
  final int trackingIntervalMinutes;
  final String outsideDutyVisit;
}

class Clinic {
  const Clinic({
    required this.id,
    required this.name,
    required this.address,
    required this.latitude,
    required this.longitude,
    this.radiusM = 40,
    this.workingDays = 'Mon-Sat',
    this.visitingHours = '09:00-18:00',
  });

  // Step 4 fix: the live API returns lat/lng (not latitude/longitude) and
  // radiusM as a number. Accept both spellings so live clinics map.
  factory Clinic.fromJson(Map<String, dynamic> json) => Clinic(
        id: json['id'] as String? ?? '',
        name: json['name'] as String? ?? '',
        address: json['address'] as String? ?? '',
        latitude:
            (json['latitude'] as num? ?? json['lat'] as num?)?.toDouble() ?? 0,
        longitude:
            (json['longitude'] as num? ?? json['lng'] as num?)?.toDouble() ?? 0,
        radiusM: (json['radiusM'] as num?)?.toInt() ?? 40,
        workingDays: json['workingDays'] as String? ?? 'Mon-Sat',
        visitingHours: json['visitingHours'] as String? ?? '09:00-18:00',
      );

  final String id;
  final String name;
  final String address;
  final double latitude;
  final double longitude;
  final int radiusM;
  final String workingDays;
  final String visitingHours;
}

class Doctor {
  const Doctor({
    required this.id,
    required this.name,
    required this.specialization,
    required this.doctorClass,
    required this.clinic,
    this.status = 'ACTIVE',
    this.visitFrequencyPerMonth = 1,
  });

  factory Doctor.fromJson(Map<String, dynamic> json) => Doctor(
        id: json['id'] as String? ?? '',
        name: json['name'] as String? ?? '',
        specialization: json['specialization'] as String? ?? '',
        doctorClass: json['doctorClass'] as String? ?? 'C',
        clinic: Clinic.fromJson(
            json['clinic'] as Map<String, dynamic>? ?? <String, dynamic>{}),
        status: json['status'] as String? ?? 'ACTIVE',
        visitFrequencyPerMonth: json['visitFrequencyPerMonth'] as int? ?? 1,
      );

  final String id;
  final String name;
  final String specialization;
  final String doctorClass; // A, B, C
  final Clinic clinic;
  final String status;
  final int visitFrequencyPerMonth;
}

class TourPlanEntry {
  const TourPlanEntry({
    required this.id,
    required this.clientId,
    required this.date,
    required this.startTime,
    required this.endTime,
    required this.doctor,
    this.purpose = 'Routine visit',
    this.priority = 'B',
    this.status = VisitStatus.planned,
    this.onLeave = false,
    this.leaveType,
  });

  final String id;
  final String clientId;
  final String date; // yyyy-MM-dd
  final String startTime; // HH:mm
  final String endTime; // HH:mm
  final Doctor doctor;
  final String purpose;
  final String priority;
  final VisitStatus status;

  /// True when this plan date falls on the employee's APPROVED leave
  /// (server-annotated; demo computes it from the demo leave store).
  /// Such a visit is not missed.
  final bool onLeave;
  final String? leaveType; // PAID | WEATHER

  TourPlanEntry copyWith({VisitStatus? status, bool? onLeave, String? leaveType}) => TourPlanEntry(
        id: id,
        clientId: clientId,
        date: date,
        startTime: startTime,
        endTime: endTime,
        doctor: doctor,
        purpose: purpose,
        priority: priority,
        status: status ?? this.status,
        onLeave: onLeave ?? this.onLeave,
        leaveType: leaveType ?? this.leaveType,
      );
}

class GpsReading {
  const GpsReading({
    required this.latitude,
    required this.longitude,
    required this.accuracyM,
    required this.timestampUtc,
    this.mockLocation = false,
    this.networkLatitude,
    this.networkLongitude,
    this.networkAccuracyM,
    this.networkTimestampUtc,
    this.networkMockLocation,
  });

  final double latitude;
  final double longitude;
  final double accuracyM;
  final DateTime timestampUtc;
  final bool mockLocation;

  /// HARDENING (2026-12-12): independent cell/Wi-Fi (Android
  /// NETWORK_PROVIDER) position captured alongside the GPS fix, when the
  /// phone can provide one. This is a GPS-spoofing tripwire: an SDR or
  /// mock setup that moves GPS but not the cell/Wi-Fi position shows up
  /// as a large GPS-vs-network disagreement. Absent network position is
  /// NOT suspicious by itself (indoors it is often unavailable) — only a
  /// positive large disagreement is flagged, and the server recomputes
  /// the distance from these raw coordinates rather than trusting the
  /// client-supplied [networkCrossCheckDistanceM].
  final double? networkLatitude;
  final double? networkLongitude;
  final double? networkAccuracyM;
  final DateTime? networkTimestampUtc;
  final bool? networkMockLocation;

  bool get hasNetworkPosition =>
      networkLatitude != null && networkLongitude != null;

  /// Client-computed GPS-vs-network distance in metres (null when no
  /// network position). Sent for convenience; the server recomputes it.
  double? get networkCrossCheckDistanceM {
    if (!hasNetworkPosition) return null;
    // Small local haversine (models.dart stays dependency-free).
    const double earthRadiusM = 6371000;
    double rad(double d) => d * 3.141592653589793 / 180;
    final double dLat = rad(networkLatitude! - latitude);
    final double dLon = rad(networkLongitude! - longitude);
    final double a = (1 - _cos(dLat)) / 2 +
        _cos(rad(latitude)) *
            _cos(rad(networkLatitude!)) *
            (1 - _cos(dLon)) /
            2;
    final double c = 2 * _asin(_sqrt(a > 1 ? 1 : a));
    return earthRadiusM * c;
  }

  /// True only on a POSITIVE large disagreement: GPS and network
  /// positions differ by more than 1 km beyond their combined accuracy
  /// radii. Missing network position never flags.
  bool get networkMismatch {
    final double? d = networkCrossCheckDistanceM;
    if (d == null) return false;
    final double allowance = 1000 + accuracyM + (networkAccuracyM ?? 0);
    return d > allowance;
  }

  GpsReading withNetworkPosition({
    required double latitude,
    required double longitude,
    double? accuracyM,
    DateTime? timestampUtc,
    bool? mockLocation,
  }) =>
      GpsReading(
        latitude: this.latitude,
        longitude: this.longitude,
        accuracyM: this.accuracyM,
        timestampUtc: this.timestampUtc,
        mockLocation: this.mockLocation,
        networkLatitude: latitude,
        networkLongitude: longitude,
        networkAccuracyM: accuracyM,
        networkTimestampUtc: timestampUtc,
        networkMockLocation: mockLocation,
      );

  // Step 4 fix: the live API's GPS shape is {lat, lng, accuracy, timestamp,
  // mock} (see CONTRACT.md). The old keys (latitude/longitude/accuracyM/
  // timestampUtc/mockLocation) were silently ignored server-side — geofence,
  // accuracy and mock checks all passed vacuously for mobile-originated
  // readings, and /attendance/start-day, /visits/start and
  // /clinics/requests rejected the payloads outright (readings required).
  Map<String, dynamic> toJson() => <String, dynamic>{
        'lat': latitude,
        'lng': longitude,
        'accuracy': accuracyM,
        'timestamp': timestampUtc.toIso8601String(),
        'mock': mockLocation,
        if (networkLatitude != null) 'networkLat': networkLatitude,
        if (networkLongitude != null) 'networkLng': networkLongitude,
        if (networkAccuracyM != null) 'networkAccuracy': networkAccuracyM,
        if (networkTimestampUtc != null)
          'networkTimestamp': networkTimestampUtc!.toIso8601String(),
        if (networkMockLocation != null) 'networkMock': networkMockLocation,
        if (networkCrossCheckDistanceM != null)
          'networkCrossCheckDistanceM': networkCrossCheckDistanceM,
        'networkMismatch': networkMismatch,
      };

  /// Parses the same API shape (used when rehydrating a queued burst from
  /// the offline outbox — the stored readings are the real capture, never
  /// re-fabricated from lat/lng).
  factory GpsReading.fromJson(Map<String, dynamic> json) => GpsReading(
        latitude: (json['lat'] as num?)?.toDouble() ?? 0,
        longitude: (json['lng'] as num?)?.toDouble() ?? 0,
        accuracyM: (json['accuracy'] as num?)?.toDouble() ?? 0,
        timestampUtc:
            DateTime.tryParse(json['timestamp'] as String? ?? '')?.toUtc() ??
                DateTime.now().toUtc(),
        mockLocation: json['mock'] as bool? ?? false,
        networkLatitude: (json['networkLat'] as num?)?.toDouble(),
        networkLongitude: (json['networkLng'] as num?)?.toDouble(),
        networkAccuracyM: (json['networkAccuracy'] as num?)?.toDouble(),
        networkTimestampUtc:
            DateTime.tryParse(json['networkTimestamp'] as String? ?? '')
                ?.toUtc(),
        networkMockLocation: json['networkMock'] as bool?,
      );
}

class Dcr {
  const Dcr({
    required this.clientId,
    required this.summary,
    required this.productsDiscussed,
    required this.samplesGiven,
    required this.doctorFeedback,
    required this.nextFollowUp,
    required this.outcome,
  });

  final String clientId;
  final String summary;
  final List<String> productsDiscussed;
  final String samplesGiven;
  final String doctorFeedback;
  final String? nextFollowUp; // yyyy-MM-dd or null
  final String outcome; // e.g. Productive, Follow-up needed, Not met

  Map<String, dynamic> toJson() => <String, dynamic>{
        'clientId': clientId,
        'summary': summary,
        'productsDiscussed': productsDiscussed,
        'samplesGiven': samplesGiven,
        'doctorFeedback': doctorFeedback,
        // Step 4 fix: the API field is nextFollowUpDate (live + sync); the
        // old nextFollowUp key was silently dropped server-side.
        'nextFollowUpDate': nextFollowUp,
        'outcome': outcome,
      };
}

class Visit {
  const Visit({
    required this.id,
    required this.clientId,
    required this.doctor,
    required this.startedAtUtc,
    this.endedAtUtc,
    this.status = VisitStatus.provisional,
    this.distanceM,
    this.accuracyM,
    this.policyVersion = 'v1.0',
    this.reasons = const <String>[],
    this.syncState = SyncState.saved,
    this.dcr,
    this.isOutsidePlan = false,
    this.outsidePlanReason,
  });

  final String id;
  final String clientId;
  final Doctor doctor;
  final DateTime startedAtUtc;
  final DateTime? endedAtUtc;
  final VisitStatus status;
  final double? distanceM;
  final double? accuracyM;
  final String policyVersion;
  final List<String> reasons;
  final SyncState syncState;
  final Dcr? dcr;
  final bool isOutsidePlan;
  final String? outsidePlanReason;

  Duration? get duration =>
      endedAtUtc == null ? null : endedAtUtc!.difference(startedAtUtc);

  Visit copyWith({
    VisitStatus? status,
    DateTime? endedAtUtc,
    SyncState? syncState,
    Dcr? dcr,
    List<String>? reasons,
    double? distanceM,
    double? accuracyM,
  }) =>
      Visit(
        id: id,
        clientId: clientId,
        doctor: doctor,
        startedAtUtc: startedAtUtc,
        endedAtUtc: endedAtUtc ?? this.endedAtUtc,
        status: status ?? this.status,
        distanceM: distanceM ?? this.distanceM,
        accuracyM: accuracyM ?? this.accuracyM,
        policyVersion: policyVersion,
        reasons: reasons ?? this.reasons,
        syncState: syncState ?? this.syncState,
        dcr: dcr ?? this.dcr,
        isOutsidePlan: isOutsidePlan,
        outsidePlanReason: outsidePlanReason,
      );
}

class AttendanceDay {
  const AttendanceDay({
    required this.clientId,
    required this.date,
    this.startedAtUtc,
    this.endedAtUtc,
    this.isLate = false,
    this.isEarlyDeparture = false,
    this.autoClosed = false,
    this.syncState = SyncState.saved,
    this.policyVersion = 'v1.0',
  });

  final String clientId;
  final String date; // yyyy-MM-dd
  final DateTime? startedAtUtc;
  final DateTime? endedAtUtc;
  final bool isLate;
  final bool isEarlyDeparture;
  final bool autoClosed;
  final SyncState syncState;
  final String policyVersion;

  bool get isStarted => startedAtUtc != null;
  bool get isEnded => endedAtUtc != null;

  AttendanceDay copyWith({
    DateTime? startedAtUtc,
    DateTime? endedAtUtc,
    bool? isLate,
    bool? isEarlyDeparture,
    bool? autoClosed,
    SyncState? syncState,
  }) =>
      AttendanceDay(
        clientId: clientId,
        date: date,
        startedAtUtc: startedAtUtc ?? this.startedAtUtc,
        endedAtUtc: endedAtUtc ?? this.endedAtUtc,
        isLate: isLate ?? this.isLate,
        isEarlyDeparture: isEarlyDeparture ?? this.isEarlyDeparture,
        autoClosed: autoClosed ?? this.autoClosed,
        syncState: syncState ?? this.syncState,
        policyVersion: policyVersion,
      );
}

class ClinicRequest {
  const ClinicRequest({
    required this.clientId,
    required this.doctorName,
    required this.specialization,
    required this.doctorClass,
    required this.clinicName,
    required this.address,
    required this.latitude,
    required this.longitude,
    required this.visitingHours,
    this.status = 'PENDING',
  });

  final String clientId;
  final String doctorName;
  final String specialization;
  final String doctorClass;
  final String clinicName;
  final String address;
  final double latitude;
  final double longitude;
  final String visitingHours;
  final String status;
}

/// One outbox row: a local record waiting to sync, in insertion order.
class OutboxItem {
  const OutboxItem({
    required this.clientId,
    required this.kind, // attendance | visit | dcr | tracking | clinic_request
    required this.payload,
    this.attempts = 0,
    this.lastError,
  });

  final String clientId;
  final String kind;
  final Map<String, dynamic> payload;
  final int attempts;
  final String? lastError;
}


/// Leave (Paid Leave + Weather Leave slice, 2026-12-12).
enum LeaveType { paid, weather }

extension LeaveTypeLabel on LeaveType {
  String get label => this == LeaveType.paid ? 'Paid Leave' : 'Weather Leave';
  String get apiValue => this == LeaveType.paid ? 'PAID' : 'WEATHER';
  static LeaveType fromString(String value) =>
      value.toUpperCase() == 'WEATHER' ? LeaveType.weather : LeaveType.paid;
}

enum LeaveStatus { pending, approved, rejected, cancelled }

extension LeaveStatusLabel on LeaveStatus {
  String get label {
    switch (this) {
      case LeaveStatus.pending:
        return 'Pending';
      case LeaveStatus.approved:
        return 'Approved';
      case LeaveStatus.rejected:
        return 'Rejected';
      case LeaveStatus.cancelled:
        return 'Cancelled';
    }
  }

  static LeaveStatus fromString(String value) {
    switch (value.toUpperCase()) {
      case 'APPROVED':
        return LeaveStatus.approved;
      case 'REJECTED':
        return LeaveStatus.rejected;
      case 'CANCELLED':
        return LeaveStatus.cancelled;
      default:
        return LeaveStatus.pending;
    }
  }
}

class LeaveRequest {
  const LeaveRequest({
    required this.id,
    required this.employeeId,
    required this.type,
    required this.startDate,
    required this.endDate,
    required this.reason,
    this.status = LeaveStatus.pending,
    this.employeeName,
    this.decisionReason,
    this.clientId,
    this.syncState = SyncState.synced,
  });

  factory LeaveRequest.fromJson(Map<String, dynamic> json) => LeaveRequest(
        id: json['id'] as String? ?? '',
        employeeId: json['employeeId'] as String? ?? '',
        employeeName: json['employeeName'] as String?,
        type: LeaveTypeLabel.fromString(json['type'] as String? ?? 'PAID'),
        startDate: (json['startDate'] as String? ?? '').substring(
            0, (json['startDate'] as String? ?? '').length >= 10 ? 10 : 0),
        endDate: (json['endDate'] as String? ?? '').substring(
            0, (json['endDate'] as String? ?? '').length >= 10 ? 10 : 0),
        reason: json['reason'] as String? ?? '',
        status: LeaveStatusLabel.fromString(json['status'] as String? ?? ''),
        decisionReason: json['decisionReason'] as String?,
        clientId: json['clientId'] as String?,
      );

  final String id;
  final String employeeId;
  final String? employeeName;
  final LeaveType type;
  final String startDate; // yyyy-MM-dd
  final String endDate; // yyyy-MM-dd
  final String reason;
  final LeaveStatus status;
  final String? decisionReason;
  final String? clientId;
  final SyncState syncState;

  int get days {
    final DateTime? a = DateTime.tryParse(startDate);
    final DateTime? b = DateTime.tryParse(endDate);
    if (a == null || b == null) return 1;
    return b.difference(a).inDays + 1;
  }

  bool covers(String date) => date.compareTo(startDate) >= 0 && date.compareTo(endDate) <= 0;

  LeaveRequest copyWith({LeaveStatus? status, String? decisionReason, SyncState? syncState}) =>
      LeaveRequest(
        id: id,
        employeeId: employeeId,
        employeeName: employeeName,
        type: type,
        startDate: startDate,
        endDate: endDate,
        reason: reason,
        status: status ?? this.status,
        decisionReason: decisionReason ?? this.decisionReason,
        clientId: clientId,
        syncState: syncState ?? this.syncState,
      );
}

class AppNotification {
  const AppNotification({
    required this.id,
    required this.title,
    required this.body,
    required this.createdAtUtc,
    this.isRead = false,
  });

  final String id;
  final String title;
  final String body;
  final DateTime createdAtUtc;
  final bool isRead;
}
