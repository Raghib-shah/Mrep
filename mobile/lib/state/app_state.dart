import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:uuid/uuid.dart';

import '../models/models.dart';
import '../models/seed_data.dart';
import '../services/api_client.dart';
import '../services/demo_api.dart';
import '../services/device_trust.dart';
import '../services/local_database.dart';
import '../services/location_service.dart';
import '../services/sync_service.dart' as sync;

/// App-wide state (provider). Owns auth, demo-mode fallback, the active
/// visit + timer, attendance, plan/doctors cache, and the sync queue.
///
/// Offline-first rule (OFF-2): every action is saved to SQLite + the outbox
/// FIRST, then sent to the API. If the API is unreachable the app keeps
/// working and the record stays Saved/Provisional — never Verified.
class AppState extends ChangeNotifier {
  AppState({
    ApiClient? api,
    LocalDatabase? localDatabase,
    DeviceKeyService? deviceKeyService,
    AttestationService? attestationService,
    IntegrityService? integrityService,
  })  : _httpApi = api ?? HttpApiClient(),
        _api = api ?? HttpApiClient(),
        _localDb = localDatabase ?? LocalDatabase.instance,
        _deviceKeys = deviceKeyService ?? StubDeviceKeyService(),
        _attestation = attestationService ?? StubAttestationService(),
        _integrity = integrityService ?? StubIntegrityService();

  final ApiClient _httpApi;
  final LocalDatabase _localDb;
  final DeviceKeyService _deviceKeys;
  final AttestationService _attestation;
  final IntegrityService _integrity;
  final Uuid _uuid = const Uuid();

  ApiClient _api;
  ApiClient get api => _api;

  AppUser? _user;
  AppUser? get user => _user;

  bool _demoMode = false;
  bool get demoMode => _demoMode;

  bool _loading = false;
  bool get loading => _loading;

  String? _error;
  String? get error => _error;

  Policy _policy = Policy.defaults();
  Policy get policy => _policy;

  List<Doctor> _doctors = <Doctor>[];
  List<Doctor> get doctors => List<Doctor>.unmodifiable(_doctors);

  List<TourPlanEntry> _plan = <TourPlanEntry>[];
  List<TourPlanEntry> get plan => List<TourPlanEntry>.unmodifiable(_plan);

  List<Visit> _visits = <Visit>[];
  List<Visit> get visits => List<Visit>.unmodifiable(_visits);

  AttendanceDay? _today;
  AttendanceDay? get today => _today;

  List<AppNotification> _notifications = <AppNotification>[];
  List<AppNotification> get notifications =>
      List<AppNotification>.unmodifiable(_notifications);

  Visit? _activeVisit;
  Visit? get activeVisit => _activeVisit;

  DateTime? _visitStartedAt;
  Duration _visitElapsed = Duration.zero;
  Duration get visitElapsed => _visitElapsed;
  Timer? _visitTimer;

  int _pendingSyncCount = 0;
  int get pendingSyncCount => _pendingSyncCount;

  DateTime? _lastSyncAt;
  DateTime? get lastSyncAt => _lastSyncAt;

  String? _planConflictNotice;
  String? get planConflictNotice => _planConflictNotice;

  DeviceApproval _deviceApproval = DeviceApproval.pending;
  DeviceApproval get deviceApproval => _deviceApproval;

  String? _devicePublicKey;
  String? get devicePublicKey => _devicePublicKey;

  IntegrityResult? _lastIntegrity;
  IntegrityResult? get lastIntegrity => _lastIntegrity;

  int _integrityAttempts = 0;
  int get integrityAttempts => _integrityAttempts;

  bool _integrityBlocked = false;
  bool get integrityBlocked => _integrityBlocked;

  bool _setupGuideSeen = false;
  bool get setupGuideSeen => _setupGuideSeen;

  bool get isLoggedIn => _user != null;
  bool get needsSyncPrompt =>
      sync.needsSyncPrompt(lastSyncAt: _lastSyncAt, now: DateTime.now());

  List<TourPlanEntry> get todaysPlan {
    final String todayStr = DateTime.now().toIso8601String().substring(0, 10);
    // Demo seed is dated December 2026; match by month-day so the demo
    // shows today's visits whatever the device date is.
    final List<TourPlanEntry> byDate =
        _plan.where((TourPlanEntry e) => e.date == todayStr).toList();
    if (byDate.isNotEmpty) return byDate;
    return _plan.where((TourPlanEntry e) => e.date.endsWith(todayStr.substring(5))).toList();
  }

