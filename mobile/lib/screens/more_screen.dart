import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../config/app_config.dart';
import '../config/theme.dart';
import '../models/models.dart';
import '../services/location_service.dart';
import '../state/app_state.dart';
import '../utils/validators.dart';
import '../widgets/app_widgets.dart';
import 'integrity_setup_screens.dart';
import 'leave_screen.dart';
import 'login_screen.dart';

/// More tab: Sync status, Profile/Device, Notifications, Battery &
/// diagnostics, first-run setup guide, and sign out.
class MoreScreen extends StatelessWidget {
  const MoreScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final AppState state = context.watch<AppState>();
    final AppUser? user = state.user;
    return ListView(
      padding: const EdgeInsets.all(16),
      children: <Widget>[
        Card(
          child: ListTile(
            leading: CircleAvatar(
              backgroundColor: AppTheme.navy,
              radius: 24,
              child: Text(user?.initials ?? '?',
                  style: const TextStyle(
                      color: Colors.white, fontWeight: FontWeight.w700)),
            ),
            title: Text(user?.name ?? '',
                style: const TextStyle(fontWeight: FontWeight.w700)),
            subtitle: Text(
                '${user?.role ?? ''} · ${user?.territory ?? ''}\n${user?.companyName ?? ''}'),
            isThreeLine: true,
          ),
        ),
        const SectionTitle('Leave'),
        Card(
          child: ListTile(
            leading: const Icon(Icons.event_note_outlined,
                color: AppTheme.teal),
            title: const Text('Paid Leave / Weather Leave',
                style: TextStyle(fontWeight: FontWeight.w600)),
            subtitle: Text(
              state.onLeaveToday
                  ? 'You are on ${state.leaveToday!.type.label} today'
                  : state.isManager && state.teamLeave.isNotEmpty
                      ? '${state.teamLeave.length} team request(s) waiting for you'
                      : 'Apply for leave or check your requests',
            ),
            trailing: const Icon(Icons.chevron_right),
            onTap: () => Navigator.of(context).push(
              MaterialPageRoute<void>(builder: (_) => const LeaveScreen()),
            ),
          ),
        ),
        const SectionTitle('Sync & data'),
        Card(
          child: Column(
            children: <Widget>[
              ListTile(
                leading: Icon(
                  state.pendingSyncCount > 0
                      ? Icons.cloud_off_outlined
                      : Icons.cloud_done_outlined,
                  color: state.pendingSyncCount > 0
                      ? AppTheme.warning
                      : AppTheme.success,
                ),
                title: const Text('Sync status',
                    style: TextStyle(fontWeight: FontWeight.w600)),
                subtitle: Text(
                  state.pendingSyncCount > 0
                      ? '${state.pendingSyncCount} record(s) waiting to sync'
                      : 'Everything is synced',
                ),
                trailing: TextButton(
                  onPressed: () => Navigator.of(context).push(
                    MaterialPageRoute<void>(builder: (_) => const SyncScreen()),
                  ),
                  child: const Text('View'),
                ),
              ),
              ListTile(
                leading: const Icon(Icons.notifications_outlined),
                title: const Text('Notifications',
                    style: TextStyle(fontWeight: FontWeight.w600)),
                subtitle: Text('${state.notifications.length} notification(s)'),
                trailing: TextButton(
                  onPressed: () => Navigator.of(context).push(
                    MaterialPageRoute<void>(
                        builder: (_) => const NotificationsScreen()),
                  ),
                  child: const Text('View'),
                ),
              ),
            ],
          ),
        ),
        const SectionTitle('Device & trust'),
        Card(
          child: Column(
            children: <Widget>[
              ListTile(
                leading: const Icon(Icons.phone_android),
                title: const Text('Profile & device',
                    style: TextStyle(fontWeight: FontWeight.w600)),
                subtitle: Text(
                  'Device: ${state.deviceApproval.name} · '
                  'Key: ${state.devicePublicKey == null ? 'not created' : 'created'}',
                ),
                trailing: TextButton(
                  onPressed: () => Navigator.of(context).push(
                    MaterialPageRoute<void>(
                        builder: (_) => const ProfileScreen()),
                  ),
                  child: const Text('View'),
                ),
              ),
              ListTile(
                leading: const Icon(Icons.battery_std_outlined),
                title: const Text('Battery & diagnostics',
                    style: TextStyle(fontWeight: FontWeight.w600)),
                subtitle: const Text(
                    'Battery use, tracking interval, GPS and storage'),
                trailing: TextButton(
                  onPressed: () => Navigator.of(context).push(
                    MaterialPageRoute<void>(
                        builder: (_) => const DiagnosticsScreen()),
                  ),
                  child: const Text('View'),
                ),
              ),
              ListTile(
                leading: const Icon(Icons.settings_outlined),
                title: const Text('First-run setup guide',
                    style: TextStyle(fontWeight: FontWeight.w600)),
                subtitle: const Text(
                    'Battery optimisation for Xiaomi, Oppo, Vivo, Infinix, Tecno, Samsung'),
                trailing: TextButton(
                  onPressed: () => Navigator.of(context).push(
                    MaterialPageRoute<void>(
                        builder: (_) => const SetupGuideScreen()),
                  ),
                  child: const Text('Open'),
                ),
              ),
            ],
          ),
        ),
        const SizedBox(height: 16),
        OutlinedButton(
          onPressed: () => Navigator.of(context).push(
            MaterialPageRoute<void>(
                builder: (_) => const ChangePasswordScreen()),
          ),
          child: const Text('Change password'),
        ),
        const SizedBox(height: 8),
        ElevatedButton(
          style: ElevatedButton.styleFrom(backgroundColor: AppTheme.danger),
          onPressed: () async {
            final bool? confirm = await showDialog<bool>(
              context: context,
              builder: (BuildContext ctx) => AlertDialog(
                title: const Text('Sign out?'),
                content: Text(
                  state.pendingSyncCount > 0
                      ? 'You have ${state.pendingSyncCount} unsynced record(s). Sync before signing out, or they may be lost.'
                      : 'Your day data is saved on this phone.',
                ),
                actions: <Widget>[
                  TextButton(
                      onPressed: () => Navigator.of(ctx).pop(false),
                      child: const Text('Cancel')),
                  TextButton(
                      onPressed: () => Navigator.of(ctx).pop(true),
                      child: const Text('Sign out')),
                ],
              ),
            );
            if (confirm == true && context.mounted) {
              await context.read<AppState>().logout();
            }
          },
          child: const Text('Sign out'),
        ),
        const SizedBox(height: 16),
        Text(
          'M-REP ${AppConfig.appVersion} · ${state.demoMode ? 'Demo mode' : 'Connected to ${AppConfig.apiUrl}'}',
          textAlign: TextAlign.center,
          style: const TextStyle(fontSize: 12, color: AppTheme.muted),
        ),
      ],
    );
  }
}

