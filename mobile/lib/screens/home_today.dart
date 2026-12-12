import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../config/theme.dart';
import '../models/models.dart';
import '../state/app_state.dart';
import '../utils/validators.dart';
import '../widgets/app_widgets.dart';
import 'doctors_screen.dart';
import 'leave_screen.dart';
import 'more_screen.dart';
import 'tour_plan_screen.dart';
import 'visit_flow_screen.dart';

/// Home shell: bottom nav (Today, Plan, Doctors, More) per DESIGN.md.
class HomeShell extends StatefulWidget {
  const HomeShell({super.key});

  @override
  State<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends State<HomeShell> {
  int _index = 0;

  static const List<Widget> _pages = <Widget>[
    TodayScreen(),
    TourPlanScreen(),
    DoctorsScreen(),
    MoreScreen(),
  ];

  @override
  Widget build(BuildContext context) {
    final AppState state = context.watch<AppState>();
    return Scaffold(
      appBar: AppBar(
        title: Row(
          children: <Widget>[
            const Text('M-REP'),
            Container(
              width: 8,
              height: 8,
              margin: const EdgeInsets.only(left: 4, top: 10),
              decoration: const BoxDecoration(
                  color: AppTheme.teal, shape: BoxShape.circle),
            ),
            const SizedBox(width: 12),
            if (state.demoMode)
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                decoration: BoxDecoration(
                  color: AppTheme.warning.withOpacity(0.15),
                  borderRadius: BorderRadius.circular(999),
                ),
                child: const Text(
                  'Demo mode',
                  style: TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.w700,
                      color: AppTheme.warning),
                ),
              ),
          ],
        ),
        actions: <Widget>[
          Padding(
            padding: const EdgeInsets.only(right: 8),
            child: Row(
              children: <Widget>[
                Icon(
                  state.pendingSyncCount > 0
                      ? Icons.cloud_off_outlined
                      : Icons.cloud_done_outlined,
                  color: state.pendingSyncCount > 0
                      ? AppTheme.warning
                      : AppTheme.success,
                ),
                const SizedBox(width: 8),
                CircleAvatar(
                  backgroundColor: AppTheme.navy,
                  child: Text(
                    state.user?.initials ?? '?',
                    style: const TextStyle(
                        color: Colors.white, fontWeight: FontWeight.w700),
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
      body: _pages[_index],
      bottomNavigationBar: BottomNavigationBar(
        currentIndex: _index,
        onTap: (int i) => setState(() => _index = i),
        items: const <BottomNavigationBarItem>[
          BottomNavigationBarItem(
              icon: Icon(Icons.today_outlined), label: 'Today'),
          BottomNavigationBarItem(
              icon: Icon(Icons.calendar_month_outlined), label: 'Plan'),
          BottomNavigationBarItem(
              icon: Icon(Icons.local_hospital_outlined), label: 'Doctors'),
          BottomNavigationBarItem(icon: Icon(Icons.more_horiz), label: 'More'),
        ],
      ),
    );
  }
}

/// Today (OPS-2): today's visits with time slots/status, attendance status,
/// pending DCRs, Start Day / End Day, and the active-visit banner.
class TodayScreen extends StatelessWidget {
  const TodayScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final AppState state = context.watch<AppState>();
    final List<TourPlanEntry> today = state.todaysPlan;
    final AttendanceDay? attendance = state.today;
    final int doneCount = state.visits
        .where((Visit v) =>
            v.status == VisitStatus.verified || v.status == VisitStatus.flagged)
        .length;
    return RefreshIndicator(
      onRefresh: () => state.refresh(),
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: <Widget>[
          if (state.planConflictNotice != null)
            Card(
              color: const Color(0xFFFEF3C7),
              child: ListTile(
                leading:
                    const Icon(Icons.warning_amber, color: AppTheme.warning),
                title: const Text('Tour plan changed',
                    style: TextStyle(fontWeight: FontWeight.w700)),
                subtitle: Text(state.planConflictNotice!),
                trailing: TextButton(
                  onPressed: () => state.dismissPlanConflictNotice(),
                  child: const Text('OK'),
                ),
              ),
            ),
          if (state.needsSyncPrompt && state.pendingSyncCount > 0)
            Card(
              color: const Color(0xFFDBEAFE),
              child: ListTile(
                leading: const Icon(Icons.sync, color: AppTheme.info),
                title: const Text('Time to sync',
                    style: TextStyle(fontWeight: FontWeight.w700)),
                subtitle: Text(
                  '${state.pendingSyncCount} record(s) have been waiting more than 24 hours. '
                  'Find Wi-Fi or mobile data and sync so your manager can see your work.',
                ),
                trailing: TextButton(
                  onPressed: () => state.syncNow(),
                  child: const Text('Sync now'),
                ),
              ),
            ),
          if (state.activeVisit != null)
            Card(
              color: AppTheme.teal.withValues(alpha: 0.08),
              child: ListTile(
                leading: const Icon(Icons.timer_outlined, color: AppTheme.teal),
                title: Text(
                  'Visit in progress — ${state.activeVisit!.doctor.name}',
                  style: const TextStyle(fontWeight: FontWeight.w700),
                ),
                subtitle: Text(
                  'Elapsed ${formatTimer(state.visitElapsed)} '
                  '(minimum ${state.policy.minVisitMinutes} min)',
                ),
                trailing: TextButton(
                  onPressed: () => Navigator.of(context).push(
                    MaterialPageRoute<void>(
                        builder: (_) => const VisitFlowScreen()),
                  ),
                  child: const Text('Open'),
                ),
              ),
            ),
          if (state.onLeaveToday)
            Card(
              color: AppTheme.teal.withValues(alpha: 0.08),
              child: ListTile(
                leading:
                    const Icon(Icons.event_available, color: AppTheme.teal),
                title: Text(
                  'On ${state.leaveToday!.type.label} today',
                  style: const TextStyle(fontWeight: FontWeight.w700),
                ),
                subtitle: Text(
                    '${state.leaveToday!.startDate} to ${state.leaveToday!.endDate} — you are not marked absent and planned visits today are not missed.'),
                trailing: TextButton(
                  onPressed: () => Navigator.of(context).push(
                    MaterialPageRoute<void>(
                        builder: (_) => const LeaveScreen()),
                  ),
                  child: const Text('View'),
                ),
              ),
            ),
          // Attendance card
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: <Widget>[
                  Row(
                    children: <Widget>[
                      const Expanded(
                        child: Text('Attendance',
                            style: TextStyle(
                                fontSize: 16, fontWeight: FontWeight.w700)),
                      ),
                      if (attendance?.isStarted == true)
                        Container(
                          padding: const EdgeInsets.symmetric(
                              horizontal: 10, vertical: 4),
                          decoration: BoxDecoration(
                            color: const Color(0xFFD1FAE5),
                            borderRadius: BorderRadius.circular(999),
                          ),
                          child: Text(
                            attendance!.isEnded ? 'Day ended' : 'On duty',
                            style: const TextStyle(
                                fontSize: 12,
                                fontWeight: FontWeight.w600,
                                color: Color(0xFF065F46)),
                          ),
                        )
                      else
                        const Text('Not started',
                            style: TextStyle(color: AppTheme.muted)),
                    ],
                  ),
                  const SizedBox(height: 8),
                  Text(
                    attendance?.isStarted == true
                        ? 'Started ${attendance!.startedAtUtc != null ? formatClock(attendance.startedAtUtc!.toLocal()) : ''}'
                            '${attendance.isLate ? ' — late arrival recorded' : ' — on time'}'
                            '${attendance.isEnded ? '\nEnded ${formatClock(attendance.endedAtUtc!.toLocal())}${attendance.isEarlyDeparture ? ' — early departure' : ''}' : ''}'
                        : 'Duty window ${state.policy.dutyStart}–${state.policy.dutyEnd} '
                            '(grace ${state.policy.graceMinutes} min). Sunday off.',
                    style: const TextStyle(color: AppTheme.muted),
                  ),
                  const SizedBox(height: 12),
                  if (attendance?.isStarted != true)
                    ElevatedButton(
                      onPressed: state.loading
                          ? null
                          : () async {
                              final bool ok =
                                  await state.startDay(state.locationService());
                              if (context.mounted) {
                                showAppSnack(
                                  context,
                                  ok
                                      ? 'Day started. Tracking is ON during duty.'
                                      : state.error ??
                                          'Could not start the day.',
                                  isError: !ok,
                                );
                              }
                            },
                      child: const Text('Start Day'),
                    )
                  else if (attendance?.isEnded != true)
                    OutlinedButton(
                      onPressed: state.loading
                          ? null
                          : () async {
                              final bool ok =
                                  await state.endDay(state.locationService());
                              if (context.mounted) {
                                showAppSnack(
                                  context,
                                  ok
                                      ? 'Day ended. Summary: $doneCount visit(s) completed today.'
                                      : state.error ?? 'Could not end the day.',
                                  isError: !ok,
                                );
                              }
                            },
                      child: const Text('End Day'),
                    )
                  else
                    Text(
                      'Day complete — $doneCount visit(s) today.',
                      style: const TextStyle(fontWeight: FontWeight.w600),
                    ),
                ],
              ),
            ),
          ),
          const SectionTitle("Today's visits"),
          if (today.isEmpty)
            const EmptyState(
              icon: Icons.event_available_outlined,
              message:
                  'No visits planned for today. Check the Plan tab for the rest of the month.',
            )
          else
            ...today.map((TourPlanEntry entry) {
              final Visit? match = state.visits
                  .where(
                    (Visit v) =>
                        v.doctor.id == entry.doctor.id &&
                        v.startedAtUtc.day == DateTime.now().day,
                  )
                  .firstOrNull;
              return Card(
                child: ListTile(
                  leading: CircleAvatar(
                    backgroundColor: AppTheme.navy,
                    child: Text(
                      entry.doctor.doctorClass,
                      style: const TextStyle(
                          color: Colors.white, fontWeight: FontWeight.w700),
                    ),
                  ),
                  title: Text(entry.doctor.name,
                      style: const TextStyle(fontWeight: FontWeight.w600)),
                  subtitle: Text(
                    '${entry.doctor.clinic.name}\n${entry.startTime}–${entry.endTime} · ${entry.purpose}',
                  ),
                  isThreeLine: true,
                  trailing: entry.onLeave || state.onLeaveToday
                      ? Container(
                          padding: const EdgeInsets.symmetric(
                              horizontal: 10, vertical: 4),
                          decoration: BoxDecoration(
                            color: AppTheme.teal.withValues(alpha: 0.12),
                            borderRadius: BorderRadius.circular(999),
                          ),
                          child: const Text(
                            'On leave',
                            style: TextStyle(
                                fontSize: 12,
                                fontWeight: FontWeight.w700,
                                color: AppTheme.teal),
                          ),
                        )
                      : match != null
                          ? StatusChip(status: match.status)
                          : const StatusChip(status: VisitStatus.planned),
                  onTap: () => Navigator.of(context).push(
                    MaterialPageRoute<void>(
                      builder: (_) => VisitFlowScreen(entry: entry),
                    ),
                  ),
                ),
              );
            }),
          const SectionTitle('Pending DCRs'),
          if (state.pendingDcrs.isEmpty)
            const EmptyState(
              icon: Icons.assignment_turned_in_outlined,
              message: 'No pending DCRs. Submit a DCR after each visit.',
            )
          else
            ...state.pendingDcrs.map(
              (Visit v) => Card(
                child: ListTile(
                  leading: const Icon(Icons.assignment_outlined,
                      color: AppTheme.warning),
                  title: Text(v.doctor.name),
                  subtitle: Text('Visit ended — DCR not submitted yet'),
                  trailing: TextButton(
                    onPressed: () => Navigator.of(context).push(
                      MaterialPageRoute<void>(
                        builder: (_) => VisitFlowScreen(visitForDcr: v),
                      ),
                    ),
                    child: const Text('Write DCR'),
                  ),
                ),
              ),
            ),
          const SectionTitle('Recent visits'),
          if (state.visits.isEmpty)
            const EmptyState(icon: Icons.history, message: 'No visits yet.')
          else
            ...state.visits.take(5).map(
                  (Visit v) => Card(
                    child: ListTile(
                      title: Text(v.doctor.name,
                          style: const TextStyle(fontWeight: FontWeight.w600)),
                      subtitle: Text(
                        '${formatDate(v.startedAtUtc.toLocal())} ${formatClock(v.startedAtUtc.toLocal())}'
                        '${v.duration != null ? ' · ${v.duration!.inMinutes} min' : ''}'
                        '${v.distanceM != null ? ' · ${v.distanceM!.round()} m' : ''}',
                      ),
                      trailing: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: <Widget>[
                          SyncChip(state: v.syncState),
                          const SizedBox(width: 6),
                          StatusChip(status: v.status),
                        ],
                      ),
                    ),
                  ),
                ),
        ],
      ),
    );
  }
}