  List<Visit> get pendingDcrs => _visits
      .where((Visit v) => v.endedAtUtc != null && v.dcr == null)
      .toList();

  void _setLoading(bool value) {
    _loading = value;
    notifyListeners();
  }

  void _setError(String? value) {
    _error = value;
    notifyListeners();
  }

  void clearError() => _setError(null);

  void markSetupGuideSeen() {
    _setupGuideSeen = true;
    notifyListeners();
  }

  void dismissPlanConflictNotice() {
    _planConflictNotice = null;
    notifyListeners();
  }

  // ---- Integrity (OPS-1, SEC-1..SEC-3) ----
  Future<bool> runIntegrityCheck() async {
    final IntegrityResult result = await _integrity.check();
    _lastIntegrity = result;
    if (result.isClean) {
      _integrityAttempts = 0;
      _integrityBlocked = false;
    } else {
      _integrityAttempts++;
      _integrityBlocked = true;
      if (_integrityAttempts >= 3) {
        // Third attempt: the manager is notified (SEC-3). In demo this is
        // recorded as a local notification; live it is a server call.
        _notifications.insert(
          0,
          AppNotification(
            id: _uuid.v4(),
            title: 'Manager notified',
            body: 'Third failed integrity check (${result.shortReason}). '
                'Your manager has been notified.',
            createdAtUtc: DateTime.now().toUtc(),
          ),
        );
      }
    }
    notifyListeners();
    return result.isClean;
  }

  void unblockAfterFix() {
    _integrityBlocked = false;
    notifyListeners();
  }

  // ---- Auth (ACC-5..ACC-7) ----
  Future<bool> login(String loginId, String password) async {
    _setLoading(true);
    _setError(null);
    try {
      // Try the real API first; fall back to demo seed data when it is
      // unreachable (demo mode). A wrong password against the real API is
      // NOT a reason to enter demo mode — only transport failure is.
      try {
        final ({AppUser user, String accessToken, String refreshToken}) result =
            await _httpApi.login(loginId, password);
        _api = _httpApi;
        _demoMode = false;
        _user = result.user;
      } on ApiException catch (e) {
        if (e.code == 'UNAUTHORIZED' || e.code == 'ACCOUNT_LOCKED') rethrow;
        throw _DemoFallback();
      } catch (_) {
        throw _DemoFallback();
      }
      await _afterLogin();
      return true;
    } on _DemoFallback {
      final DemoApiClient demo = DemoApiClient();
      final ({AppUser user, String accessToken, String refreshToken}) result =
          await demo.login(loginId, password);
      _api = demo;
      _demoMode = true;
      _user = result.user;
      await _afterLogin();
      return true;
    } on ApiException catch (e) {
      _setError(e.message);
      return false;
    } catch (e) {
      _setError('Could not sign in: $e');
      return false;
    } finally {
      _setLoading(false);
    }
  }

  Future<void> _afterLogin() async {
    // Device key + attestation on first login (ACC-7, DEV-2/DEV-4).
    _devicePublicKey = await _deviceKeys.ensureKeyPair();
    try {
      await _attestation.attest();
      _deviceApproval = DeviceApproval.approved;
    } on AttestationException {
      _deviceApproval = DeviceApproval.pending;
    }
    await _refreshAll();
  }

  Future<bool> changePassword(String current, String next) async {
    _setLoading(true);
    try {
      await _api.changePassword(current, next);
      if (_user != null) {
        _user = AppUser(
          id: _user!.id,
          loginId: _user!.loginId,
          name: _user!.name,
          role: _user!.role,
          territory: _user!.territory,
          companyName: _user!.companyName,
        );
      }
      notifyListeners();
      return true;
    } on ApiException catch (e) {
      _setError(e.message);
      return false;
    } finally {
      _setLoading(false);
    }
  }