/// Sync status screen (OFF-5): every record shows Saved / Syncing / Synced.
class SyncScreen extends StatelessWidget {
  const SyncScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final AppState state = context.watch<AppState>();
    final List<Visit> visits = state.visits;
    return Scaffold(
      appBar: AppBar(title: const Text('Sync status')),
      body: RefreshIndicator(
        onRefresh: () => state.syncNow(),
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: <Widget>[
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: <Widget>[
                    Text(
                      state.pendingSyncCount > 0
                          ? '${state.pendingSyncCount} record(s) waiting to sync'
                          : 'All records synced',
                      style: const TextStyle(
                          fontSize: 16, fontWeight: FontWeight.w700),
                    ),
                    const SizedBox(height: 4),
                    Text(
                      state.lastSyncAt == null
                          ? 'Never synced on this phone yet.'
                          : 'Last sync: ${formatDate(state.lastSyncAt!.toLocal())} ${formatClock(state.lastSyncAt!.toLocal())}',
                      style: const TextStyle(color: AppTheme.muted),
                    ),
                    const SizedBox(height: 4),
                    const Text(
                      'Offline records are Provisional — they are never shown as Verified until the server judges them.',
                      style: TextStyle(
                          fontSize: 12, color: AppTheme.muted, height: 1.4),
                    ),
                    const SizedBox(height: 12),
                    ElevatedButton(
                      onPressed: () async {
                        await state.syncNow();
                        if (context.mounted)
                          showAppSnack(context,
                              'Sync requested. Records upload in order, with retry.');
                      },
                      child: const Text('Sync now'),
                    ),
                  ],
                ),
              ),
            ),
            const SectionTitle('Records'),
            if (visits.isEmpty)
              const EmptyState(
                  icon: Icons.cloud_done_outlined, message: 'No records yet.')
            else
              ...visits.map(
                (Visit v) => Card(
                  child: ListTile(
                    title: Text(v.doctor.name,
                        style: const TextStyle(fontWeight: FontWeight.w600)),
                    subtitle: Text(
                      '${formatDate(v.startedAtUtc.toLocal())} ${formatClock(v.startedAtUtc.toLocal())} · ${v.status.label}',
                    ),
                    trailing: SyncChip(state: v.syncState),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

class NotificationsScreen extends StatelessWidget {
  const NotificationsScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final AppState state = context.watch<AppState>();
    return Scaffold(
      appBar: AppBar(title: const Text('Notifications')),
      body: state.notifications.isEmpty
          ? const EmptyState(
              icon: Icons.notifications_none, message: 'No notifications.')
          : ListView(
              padding: const EdgeInsets.all(16),
              children: state.notifications
                  .map(
                    (AppNotification n) => Card(
                      child: ListTile(
                        leading: const Icon(Icons.notifications_outlined,
                            color: AppTheme.teal),
                        title: Text(n.title,
                            style:
                                const TextStyle(fontWeight: FontWeight.w600)),
                        subtitle: Text(
                            '${n.body}\n${formatDate(n.createdAtUtc.toLocal())} ${formatClock(n.createdAtUtc.toLocal())}'),
                        isThreeLine: true,
                      ),
                    ),
                  )
                  .toList(),
            ),
    );
  }
}

/// Profile / Device (DEV-1..DEV-7): device status, approval state, key.
class ProfileScreen extends StatelessWidget {
  const ProfileScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final AppState state = context.watch<AppState>();
    final AppUser? user = state.user;
    return Scaffold(
      appBar: AppBar(title: const Text('Profile & device')),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: <Widget>[
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: <Widget>[
                  Text(user?.name ?? '',
                      style: const TextStyle(
                          fontSize: 18, fontWeight: FontWeight.w700)),
                  Text('${user?.role ?? ''} · ${user?.territory ?? ''}'),
                  Text(user?.companyName ?? ''),
                  Text('Login ID: ${user?.loginId ?? ''}'),
                  const SizedBox(height: 8),
                  const Text(
                    'One user = one phone. If you change phones, your manager must approve the new phone '
                    'and the old phone is removed at once.',
                    style: TextStyle(
                        fontSize: 12, color: AppTheme.muted, height: 1.4),
                  ),
                ],
              ),
            ),
          ),
          const SectionTitle('This device'),
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: <Widget>[
                  _row('Approval', state.deviceApproval.name.toUpperCase()),
                  _row(
                      'Device key',
                      state.devicePublicKey == null
                          ? 'Not created'
                          : 'Created (hardware keystore / Secure Enclave on device; stub on desktop)'),
                  _row('Attestation',
                      'Play Integrity / App Attest (stub in demo)'),
                  _row('Integrity',
                      state.lastIntegrity?.shortReason ?? 'Not checked yet'),
                  _row('Policy version', state.policy.version),
                  _row('Duty window',
                      '${state.policy.dutyStart}–${state.policy.dutyEnd}, grace ${state.policy.graceMinutes} min'),
                  _row('Geofence / accuracy',
                      '${state.policy.geofenceRadiusM} m / ${state.policy.maxGpsAccuracyM} m'),
                  _row('Min. visit', '${state.policy.minVisitMinutes} min'),
                ],
              ),
            ),
          ),
          const SizedBox(height: 16),
          OutlinedButton(
            onPressed: () async {
              final bool clean =
                  await context.read<AppState>().runIntegrityCheck();
              if (context.mounted) {
                showAppSnack(
                    context,
                    clean
                        ? 'Device checks passed.'
                        : 'Integrity check failed — see the guidance screen.',
                    isError: !clean);
              }
            },
            child: const Text('Run integrity check'),
          ),
        ],
      ),
    );
  }

  Widget _row(String label, String value) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 4),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: <Widget>[
            SizedBox(
                width: 130,
                child:
                    Text(label, style: const TextStyle(color: AppTheme.muted))),
            Expanded(
                child: Text(value,
                    style: const TextStyle(fontWeight: FontWeight.w500))),
          ],
        ),
      );
}

