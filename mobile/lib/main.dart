import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import 'config/theme.dart';
import 'screens/home_today.dart';
import 'screens/integrity_setup_screens.dart';
import 'screens/login_screen.dart';
import 'state/app_state.dart';

void main() {
  runApp(const MRepApp());
}

class MRepApp extends StatelessWidget {
  const MRepApp({super.key});

  @override
  Widget build(BuildContext context) => ChangeNotifierProvider<AppState>(
        create: (_) => AppState(),
        child: MaterialApp(
          title: 'M-REP',
          theme: AppTheme.light(),
          debugShowCheckedModeBanner: false,
          home: const _Root(),
        ),
      );
}

/// Root router: integrity block wins over everything (SEC-1), then login,
/// then the home shell. First-run setup guide is offered after login.
class _Root extends StatefulWidget {
  const _Root();

  @override
  State<_Root> createState() => _RootState();
}

class _RootState extends State<_Root> {
  bool _setupDialogShown = false;

  @override
  Widget build(BuildContext context) {
    final AppState state = context.watch<AppState>();
    if (state.integrityBlocked) return const IntegrityBlockScreen();
    if (!state.isLoggedIn) return const LoginScreen();
    if (!state.setupGuideSeen && !_setupDialogShown) {
      // Offer the guide once per install; the user can skip it.
      _setupDialogShown = true;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (context.mounted) {
          showDialog<void>(
            context: context,
            builder: (BuildContext ctx) => AlertDialog(
              title: const Text('First-run setup'),
              content: const Text(
                'Some phones stop background apps. Take 1 minute to set up '
                'battery optimisation for your phone brand so tracking keeps working.',
              ),
              actions: <Widget>[
                TextButton(
                  onPressed: () {
                    state.markSetupGuideSeen();
                    Navigator.of(ctx).pop();
                  },
                  child: const Text('Skip for now'),
                ),
                TextButton(
                  onPressed: () {
                    state.markSetupGuideSeen();
                    Navigator.of(ctx).pop();
                    Navigator.of(context).push(
                      MaterialPageRoute<void>(builder: (_) => const SetupGuideScreen()),
                    );
                  },
                  child: const Text('Show me'),
                ),
              ],
            ),
          );
        }
      });
    }
    return const HomeShell();
  }
}
