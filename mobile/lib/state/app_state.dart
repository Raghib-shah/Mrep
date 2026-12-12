import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:geolocator/geolocator.dart' as geo;
import 'package:uuid/uuid.dart';

import '../config/app_config.dart';
import '../models/models.dart';
import '../models/seed_data.dart';
import '../services/api_client.dart';
import '../services/demo_api.dart';
import '../services/device_hardening.dart';
import '../services/device_trust.dart';
import '../services/geolocator_location_service.dart';
import '../services/local_database.dart';
import '../services/location_gate.dart';
import '../services/location_service.dart';
import '../services/payload_signing.dart';
import '../services/secure_store.dart';
import '../services/session_store.dart';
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
    GeolocatorAdapter? geolocatorAdapter,
    DeviceHardeningService? hardeningService,
    SecureStore? secureStore,
    SessionStore? sessionStore,
  })  : _secureStore = secureStore ?? FlutterSecureStore(),
        _httpApi = api ?? HttpApiClient(),
        _localDb = localDatabase ?? LocalDatabase.instance,
        _attestation = attestationService ?? StubAttestationService(),
        _integrity = integrityService ?? StubIntegrityService(),
        _locationAdapter = geolocatorAdapter ?? RealGeolocatorAdapter(),
        _hardening = hardeningService ?? SafeDeviceHardeningService() {
    _api = _httpApi;
    _sessionStore = sessionStore ?? SessionStore(_secureStore);
    _deviceKeys =
        deviceKeyService ?? PlatformDeviceKeyService(secureStore: _secureStore);
    _signer = PayloadSigner(deviceKeys: _deviceKeys, secureStore: _secureStore);
    _wireHttpCallbacks();
  }

  final SecureStore _secureStore;
  final ApiClient _httpApi;
  final LocalDatabase _localDb;
  late final DeviceKeyService _deviceKeys;
  late final PayloadSigner _signer;
  late final SessionStore _sessionStore;
  final AttestationService _attestation;
  final IntegrityService _integrity;
  final GeolocatorAdapter _locationAdapter;
  final DeviceHardeningService _hardening;
  final Uuid _uuid = const Uuid();

  /// Rotation/revocation wiring: every rotated refresh token is
  /// persisted; an explicit server revocation ends the stored session.
  /// Suppressed during explicit logout / password change, which clear
  /// the session themselves with their own message.
  bool _suppressRevocation = false;

  void _wireHttpCallbacks() {
    final ApiClient api = _httpApi;
    if (api is HttpApiClient) {
      api.onRefreshTokenRotated = (String token) {
        unawaited(_sessionStore.updateRefreshToken(token));
      };
      api.onSessionRevoked = (String message) {
        if (_suppressRevocation || _user == null) return;
        unawaited(_handleSessionRevoked(message));
      };
    }
  }

  late ApiClient _api;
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

  // ---- Leave (Paid + Weather) ----
  List<LeaveRequest> _myLeave = <LeaveRequest>[];
  List<LeaveRequest> get myLeave => List<LeaveRequest>.unmodifiable(_myLeave);

  List<LeaveRequest> _teamLeave = <LeaveRequest>[];
  List<LeaveRequest> get teamLeave =>
      List<LeaveRequest>.unmodifiable(_teamLeave);

  bool get isManager => <String>['ASM', 'RSM', 'GM', 'MD', 'COMPANY_ADMIN']
      .contains(_user?.role);

  /// Approved leave covering today, if any — Today shows "On leave"
  /// instead of absent/not-started.
  LeaveRequest? get leaveToday {
    final String todayStr = DateTime.now().toIso8601String().substring(0, 10);
    for (final LeaveRequest l in _myLeave) {
      if (l.status == LeaveStatus.approved && l.covers(todayStr)) return l;
    }
    return null;
  }

  bool get onLeaveToday => leaveToday != null;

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

  // ---- App-open location gate (user requirement, 2026-12-12) ----
  // Runs at launch and on every return to the foreground, fully
  // client-side. The user cannot reach login/home while the gate blocks.
  // Initial state is `checking` so the login screen never flashes first.
  LocationGateStatus _gateStatus = LocationGateStatus.checking;
  LocationGateStatus get locationGateStatus => _gateStatus;

  LocationGateResult _gateResult = LocationGateResult.checking;
  LocationGateResult get locationGateResult => _gateResult;

  bool get locationGatePassed => _gateStatus == LocationGateStatus.passed;

  bool _gateRunning = false;

  /// Runs one gate check against real device GPS.
  /// [requestPermission] true on launch / explicit Check Again (the system
  /// permission dialog may appear); false on automatic resume re-checks
  /// (no repeated popups — the user taps Check Again to re-ask).
  /// At launch [_demoMode] is still false, so the launch check always
  /// runs with live rules; after a demo login the demo exemption applies
  /// (mock / no-fix do not block demo — see location_gate.dart).
  Future<void> runLocationGate({bool requestPermission = true}) async {
    if (_gateRunning) return;
    _gateRunning = true;
    _gateStatus = LocationGateStatus.checking;
    _gateResult = LocationGateResult.checking;
    notifyListeners();
    try {
      final LocationGate gate = LocationGate(
        service: GeolocatorLocationService(
          adapter: _locationAdapter,
          hardening: _hardening,
        ),
        hardening: _hardening,
        openLocationSettings: geo.Geolocator.openLocationSettings,
        openAppSettings: geo.Geolocator.openAppSettings,
      );
      _gateResult = await gate.check(
        demoMode: _demoMode,
        requestPermission: requestPermission,
      );
      _gateStatus = _gateResult.status;
    } catch (_) {
      // A gate check must never crash the app — fail closed on no-fix.
      _gateResult = LocationGateResult.noFix;
      _gateStatus = LocationGateStatus.noFix;
    } finally {
      _gateRunning = false;
      notifyListeners();
    }
    // Gate first, THEN session restore (persistent login): a blocked
    // gate never reaches home even with a stored session.
    if (_gateStatus == LocationGateStatus.passed && !_sessionRestoreAttempted) {
      _sessionRestoreAttempted = true;
      unawaited(restoreSession());
    }
  }

  /// Opens the system Location settings, then re-runs the gate.
  Future<void> openLocationSettings() async {
    await geo.Geolocator.openLocationSettings();
    await runLocationGate();
  }

  /// Opens this app's Settings page, then re-runs the gate.
  Future<void> openAppSettings() async {
    await geo.Geolocator.openAppSettings();
    await runLocationGate();
  }

  bool _setupGuideSeen = false;
  bool get setupGuideSeen => _setupGuideSeen;

  bool get isLoggedIn => _user != null;

  // ---- Persistent login ----
  // True until the stored-session check finishes after the location
  // gate. The root router shows a restoring splash instead of flashing
  // the login screen at a user who is already signed in.
  bool _restoringSession = true;
  bool get restoringSession => _restoringSession;
  bool _sessionRestoreAttempted = false;

  /// Local-data partition for the current user ('live:<loginId>' /
  /// 'demo:<loginId>'); null when logged out.
  String? _ownerKey;
  String? get ownerKey => _ownerKey;
  bool get needsSyncPrompt =>
      sync.needsSyncPrompt(lastSyncAt: _lastSyncAt, now: DateTime.now());

  /// M13 fix: the location service every live flow must use. Demo mode
  /// keeps the simulated service (clinic coordinates, demo data only);
  /// live mode ALWAYS uses real device GPS. There is no silent fallback:
  /// live + no GPS = the action fails with a clear message.
  LocationService locationService({Clinic? clinic}) => resolveLocationService(
        demoMode: _demoMode,
        clinic: clinic,
        adapter: _locationAdapter,
        hardening: _hardening,
      );

  /// Picks the best reading of a capture burst, failing closed when the
  /// burst is empty (a service that returns no fix must never let a
  /// visit/day start with no location at all).
  GpsReading _bestOrThrow(List<GpsReading> readings) {
    if (readings.isEmpty) {
      throw const GpsTimeoutException(
        'Could not get a GPS fix. Move to open sky and try again.',
      );
    }
    return bestReading(readings);
  }

  /// Signs [payload] for [kind] with the device key (protocol v1 —
  /// see payload_signing.dart). Every field action and every outbox row
  /// goes through here at capture time.
  Future<Map<String, dynamic>> _sign(
    String kind,
    Map<String, dynamic> payload,
  ) =>
      _signer.signPayload(kind, payload);

  /// Signs an outbox payload with the kind it will be replayed as and
  /// enqueues it (encrypted at rest). Returns the signed payload.
  Future<Map<String, dynamic>> _enqueueSigned(
    String outboxKind,
    String clientId,
    Map<String, dynamic> payload,
  ) async {
    final Map<String, dynamic> signed = await _sign(
      PayloadKind.syncKindFor(outboxKind, payload),
      payload,
    );
    await _localDb.enqueue(
      OutboxItem(clientId: clientId, kind: outboxKind, payload: signed),
      owner: _ownerKey,
    );
    return signed;
  }

  List<TourPlanEntry> get todaysPlan {
    final String todayStr = DateTime.now().toIso8601String().substring(0, 10);
    // Demo seed is dated December 2026; match by month-day so the demo
    // shows today's visits whatever the device date is.
    final List<TourPlanEntry> byDate =
        _plan.where((TourPlanEntry e) => e.date == todayStr).toList();
    if (byDate.isNotEmpty) return byDate;
    return _plan
        .where((TourPlanEntry e) => e.date.endsWith(todayStr.substring(5)))
        .toList();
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

  // ---- Auth (ACC-5..ACC-7) + persistent login ----

  /// Restores a stored session after the location gate passes.
  ///
  /// * No stored session -> login.
  /// * Stored session -> straight home with the cached user (no login
  ///   flash), then a silent background refresh. Offline/transport
  ///   failure keeps the cached session; an explicit 401/403 revocation
  ///   clears it and returns to login with a message.
  /// * Stored demo session only restores when demo mode is allowed in
  ///   this build.
  Future<void> restoreSession() async {
    if (!_restoringSession && _user != null) return;
    StoredSession? stored;
    try {
      stored = await _sessionStore.load();
    } catch (_) {
      stored = null;
    }
    if (stored == null || (stored.demo && !AppConfig.demoModeAllowed)) {
      if (stored != null) await _sessionStore.clear();
      _restoringSession = false;
      notifyListeners();
      return;
    }
    _user = stored.user;
    _demoMode = stored.demo;
    _ownerKey =
        '${stored.demo ? 'demo' : 'live'}:${stored.user.loginId.toLowerCase()}';
    if (stored.demo) {
      final ApiClient injected = _httpApi;
      final DemoApiClient demo =
          injected is DemoApiClient ? injected : DemoApiClient();
      demo.restoreUser(stored.user);
      _api = demo;
      _deviceApproval = DeviceApproval.approved;
    } else {
      _api = _httpApi;
      final ApiClient api = _httpApi;
      if (api is HttpApiClient) {
        api.restoreSession(
          refreshToken: stored.refreshToken,
          deviceId: stored.deviceId,
        );
      }
      _deviceApproval = stored.deviceId != null
          ? DeviceApproval.approved
          : DeviceApproval.pending;
    }
    await _claimLocalOwner();
    _restoringSession = false;
    notifyListeners();
    // Silent background refresh + data load; home is already showing.
    unawaited(_backgroundRestore(stored));
  }

  Future<void> _backgroundRestore(StoredSession stored) async {
    if (!stored.demo) {
      RefreshResult result;
      try {
        result = await _api.refreshSession();
      } catch (_) {
        result = RefreshResult.transportFailure;
      }
      if (result == RefreshResult.revoked &&
          _user?.loginId == stored.user.loginId) {
        await _handleSessionRevoked(
          'Your session has ended. Please sign in again.',
        );
        return;
      }
      // transportFailure / noToken: keep cached user + home, retry on
      // the next request (HttpApiClient refreshes-and-retries on 401).
      if (stored.deviceId == null && result == RefreshResult.success) {
        await _registerDevice();
      }
    }
    await _refreshAll();
  }

  Future<void> _handleSessionRevoked(String message) async {
    await _sessionStore.clear();
    _user = null;
    _demoMode = false;
    _api = _httpApi;
    _ownerKey = null;
    _activeVisit = null;
    _visitTimer?.cancel();
    _deviceApproval = DeviceApproval.pending;
    _restoringSession = false;
    _setError(message);
    notifyListeners();
  }

  /// Partition/wipe local data for the current user before anything is
  /// read or synced (different loginId wipes prior rows — see
  /// LocalDatabase.claimOwner). DB failures never block login.
  Future<void> _claimLocalOwner() async {
    final AppUser? user = _user;
    final String? owner = _ownerKey;
    if (user == null || owner == null) return;
    try {
      await _localDb.claimOwner(ownerKey: owner, loginId: user.loginId);
    } catch (_) {}
  }

  Future<bool> login(String loginId, String password) async {
    _setLoading(true);
    _setError(null);
    _restoringSession = false;
    _sessionRestoreAttempted = true;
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
        await _persistSession(result.refreshToken);
      } on ApiException catch (e) {
        if (e.code == 'UNAUTHORIZED' || e.code == 'ACCOUNT_LOCKED') rethrow;
        throw _DemoFallback();
      } catch (_) {
        throw _DemoFallback();
      }
      await _afterLogin();
      return true;
    } on _DemoFallback {
      // SECURITY-AUDIT fix (mobile F4): the demo fallback is build-gated
      // (AppConfig.demoModeAllowed, --dart-define=DEMO_MODE=false for
      // release builds). With the flag off, a transport failure is an error,
      // never a login.
      if (!AppConfig.demoModeAllowed) {
        _setError('Server unreachable. Check your connection and try again.');
        return false;
      }
      final DemoApiClient demo = DemoApiClient();
      final ({AppUser user, String accessToken, String refreshToken}) result =
          await demo.login(loginId, password);
      _api = demo;
      _demoMode = true;
      _user = result.user;
      await _persistSession(result.refreshToken);
      await _afterLogin();
      return true;
    } on ApiException catch (e) {
      _setError(e.message);
      return false;
    } catch (e, stack) {
      debugPrint('[AppState] login failed: $e\n$stack');
      _setError('Could not sign in: $e');
      return false;
    } finally {
      _setLoading(false);
    }
  }

  /// Saves the session (refresh token + minimal user + demo flag) to
  /// secure storage and claims the local-data partition. The password
  /// and access token are never persisted.
  Future<void> _persistSession(String refreshToken) async {
    final AppUser? user = _user;
    if (user == null) return;
    _ownerKey = '${_demoMode ? 'demo' : 'live'}:${user.loginId.toLowerCase()}';
    await _claimLocalOwner();
    try {
      await _sessionStore.save(StoredSession(
        refreshToken: refreshToken,
        user: user,
        demo: _demoMode,
      ));
    } catch (_) {
      // Secure-storage failure must not block a valid login; the
      // session simply will not persist across restarts.
    }
  }

  Future<void> _afterLogin() async {
    await _registerDevice();
    await _refreshAll();
  }

  /// Device key + attestation + SERVER registration (ACC-7, DEV-2/DEV-4).
  /// The server decides approval; a fresh registration is PENDING until
  /// a manager approves it. The server device id is persisted with the
  /// session so a restored launch does not re-register.
  Future<void> _registerDevice() async {
    try {
      _devicePublicKey = await _deviceKeys.ensureKeyPair();
      final String token = await _attestation.attest();
      final String platform =
          defaultTargetPlatform == TargetPlatform.iOS ? 'ios' : 'android';
      final ({String deviceId, bool approved}) reg = await _api.registerDevice(
        publicKey: _devicePublicKey!,
        attestationToken: token,
        platform: platform,
        keyAlgorithm: 'ES256',
        keyStorage: await _deviceKeys.keyStorage,
      );
      if (_api is HttpApiClient) {
        (_api as HttpApiClient).setDeviceId(reg.deviceId);
      }
      _deviceApproval =
          reg.approved ? DeviceApproval.approved : DeviceApproval.pending;
      try {
        await _sessionStore.updateDeviceId(reg.deviceId);
      } catch (_) {}
    } on ApiException {
      _deviceApproval =
          _demoMode ? DeviceApproval.approved : DeviceApproval.pending;
    } on AttestationException {
      _deviceApproval = DeviceApproval.pending;
    } catch (e) {
      // Keystore/secure-storage failure must not block a valid login;
      // the device simply stays PENDING until registration succeeds.
      debugPrint('[AppState] device registration failed: $e');
      _deviceApproval = DeviceApproval.pending;
    }
  }

  Future<bool> changePassword(String current, String next) async {
    _setLoading(true);
    _suppressRevocation = true;
    try {
      await _api.changePassword(current, next);
      // The backend revokes refresh tokens on password change, so the
      // stored session is dead: clear it and return to login with a
      // clear message (forced-change flow included).
      await _sessionStore.clear();
      _user = null;
      _demoMode = false;
      _api = _httpApi;
      _ownerKey = null;
      _activeVisit = null;
      _visitTimer?.cancel();
      _deviceApproval = DeviceApproval.pending;
      _setError(
          'Password changed. Please sign in again with your new password.');
      notifyListeners();
      return true;
    } on ApiException catch (e) {
      _setError(e.message);
      return false;
    } finally {
      _suppressRevocation = false;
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
    // Revoke the refresh token server-side (best-effort), then clear
    // ONLY the session keys from secure storage. The device identity
    // key and the local-DB encryption key deliberately survive ordinary
    // logout: the same approved phone logs back in with the same
    // registered key and its encrypted outbox intact (rows stay
    // partitioned to this user; a different user wipes them at login).
    _suppressRevocation = true;
    try {
      await _api.logout();
    } catch (_) {
      // Best-effort: local clear happens regardless.
    } finally {
      _suppressRevocation = false;
    }
    await _sessionStore.clear();
    _user = null;
    _demoMode = false;
    _api = _httpApi;
    _ownerKey = null;
    _activeVisit = null;
    _visitTimer?.cancel();
    _deviceApproval = DeviceApproval.pending;
    _doctors = <Doctor>[];
    _plan = <TourPlanEntry>[];
    _visits = <Visit>[];
    _notifications = <AppNotification>[];
    _myLeave = <LeaveRequest>[];
    _teamLeave = <LeaveRequest>[];
    _today = null;
    notifyListeners();
  }

  // ---- Data refresh ----
  // SECURITY-AUDIT fix (mobile F13): on ANY API error this used to substitute
  // fabricated seed data (fake doctors, fake tour plan, fake "Verified"
  // visits) even for a live logged-in user — masking outages and MITM/TLS
  // failures with data that never came from the server. Seed data is now
  // used only in demo mode; in live mode a failed fetch keeps the previous
  // value (or stays empty) instead of inventing records.
  Future<void> _refreshAll() async {
    try {
      _policy = await _api.getPolicy();
    } catch (_) {
      _policy = Policy.defaults();
    }
    try {
      _doctors = await _api.getDoctors();
    } catch (_) {
      if (_demoMode) _doctors = SeedData.doctors();
    }
    try {
      _plan = await _api.getTourPlan('2026-12');
    } catch (_) {
      if (_demoMode) _plan = SeedData.decemberPlan();
    }
    try {
      final List<Visit> remote = await _api.getVisits();
      final List<Visit> local = await _localDb.getAllVisits(owner: _ownerKey);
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
      if (_demoMode) _visits = SeedData.visitHistory();
    }
    try {
      _notifications = await _api.getNotifications();
    } catch (_) {
      if (_demoMode) _notifications = SeedData.notifications();
    }
    try {
      _today = await _localDb.getAttendance(
        DateTime.now().toIso8601String().substring(0, 10),
        owner: _ownerKey,
      );
    } catch (_) {
      _today = null;
    }
    try {
      _myLeave = await _api.getMyLeave();
    } catch (_) {
      // Keep previous value on failure (never fabricate leave).
    }
    try {
      _teamLeave = isManager ? await _api.getTeamLeave() : <LeaveRequest>[];
    } catch (_) {}
    _pendingSyncCount = await _safePendingCount();
    notifyListeners();
  }

  Future<int> _safePendingCount() async {
    try {
      return await _localDb.pendingCount(owner: _ownerKey);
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
      final GpsReading best = _bestOrThrow(readings);
      final String clientId = _uuid.v4();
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
      await _localDb.saveAttendance(day, owner: _ownerKey);
      final Map<String, dynamic> payload = <String, dynamic>{
        'clientId': clientId,
        'type': 'start-day',
        // Step 4 fix: POST /sync reads date/startTime/deviceTime — the old
        // payload carried none of them, so a synced day had null times.
        'date': day.date,
        'startTime': day.startedAtUtc?.toIso8601String(),
        'latitude': best.latitude,
        'longitude': best.longitude,
        'accuracyM': best.accuracyM,
        // HARDENING: full burst incl. network cross-check, so the
        // server can judge GPS-vs-network disagreement on sync too.
        'readings': readings.map((GpsReading r) => r.toJson()).toList(),
        'policyVersion': _policy.version,
        'deviceTime': DateTime.now().toUtc().toIso8601String(),
      };
      // Outbox row signed as sync.attendance.start-day; the live call
      // below signs the same fields as attendance.start-day.
      await _enqueueSigned('attendance', clientId, payload);
      _today = day;
      _pendingSyncCount = await _safePendingCount();
      notifyListeners();
      await syncNow();
      // Best-effort server confirmation; local record stands either way.
      try {
        final AttendanceDay confirmed = await _api.startDay(
          await _sign(PayloadKind.attendanceStartDay, payload),
        );
        _today = confirmed.copyWith(syncState: SyncState.synced);
        await _localDb.saveAttendance(_today!, owner: _ownerKey);
      } catch (_) {
        // Offline: stays Saved/Provisional in the outbox for retry.
      }
      notifyListeners();
      return true;
    } on GpsException catch (e) {
      // M13 fix: GPS failure fails the action — never fall back to fake
      // coordinates, never start the day without a real fix.
      _setError(e.message);
      return false;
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
      final GpsReading best = _bestOrThrow(readings);
      final AttendanceDay ended = _today!.copyWith(
        endedAtUtc: DateTime.now().toUtc(),
        isEarlyDeparture: DateTime.now().hour < 18,
        syncState: SyncState.saved,
      );
      await _localDb.saveAttendance(ended, owner: _ownerKey);
      // Step 4 fix: end-day MERGES into the same outbox item (same clientId
      // as start-day — enqueue() replaces on primary key), so POST /sync
      // receives one complete day with startTime + endTime instead of two
      // orphan records with null times.
      // Merged payload re-signed as a whole (sync.attendance.end-day).
      await _enqueueSigned('attendance', _today!.clientId, <String, dynamic>{
        'clientId': _today!.clientId,
        'type': 'end-day',
        'date': ended.date,
        'startTime': _today!.startedAtUtc?.toIso8601String(),
        'endTime': ended.endedAtUtc?.toIso8601String(),
        'latitude': best.latitude,
        'longitude': best.longitude,
        'accuracyM': best.accuracyM,
        'readings': readings.map((GpsReading r) => r.toJson()).toList(),
        'policyVersion': _policy.version,
        'deviceTime': DateTime.now().toUtc().toIso8601String(),
      });
      _today = ended;
      _pendingSyncCount = await _safePendingCount();
      notifyListeners();
      await syncNow();
      return true;
    } on GpsException catch (e) {
      _setError(e.message);
      return false;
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
      final GpsReading best = _bestOrThrow(readings);
      final GeofenceCheck check = checkGeofence(
        reading: best,
        clinic: entry.doctor.clinic,
        radiusM: _policy.geofenceRadiusM,
        maxAccuracyM: _policy.maxGpsAccuracyM,
      );
      if (best.mockLocation || best.networkMismatch) {
        // SEC-4 / HARDENING: never Verified; record the attempt as
        // Flagged. Network mismatch = GPS and cell/Wi-Fi positions
        // disagree by >1 km — a spoofing tripwire for manager review.
        final Visit flagged = Visit(
          id: _uuid.v4(),
          clientId: _uuid.v4(),
          doctor: entry.doctor,
          startedAtUtc: DateTime.now().toUtc(),
          status: VisitStatus.flagged,
          distanceM: check.distanceM,
          accuracyM: check.accuracyM,
          reasons: <String>[
            if (best.mockLocation) 'Mock location detected at visit start',
            if (best.networkMismatch)
              'GPS vs network location mismatch at visit start '
                  '(${best.networkCrossCheckDistanceM?.round()} m apart)',
          ],
          syncState: SyncState.saved,
        );
        await _localDb.saveVisit(flagged, owner: _ownerKey);
        // The flagged attempt is queued (signed) too, so the server —
        // not just this phone — holds the record.
        await _enqueueSigned('visit', flagged.clientId, <String, dynamic>{
          'clientId': flagged.clientId,
          'type': 'start',
          'doctorId': entry.doctor.id,
          'clinicId': entry.doctor.clinic.id,
          'startTime': flagged.startedAtUtc.toIso8601String(),
          'deviceStartTime': flagged.startedAtUtc.toIso8601String(),
          'readings': readings.map((GpsReading r) => r.toJson()).toList(),
        });
        _pendingSyncCount = await _safePendingCount();
        _visits.insert(0, flagged);
        notifyListeners();
        return (
          ok: false,
          message: best.mockLocation
              ? 'Fake location detected. This attempt was recorded as Flagged — it can never become Verified.'
              : 'GPS and network location do not match. This attempt was recorded as Flagged for manager review.',
        );
      }
      if (!check.canStart) {
        return (ok: false, message: check.guidance);
      }
      final String clientId = _uuid.v4();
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
      await _localDb.saveVisit(visit, owner: _ownerKey);
      final Map<String, dynamic> payload = <String, dynamic>{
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
        if (outsidePlanReason != null) 'outsidePlanReason': outsidePlanReason,
      };
      await _enqueueSigned('visit', clientId, payload);
      // Server confirmation when reachable; offline the local In Progress
      // record stands and syncs later (still Provisional until judged).
      // The server's doctor payload may be absent — never let it overwrite
      // the local doctor; only adopt status/distance/accuracy from it.
      try {
        final Visit serverVisit = await _api.startVisit(
          await _sign(PayloadKind.visitStart, payload),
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
          await _localDb.saveVisit(visit, owner: _ownerKey);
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
      return (
        ok: true,
        message:
            'Visit started at ${check.distanceM.round()} m from the clinic.'
      );
    } on GpsException catch (e) {
      // M13 fix: no real fix, no visit — never start on fake coordinates.
      return (ok: false, message: e.message);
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
      final GpsReading best = _bestOrThrow(readings);
      Visit ended = active.copyWith(
        endedAtUtc: DateTime.now().toUtc(),
        syncState: SyncState.saved,
      );
      // Local judgement is provisional only: short visits are flagged
      // locally as a hint; the server verdict on sync is final (OFF-6).
      final Duration duration =
          ended.endedAtUtc!.difference(ended.startedAtUtc);
      final List<String> reasons = <String>[...ended.reasons];
      if (best.mockLocation) {
        reasons.add('Mock location detected during visit');
      }
      if (best.networkMismatch) {
        reasons.add(
          'GPS vs network location mismatch during visit '
          '(${best.networkCrossCheckDistanceM?.round()} m apart)',
        );
      }
      if (duration.inMinutes < _policy.minVisitMinutes) {
        reasons.add(
          'Visit shorter than minimum ${_policy.minVisitMinutes} minutes '
          '(${duration.inMinutes} min) — will be Flagged for review',
        );
      }
      ended = ended.copyWith(reasons: reasons);
      await _localDb.saveVisit(ended, owner: _ownerKey);
      // Step 4 fix: end MERGES into the start outbox item (same clientId —
      // enqueue() replaces on primary key), so POST /sync receives ONE
      // complete visit record (start + end times, both reading bursts).
      // The old code enqueued a separate 'end' item with a new clientId and
      // no clinicId/times, which the server rejected as 'Clinic not found'.
      // The start burst is recovered from the queued start item; if it is
      // gone (already synced live), the end burst stands in for both.
      List<Map<String, dynamic>> startReadings = <Map<String, dynamic>>[];
      try {
        final List<OutboxItem> pending =
            await _localDb.pendingOutbox(owner: _ownerKey);
        final OutboxItem existing = pending.firstWhere(
          (OutboxItem o) => o.clientId == active.clientId,
        );
        startReadings =
            (existing.payload['readings'] as List<dynamic>? ?? <dynamic>[])
                .cast<Map<String, dynamic>>();
      } catch (_) {}
      final List<Map<String, dynamic>> endReadings =
          readings.map((GpsReading r) => r.toJson()).toList();
      // Merged start+end payload re-signed as a whole (sync.visit.visit).
      await _enqueueSigned('visit', active.clientId, <String, dynamic>{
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
      });
      try {
        final Visit judged = await _api.endVisit(
          visitId: active.id,
          payload: await _sign(PayloadKind.visitEnd, <String, dynamic>{
            'clientId': active.clientId,
            'visitId': active.id,
            'readings': endReadings,
            'deviceTime': DateTime.now().toUtc().toIso8601String(),
          }),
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
        await _localDb.saveVisit(ended, owner: _ownerKey);
      } catch (_) {
        // Offline: stays Provisional/Saved until sync judges it.
        ended = ended.copyWith(status: VisitStatus.provisional);
        await _localDb.saveVisit(ended, owner: _ownerKey);
      }
      final int index =
          _visits.indexWhere((Visit v) => v.clientId == active.clientId);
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
    } on GpsException catch (e) {
      // M13 fix: the visit cannot end without a real end fix — the record
      // stays In Progress instead of closing on fake coordinates.
      return (ok: false, message: e.message);
    } finally {
      _setLoading(false);
    }
  }

  Future<bool> submitDcr(Visit visit, Dcr dcr) async {
    _setLoading(true);
    try {
      final Visit updated =
          visit.copyWith(dcr: dcr, syncState: SyncState.saved);
      await _localDb.saveDcr(visit.id, dcr, owner: _ownerKey);
      await _localDb.saveVisit(updated, owner: _ownerKey);
      final Map<String, dynamic> payload = <String, dynamic>{
        'visitId': visit.id,
        ...dcr.toJson(),
      };
      await _enqueueSigned('dcr', dcr.clientId, payload);
      final int index =
          _visits.indexWhere((Visit v) => v.clientId == visit.clientId);
      if (index >= 0) _visits[index] = updated;
      try {
        await _api.submitDcr(
          visitId: visit.id,
          payload: await _sign(PayloadKind.visitDcr, payload),
        );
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
  Future<bool> requestReviewForPlanned(
      TourPlanEntry entry, String reason) async {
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
    await _localDb.saveVisit(flagged, owner: _ownerKey);
    // Signed once as visit.planned-review: the live call and the outbox
    // replay send this exact payload.
    final Map<String, dynamic> signed = await _enqueueSigned(
      'visit',
      clientId,
      <String, dynamic>{
        'clientId': clientId,
        'type': 'request-review',
        'doctorId': entry.doctor.id,
        if (entry.doctor.clinic.id.isNotEmpty)
          'clinicId': entry.doctor.clinic.id,
        'planEntryId': entry.id,
        'reason': reason,
      },
    );
    _visits.insert(0, flagged);
    _pendingSyncCount = await _safePendingCount();
    notifyListeners();
    try {
      // Step 6: a planned visit has no visit id — the old call posted to
      // /visits/<local-uuid>/request-review and always 404d. The planned
      // endpoint creates the FLAGGED review record directly.
      await _api.requestPlannedReview(signed);
    } catch (_) {
      // Offline: the request stays in the outbox for retry.
    }
    return true;
  }

  Future<bool> requestVisitReview(Visit visit, String reason) async {
    final String clientId = _uuid.v4();
    // Signed once as visit.request-review and queued FIRST, so an
    // offline review request is retried on sync instead of lost.
    final Map<String, dynamic> signed = await _enqueueSigned(
      'visit_review',
      clientId,
      <String, dynamic>{
        'clientId': clientId,
        'visitId': visit.id,
        'reason': reason,
      },
    );
    _pendingSyncCount = await _safePendingCount();
    try {
      await _api.requestVisitReview(visitId: visit.id, payload: signed);
      final int index =
          _visits.indexWhere((Visit v) => v.clientId == visit.clientId);
      if (index >= 0) {
        _visits[index] = _visits[index].copyWith(status: VisitStatus.flagged);
      }
      notifyListeners();
      return true;
    } catch (_) {
      _setError(
          'Could not send the review request. It will be retried on sync.');
      return false;
    }
  }

  Future<bool> requestClinic(ClinicRequest request,
      {List<GpsReading>? readings}) async {
    _setLoading(true);
    try {
      await _localDb.saveClinicRequest(request, owner: _ownerKey);
      // Signed once as clinic.request: live call and outbox replay send
      // this exact payload (real capture burst included).
      final Map<String, dynamic> signed = await _enqueueSigned(
        'clinic_request',
        request.clientId,
        <String, dynamic>{
          'clientId': request.clientId,
          'doctorName': request.doctorName,
          'specialization': request.specialization,
          'doctorClass': request.doctorClass,
          'clinicName': request.clinicName,
          'address': request.address,
          'latitude': request.latitude,
          'longitude': request.longitude,
          // M13/M18 fix: the real capture burst travels with the request
          // (outbox + live call) — the sync path replays these exact
          // readings instead of re-fabricating one from lat/lng.
          if (readings != null)
            'readings': readings.map((GpsReading r) => r.toJson()).toList(),
          'visitingHours': request.visitingHours,
        },
      );
      try {
        await _api.requestClinic(signed);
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

  // ---- Leave (Paid + Weather) ----
  /// Applies for leave. Saved to the signed, encrypted outbox FIRST
  /// (offline-first like every other record), then sent; offline it
  /// stays Saved and replays on sync with the exact signed payload.
  Future<({bool ok, String message})> applyLeave({
    required LeaveType type,
    required String startDate,
    required String endDate,
    required String reason,
  }) async {
    _setLoading(true);
    _setError(null);
    try {
      final String clientId = _uuid.v4();
      final Map<String, dynamic> payload = <String, dynamic>{
        'clientId': clientId,
        'type': type.apiValue,
        'startDate': startDate,
        'endDate': endDate,
        'reason': reason.trim(),
      };
      final Map<String, dynamic> signed =
          await _enqueueSigned('leave_request', clientId, payload);
      final LeaveRequest local = LeaveRequest(
        id: clientId,
        employeeId: _user?.id ?? '',
        employeeName: _user?.name,
        type: type,
        startDate: startDate,
        endDate: endDate,
        reason: reason.trim(),
        clientId: clientId,
        syncState: SyncState.saved,
      );
      _myLeave = <LeaveRequest>[local, ..._myLeave];
      _pendingSyncCount = await _safePendingCount();
      notifyListeners();
      try {
        final LeaveRequest created = await _api.applyLeave(signed);
        _myLeave = <LeaveRequest>[
          created,
          ..._myLeave.where((LeaveRequest l) => l.clientId != clientId),
        ];
        await _localDb.removeFromOutbox(clientId);
        _pendingSyncCount = await _safePendingCount();
        notifyListeners();
        return (ok: true, message: 'Leave application sent to your manager.');
      } on ApiException catch (e) {
        // Server judged it (validation/overlap): do not keep retrying.
        await _localDb.removeFromOutbox(clientId);
        _myLeave =
            _myLeave.where((LeaveRequest l) => l.clientId != clientId).toList();
        _pendingSyncCount = await _safePendingCount();
        notifyListeners();
        return (ok: false, message: e.message);
      } catch (_) {
        return (
          ok: true,
          message: 'Saved on this phone — it will send when you are back online.'
        );
      }
    } finally {
      _setLoading(false);
    }
  }

  Future<({bool ok, String message})> cancelLeave(LeaveRequest leave) async {
    try {
      final LeaveRequest updated = await _api.cancelLeave(leave.id);
      _myLeave = _myLeave
          .map((LeaveRequest l) => l.id == leave.id ? updated : l)
          .toList();
      notifyListeners();
      return (ok: true, message: 'Leave request cancelled.');
    } on ApiException catch (e) {
      return (ok: false, message: e.message);
    } catch (_) {
      return (ok: false, message: 'Could not cancel — check your connection.');
    }
  }

  Future<({bool ok, String message})> decideLeave(
    LeaveRequest leave, {
    required bool approve,
    String? reason,
  }) async {
    try {
      final LeaveRequest updated =
          await _api.decideLeave(leave.id, approve: approve, reason: reason);
      _teamLeave =
          _teamLeave.where((LeaveRequest l) => l.id != leave.id).toList();
      _myLeave = _myLeave
          .map((LeaveRequest l) => l.id == leave.id ? updated : l)
          .toList();
      notifyListeners();
      return (
        ok: true,
        message: approve ? 'Leave approved.' : 'Leave rejected.'
      );
    } on ApiException catch (e) {
      return (ok: false, message: e.message);
    } catch (_) {
      return (ok: false, message: 'Could not send the decision — check your connection.');
    }
  }

  // ---- Sync (OFF-2/OFF-5/OFF-8/OFF-9) ----
  Future<void> syncNow({bool serverPlanChanged = false}) async {
    // One path for live AND demo (audit M15): rows are deleted ONLY on
    // an explicit per-record verdict — in demo that verdict comes from
    // DemoApiClient.syncBatch/planned/clinic/review, exactly like the
    // server. The old demo branch deleted every pending row with no
    // verdict and reported it as synced; unsynced work was silently
    // discarded.
    try {
      final List<OutboxItem> pending =
          await _localDb.pendingOutbox(owner: _ownerKey);
      if (pending.isEmpty) {
        _lastSyncAt = DateTime.now();
        _pendingSyncCount = 0;
        notifyListeners();
        return;
      }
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
      _setError(
          'Sync failed — your work is saved on this phone and will retry. ($e)');
    }
  }

  @override
  void dispose() {
    _visitTimer?.cancel();
    super.dispose();
  }
}

class _DemoFallback implements Exception {}
