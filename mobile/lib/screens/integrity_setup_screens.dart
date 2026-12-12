import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../config/theme.dart';
import '../state/app_state.dart';

/// Full-screen integrity block (SRS §11, SEC-1..SEC-5).
/// Explains the fix, offers Check Again, and notes that the manager is
/// notified on the third attempt (SEC-3).
class IntegrityBlockScreen extends StatelessWidget {
  const IntegrityBlockScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final AppState state = context.watch<AppState>();
    final String reason =
        state.lastIntegrity?.shortReason ?? 'Integrity check failed';
    final String guidance = state.lastIntegrity?.fixGuidance ??
        'A device integrity check failed. Follow the guidance below, then tap Check Again.';
    return Scaffold(
      body: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: <Widget>[
              const SizedBox(height: 32),
              const Icon(Icons.shield_outlined,
                  size: 64, color: AppTheme.danger),
              const SizedBox(height: 16),
              Text(
                reason,
                textAlign: TextAlign.center,
                style: Theme.of(context).textTheme.displayLarge,
              ),
              const SizedBox(height: 12),
              Text(guidance, style: const TextStyle(fontSize: 15, height: 1.5)),
              const SizedBox(height: 16),
              Text(
                'Attempt ${state.integrityAttempts} of 3 — on the third failed attempt your manager is notified. '
                'A visit started while fake location is active can never become Verified.',
                style: const TextStyle(fontSize: 13, color: AppTheme.muted),
              ),
              const Spacer(),
              ElevatedButton(
                onPressed: () async {
                  final bool clean =
                      await context.read<AppState>().runIntegrityCheck();
                  if (clean && context.mounted) {
                    context.read<AppState>().unblockAfterFix();
                  }
                },
                child: const Text('Check Again'),
              ),
              const SizedBox(height: 12),
              OutlinedButton(
                onPressed: () => Navigator.of(context).maybePop(),
                child: const Text('Contact my manager'),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// First-run setup guide (TRK-8): brands that kill background apps.
/// Xiaomi, Oppo, Vivo, Infinix, Tecno, Samsung — exclude M-REP from battery
/// optimisation and allow auto-start, or tracking gaps appear.
class SetupGuideScreen extends StatelessWidget {
  const SetupGuideScreen({super.key});

  static const List<(String, String)> brandSteps = <(String, String)>[
    (
      'Xiaomi / Redmi / Poco',
      'Settings → Apps → Manage apps → M-REP → Battery saver → No restrictions. '
          'Then Security → Autostart → turn on M-REP.',
    ),
    (
      'Oppo / Realme',
      'Settings → Battery → App battery management → M-REP → Allow background activity. '
          'Then App management → Autostart → turn on M-REP.',
    ),
    (
      'Vivo / iQOO',
      'Settings → Battery → Background power consumption → M-REP → Allow. '
          'Then Settings → Apps → Autostart → turn on M-REP.',
    ),
    (
      'Infinix / Tecno',
      'Settings → Battery → Battery optimisation → M-REP → Don\'t optimise. '
          'Then Phone Master / HiOS settings → Autostart → turn on M-REP.',
    ),
    (
      'Samsung',
      'Settings → Battery → Background usage limits → Never sleeping apps → add M-REP. '
          'Then Settings → Apps → M-REP → Battery → Allow background activity.',
    ),
    (
      'All phones',
      'Settings → Location → turn on Location, and allow M-REP "Allow all the time" '
          'during duty hours. Keep the phone charged above 20% where possible.',
    ),
  ];

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('First-run setup')),
        body: ListView(
          padding: const EdgeInsets.all(16),
          children: <Widget>[
            const Text(
              'Keep M-REP running in the background',
              style: TextStyle(
                  fontSize: 20,
                  fontWeight: FontWeight.w700,
                  color: AppTheme.navy),
            ),
            const SizedBox(height: 8),
            const Text(
              'Some phones stop background apps to save battery. If that happens, '
              'your tracking shows a Gap — recorded as a phone problem, not as cheating — '
              'but your visits are harder to verify. Follow the steps for your phone brand below.',
              style: TextStyle(height: 1.5),
            ),
            const SizedBox(height: 8),
            const Card(
              child: Padding(
                padding: EdgeInsets.all(16),
                child: Text(
                  'What M-REP tracks, and when: your location only between Start Day and End Day, '
                  'inside your duty window. Nothing is tracked at night, on Sundays, or after End Day. '
                  'High-accuracy GPS runs for 10–15 seconds only at Start Day, Start Visit, End Visit and End Day.',
                  style: TextStyle(height: 1.5),
                ),
              ),
            ),
            const SizedBox(height: 8),
            ...brandSteps.map(
              ((String, String) step) => Card(
                child: ListTile(
                  leading:
                      const Icon(Icons.phone_android, color: AppTheme.teal),
                  title: Text(step.$1,
                      style: const TextStyle(fontWeight: FontWeight.w700)),
                  subtitle: Text(step.$2, style: const TextStyle(height: 1.4)),
                ),
              ),
            ),
            const SizedBox(height: 16),
            ElevatedButton(
              onPressed: () {
                context.read<AppState>().markSetupGuideSeen();
                Navigator.of(context).pop();
              },
              child: const Text('Done — I have set this up'),
            ),
            const SizedBox(height: 8),
            TextButton(
              onPressed: () => Navigator.of(context).pop(),
              child: const Text('Remind me later'),
            ),
          ],
        ),
      );
}
