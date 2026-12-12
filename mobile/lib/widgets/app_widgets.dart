import 'package:flutter/material.dart';

import '../config/theme.dart';
import '../models/models.dart';

/// Status chip — colours identical to DESIGN.md / web.
class StatusChip extends StatelessWidget {
  const StatusChip({required this.status, super.key});

  final VisitStatus status;

  static (Color, Color) colorsFor(VisitStatus status) {
    switch (status) {
      case VisitStatus.verified:
        return (const Color(0xFFD1FAE5), const Color(0xFF065F46));
      case VisitStatus.flagged:
        return (const Color(0xFFFEF3C7), const Color(0xFF92400E));
      case VisitStatus.rejected:
        return (const Color(0xFFFEE2E2), const Color(0xFF991B1B));
      case VisitStatus.provisional:
        return (const Color(0xFFDBEAFE), const Color(0xFF1E40AF));
      case VisitStatus.planned:
        return (const Color(0xFFF1F5F9), const Color(0xFF475569));
      case VisitStatus.inProgress:
        return (const Color(0xFFCCFBF1), const Color(0xFF0F766E));
      case VisitStatus.missed:
        return (const Color(0xFFFFFFFF), const Color(0xFFDC2626));
      case VisitStatus.cancelled:
        return (const Color(0xFFF1F5F9), const Color(0xFF64748B));
    }
  }

  @override
  Widget build(BuildContext context) {
    final (Color bg, Color fg) = colorsFor(status);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
      decoration: BoxDecoration(
        color: bg,
        borderRadius: BorderRadius.circular(999),
        border: status == VisitStatus.missed
            ? Border.all(color: AppTheme.danger)
            : null,
      ),
      child: Text(
        status.label,
        style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: fg),
      ),
    );
  }
}

class SyncChip extends StatelessWidget {
  const SyncChip({required this.state, super.key});

  final SyncState state;

  @override
  Widget build(BuildContext context) {
    final Color color = switch (state) {
      SyncState.saved => AppTheme.warning,
      SyncState.syncing => AppTheme.info,
      SyncState.synced => AppTheme.success,
    };
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(
        color: color.withOpacity(0.12),
        borderRadius: BorderRadius.circular(999),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: <Widget>[
          Icon(
            state == SyncState.synced
                ? Icons.check_circle
                : state == SyncState.syncing
                    ? Icons.sync
                    : Icons.save_outlined,
            size: 13,
            color: color,
          ),
          const SizedBox(width: 4),
          Text(
            state.label,
            style: TextStyle(
                fontSize: 11, fontWeight: FontWeight.w600, color: color),
          ),
        ],
      ),
    );
  }
}

class SectionTitle extends StatelessWidget {
  const SectionTitle(this.text, {super.key});

  final String text;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.fromLTRB(4, 20, 4, 8),
        child: Text(
          text,
          style: Theme.of(context).textTheme.titleLarge,
        ),
      );
}

class EmptyState extends StatelessWidget {
  const EmptyState({
    required this.icon,
    required this.message,
    this.actionLabel,
    this.onAction,
    super.key,
  });

  final IconData icon;
  final String message;
  final String? actionLabel;
  final VoidCallback? onAction;

  @override
  Widget build(BuildContext context) => Center(
        child: Padding(
          padding: const EdgeInsets.all(32),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: <Widget>[
              Icon(icon, size: 48, color: AppTheme.muted),
              const SizedBox(height: 12),
              Text(
                message,
                textAlign: TextAlign.center,
                style: const TextStyle(color: AppTheme.muted, fontSize: 14),
              ),
              if (actionLabel != null && onAction != null) ...<Widget>[
                const SizedBox(height: 16),
                OutlinedButton(onPressed: onAction, child: Text(actionLabel!)),
              ],
            ],
          ),
        ),
      );
}

class ErrorState extends StatelessWidget {
  const ErrorState({required this.message, required this.onRetry, super.key});

  final String message;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) => Center(
        child: Padding(
          padding: const EdgeInsets.all(32),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: <Widget>[
              const Icon(Icons.error_outline, size: 48, color: AppTheme.danger),
              const SizedBox(height: 12),
              Text(message, textAlign: TextAlign.center),
              const SizedBox(height: 16),
              OutlinedButton(onPressed: onRetry, child: const Text('Retry')),
            ],
          ),
        ),
      );
}

class LoadingState extends StatelessWidget {
  const LoadingState({super.key});

  @override
  Widget build(BuildContext context) => const Center(
        child: Padding(
          padding: EdgeInsets.all(32),
          child: CircularProgressIndicator(),
        ),
      );
}

/// Brand header used on Login: navy wordmark + teal dot (DESIGN.md).
class BrandHeader extends StatelessWidget {
  const BrandHeader({super.key});

  @override
  Widget build(BuildContext context) => Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: <Widget>[
          Row(
            children: <Widget>[
              const Text(
                'M-REP',
                style: TextStyle(
                  fontSize: 32,
                  fontWeight: FontWeight.w800,
                  color: AppTheme.navy,
                  letterSpacing: -0.5,
                ),
              ),
              Container(
                width: 10,
                height: 10,
                margin: const EdgeInsets.only(left: 4, top: 14),
                decoration: const BoxDecoration(
                  color: AppTheme.teal,
                  shape: BoxShape.circle,
                ),
              ),
            ],
          ),
          const SizedBox(height: 4),
          const Text(
            'Field visits you can trust.',
            style: TextStyle(fontSize: 14, color: AppTheme.muted),
          ),
        ],
      );
}

void showAppSnack(BuildContext context, String message,
    {bool isError = false}) {
  ScaffoldMessenger.of(context).showSnackBar(
    SnackBar(
      content: Text(message),
      backgroundColor: isError ? AppTheme.danger : AppTheme.navy,
      behavior: SnackBarBehavior.floating,
    ),
  );
}