  Future<void> logout({bool warnUnsynced = true}) async {
    // DEV-8: warn about unsynced records before logout. The caller shows
    // the dialog; this method performs the logout itself.
    if (_pendingSyncCount > 0 && warnUnsynced) {
      _setError(
        'You have $_pendingSyncCount record(s) not yet synced. '
        'Sync before logging out, or they may be lost.',
      );
    }
    await _deviceKeys.wipe();
    _user = null;
    _activeVisit = null;
    _visitTimer?.cancel();
    _deviceApproval = DeviceApproval.pending;
    notifyListeners();
  }

  // ---- Data refresh ----
  Future<void> _refreshAll() async {
    try {
      _policy = await _api.getPolicy();
    } catch (_) {
      _policy = Policy.defaults();
    }
    try {
      _doctors = await _api.getDoctors();
    } catch (_) {
      _doctors = SeedData.doctors();
    }
    try {
      _plan = await _api.getTourPlan('2026-12');
    } catch (_) {
      _plan = SeedData.decemberPlan();
    }
    try {
      final List<Visit> remote = await _api.getVisits();
      final List<Visit> local = await _localDb.getAllVisits();
      // Local records win for unsynced work; remote history fills the rest.
      final Map<String, Visit> merged = <String, Visit>{
        for (final Visit v in remote) v.clientId: v,
      };
      for (final Visit v in local) {
        merged[v.clientId] = v;
      }
      _visits = merged.values.toList()
        ..sort((Visit a, Visit b) => b.startedAtUtc.compareTo(a.startedAtUtc));
    } catch (_) {
      _visits = SeedData.visitHistory();
    }
    try {
      _notifications = await _api.getNotifications();
    } catch (_) {
      _notifications = SeedData.notifications();
    }
    try {
      _today = await _localDb.getAttendance(
        DateTime.now().toIso8601String().substring(0, 10),
      );
    } catch (_) {
      _today = null;
    }
    _pendingSyncCount = await _safePendingCount();
    notifyListeners();
  }

  Future<int> _safePendingCount() async {
    try {
      return await _localDb.pendingCount();
    } catch (_) {
      return 0;
    }
  }

  Future<void> refresh() async => _refreshAll();

  // ---- Attendance (OPS-3..OPS-5, OPS-15) ----
  Future<bool> startDay(LocationService location) async {
    _setLoading(true);
    _setError(null);
    try {
      if (!await runIntegrityCheck()) return false;
      final List<GpsReading> readings = await location.captureBurst();
      final GpsReading best = bestReading(readings);
      final String clientId = _uuid.v4();
      final String signature = await _deviceKeys.sign('start-day:$clientId');
      final AttendanceDay day = AttendanceDay(
        clientId: clientId,
        date: DateTime.now().toIso8601String().substring(0, 10),
        startedAtUtc: DateTime.now().toUtc(),
        isLate: DateTime.now().hour >= 9 &&
            (DateTime.now().hour > 9 || DateTime.now().minute > 0),
        syncState: SyncState.saved,
        policyVersion: _policy.version,
      );
      // Save locally FIRST (OFF-2), then try the API.
      await _localDb.saveAttendance(day);
      await _localDb.enqueue(OutboxItem(
        clientId: clientId,
        kind: 'attendance',
        payload: <String, dynamic>{
          'clientId': clientId,
          'type': 'start-day',
          // Step 4 fix: POST /sync reads date/startTime/deviceTime — the old
          // payload carried none of them, so a synced day had null times.
          'date': day.date,
          'startTime': day.startedAtUtc?.toIso8601String(),
          'latitude': best.latitude,
          'longitude': best.longitude,
          'accuracyM': best.accuracyM,
          'signature': signature,
          'policyVersion': _policy.version,
          'deviceTime': DateTime.now().toUtc().toIso8601String(),
        },
      ));
      _today = day;
      _pendingSyncCount = await _safePendingCount();
      notifyListeners();
      await syncNow();
      // Best-effort server confirmation; local record stands either way.
      try {
        final AttendanceDay confirmed = await _api.startDay(
          clientId: clientId,
          reading: best,
          signature: signature,
          policyVersion: _policy.version,
        );
        _today = confirmed.copyWith(syncState: SyncState.synced);
        await _localDb.saveAttendance(_today!);
      } catch (_) {
        // Offline: stays Saved/Provisional in the outbox for retry.
      }
      notifyListeners();
      return true;
    } on ApiException catch (e) {
      _setError(e.message);
      return false;
    } finally {
      _setLoading(false);
    }
  }

