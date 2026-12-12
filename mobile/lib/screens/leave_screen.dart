import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../config/theme.dart';
import '../models/models.dart';
import '../state/app_state.dart';
import '../widgets/app_widgets.dart';

/// Leave (Paid Leave + Weather Leave): apply, track own requests, and
/// (for managers) approve/reject the team's pending requests.
class LeaveScreen extends StatefulWidget {
  const LeaveScreen({super.key});

  @override
  State<LeaveScreen> createState() => _LeaveScreenState();
}

class _LeaveScreenState extends State<LeaveScreen> {
  LeaveType _type = LeaveType.paid;
  DateTime _start = DateTime.now().add(const Duration(days: 1));
  DateTime _end = DateTime.now().add(const Duration(days: 1));
  final TextEditingController _reason = TextEditingController();

  String _fmt(DateTime d) => d.toIso8601String().substring(0, 10);

  Future<void> _pick(bool isStart) async {
    final DateTime now = DateTime.now();
    final DateTime? picked = await showDatePicker(
      context: context,
      initialDate: isStart ? _start : _end,
      firstDate: now.subtract(const Duration(days: 31)),
      lastDate: now.add(const Duration(days: 365)),
    );
    if (picked == null || !mounted) return;
    setState(() {
      if (isStart) {
        _start = picked;
        if (_end.isBefore(_start)) _end = _start;
      } else {
        _end = picked;
        if (_end.isBefore(_start)) _start = _end;
      }
    });
  }

  Future<void> _apply(AppState state) async {
    if (_reason.text.trim().isEmpty) {
      showAppSnack(context, 'Please write a reason for the leave.',
          isError: true);
      return;
    }
    final ({bool ok, String message}) r = await state.applyLeave(
      type: _type,
      startDate: _fmt(_start),
      endDate: _fmt(_end),
      reason: _reason.text,
    );
    if (!mounted) return;
    showAppSnack(context, r.message, isError: !r.ok);
    if (r.ok) _reason.clear();
  }

  Future<void> _decide(AppState state, LeaveRequest leave, bool approve) async {
    String? reason;
    if (!approve) {
      final TextEditingController c = TextEditingController();
      final bool? confirmed = await showDialog<bool>(
        context: context,
        builder: (BuildContext ctx) => AlertDialog(
          title: const Text('Reject leave'),
          content: TextField(
            controller: c,
            decoration: InputDecoration(
              labelText: 'Reason (shown to the employee)',
              hintText: 'e.g. Route is passable',
            ),
            maxLines: 2,
          ),
          actions: <Widget>[
            TextButton(
              onPressed: () => Navigator.of(ctx).pop(false),
              child: const Text('Back'),
            ),
            TextButton(
              onPressed: () => Navigator.of(ctx).pop(true),
              child: const Text('Reject'),
            ),
          ],
        ),
      );
      if (confirmed != true || !mounted) return;
      reason = c.text.trim().isEmpty ? 'Rejected by manager' : c.text.trim();
    }
    final ({bool ok, String message}) r =
        await state.decideLeave(leave, approve: approve, reason: reason);
    if (!mounted) return;
    showAppSnack(context, r.message, isError: !r.ok);
  }

