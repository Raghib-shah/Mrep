import 'dart:convert';

import '../models/models.dart';
import 'secure_store.dart';

/// A persisted login session (persistent-login feature).
///
/// Stored in platform secure storage ONLY: the refresh token, a minimal
/// user profile, the server device id and the demo flag. The password is
/// never stored; the access token is never stored (memory only, refreshed
/// silently on launch). Ordinary logout clears exactly these keys — the
/// device identity key and the local-DB encryption key deliberately
/// survive logout so the same approved phone can log straight back in
/// without re-registration or losing its encrypted outbox.
class StoredSession {
  const StoredSession({
    required this.refreshToken,
    required this.user,
    required this.demo,
    this.deviceId,
  });

  final String refreshToken;
  final AppUser user;
  final bool demo;

  /// Server device id from POST /devices/register (null until registered).
  final String? deviceId;

  StoredSession copyWith({String? refreshToken, String? deviceId}) =>
      StoredSession(
        refreshToken: refreshToken ?? this.refreshToken,
        user: user,
        demo: demo,
        deviceId: deviceId ?? this.deviceId,
      );
}

class SessionStore {
  SessionStore(this._store);

  final SecureStore _store;

  static const String _kRefresh = 'mrep.session.refreshToken';
  static const String _kUser = 'mrep.session.user';
  static const String _kDeviceId = 'mrep.session.deviceId';
  static const String _kDemo = 'mrep.session.demo';

  /// All session keys (for tests / audits).
  static const List<String> keys = <String>[
    _kRefresh,
    _kUser,
    _kDeviceId,
    _kDemo
  ];

  Future<void> save(StoredSession session) async {
    await _store.write(_kRefresh, session.refreshToken);
    await _store.write(_kUser, jsonEncode(session.user.toJson()));
    await _store.write(_kDemo, session.demo ? '1' : '0');
    final String? deviceId = session.deviceId;
    if (deviceId != null && deviceId.isNotEmpty) {
      await _store.write(_kDeviceId, deviceId);
    } else {
      await _store.delete(_kDeviceId);
    }
  }

  /// Returns null when there is no usable stored session (missing or
  /// corrupt entries are treated as "no session", never as a login).
  Future<StoredSession?> load() async {
    try {
      final String? refresh = await _store.read(_kRefresh);
      final String? userJson = await _store.read(_kUser);
      if (refresh == null || refresh.isEmpty || userJson == null) return null;
      final AppUser user =
          AppUser.fromJson(jsonDecode(userJson) as Map<String, dynamic>);
      if (user.id.isEmpty || user.loginId.isEmpty) return null;
      return StoredSession(
        refreshToken: refresh,
        user: user,
        demo: (await _store.read(_kDemo)) == '1',
        deviceId: await _store.read(_kDeviceId),
      );
    } catch (_) {
      return null;
    }
  }

  /// Refresh-token rotation: every successful refresh MUST replace the
  /// stored token, otherwise the next launch would replay a revoked one.
  Future<void> updateRefreshToken(String refreshToken) async {
    if (refreshToken.isEmpty) return;
    // Only rotate when a session exists — never resurrect a cleared one.
    if (await _store.read(_kUser) == null) return;
    await _store.write(_kRefresh, refreshToken);
  }

  Future<void> updateDeviceId(String deviceId) async {
    if (deviceId.isEmpty) return;
    if (await _store.read(_kUser) == null) return;
    await _store.write(_kDeviceId, deviceId);
  }

  /// Clears ONLY the session keys. Device key + DB key survive (see
  /// [StoredSession] doc).
  Future<void> clear() async {
    for (final String key in keys) {
      await _store.delete(key);
    }
  }
}