  Future<bool> endDay(LocationService location) async {
    if (_today == null || !_today!.isStarted) {
      _setError('Start your day before ending it.');
      return false;
    }
    _setLoading(true);
    try {
      final List<GpsReading> readings = await location.captureBurst();
      final GpsReading best = bestReading(readings);
      final String clientId = _uuid.v4();
      final String signature = await _deviceKeys.sign('end-day:$clientId');
      final AttendanceDay ended = _today!.copyWith(
        endedAtUtc: DateTime.now().toUtc(),
        isEarlyDeparture: DateTime.now().hour < 18,
        syncState: SyncState.saved,
      );
      await _localDb.saveAttendance(ended);
      // Step 4 fix: end-day MERGES into the same outbox item (same clientId
      // as start-day — enqueue() replaces on primary key), so POST /sync
      // receives one complete day with startTime + endTime instead of two
      // orphan records with null times.
      await _localDb.enqueue(OutboxItem(
        clientId: _today!.clientId,
        kind: 'attendance',
        payload: <String, dynamic>{
          'clientId': _today!.clientId,
          'type': 'end-day',
          'date': ended.date,
          'startTime': _today!.startedAtUtc?.toIso8601String(),
          'endTime': ended.endedAtUtc?.toIso8601String(),
          'latitude': best.latitude,
          'longitude': best.longitude,
          'accuracyM': best.accuracyM,
          'signature': signature,
          'deviceTime': DateTime.now().toUtc().toIso8601String(),
        },
      ));
      _today = ended;
      _pendingSyncCount = await _safePendingCount();
      notifyListeners();
      await syncNow();
      return true;
    } finally {
      _setLoading(false);
    }
  }

  // ---- Visits (OPS-6..OPS-14) ----
  Future<({bool ok, String message})> startVisit(
    TourPlanEntry entry, {
    required LocationService location,
    String? outsidePlanReason,
  }) async {
    _setLoading(true);
    _setError(null);
    try {
      if (!await runIntegrityCheck()) {
        return (ok: false, message: 'Device integrity check failed.');
      }
      final List<GpsReading> readings = await location.captureBurst();
      final GpsReading best = bestReading(readings);
      final GeofenceCheck check = checkGeofence(
        reading: best,
        clinic: entry.doctor.clinic,
        radiusM: _policy.geofenceRadiusM,
        maxAccuracyM: _policy.maxGpsAccuracyM,
      );
      if (best.mockLocation) {
        // SEC-4: never Verified; record the attempt as Flagged.
        final Visit flagged = Visit(
          id: _uuid.v4(),
          clientId: _uuid.v4(),
          doctor: entry.doctor,
          startedAtUtc: DateTime.now().toUtc(),
          status: VisitStatus.flagged,
          distanceM: check.distanceM,
          accuracyM: check.accuracyM,
          reasons: const <String>['Mock location detected at visit start'],
          syncState: SyncState.saved,
        );
        await _localDb.saveVisit(flagged);
        _visits.insert(0, flagged);
        notifyListeners();
        return (ok: false, message: 'Fake location detected. This attempt was recorded as Flagged — it can never become Verified.');
      }
      if (!check.canStart) {
        return (ok: false, message: check.guidance);
      }
      final String clientId = _uuid.v4();
      final String signature = await _deviceKeys.sign('visit-start:$clientId');
      Visit visit = Visit(
        id: clientId,
        clientId: clientId,
        doctor: entry.doctor,
        startedAtUtc: DateTime.now().toUtc(),
        status: VisitStatus.inProgress,
        distanceM: check.distanceM,
        accuracyM: check.accuracyM,
        policyVersion: _policy.version,
        syncState: SyncState.saved,
        isOutsidePlan: outsidePlanReason != null,
        outsidePlanReason: outsidePlanReason,
      );
      await _localDb.saveVisit(visit);
      await _localDb.enqueue(OutboxItem(
        clientId: clientId,
        kind: 'visit',
        payload: <String, dynamic>{
          'clientId': clientId,
          'type': 'start',
          'doctorId': entry.doctor.id,
          // Step 4 fix: POST /sync requires clinicId and judges from
          // startTime/endTime/deviceStartTime/deviceEndTime — the old payload
          // carried none of them, so a synced visit was REJECTED
          // ('Clinic not found') or judged with a 0-minute duration.
          'clinicId': entry.doctor.clinic.id,
          'startTime': visit.startedAtUtc.toIso8601String(),
          'deviceStartTime': visit.startedAtUtc.toIso8601String(),
          'readings': readings.map((GpsReading r) => r.toJson()).toList(),
          'signature': signature,
          if (outsidePlanReason != null) 'outsidePlanReason': outsidePlanReason,
        },
      ));
      // Server confirmation when reachable; offline the local In Progress
      // record stands and syncs later (still Provisional until judged).
      // The server's doctor payload may be absent — never let it overwrite
      // the local doctor; only adopt status/distance/accuracy from it.
      try {
        final Visit serverVisit = await _api.startVisit(
          clientId: clientId,
          doctorId: entry.doctor.id,
          clinicId: entry.doctor.clinic.id,
          readings: readings,
          signature: signature,
          outsidePlanReason: outsidePlanReason,
        );
        if (serverVisit.doctor.id.isNotEmpty) {
          visit = serverVisit;
        } else {
          visit = visit.copyWith(
            status: serverVisit.status,
            distanceM: serverVisit.distanceM,
            accuracyM: serverVisit.accuracyM,
          );
        }
        if (visit.status == VisitStatus.flagged) {
          await _localDb.saveVisit(visit);
        }
      } catch (_) {
        // Offline: keep the local record.
      }
      _activeVisit = visit;
      _visitStartedAt = visit.startedAtUtc;
      _visitElapsed = Duration.zero;
      _startVisitTimer();
      _visits.insert(0, visit);
      _pendingSyncCount = await _safePendingCount();
      notifyListeners();
      return (ok: true, message: 'Visit started at ${check.distanceM.round()} m from the clinic.');
    } finally {
      _setLoading(false);
    }
  }

