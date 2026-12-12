import 'dart:convert';

import 'package:sqflite/sqflite.dart';

import '../models/models.dart';
import 'local_crypto.dart';
import 'secure_store.dart';

/// Local SQLite store + outbox queue (SRS §12, OFF-1..OFF-3), encrypted
/// at rest (audit M9/M15).
///
/// Schema v2: each record table stores ONE encrypted JSON payload per row
/// (`enc:v1:` AES-256-GCM, key in secure storage — see [LocalCrypto]).
/// Only non-sensitive metadata stays plaintext: clientId (row key),
/// outbox kind/attempts/createdAt, and the owner key (mode:loginId) used
/// to keep one user's records from being synced under another user.
///
/// Migration: a v1 plaintext `mrep.db` is migrated in onUpgrade — every
/// row (including pending outbox entries) is read, re-stored encrypted,
/// then the plaintext tables are dropped. If migration throws, opening
/// the database fails loudly; rows are never silently discarded.
///
/// Every action is saved locally FIRST, then synced in the background
/// with retry. Outbox payloads are device-signed at enqueue time by
/// AppState (see payload_signing.dart) BEFORE they reach this store, so
/// a tampered row fails server signature verification even if the
/// encryption key were somehow extracted.
class LocalDatabase {
  LocalDatabase({
    SecureStore? secureStore,
    LocalCrypto? crypto,
    DatabaseFactory? databaseFactory,
    String? databasePath,
  })  : _crypto = crypto ?? LocalCrypto(secureStore ?? FlutterSecureStore()),
        _factory = databaseFactory,
        _pathOverride = databasePath;

  LocalDatabase._singleton()
      : _crypto = LocalCrypto(FlutterSecureStore()),
        _factory = null,
        _pathOverride = null;

  static final LocalDatabase instance = LocalDatabase._singleton();

  static const String _dbName = 'mrep.db';
  static const int _dbVersion = 2;

  final LocalCrypto _crypto;
  final DatabaseFactory? _factory;
  final String? _pathOverride;
  Database? _db;

  LocalCrypto get crypto => _crypto;

  Future<Database> get database async {
    final Database? existing = _db;
    if (existing != null) return existing;
    final String path = _pathOverride ?? '${await getDatabasesPath()}/$_dbName';
    final OpenDatabaseOptions options = OpenDatabaseOptions(
      version: _dbVersion,
      onCreate: (Database db, int version) => _createV2(db),
      onUpgrade: (Database db, int oldVersion, int newVersion) async {
        if (oldVersion < 2) await _migrateV1ToV2(db);
      },
    );
    _db = _factory != null
        ? await _factory.openDatabase(path, options: options)
        : await openDatabase(
            path,
            version: _dbVersion,
            onCreate: options.onCreate,
            onUpgrade: options.onUpgrade,
          );
    return _db!;
  }

  Future<void> _createV2(Database db) async {
    await db.execute(
      'CREATE TABLE attendance(clientId TEXT PRIMARY KEY, owner TEXT, payload TEXT)',
    );
    await db.execute(
      'CREATE TABLE visits(clientId TEXT PRIMARY KEY, owner TEXT, payload TEXT)',
    );
    await db.execute(
      'CREATE TABLE dcrs(clientId TEXT PRIMARY KEY, owner TEXT, payload TEXT)',
    );
    await db.execute(
      'CREATE TABLE clinic_requests(clientId TEXT PRIMARY KEY, owner TEXT, payload TEXT)',
    );
    await db.execute(
      'CREATE TABLE outbox(clientId TEXT PRIMARY KEY, kind TEXT, owner TEXT, '
      'payload TEXT, attempts INTEGER, lastError TEXT, createdAt TEXT)',
    );
    await db.execute('CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT)');
  }

