// Leave (Paid + Weather) — demo flow + model + sync replay tests.
import 'package:flutter_test/flutter_test.dart';
import 'package:mrep_mobile/models/models.dart';
import 'package:mrep_mobile/services/demo_api.dart';
import 'package:mrep_mobile/services/sync_service.dart';

void main() {
  group('LeaveRequest model', () {
    test('parses API shape and computes days/covers', () {
      final LeaveRequest l = LeaveRequest.fromJson(<String, dynamic>{
        'id': 'lv-1',
        'employeeId': 'u-1',
        'employeeName': 'Ali Khan',
        'type': 'WEATHER',
        'startDate': '2026-12-20',
        'endDate': '2026-12-22',
        'reason': 'Flood',
        'status': 'APPROVED',
      });
      expect(l.type, LeaveType.weather);
      expect(l.status, LeaveStatus.approved);
      expect(l.days, 3);
      expect(l.covers('2026-12-21'), isTrue);
      expect(l.covers('2026-12-23'), isFalse);
    });
  });

  group('Demo leave flow (apply as MR, approve as ASM)', () {
    test('full flow across persona switch', () async {
      final DemoApiClient mr = DemoApiClient();
      await mr.login('mr.ali', 'ignored');
      final String start =
          DateTime.now().add(const Duration(days: 10)).toIso8601String().substring(0, 10);
      final String end =
          DateTime.now().add(const Duration(days: 11)).toIso8601String().substring(0, 10);
      final LeaveRequest applied = await mr.applyLeave(<String, dynamic>{
        'clientId': 'test-leave-${DateTime.now().microsecondsSinceEpoch}',
        'type': 'PAID',
        'startDate': start,
        'endDate': end,
        'reason': 'Family wedding',
      });
      expect(applied.status, LeaveStatus.pending);
      expect((await mr.getMyLeave()).any((LeaveRequest l) => l.id == applied.id),
          isTrue);
      // MR has no team queue.
      expect(await mr.getTeamLeave(), isEmpty);

      // Same store survives the persona switch (fresh client, like the
      // real login flow creates).
      final DemoApiClient asm = DemoApiClient();
      await asm.login('asm.ahmed', 'ignored');
      final List<LeaveRequest> queue = await asm.getTeamLeave();
      expect(queue.any((LeaveRequest l) => l.id == applied.id), isTrue);
      final LeaveRequest decided =
          await asm.decideLeave(applied.id, approve: true);
      expect(decided.status, LeaveStatus.approved);

      // Back as the MR, the approval is visible.
      final DemoApiClient mr2 = DemoApiClient();
      await mr2.login('mr.ali', 'ignored');
      final LeaveRequest mine = (await mr2.getMyLeave())
          .firstWhere((LeaveRequest l) => l.id == applied.id);
      expect(mine.status, LeaveStatus.approved);
    });

    test('no self-approval in demo', () async {
      final DemoApiClient asm = DemoApiClient();
      await asm.login('asm.ahmed', 'ignored');
      final String d =
          DateTime.now().add(const Duration(days: 20)).toIso8601String().substring(0, 10);
      final LeaveRequest own = await asm.applyLeave(<String, dynamic>{
        'clientId': 'test-leave-self-${DateTime.now().microsecondsSinceEpoch}',
        'type': 'WEATHER',
        'startDate': d,
        'endDate': d,
        'reason': 'Storm',
      });
      expect(
        () => asm.decideLeave(own.id, approve: true),
        throwsA(isA<Exception>()),
      );
      // Admin persona can decide it.
      final DemoApiClient admin = DemoApiClient();
      await admin.login('admin.nova', 'ignored');
      final LeaveRequest decided =
          await admin.decideLeave(own.id, approve: true);
      expect(decided.status, LeaveStatus.approved);
    });

    test('cancel own pending; seeded pending visible to manager', () async {
      final DemoApiClient mr = DemoApiClient();
      await mr.login('mr.bilal', 'ignored');
      final String d =
          DateTime.now().add(const Duration(days: 15)).toIso8601String().substring(0, 10);
      final LeaveRequest applied = await mr.applyLeave(<String, dynamic>{
        'clientId': 'test-leave-cancel-${DateTime.now().microsecondsSinceEpoch}',
        'type': 'PAID',
        'startDate': d,
        'endDate': d,
        'reason': 'Personal',
      });
      final LeaveRequest cancelled = await mr.cancelLeave(applied.id);
      expect(cancelled.status, LeaveStatus.cancelled);

      final DemoApiClient asm = DemoApiClient();
      await asm.login('asm.ahmed', 'ignored');
      expect((await asm.getTeamLeave()).isNotEmpty, isTrue);
    });
  });

  group('Offline leave sync replay', () {
    test('queued leave_request replays via applyLeave with verdict', () async {
      final DemoApiClient demo = DemoApiClient();
      await demo.login('mr.sara', 'ignored');
      final String d =
          DateTime.now().add(const Duration(days: 25)).toIso8601String().substring(0, 10);
      final String clientId =
          'test-leave-sync-${DateTime.now().microsecondsSinceEpoch}';
      final SyncResult result = await runSyncStep(
        pending: <OutboxItem>[
          OutboxItem(
            clientId: clientId,
            kind: 'leave_request',
            payload: <String, dynamic>{
              'clientId': clientId,
              'type': 'WEATHER',
              'startDate': d,
              'endDate': d,
              'reason': 'Heavy rain',
            },
          ),
        ],
        api: demo,
      );
      expect(result.syncedCount, 1);
      expect(result.verdicts[clientId], 'accepted');
      expect(
        (await demo.getMyLeave())
            .any((LeaveRequest l) => l.clientId == clientId),
        isTrue,
      );
    });
  });
}
