import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../config/theme.dart';
import '../services/location_gate.dart';
import '../state/app_state.dart';

/// App-open location integrity gate screen (user requirement, 2026-12-12).
///
/// A full-screen, non-dismissible block: no back button, no tap-away.
/// The user cannot reach login or any other screen while the gate blocks —
/// location must be on and the GPS fix must be real (no mock/fake
/// location). Runs at launch and on every return to the foreground;
/// fully client-side, works with no backend and no network.
class LocationGateScreen extends StatelessWidget {
  const LocationGateScreen({super.key});

  IconData _iconFor(LocationGateStatus status) {
    switch (status) {
      case LocationGateStatus.mockDetected:
        return Icons.location_off_outlined;
      case LocationGateStatus.locationOff:
        return Icons.location_disabled_outlined;
      case LocationGateStatus.permissionDenied:
      case LocationGateStatus.permissionPermanentlyDenied:
        return Icons.location_searching_outlined;
      case LocationGateStatus.noFix:
        return Icons.satellite_alt_outlined;
      case LocationGateStatus.rootedDevice:
      case LocationGateStatus.emulatorDevice:
        return Icons.phone_android_outlined;
      case LocationGateStatus.tamperedApp:
      case LocationGateStatus.hookDetected:
        return Icons.gpp_bad_outlined;
      case LocationGateStatus.networkMismatch:
        return Icons.cell_tower_outlined;
      case LocationGateStatus.checking:
      case LocationGateStatus.passed:
        return Icons.my_location_outlined;
    }
  }

  Color _colorFor(LocationGateStatus status) {
    switch (status) {
      case LocationGateStatus.mockDetected:
      case LocationGateStatus.rootedDevice:
      case LocationGateStatus.emulatorDevice:
      case LocationGateStatus.tamperedApp:
      case LocationGateStatus.hookDetected:
      case LocationGateStatus.networkMismatch:
        return AppTheme.danger;
      case LocationGateStatus.locationOff:
      case LocationGateStatus.permissionDenied:
      case LocationGateStatus.permissionPermanentlyDenied:
      case LocationGateStatus.noFix:
        return AppTheme.warning;
      case LocationGateStatus.checking:
      case LocationGateStatus.passed:
        return AppTheme.teal;
    }
  }

  Future<void> _handleAction(
    BuildContext context,
    LocationGateAction action,
  ) async {
    final AppState state = context.read<AppState>();
    switch (action) {
      case LocationGateAction.openLocationSettings:
        await state.openLocationSettings();
      case LocationGateAction.openAppSettings:
        await state.openAppSettings();
      case LocationGateAction.requestPermission:
      case LocationGateAction.checkAgain:
        await state.runLocationGate(requestPermission: true);
      case LocationGateAction.none:
        break;
    }
  }

  @override
  Widget build(BuildContext context) {
    final AppState state = context.watch<AppState>();
    final LocationGateResult result = state.locationGateResult;
    final bool busy = state.locationGateStatus == LocationGateStatus.checking;
    return PopScope(
      canPop: false,
      child: Scaffold(
        body: SafeArea(
          child: Padding(
            padding: const EdgeInsets.all(24),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: <Widget>[
                const SizedBox(height: 32),
                Icon(
                  _iconFor(result.status),
                  size: 64,
                  color: _colorFor(result.status),
                ),
                const SizedBox(height: 16),
                Text(
                  result.title,
                  textAlign: TextAlign.center,
                  style: Theme.of(context).textTheme.displayLarge,
                ),
                const SizedBox(height: 12),
                Text(
                  result.message,
                  style: const TextStyle(fontSize: 15, height: 1.5),
                ),
                if (result.status == LocationGateStatus.mockDetected ||
                    result.status == LocationGateStatus.rootedDevice ||
                    result.status ==
                        LocationGateStatus.tamperedApp) ...<Widget>[
                  const SizedBox(height: 16),
                  const Text(
                    'The app stays on this screen until this is resolved. '
                    'Nothing else in the app can be used meanwhile.',
                    style: TextStyle(fontSize: 13, color: AppTheme.muted),
                  ),
                ],
                const Spacer(),
                if (busy)
                  const Center(child: CircularProgressIndicator())
                else ...<Widget>[
                  if (result.primaryLabel != null)
                    ElevatedButton(
                      onPressed: () =>
                          _handleAction(context, result.primaryAction),
                      child: Text(result.primaryLabel!),
                    ),
                  if (result.secondaryLabel != null) ...<Widget>[
                    const SizedBox(height: 12),
                    OutlinedButton(
                      onPressed: () =>
                          _handleAction(context, result.secondaryAction),
                      child: Text(result.secondaryLabel!),
                    ),
                  ],
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }
}
