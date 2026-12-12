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
  final List<Map<String, dynamic>> reviewRequests = <Map<String, dynamic>>[];
  final List<Map<String, dynamic>> visitReviews = <Map<String, dynamic>>[];
  final List<OutboxItem> clinicRequests = <OutboxItem>[];
  final List<OutboxItem> leaveRequests = <OutboxItem>[];
  for (final OutboxItem item in pending) {
    switch (item.kind) {
      case 'attendance':
        attendance.add(item.payload);
      case 'visit':
        // Step 6: planned-visit Request Reviews are not visit records —
        // they carry no clinicId/times/readings, so POST /sync would
        // reject them as 'Clinic not found' forever. They go through
        // POST /visits/planned-review instead (same pattern as
        // clinic_request below).
        if (item.payload['type'] == 'request-review') {
          reviewRequests.add(item.payload);
        } else {
          visits.add(item.payload);
        }
      case 'dcr':
        dcrs.add(item.payload);
      case 'tracking':
        tracking.add(item.payload);
      case 'clinic_request':
        clinicRequests.add(item);
      case 'visit_review':
        visitReviews.add(item.payload);
      case 'leave_request':
        leaveRequests.add(item);
    }
  }
  final Map<String, String> verdicts = await api.syncBatch(
    attendance: attendance,
    visits: visits,
    dcrs: dcrs,
    tracking: tracking,
  );
  // Planned-visit Request Reviews go through POST /visits/planned-review,
  // which creates the FLAGGED review record (never Verified). A 'flagged'
  // verdict means the record reached the server, so it counts as synced.
  for (final Map<String, dynamic> p in reviewRequests) {
    try {
      // Signed payload replayed verbatim (visit.planned-review).
      await api.requestPlannedReview(p);
      verdicts[p['clientId'] as String? ?? ''] = 'flagged';
    } catch (_) {
      verdicts[p['clientId'] as String? ?? ''] = 'rejected';
    }
  }
  // Clinic requests are not part of POST /sync — they go through the
  // live POST /clinics/requests call with the exact signed payload
  // captured at pinning time (clinic.request), so a queued request gets
  // a verdict instead of being marked failed forever.
  for (final OutboxItem item in clinicRequests) {
    try {
      await api.requestClinic(item.payload);
      verdicts[item.clientId] = 'accepted';
    } catch (_) {
      verdicts[item.clientId] = 'rejected';
    }
  }
  // Existing-visit review requests replay through
  // POST /visits/:id/request-review with their signed payload.
  for (final Map<String, dynamic> p in visitReviews) {
    try {
      await api.requestVisitReview(
        visitId: p['visitId'] as String? ?? '',
        payload: p,
      );
      verdicts[p['clientId'] as String? ?? ''] = 'flagged';
    } catch (_) {
      verdicts[p['clientId'] as String? ?? ''] = 'rejected';
    }
  }
  // Leave applications replay through POST /leave-requests with the
  // exact signed payload captured offline (leave.request); the server
  // verifies the signature and dedupes on clientId.
  for (final OutboxItem item in leaveRequests) {
    try {
      await api.applyLeave(item.payload);
      verdicts[item.clientId] = 'accepted';
    } catch (_) {
      verdicts[item.clientId] = 'rejected';
    }
  }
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
