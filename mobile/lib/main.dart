import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import 'config/theme.dart';
import 'screens/home_today.dart';
import 'screens/integrity_setup_screens.dart';
import 'screens/location_gate_screen.dart';
import 'screens/login_screen.dart';
import 'state/app_state.dart';

void main() {
  runApp(const MRepApp());
}

class MRepApp extends StatelessWidget {
  const MRepApp({super.key, this.appState});

  /// Injectable for widget tests (a fake location adapter can be passed
  /// in); production always uses a fresh [AppState].
  final AppState? appState;

  @override
  Widget build(BuildContext context) => ChangeNotifierProvider<AppState>(
        create: (_) => appState ?? AppState(),
        child: MaterialApp(
          title: 'M-REP',
          theme: AppTheme.light(),
          debugShowCheckedModeBanner: false,
          home: const _Root(),
        ),
      );
}

/// Root router: the app-open location gate wins over everything (a fake
/// location or switched-off GPS blocks before login), then the integrity
/// block (SEC-1), then login, then the home shell. First-run setup guide
/// is offered after login.
class _Root extends StatefulWidget {
  const _Root();

  @override
  State<_Root> createState() => _RootState();
}

class _RootState extends State<_Root> with WidgetsBindingObserver {
  bool _setupDialogShown = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    // App-open location gate: runs before anything else, fully
    // client-side (no backend needed). The login screen never flashes
    // first — the initial gate state is `checking`.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) context.read<AppState>().runLocationGate();
    });
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    // Re-check on every return to the foreground: a user who enables a
    // mock location app after passing the gate is blocked again. No
    // re-request of the system permission dialog here — the user taps
    // Check Again on the gate screen to re-ask.
    if (state == AppLifecycleState.resumed && mounted) {
      context.read<AppState>().runLocationGate(requestPermission: false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final AppState state = context.watch<AppState>();
    if (!state.locationGatePassed) return const LocationGateScreen();
    if (state.integrityBlocked) return const IntegrityBlockScreen();
    // Persistent login: while the stored session is being restored,
    // show a splash — never flash the login screen at a signed-in user.
    if (state.restoringSession && !state.isLoggedIn) {
      return const Scaffold(
        body: Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: <Widget>[
              CircularProgressIndicator(),
              SizedBox(height: 16),
              Text('Restoring your session…'),
            ],
          ),
        ),
      );
    }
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
                      MaterialPageRoute<void>(
                          builder: (_) => const SetupGuideScreen()),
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