  /// v1 (plaintext columns) -> v2 (encrypted payload). Reads every v1 row
  /// first; only drops the plaintext tables after the encrypted copies
  /// are written, inside the upgrade transaction sqflite provides.
  Future<void> _migrateV1ToV2(Database db) async {
    Future<List<Map<String, Object?>>> readOld(String table) async {
      try {
        return await db.query(table);
      } catch (_) {
        return <Map<String, Object?>>[];
      }
    }

    final List<Map<String, Object?>> attendance = await readOld('attendance');
    final List<Map<String, Object?>> visits = await readOld('visits');
    final List<Map<String, Object?>> dcrs = await readOld('dcrs');
    final List<Map<String, Object?>> clinics = await readOld('clinic_requests');
    final List<Map<String, Object?>> outbox = await readOld('outbox');
    final List<Map<String, Object?>> meta = await readOld('meta');

    for (final String table in <String>[
      'attendance',
      'visits',
      'dcrs',
      'clinic_requests',
      'outbox',
      'meta',
    ]) {
      await db.execute('DROP TABLE IF EXISTS ${table}_v1');
      await db.execute('ALTER TABLE $table RENAME TO ${table}_v1');
    }
    await _createV2(db);

    Future<void> copyRows(
      String table,
      List<Map<String, Object?>> rows,
      Map<String, dynamic> Function(Map<String, Object?>) toPayload,
    ) async {
      for (final Map<String, Object?> row in rows) {
        final String clientId = row['clientId'] as String? ?? '';
        if (clientId.isEmpty) continue;
        await db.insert(table, <String, Object?>{
          'clientId': clientId,
          'owner': null, // claimed by the first user who logs in (claimOwner)
          'payload': await _crypto.encryptString(
            jsonEncode(toPayload(row)),
            aad: table,
          ),
        });
      }
    }

    await copyRows(
        'attendance',
        attendance,
        (Map<String, Object?> r) => <String, dynamic>{
              'clientId': r['clientId'],
              'date': r['date'],
              'startedAt': r['startedAt'],
              'endedAt': r['endedAt'],
              'isLate': r['isLate'],
              'isEarly': r['isEarly'],
              'autoClosed': r['autoClosed'],
              'syncState': r['syncState'],
              'policyVersion': r['policyVersion'],
            });
    await copyRows(
        'visits',
        visits,
        (Map<String, Object?> r) => <String, dynamic>{
              'clientId': r['clientId'],
              'id': r['id'],
              'doctorId': r['doctorId'],
              'doctorName': r['doctorName'],
              'specialization': r['specialization'],
              'doctorClass': r['doctorClass'],
              'clinicName': r['clinicName'],
              'clinicLat': r['clinicLat'],
              'clinicLon': r['clinicLon'],
              'startedAt': r['startedAt'],
              'endedAt': r['endedAt'],
              'status': r['status'],
              'distanceM': r['distanceM'],
              'accuracyM': r['accuracyM'],
              'policyVersion': r['policyVersion'],
              'reasons': r['reasons'],
              'syncState': r['syncState'],
              'isOutsidePlan': r['isOutsidePlan'],
              'outsidePlanReason': r['outsidePlanReason'],
            });
    await copyRows(
        'dcrs',
        dcrs,
        (Map<String, Object?> r) => <String, dynamic>{
              'clientId': r['clientId'],
              'visitId': r['visitId'],
              'summary': r['summary'],
              'products': r['products'],
              'samples': r['samples'],
              'feedback': r['feedback'],
              'nextFollowUp': r['nextFollowUp'],
              'outcome': r['outcome'],
            });
    await copyRows(
        'clinic_requests',
        clinics,
        (Map<String, Object?> r) => <String, dynamic>{
              'clientId': r['clientId'],
              'doctorName': r['doctorName'],
              'specialization': r['specialization'],
              'doctorClass': r['doctorClass'],
              'clinicName': r['clinicName'],
              'address': r['address'],
              'latitude': r['latitude'],
              'longitude': r['longitude'],
              'visitingHours': r['visitingHours'],
              'status': r['status'],
            });
    for (final Map<String, Object?> row in outbox) {
      final String clientId = row['clientId'] as String? ?? '';
      if (clientId.isEmpty) continue;
      await db.insert('outbox', <String, Object?>{
        'clientId': clientId,
        'kind': row['kind'],
        'owner': null,
        // v1 payload is plaintext JSON; encrypt the exact string so the
        // pending record survives migration byte-for-byte.
        'payload': await _crypto.encryptString(
          row['payload'] as String? ?? '{}',
          aad: 'outbox',
        ),
        'attempts': row['attempts'] ?? 0,
        'lastError': row['lastError'] == null
            ? null
            : await _crypto.encryptString(row['lastError'] as String,
                aad: 'outbox'),
        'createdAt': row['createdAt'],
      });
    }
    for (final Map<String, Object?> row in meta) {
      final String key = row['key'] as String? ?? '';
      if (key.isEmpty) continue;
      await db.insert('meta', <String, Object?>{
        'key': key,
        'value': await _crypto.encryptString(
          row['value'] as String? ?? '',
          aad: 'meta',
        ),
      });
    }
    for (final String table in <String>[
      'attendance',
      'visits',
      'dcrs',
      'clinic_requests',
      'outbox',
      'meta',
    ]) {
      await db.execute('DROP TABLE IF EXISTS ${table}_v1');
    }
  }