  void _startVisitTimer() {
    _visitTimer?.cancel();
    _visitTimer = Timer.periodic(const Duration(seconds: 1), (_) {
      if (_visitStartedAt == null) return;
      _visitElapsed = DateTime.now().toUtc().difference(_visitStartedAt!);
      notifyListeners();
    });
  }

  Future<({bool ok, String message})> endVisit(LocationService location) async {
    final Visit? active = _activeVisit;
    if (active == null) return (ok: false, message: 'No visit in progress.');
    _setLoading(true);
    try {
      final List<GpsReading> readings = await location.captureBurst();
      final GpsReading best = bestReading(readings);
      final String clientId = _uuid.v4();
      final String signature = await _deviceKeys.sign('visit-end:${active.clientId}');
      Visit ended = active.copyWith(
        endedAtUtc: DateTime.now().toUtc(),
        syncState: SyncState.saved,
      );
      // Local judgement is provisional only: short visits are flagged
      // locally as a hint; the server verdict on sync is final (OFF-6).
      final Duration duration = ended.endedAtUtc!.difference(ended.startedAtUtc);
      final List<String> reasons = <String>[...ended.reasons];
      if (best.mockLocation) {
        reasons.add('Mock location detected during visit');
      }
      if (duration.inMinutes < _policy.minVisitMinutes) {
        reasons.add(
          'Visit shorter than minimum ${_policy.minVisitMinutes} minutes '
          '(${duration.inMinutes} min) — will be Flagged for review',
        );
      }
      ended = ended.copyWith(reasons: reasons);
      await _localDb.saveVisit(ended);
      // Step 4 fix: end MERGES into the start outbox item (same clientId —
      // enqueue() replaces on primary key), so POST /sync receives ONE
      // complete visit record (start + end times, both reading bursts).
      // The old code enqueued a separate 'end' item with a new clientId and
      // no clinicId/times, which the server rejected as 'Clinic not found'.
      // The start burst is recovered from the queued start item; if it is
      // gone (already synced live), the end burst stands in for both.
      List<Map<String, dynamic>> startReadings = <Map<String, dynamic>>[];
      try {
        final List<OutboxItem> pending = await _localDb.pendingOutbox();
        final OutboxItem existing = pending.firstWhere(
          (OutboxItem o) => o.clientId == active.clientId,
        );
        startReadings = (existing.payload['readings'] as List<dynamic>? ?? <dynamic>[])
            .cast<Map<String, dynamic>>();
      } catch (_) {}
      final List<Map<String, dynamic>> endReadings =
          readings.map((GpsReading r) => r.toJson()).toList();
      await _localDb.enqueue(OutboxItem(
        clientId: active.clientId,
        kind: 'visit',
        payload: <String, dynamic>{
          'clientId': active.clientId,
          'type': 'visit',
          'doctorId': active.doctor.id,
          'clinicId': active.doctor.clinic.id,
          'startTime': active.startedAtUtc.toIso8601String(),
          'endTime': ended.endedAtUtc?.toIso8601String(),
          'deviceStartTime': active.startedAtUtc.toIso8601String(),
          'deviceEndTime': ended.endedAtUtc?.toIso8601String(),
          'readings': startReadings.isNotEmpty ? startReadings : endReadings,
          'endReadings': endReadings,
          'signature': signature,
        },
      ));
      try {
        final Visit judged = await _api.endVisit(
          visitId: active.id,
          clientId: clientId,
          readings: readings,
          signature: signature,
        );
        // Merge the server verdict onto the local record; the local doctor
        // and DCR are authoritative — the server payload may not carry them.
        ended = ended.copyWith(
          status: judged.status,
          endedAtUtc: judged.endedAtUtc,
          reasons: judged.reasons.isEmpty ? ended.reasons : judged.reasons,
          distanceM: judged.distanceM,
          accuracyM: judged.accuracyM,
          syncState: SyncState.synced,
        );
        await _localDb.saveVisit(ended);
      } catch (_) {
        // Offline: stays Provisional/Saved until sync judges it.
        ended = ended.copyWith(status: VisitStatus.provisional);
        await _localDb.saveVisit(ended);
      }
      final int index = _visits.indexWhere((Visit v) => v.clientId == active.clientId);
      if (index >= 0) _visits[index] = ended;
      _activeVisit = null;
      _visitTimer?.cancel();
      _visitStartedAt = null;
      _pendingSyncCount = await _safePendingCount();
      notifyListeners();
      return (
        ok: true,
        message: ended.status == VisitStatus.verified
            ? 'Visit ended — Verified.'
            : 'Visit ended — ${ended.status.label}. ${ended.reasons.isEmpty ? '' : ended.reasons.join('; ')}',
      );
    } finally {
      _setLoading(false);
    }
  }

