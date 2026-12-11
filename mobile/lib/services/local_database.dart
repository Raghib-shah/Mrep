import 'dart:convert';

import 'package:sqflite/sqflite.dart';

import '../models/models.dart';

/// Local SQLite store + outbox queue (SRS §12, OFF-1..OFF-3).
///
/// Every action is saved locally FIRST, then synced in the background with
/// retry. Every record carries a client-generated UUID (clientId) so retries
/// never create duplicates (OFF-3). The store is the single source of truth
/// for the UI while offline; the server's verdict is authoritative on sync.
///
/// Tables: attendance, visits, dcrs, clinic_requests, outbox, meta.
class LocalDatabase {
  LocalDatabase._();

  static const String _dbName = 'mrep.db';
  static const int _dbVersion = 1;

  Database? _db;

  static final LocalDatabase instance = LocalDatabase._();

  Future<Database> get database async {
    final Database? existing = _db;
    if (existing != null) return existing;
    final String path = '${await getDatabasesPath()}/$_dbName';
    _db = await openDatabase(
      path,
      version: _dbVersion,
      onCreate: (Database db, int version) async {
        await db.execute(
          'CREATE TABLE attendance(clientId TEXT PRIMARY KEY, date TEXT, '
          'startedAt TEXT, endedAt TEXT, isLate INTEGER, isEarly INTEGER, '
          'autoClosed INTEGER, syncState TEXT, policyVersion TEXT)',
        );
        await db.execute(
          'CREATE TABLE visits(clientId TEXT PRIMARY KEY, id TEXT, doctorId TEXT, '
          'doctorName TEXT, specialization TEXT, doctorClass TEXT, clinicName TEXT, '
          'clinicLat REAL, clinicLon REAL, startedAt TEXT, endedAt TEXT, status TEXT, '
          'distanceM REAL, accuracyM REAL, policyVersion TEXT, reasons TEXT, '
          'syncState TEXT, isOutsidePlan INTEGER, outsidePlanReason TEXT)',
        );
        await db.execute(
          'CREATE TABLE dcrs(clientId TEXT PRIMARY KEY, visitId TEXT, summary TEXT, '
          'products TEXT, samples TEXT, feedback TEXT, nextFollowUp TEXT, outcome TEXT)',
        );
        await db.execute(
          'CREATE TABLE clinic_requests(clientId TEXT PRIMARY KEY, doctorName TEXT, '
          'specialization TEXT, doctorClass TEXT, clinicName TEXT, address TEXT, '
          'latitude REAL, longitude REAL, visitingHours TEXT, status TEXT)',
        );
        await db.execute(
          'CREATE TABLE outbox(clientId TEXT PRIMARY KEY, kind TEXT, payload TEXT, '
          'attempts INTEGER, lastError TEXT, createdAt TEXT)',
        );
        await db.execute(
          'CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT)',
        );
      },
    );
    return _db!;
  }

