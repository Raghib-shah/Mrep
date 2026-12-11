import '../models/models.dart';
import 'api_client.dart';

/// Sync engine (SRS §12, OFF-2/OFF-5/OFF-8/OFF-9).
///
/// * Queue, not a button: pending outbox rows sync in insertion order with
///   per-record verdicts from POST /sync.
/// * Idempotency: every row carries its clientId; re-sending returns the
///   original result, never a duplicate (OFF-3).
/// * Offline records stay Provisional — sync never marks a visit Verified
///   client-side; the server verdict decides (OFF-6).
/// * Conflict: the server's current plan wins; the caller surfaces a visible
///   notice (OFF-9). [SyncResult.planConflictNotice] carries that text.
/// * After 24-48 h offline the app prompts the user to sync (OFF-8);
///   [needsSyncPrompt] implements that check.
class SyncResult {
  const SyncResult({
    required this.syncedCount,
    required this.failedCount,
    required this.verdicts,
    this.planConflictNotice,
  });

  final int syncedCount;
  final int failedCount;
  final Map<String, String> verdicts;
  final String? planConflictNotice;
}

bool needsSyncPrompt({required DateTime? lastSyncAt, required DateTime now}) {
  if (lastSyncAt == null) return true;
  return now.difference(lastSyncAt).inHours >= 24;
}

/// Pure sync step over an already-loaded outbox snapshot. The caller
/// (AppState) persists removals/failures to SQLite; this function only
/// decides what to send and how to interpret verdicts, so it is unit-testable
/// without a database.
Future<SyncResult> runSyncStep({
  required List<OutboxItem> pending,
  required ApiClient api,
  bool serverPlanChanged = false,
}) async {
  if (pending.isEmpty) {
    return SyncResult(
      syncedCount: 0,
      failedCount: 0,
      verdicts: const <String, String>{},
      planConflictNotice: serverPlanChanged
          ? 'Your tour plan was changed by your manager while you were offline. '
              'The server plan is now in effect — please check Today.'
          : null,
    );
  }
  final List<Map<String, dynamic>> attendance = <Map<String, dynamic>>[];
  final List<Map<String, dynamic>> visits = <Map<String, dynamic>>[];
  final List<Map<String, dynamic>> dcrs = <Map<String, dynamic>>[];
  final List<Map<String, dynamic>> tracking = <Map<String, dynamic>>[];
  for (final OutboxItem item in pending) {
    switch (item.kind) {
      case 'attendance':
        attendance.add(item.payload);
      case 'visit':
        visits.add(item.payload);
      case 'dcr':
        dcrs.add(item.payload);
      case 'tracking':
        tracking.add(item.payload);
    }
  }
  final Map<String, String> verdicts = await api.syncBatch(
    attendance: attendance,
    visits: visits,
    dcrs: dcrs,
    tracking: tracking,
  );
  int synced = 0;
  int failed = 0;
  for (final OutboxItem item in pending) {
    final String? verdict = verdicts[item.clientId];
    if (verdict == null || verdict == 'rejected') {
      failed++;
    } else {
      synced++;
    }
  }
  return SyncResult(
    syncedCount: synced,
    failedCount: failed,
    verdicts: verdicts,
    planConflictNotice: serverPlanChanged
        ? 'Your tour plan was changed by your manager while you were offline. '
            'The server plan is now in effect — please check Today.'
        : null,
  );
}

/// Maps a server verdict string to the visit status the UI may show.
/// 'verified' is only ever applied from a server verdict, never locally.
VisitStatus statusFromVerdict(String verdict, VisitStatus current) {
  switch (verdict) {
    case 'verified':
      return VisitStatus.verified;
    case 'flagged':
      return VisitStatus.flagged;
    case 'rejected':
      return VisitStatus.rejected;
    case 'provisional':
      return VisitStatus.provisional;
    default:
      return current;
  }
}