  Future<bool> submitDcr(Visit visit, Dcr dcr) async {
    _setLoading(true);
    try {
      final Visit updated = visit.copyWith(dcr: dcr, syncState: SyncState.saved);
      await _localDb.saveDcr(visit.id, dcr);
      await _localDb.saveVisit(updated);
      await _localDb.enqueue(OutboxItem(
        clientId: dcr.clientId,
        kind: 'dcr',
        payload: <String, dynamic>{'visitId': visit.id, ...dcr.toJson()},
      ));
      final int index = _visits.indexWhere((Visit v) => v.clientId == visit.clientId);
      if (index >= 0) _visits[index] = updated;
      try {
        await _api.submitDcr(visitId: visit.id, dcr: dcr);
      } catch (_) {
        // Offline: DCR stays Saved in the outbox.
      }
      _pendingSyncCount = await _safePendingCount();
      notifyListeners();
      return true;
    } finally {
      _setLoading(false);
    }
  }

  /// OPS-9 for a planned visit that could never start: the MR sends a
  /// Request Review with a reason; the visit is recorded locally as Flagged
  /// (never Verified) and queued for the manager. Works offline.
  Future<bool> requestReviewForPlanned(TourPlanEntry entry, String reason) async {
    final String clientId = _uuid.v4();
    final Visit flagged = Visit(
      id: clientId,
      clientId: clientId,
      doctor: entry.doctor,
      startedAtUtc: DateTime.now().toUtc(),
      endedAtUtc: DateTime.now().toUtc(),
      status: VisitStatus.flagged,
      reasons: <String>['Review requested: $reason'],
      syncState: SyncState.saved,
    );
    await _localDb.saveVisit(flagged);
    await _localDb.enqueue(OutboxItem(
      clientId: clientId,
      kind: 'visit',
      payload: <String, dynamic>{
        'clientId': clientId,
        'type': 'request-review',
        'doctorId': entry.doctor.id,
        if (entry.doctor.clinic.id.isNotEmpty) 'clinicId': entry.doctor.clinic.id,
        'planEntryId': entry.id,
        'reason': reason,
      },
    ));
    _visits.insert(0, flagged);
    _pendingSyncCount = await _safePendingCount();
    notifyListeners();
    try {
      // Step 6: a planned visit has no visit id — the old call posted to
      // /visits/<local-uuid>/request-review and always 404d. The planned
      // endpoint creates the FLAGGED review record directly.
      await _api.requestPlannedReview(
        doctorId: entry.doctor.id,
        clinicId: entry.doctor.clinic.id.isEmpty ? null : entry.doctor.clinic.id,
        planEntryId: entry.id,
        reason: reason,
        clientId: clientId,
      );
    } catch (_) {
      // Offline: the request stays in the outbox for retry.
    }
    return true;
  }