  Future<void> _saveRow(
    String table,
    String clientId,
    Map<String, dynamic> payload, {
    String? owner,
  }) async {
    final Database db = await database;
    await db.insert(
      table,
      <String, Object?>{
        'clientId': clientId,
        'owner': owner,
        'payload': await _crypto.encryptString(jsonEncode(payload), aad: table),
      },
      conflictAlgorithm: ConflictAlgorithm.replace,
    );
  }

  Future<List<Map<String, dynamic>>> _readRows(
    String table, {
    String? owner,
  }) async {
    final Database db = await database;
    final List<Map<String, Object?>> rows = owner == null
        ? await db.query(table)
        : await db
            .query(table, where: 'owner = ?', whereArgs: <Object?>[owner]);
    final List<Map<String, dynamic>> result = <Map<String, dynamic>>[];
    for (final Map<String, Object?> row in rows) {
      final String stored = row['payload'] as String? ?? '{}';
      result.add(
        jsonDecode(await _crypto.decryptString(stored, aad: table))
            as Map<String, dynamic>,
      );
    }
    return result;
  }

  // ---- Ownership (different user must never sync prior user's work) ----

  /// Claims local data for [ownerKey] (`live:<loginId>` / `demo:<loginId>`).
  /// * No recorded owner (fresh install or migrated v1 rows): unowned rows
  ///   are claimed by this user.
  /// * Same loginId, other mode: rows stay, partitioned by owner key —
  ///   demo sync can never drain live rows and vice versa.
  /// * Different loginId: ALL prior user rows are wiped before the new
  ///   user sees/syncs anything. Returns true when a wipe happened.
  Future<bool> claimOwner({
    required String ownerKey,
    required String loginId,
  }) async {
    final String normalized = loginId.trim().toLowerCase();
    final String? recorded = await getMeta('ownerLoginId');
    bool wiped = false;
    if (recorded != null && recorded != normalized) {
      await wipeUserData();
      wiped = true;
    } else {
      final Database db = await database;
      for (final String table in <String>[
        'attendance',
        'visits',
        'dcrs',
        'clinic_requests',
        'outbox',
      ]) {
        await db.update(
          table,
          <String, Object?>{'owner': ownerKey},
          where: 'owner IS NULL',
        );
      }
    }
    await setMeta('ownerLoginId', normalized);
    return wiped;
  }

  /// Deletes every user record + outbox row + meta. Device key and DB
  /// encryption key are NOT touched (they live in secure storage).
  Future<void> wipeUserData() async {
    final Database db = await database;
    for (final String table in <String>[
      'attendance',
      'visits',
      'dcrs',
      'clinic_requests',
      'outbox',
      'meta',
    ]) {
      await db.delete(table);
    }
  }

  // ---- Attendance ----
  Future<void> saveAttendance(AttendanceDay day, {String? owner}) => _saveRow(
      'attendance',
      day.clientId,
      <String, dynamic>{
        'clientId': day.clientId,
        'date': day.date,
        'startedAt': day.startedAtUtc?.toIso8601String(),
        'endedAt': day.endedAtUtc?.toIso8601String(),
        'isLate': day.isLate ? 1 : 0,
        'isEarly': day.isEarlyDeparture ? 1 : 0,
        'autoClosed': day.autoClosed ? 1 : 0,
        'syncState': day.syncState.name,
        'policyVersion': day.policyVersion,
      },
      owner: owner);