/// Battery & diagnostics (TRK-7, TRK-10).
class DiagnosticsScreen extends StatefulWidget {
  const DiagnosticsScreen({super.key});

  @override
  State<DiagnosticsScreen> createState() => _DiagnosticsScreenState();
}

class _DiagnosticsScreenState extends State<DiagnosticsScreen> {
  int _battery = 72;

  @override
  Widget build(BuildContext context) {
    final AppState state = context.watch<AppState>();
    final ({
      int intervalMinutes,
      bool eventsOnly,
      bool essentialsOnly,
      String note
    }) policy = batteryTrackingPolicy(_battery);
    return Scaffold(
      appBar: AppBar(title: const Text('Battery & diagnostics')),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: <Widget>[
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: <Widget>[
                  const Text('Battery',
                      style:
                          TextStyle(fontSize: 16, fontWeight: FontWeight.w700)),
                  const SizedBox(height: 8),
                  Text(
                      'Battery level: $_battery% (demo slider — on a real phone this reads the OS battery).'),
                  Slider(
                    value: _battery.toDouble(),
                    min: 1,
                    max: 100,
                    divisions: 99,
                    label: '$_battery%',
                    onChanged: (double v) =>
                        setState(() => _battery = v.round()),
                  ),
                  Text(policy.note,
                      style: const TextStyle(color: AppTheme.muted)),
                  const SizedBox(height: 8),
                  Text(
                      'Tracking interval: ${policy.intervalMinutes == 0 ? 'events only' : '${policy.intervalMinutes} min'}'),
                  if (policy.eventsOnly)
                    const Text(
                        'Only attendance and visit events are recorded at this level.'),
                  if (policy.essentialsOnly)
                    const Text(
                        'Only essential actions run — please charge your phone.'),
                ],
              ),
            ),
          ),
          const SectionTitle('Tracking'),
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: <Widget>[
                  _row('Mode',
                      'Periodic during duty (every ${state.policy.trackingIntervalMinutes} min)'),
                  _row('High-accuracy GPS',
                      '10–15 s bursts only at Start/End Day and Start/End Visit'),
                  _row('Background',
                      'Android: foreground service with "Tracking is ON" notification. iOS: significant-change + region monitoring.'),
                  _row('Upload',
                      'Readings are batched and compressed, not sent one by one.'),
                  _row('Outside duty',
                      'Location data outside the duty window is ignored by the server.'),
                ],
              ),
            ),
          ),
          const SectionTitle('App'),
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: <Widget>[
                  _row('Version', AppConfig.appVersion),
                  _row(
                      'API',
                      state.demoMode
                          ? 'Demo mode (seed data)'
                          : AppConfig.apiUrl),
                  _row('Pending sync', '${state.pendingSyncCount} record(s)'),
                  _row('Policy', state.policy.version),
                  _row('Storage',
                      'Local SQLite (mrep.db) + outbox queue. Photos are resized before upload.'),
                ],
              ),
            ),
          ),
          const SizedBox(height: 8),
          const Text(
            'Battery target: to be measured on real low-cost Android phones before release (TRK-10). '
            'This screen reports the app\'s own usage once the native battery module lands.',
            style: TextStyle(fontSize: 12, color: AppTheme.muted, height: 1.4),
          ),
        ],
      ),
    );
  }

  Widget _row(String label, String value) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 4),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: <Widget>[
            SizedBox(
                width: 130,
                child:
                    Text(label, style: const TextStyle(color: AppTheme.muted))),
            Expanded(
                child: Text(value,
                    style: const TextStyle(fontWeight: FontWeight.w500))),
          ],
        ),
      );
}
