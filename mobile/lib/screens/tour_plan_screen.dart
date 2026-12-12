import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../config/theme.dart';
import '../models/models.dart';
import '../state/app_state.dart';
import '../utils/validators.dart';
import '../widgets/app_widgets.dart';

/// Tour Plan (SRS §8, TPL-1..TPL-10): December 2026 month list, grouped by
/// date, with class/priority, time slots and status. Suggestions by class
/// (A=4, B=2, C=1 per month) are shown in the header.
class TourPlanScreen extends StatelessWidget {
  const TourPlanScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final AppState state = context.watch<AppState>();
    final List<TourPlanEntry> plan = List<TourPlanEntry>.from(state.plan)
      ..sort((TourPlanEntry a, TourPlanEntry b) {
        final int byDate = a.date.compareTo(b.date);
        return byDate != 0 ? byDate : a.startTime.compareTo(b.startTime);
      });
    if (state.loading && plan.isEmpty) return const LoadingState();
    if (plan.isEmpty) {
      return const EmptyState(
        icon: Icons.calendar_month_outlined,
        message:
            'No tour plan for this month yet. Your manager publishes the monthly plan — it is cached here for offline use.',
      );
    }
    final Map<String, List<TourPlanEntry>> byDate =
        <String, List<TourPlanEntry>>{};
    for (final TourPlanEntry e in plan) {
      byDate.putIfAbsent(e.date, () => <TourPlanEntry>[]).add(e);
    }
    final int planned = plan.length;
    final int done = state.visits
        .where((Visit v) =>
            v.status == VisitStatus.verified || v.status == VisitStatus.flagged)
        .length;
    return ListView(
      padding: const EdgeInsets.all(16),
      children: <Widget>[
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: <Widget>[
                const Text('December 2026',
                    style: TextStyle(
                        fontSize: 18,
                        fontWeight: FontWeight.w700,
                        color: AppTheme.navy)),
                const SizedBox(height: 4),
                Text(
                    '$planned visit(s) planned · $done completed · Status: Approved'),
                const SizedBox(height: 8),
                const Text(
                  'Visit targets by class: A — 4/month, B — 2/month, C — 1/month. '
                  'A visit outside the plan is Flagged; a missed visit is decided by your manager.',
                  style: TextStyle(
                      fontSize: 12, color: AppTheme.muted, height: 1.4),
                ),
              ],
            ),
          ),
        ),
        ...byDate.entries.map(
          (MapEntry<String, List<TourPlanEntry>> group) => Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: <Widget>[
              SectionTitle(group.key),
              if (group.value.any((TourPlanEntry e) => e.onLeave) ||
                  state.myLeave.any((LeaveRequest l) =>
                      l.status == LeaveStatus.approved &&
                      l.covers(group.key)))
                Card(
                  color: AppTheme.teal.withValues(alpha: 0.08),
                  child: const ListTile(
                    leading:
                        Icon(Icons.event_available, color: AppTheme.teal),
                    title: Text('Approved leave this day',
                        style: TextStyle(fontWeight: FontWeight.w700)),
                    subtitle: Text(
                        'Planned visits this day are not counted as missed.'),
                  ),
                ),
              ...group.value.map(
                (TourPlanEntry e) {
                  final Visit? match = state.visits
                      .where(
                        (Visit v) => v.doctor.id == e.doctor.id,
                      )
                      .firstOrNull;
                  return Card(
                    child: ListTile(
                      leading: CircleAvatar(
                        backgroundColor: AppTheme.navy,
                        child: Text(e.doctor.doctorClass,
                            style: const TextStyle(
                                color: Colors.white,
                                fontWeight: FontWeight.w700)),
                      ),
                      title: Text(e.doctor.name,
                          style: const TextStyle(fontWeight: FontWeight.w600)),
                      subtitle: Text(
                          '${e.doctor.clinic.name}\n${e.startTime}–${e.endTime} · Priority ${e.priority} · ${e.purpose}'),
                      isThreeLine: true,
                      trailing: e.onLeave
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
                    ),
                  );
                },
              ),
            ],
          ),
        ),
      ],
    );
  }
}