  Widget _leaveCard(AppState state, LeaveRequest l, {bool managerView = false}) {
    final Color chipColor = switch (l.status) {
      LeaveStatus.approved => AppTheme.success,
      LeaveStatus.rejected => AppTheme.danger,
      LeaveStatus.cancelled => AppTheme.muted,
      LeaveStatus.pending => AppTheme.warning,
    };
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: <Widget>[
            Row(
              children: <Widget>[
                Icon(
                  l.type == LeaveType.weather
                      ? Icons.cloud_outlined
                      : Icons.beach_access_outlined,
                  color: AppTheme.teal,
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    managerView && l.employeeName != null
                        ? '${l.type.label} — ${l.employeeName}'
                        : l.type.label,
                    style: const TextStyle(
                        fontSize: 15, fontWeight: FontWeight.w700),
                  ),
                ),
                Container(
                  padding:
                      const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                  decoration: BoxDecoration(
                    color: chipColor.withValues(alpha: 0.12),
                    borderRadius: BorderRadius.circular(999),
                  ),
                  child: Text(
                    l.status.label,
                    style: TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.w700,
                        color: chipColor),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 8),
            Text(
              l.startDate == l.endDate
                  ? '${l.startDate} · 1 day'
                  : '${l.startDate} to ${l.endDate} · ${l.days} day(s)',
              style: const TextStyle(color: AppTheme.muted),
            ),
            const SizedBox(height: 4),
            Text(l.reason),
            if (l.syncState == SyncState.saved) ...<Widget>[
              const SizedBox(height: 4),
              const Text(
                'Saved on this phone — will send when online.',
                style: TextStyle(fontSize: 12, color: AppTheme.warning),
              ),
            ],
            if (l.decisionReason != null &&
                l.decisionReason!.isNotEmpty) ...<Widget>[
              const SizedBox(height: 4),
              Text(
                'Manager: ${l.decisionReason}',
                style: const TextStyle(fontSize: 12, color: AppTheme.muted),
              ),
            ],
            if (managerView && l.status == LeaveStatus.pending) ...<Widget>[
              const SizedBox(height: 12),
              Row(
                children: <Widget>[
                  ElevatedButton(
                    onPressed: () => _decide(state, l, true),
                    child: const Text('Approve'),
                  ),
                  const SizedBox(width: 12),
                  OutlinedButton(
                    onPressed: () => _decide(state, l, false),
                    child: const Text('Reject'),
                  ),
                ],
              ),
            ],
            if (!managerView && l.status == LeaveStatus.pending) ...<Widget>[
              const SizedBox(height: 8),
              Align(
                alignment: Alignment.centerRight,
                child: TextButton(
                  onPressed: () async {
                    final ({bool ok, String message}) r =
                        await state.cancelLeave(l);
                    if (!mounted) return;
                    showAppSnack(context, r.message, isError: !r.ok);
                  },
                  child: const Text('Cancel request'),
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final AppState state = context.watch<AppState>();
    return Scaffold(
      appBar: AppBar(title: const Text('Leave')),
      body: RefreshIndicator(
        onRefresh: () => state.refresh(),
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: <Widget>[
            if (state.onLeaveToday)
              Card(
                color: AppTheme.teal.withValues(alpha: 0.08),
                child: ListTile(
                  leading:
                      const Icon(Icons.event_available, color: AppTheme.teal),
                  title: Text(
                    'You are on ${state.leaveToday!.type.label} today',
                    style: const TextStyle(fontWeight: FontWeight.w700),
                  ),
                  subtitle: Text(
                      '${state.leaveToday!.startDate} to ${state.leaveToday!.endDate} — no attendance or visits needed.'),
                ),
              ),
            const SectionTitle('Apply for leave'),
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: <Widget>[
                    SegmentedButton<LeaveType>(
                      segments: const <ButtonSegment<LeaveType>>[
                        ButtonSegment<LeaveType>(
                          value: LeaveType.paid,
                          label: Text('Paid Leave'),
                          icon: Icon(Icons.beach_access_outlined),
                        ),
                        ButtonSegment<LeaveType>(
                          value: LeaveType.weather,
                          label: Text('Weather Leave'),
                          icon: Icon(Icons.cloud_outlined),
                        ),
                      ],
                      selected: <LeaveType>{_type},
                      onSelectionChanged: (Set<LeaveType> s) =>
                          setState(() => _type = s.first),
                    ),
                    const SizedBox(height: 16),
                    Row(
                      children: <Widget>[
                        Expanded(
                          child: OutlinedButton.icon(
                            onPressed: () => _pick(true),
                            icon: const Icon(Icons.calendar_today_outlined),
                            label: Text('From ${_fmt(_start)}'),
                          ),
                        ),
                        const SizedBox(width: 12),
                        Expanded(
                          child: OutlinedButton.icon(
                            onPressed: () => _pick(false),
                            icon: const Icon(Icons.calendar_today_outlined),
                            label: Text('To ${_fmt(_end)}'),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 12),
                    TextField(
                      controller: _reason,
                      decoration: InputDecoration(
                        labelText: 'Reason',
                        hintText: _type == LeaveType.weather
                            ? 'e.g. Roads flooded, cannot reach clinics'
                            : 'e.g. Family function',
                        border: const OutlineInputBorder(),
                      ),
                      maxLines: 2,
                    ),
                    const SizedBox(height: 16),
                    SizedBox(
                      width: double.infinity,
                      child: ElevatedButton(
                        onPressed: state.loading ? null : () => _apply(state),
                        child: const Text('Send to manager'),
                      ),
                    ),
                    const SizedBox(height: 8),
                    const Text(
                      'Your manager approves or rejects it. Approved leave days are not marked absent, and planned visits on those days are not counted as missed.',
                      style: TextStyle(fontSize: 12, color: AppTheme.muted),
                    ),
                  ],
                ),
              ),
            ),
            if (state.isManager) ...<Widget>[
              const SectionTitle('Team leave waiting for you'),
              if (state.teamLeave.isEmpty)
                const EmptyState(
                  icon: Icons.inbox_outlined,
                  message: 'No leave requests waiting for your decision.',
                )
              else
                ...state.teamLeave.map(
                    (LeaveRequest l) => _leaveCard(state, l, managerView: true)),
            ],
            const SectionTitle('My leave requests'),
            if (state.myLeave.isEmpty)
              const EmptyState(
                icon: Icons.event_note_outlined,
                message: 'You have not applied for leave yet.',
              )
            else
              ...state.myLeave.map((LeaveRequest l) => _leaveCard(state, l)),
          ],
        ),
      ),
    );
  }
}