  Future<AttendanceDay?> getAttendance(String date, {String? owner}) async {
    final List<Map<String, dynamic>> rows =
        await _readRows('attendance', owner: owner);
    for (final Map<String, dynamic> r in rows) {
      if (r['date'] != date) continue;
      return AttendanceDay(
        clientId: r['clientId'] as String,
        date: r['date'] as String,
        startedAtUtc: r['startedAt'] == null
            ? null
            : DateTime.parse(r['startedAt'] as String),
        endedAtUtc: r['endedAt'] == null
            ? null
            : DateTime.parse(r['endedAt'] as String),
        isLate: (r['isLate'] as int? ?? 0) == 1,
        isEarlyDeparture: (r['isEarly'] as int? ?? 0) == 1,
        autoClosed: (r['autoClosed'] as int? ?? 0) == 1,
        syncState: SyncState.values.firstWhere(
          (SyncState s) => s.name == (r['syncState'] as String? ?? 'saved'),
          orElse: () => SyncState.saved,
        ),
        policyVersion: r['policyVersion'] as String? ?? 'v1.0',
      );
    }
    return null;
  }

  // ---- Visits ----
  Future<void> saveVisit(Visit visit, {String? owner}) => _saveRow(
      'visits',
      visit.clientId,
      <String, dynamic>{
        'clientId': visit.clientId,
        'id': visit.id,
        'doctorId': visit.doctor.id,
        'doctorName': visit.doctor.name,
        'specialization': visit.doctor.specialization,
        'doctorClass': visit.doctor.doctorClass,
        'clinicName': visit.doctor.clinic.name,
        'clinicLat': visit.doctor.clinic.latitude,
        'clinicLon': visit.doctor.clinic.longitude,
        'startedAt': visit.startedAtUtc.toIso8601String(),
        'endedAt': visit.endedAtUtc?.toIso8601String(),
        'status': visit.status.name,
        'distanceM': visit.distanceM,
        'accuracyM': visit.accuracyM,
        'policyVersion': visit.policyVersion,
        'reasons': jsonEncode(visit.reasons),
        'syncState': visit.syncState.name,
        'isOutsidePlan': visit.isOutsidePlan ? 1 : 0,
        'outsidePlanReason': visit.outsidePlanReason,
      },
      owner: owner);

  Future<List<Visit>> getAllVisits({String? owner}) async {
    final List<Map<String, dynamic>> rows =
        await _readRows('visits', owner: owner);
    final List<Visit> visits = rows.map((Map<String, dynamic> r) {
      final Doctor doctor = Doctor(
        id: r['doctorId'] as String? ?? '',
        name: r['doctorName'] as String? ?? '',
        specialization: r['specialization'] as String? ?? '',
        doctorClass: r['doctorClass'] as String? ?? 'C',
        clinic: Clinic(
          id: '',
          name: r['clinicName'] as String? ?? '',
          address: '',
          latitude: (r['clinicLat'] as num?)?.toDouble() ?? 0,
          longitude: (r['clinicLon'] as num?)?.toDouble() ?? 0,
        ),
      );
      return Visit(
        id: r['id'] as String? ?? '',
        clientId: r['clientId'] as String,
        doctor: doctor,
        startedAtUtc: DateTime.parse(r['startedAt'] as String),
        endedAtUtc: r['endedAt'] == null
            ? null
            : DateTime.parse(r['endedAt'] as String),
        status: VisitStatusLabel.fromString(
            r['status'] as String? ?? 'provisional'),
        distanceM: (r['distanceM'] as num?)?.toDouble(),
        accuracyM: (r['accuracyM'] as num?)?.toDouble(),
        policyVersion: r['policyVersion'] as String? ?? 'v1.0',
        reasons: (jsonDecode(r['reasons'] as String? ?? '[]') as List<dynamic>)
            .cast<String>(),
        syncState: SyncState.values.firstWhere(
          (SyncState s) => s.name == (r['syncState'] as String? ?? 'saved'),
          orElse: () => SyncState.saved,
        ),
        isOutsidePlan: (r['isOutsidePlan'] as int? ?? 0) == 1,
        outsidePlanReason: r['outsidePlanReason'] as String?,
      );
    }).toList()
      ..sort((Visit a, Visit b) => b.startedAtUtc.compareTo(a.startedAtUtc));
    return visits;
  }