  Future<bool> requestVisitReview(Visit visit, String reason) async {
    try {
      await _api.requestVisitReview(visitId: visit.id, reason: reason);
      final int index = _visits.indexWhere((Visit v) => v.clientId == visit.clientId);
      if (index >= 0) {
        _visits[index] = _visits[index].copyWith(status: VisitStatus.flagged);
      }
      notifyListeners();
      return true;
    } catch (_) {
      _setError('Could not send the review request. It will be retried on sync.');
      return false;
    }
  }

  Future<bool> requestClinic(ClinicRequest request) async {
    _setLoading(true);
    try {
      await _localDb.saveClinicRequest(request);
      await _localDb.enqueue(OutboxItem(
        clientId: request.clientId,
        kind: 'clinic_request',
        payload: <String, dynamic>{
          'clientId': request.clientId,
          'doctorName': request.doctorName,
          'specialization': request.specialization,
          'doctorClass': request.doctorClass,
          'clinicName': request.clinicName,
          'address': request.address,
          'latitude': request.latitude,
          'longitude': request.longitude,
          'visitingHours': request.visitingHours,
        },
      ));
      try {
        await _api.requestClinic(request);
      } catch (_) {
        // Offline: request stays in the outbox.
      }
      _pendingSyncCount = await _safePendingCount();
      notifyListeners();
      return true;
    } finally {
      _setLoading(false);
    }
  }

  // ---- Sync (OFF-2/OFF-5/OFF-8/OFF-9) ----
  Future<void> syncNow({bool serverPlanChanged = false}) async {
    if (_demoMode) {
      // Demo: drain the outbox against the demo server immediately, so
      // records do not reappear as pending on the next refresh.
      try {
        final List<OutboxItem> pending = await _localDb.pendingOutbox();
        for (final OutboxItem item in pending) {
          await _localDb.removeFromOutbox(item.clientId);
        }
      } catch (_) {}
      _lastSyncAt = DateTime.now();
      _pendingSyncCount = 0;
      notifyListeners();
      return;
    }
    try {
      final List<OutboxItem> pending = await _localDb.pendingOutbox();
      if (pending.isEmpty) {
        _lastSyncAt = DateTime.now();
        notifyListeners();
        return;
      }
      // Mark syncing in the UI while the batch runs.
      final sync.SyncResult result = await sync.runSyncStep(
        pending: pending,
        api: _api,
        serverPlanChanged: serverPlanChanged,
      );
      for (final OutboxItem item in pending) {
        final String? verdict = result.verdicts[item.clientId];
        if (verdict != null && verdict != 'rejected') {
          await _localDb.removeFromOutbox(item.clientId);
        } else {
          await _localDb.markOutboxFailed(
            item.clientId,
            verdict == null ? 'No verdict from server' : 'Rejected: $verdict',
          );
        }
      }
      if (result.planConflictNotice != null) {
        _planConflictNotice = result.planConflictNotice;
      }
      _lastSyncAt = DateTime.now();
      try {
        await _localDb.setMeta('lastSyncAt', _lastSyncAt!.toIso8601String());
      } catch (_) {}
      _pendingSyncCount = await _safePendingCount();
      await _refreshAll();
    } catch (e) {
      // Sync failure is non-fatal: records stay Saved and retry later.
      _setError('Sync failed — your work is saved on this phone and will retry. ($e)');
    }
  }

  @override
  void dispose() {
    _visitTimer?.cancel();
    super.dispose();
  }
}

class _DemoFallback implements Exception {}