  // ---- Attendance ----
  Future<void> saveAttendance(AttendanceDay day) async {
    final Database db = await database;
    await db.insert(
      'attendance',
      <String, Object?>{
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
      conflictAlgorithm: ConflictAlgorithm.replace,
    );
  }

  Future<AttendanceDay?> getAttendance(String date) async {
    final Database db = await database;
    final List<Map<String, Object?>> rows = await db.query(
      'attendance',
      where: 'date = ?',
      whereArgs: <Object?>[date],
    );
    if (rows.isEmpty) return null;
    final Map<String, Object?> r = rows.first;
    return AttendanceDay(
      clientId: r['clientId'] as String,
      date: r['date'] as String,
      startedAtUtc: r['startedAt'] == null ? null : DateTime.parse(r['startedAt'] as String),
      endedAtUtc: r['endedAt'] == null ? null : DateTime.parse(r['endedAt'] as String),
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

  // ---- Visits ----
  Future<void> saveVisit(Visit visit) async {
    final Database db = await database;
    await db.insert(
      'visits',
      <String, Object?>{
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
      conflictAlgorithm: ConflictAlgorithm.replace,
    );
  }

  Future<List<Visit>> getAllVisits() async {
    final Database db = await database;
    final List<Map<String, Object?>> rows = await db.query(
      'visits',
      orderBy: 'startedAt DESC',
    );
    return rows.map((Map<String, Object?> r) {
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
        endedAtUtc: r['endedAt'] == null ? null : DateTime.parse(r['endedAt'] as String),
        status: VisitStatusLabel.fromString(r['status'] as String? ?? 'provisional'),
        distanceM: (r['distanceM'] as num?)?.toDouble(),
        accuracyM: (r['accuracyM'] as num?)?.toDouble(),
        policyVersion: r['policyVersion'] as String? ?? 'v1.0',
        reasons: (jsonDecode(r['reasons'] as String? ?? '[]') as List<dynamic>).cast<String>(),
        syncState: SyncState.values.firstWhere(
          (SyncState s) => s.name == (r['syncState'] as String? ?? 'saved'),
          orElse: () => SyncState.saved,
        ),
        isOutsidePlan: (r['isOutsidePlan'] as int? ?? 0) == 1,
        outsidePlanReason: r['outsidePlanReason'] as String?,
      );
    }).toList();
  }

  Future<void> saveDcr(String visitId, Dcr dcr) async {
    final Database db = await database;
    await db.insert(
      'dcrs',
      <String, Object?>{
        'clientId': dcr.clientId,
        'visitId': visitId,
        'summary': dcr.summary,
        'products': jsonEncode(dcr.productsDiscussed),
        'samples': dcr.samplesGiven,
        'feedback': dcr.doctorFeedback,
        'nextFollowUp': dcr.nextFollowUp,
        'outcome': dcr.outcome,
      },
      conflictAlgorithm: ConflictAlgorithm.replace,
    );
  }

  Future<void> saveClinicRequest(ClinicRequest request) async {
    final Database db = await database;
    await db.insert(
      'clinic_requests',
      <String, Object?>{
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
      conflictAlgorithm: ConflictAlgorithm.replace,
    );
  }

  // ---- Outbox (OFF-2) ----
  Future<void> enqueue(OutboxItem item) async {
    final Database db = await database;
    await db.insert(
      'outbox',
      <String, Object?>{
        'clientId': item.clientId,
        'kind': item.kind,
        'payload': jsonEncode(item.payload),
        'attempts': item.attempts,
        'lastError': item.lastError,
        'createdAt': DateTime.now().toUtc().toIso8601String(),
      },
      conflictAlgorithm: ConflictAlgorithm.replace,
    );
  }

  Future<List<OutboxItem>> pendingOutbox() async {
    final Database db = await database;
    final List<Map<String, Object?>> rows = await db.query(
      'outbox',
      orderBy: 'createdAt ASC',
    );
    return rows.map((Map<String, Object?> r) => OutboxItem(
          clientId: r['clientId'] as String,
          kind: r['kind'] as String,
          payload: jsonDecode(r['payload'] as String) as Map<String, dynamic>,
          attempts: r['attempts'] as int? ?? 0,
          lastError: r['lastError'] as String?,
        )).toList();
  }

  Future<void> removeFromOutbox(String clientId) async {
    final Database db = await database;
    await db.delete('outbox', where: 'clientId = ?', whereArgs: <Object?>[clientId]);
  }

  Future<void> markOutboxFailed(String clientId, String error) async {
    final Database db = await database;
    await db.rawUpdate(
      'UPDATE outbox SET attempts = attempts + 1, lastError = ? WHERE clientId = ?',
      <Object?>[error, clientId],
    );
  }

  Future<int> pendingCount() async {
    final Database db = await database;
    final List<Map<String, Object?>> rows =
        await db.rawQuery('SELECT COUNT(*) AS c FROM outbox');
    return (rows.first['c'] as int? ?? 0);
  }

  // ---- Meta (last sync, conflicts, device state) ----
  Future<void> setMeta(String key, String value) async {
    final Database db = await database;
    await db.insert(
      'meta',
      <String, Object?>{'key': key, 'value': value},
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
    return rows.first['value'] as String?;
  }

  Future<void> close() async {
    await _db?.close();
    _db = null;
  }
}