  Future<void> saveDcr(String visitId, Dcr dcr, {String? owner}) => _saveRow(
      'dcrs',
      dcr.clientId,
      <String, dynamic>{
        'clientId': dcr.clientId,
        'visitId': visitId,
        'summary': dcr.summary,
        'products': jsonEncode(dcr.productsDiscussed),
        'samples': dcr.samplesGiven,
        'feedback': dcr.doctorFeedback,
        'nextFollowUp': dcr.nextFollowUp,
        'outcome': dcr.outcome,
      },
      owner: owner);

  Future<void> saveClinicRequest(ClinicRequest request, {String? owner}) =>
      _saveRow(
          'clinic_requests',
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
            'visitingHours': request.visitingHours,
            'status': request.status,
          },
          owner: owner);

  // ---- Outbox (OFF-2) ----
  /// [item.payload] must already be device-signed (AppState signs at
  /// capture/enqueue). Stored encrypted; replayed verbatim.
  Future<void> enqueue(OutboxItem item, {String? owner}) async {
    final Database db = await database;
    await db.insert(
      'outbox',
      <String, Object?>{
        'clientId': item.clientId,
        'kind': item.kind,
        'owner': owner,
        'payload': await _crypto.encryptString(
          jsonEncode(item.payload),
          aad: 'outbox',
        ),
        'attempts': item.attempts,
        'lastError': item.lastError == null
            ? null
            : await _crypto.encryptString(item.lastError!, aad: 'outbox'),
        'createdAt': DateTime.now().toUtc().toIso8601String(),
      },
      conflictAlgorithm: ConflictAlgorithm.replace,
    );
  }

  Future<List<OutboxItem>> pendingOutbox({String? owner}) async {
    final Database db = await database;
    final List<Map<String, Object?>> rows = owner == null
        ? await db.query('outbox', orderBy: 'createdAt ASC')
        : await db.query(
            'outbox',
            where: 'owner = ?',
            whereArgs: <Object?>[owner],
            orderBy: 'createdAt ASC',
          );
    final List<OutboxItem> items = <OutboxItem>[];
    for (final Map<String, Object?> r in rows) {
      items.add(OutboxItem(
        clientId: r['clientId'] as String,
        kind: r['kind'] as String,
        payload: jsonDecode(
          await _crypto.decryptString(r['payload'] as String, aad: 'outbox'),
        ) as Map<String, dynamic>,
        attempts: r['attempts'] as int? ?? 0,
        lastError: r['lastError'] == null
            ? null
            : await _crypto.decryptString(r['lastError'] as String,
                aad: 'outbox'),
      ));
    }
    return items;
  }

  Future<void> removeFromOutbox(String clientId) async {
    final Database db = await database;
    await db.delete('outbox',
        where: 'clientId = ?', whereArgs: <Object?>[clientId]);
  }

  Future<void> markOutboxFailed(String clientId, String error) async {
    final Database db = await database;
    await db.rawUpdate(
      'UPDATE outbox SET attempts = attempts + 1, lastError = ? WHERE clientId = ?',
      <Object?>[
        await _crypto.encryptString(error, aad: 'outbox'),
        clientId,
      ],
    );
  }

  Future<int> pendingCount({String? owner}) async {
    final Database db = await database;
    final List<Map<String, Object?>> rows = owner == null
        ? await db.rawQuery('SELECT COUNT(*) AS c FROM outbox')
        : await db.rawQuery(
            'SELECT COUNT(*) AS c FROM outbox WHERE owner = ?',
            <Object?>[owner],
          );
    return (rows.first['c'] as int? ?? 0);
  }

  // ---- Meta (last sync, conflicts, device state) ----
  Future<void> setMeta(String key, String value) async {
    final Database db = await database;
    await db.insert(
      'meta',
      <String, Object?>{
        'key': key,
        'value': await _crypto.encryptString(value, aad: 'meta'),
      },
      conflictAlgorithm: ConflictAlgorithm.replace,
    );
  }

  Future<String?> getMeta(String key) async {
    final Database db = await database;
    final List<Map<String, Object?>> rows = await db.query(
      'meta',
      where: 'key = ?',
      whereArgs: <Object?>[key],
    );
    if (rows.isEmpty) return null;
    final String? value = rows.first['value'] as String?;
    if (value == null) return null;
    return _crypto.decryptString(value, aad: 'meta');
  }

  Future<void> close() async {
    await _db?.close();
    _db = null;
  }
}
