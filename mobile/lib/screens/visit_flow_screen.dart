import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:uuid/uuid.dart';

import '../config/theme.dart';
import '../models/models.dart';
import '../models/seed_data.dart';
import '../state/app_state.dart';
import '../utils/validators.dart';
import '../widgets/app_widgets.dart';

/// Visit flow (OPS-6..OPS-14):
/// select planned doctor → 10-15 s GPS capture → geofence check (40 m /
/// 30 m, honest distance messaging) → live timer → DCR form → End Visit
/// with re-check. Also handles unplanned visits (Flagged, TPL-7) and
/// Request Review after repeated failures (OPS-9).
class VisitFlowScreen extends StatefulWidget {
  const VisitFlowScreen({this.entry, this.visitForDcr, super.key});

  final TourPlanEntry? entry;
  final Visit? visitForDcr;

  @override
  State<VisitFlowScreen> createState() => _VisitFlowScreenState();
}

class _VisitFlowScreenState extends State<VisitFlowScreen> {
  TourPlanEntry? _selectedEntry;
  String? _captureMessage;
  bool _capturing = false;
  int _failures = 0;
  String _outsideReason = '';

  // DCR form
  final GlobalKey<FormState> _dcrKey = GlobalKey<FormState>();
  final TextEditingController _summary = TextEditingController();
  final TextEditingController _samples = TextEditingController();
  final TextEditingController _feedback = TextEditingController();
  final Set<String> _products = <String>{};
  String _outcome = 'Productive';
  DateTime? _followUp;

  @override
  void initState() {
    super.initState();
    _selectedEntry = widget.entry;
  }

  @override
  void dispose() {
    _summary.dispose();
    _samples.dispose();
    _feedback.dispose();
    super.dispose();
  }

  Future<void> _startVisit() async {
    final TourPlanEntry? entry = _selectedEntry;
    if (entry == null) return;
    setState(() {
      _capturing = true;
      _captureMessage =
          'Capturing GPS for 10–15 seconds… stand still, in open sky if you can.';
    });
    final AppState state = context.read<AppState>();
    final ({bool ok, String message}) result = await state.startVisit(
      entry,
      location: state.locationService(clinic: entry.doctor.clinic),
      outsidePlanReason: _outsideReason.isEmpty ? null : _outsideReason,
    );
    if (!mounted) return;
    setState(() {
      _capturing = false;
      _captureMessage = result.message;
    });
    if (!result.ok) {
      _failures++;
      showAppSnack(context, result.message, isError: true);
    }
  }

  Future<void> _endVisit() async {
    final AppState state = context.read<AppState>();
    final Visit? active = state.activeVisit;
    if (active == null) return;
    setState(() => _capturing = true);
    final ({bool ok, String message}) result = await state
        .endVisit(state.locationService(clinic: active.doctor.clinic));
    if (!mounted) return;
    setState(() => _capturing = false);
    showAppSnack(context, result.message, isError: !result.ok);
  }

  Future<void> _submitDcr(Visit visit) async {
    if (!_dcrKey.currentState!.validate()) return;
    final AppState state = context.read<AppState>();
    final Dcr dcr = Dcr(
      clientId: const Uuid().v4(),
      summary: _summary.text.trim(),
      productsDiscussed: _products.toList(),
      samplesGiven: _samples.text.trim(),
      doctorFeedback: _feedback.text.trim(),
      nextFollowUp: _followUp?.toIso8601String().substring(0, 10),
      outcome: _outcome,
    );
    final bool ok = await state.submitDcr(visit, dcr);
    if (!mounted) return;
    showAppSnack(
      context,
      ok
          ? 'DCR saved${state.demoMode ? ' (Demo mode — saved locally)' : ''}. It will sync in the background.'
          : 'Could not save the DCR.',
      isError: !ok,
    );
    if (ok) Navigator.of(context).pop();
  }

  @override
  Widget build(BuildContext context) {
    final AppState state = context.watch<AppState>();
    final Visit? active = state.activeVisit;

    // DCR stage: a visit has ended and needs its report.
    final Visit? endedNeedingDcr = widget.visitForDcr ??
        state.visits
            .where((Visit v) => v.endedAtUtc != null && v.dcr == null)
            .firstOrNull;
    if (endedNeedingDcr != null && widget.visitForDcr != null) {
      return _dcrScaffold(context, endedNeedingDcr);
    }

    return Scaffold(
      appBar: AppBar(title: const Text('Visit')),
      body: SingleChildScrollView(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: <Widget>[
            if (active != null) ...<Widget>[
              Card(
                color: AppTheme.teal.withOpacity(0.08),
                child: Padding(
                  padding: const EdgeInsets.all(20),
                  child: Column(
                    children: <Widget>[
                      Text(active.doctor.name,
                          style: const TextStyle(
                              fontSize: 18, fontWeight: FontWeight.w700)),
                      Text(active.doctor.clinic.name,
                          style: const TextStyle(color: AppTheme.muted)),
                      const SizedBox(height: 16),
                      Text(
                        formatTimer(state.visitElapsed),
                        style: const TextStyle(
                            fontSize: 48,
                            fontWeight: FontWeight.w800,
                            color: AppTheme.navy),
                      ),
                      Text(
                        state.visitElapsed.inMinutes >=
                                state.policy.minVisitMinutes
                            ? 'Minimum ${state.policy.minVisitMinutes} minutes reached — you may end the visit.'
                            : 'Minimum ${state.policy.minVisitMinutes} minutes — ending early will Flag the visit.',
                        textAlign: TextAlign.center,
                        style: const TextStyle(color: AppTheme.muted),
                      ),
                      const SizedBox(height: 8),
                      StatusChip(status: active.status),
                      const SizedBox(height: 16),
                      ElevatedButton(
                        onPressed: _capturing ? null : _endVisit,
                        child: const Text('End Visit'),
                      ),
                      const SizedBox(height: 8),
                      OutlinedButton(
                        onPressed: () => _requestReview(context, active),
                        child: const Text('Request Review (GPS problem)'),
                      ),
                    ],
                  ),
                ),
              ),
              const SizedBox(height: 16),
              const Text(
                'While the visit runs, stay with the doctor. The timer and the GPS readings '
                'are the evidence for this visit — the server makes the final decision.',
                style: TextStyle(color: AppTheme.muted, height: 1.5),
              ),
            ] else ...<Widget>[
              const Text('Start a visit',
                  style: TextStyle(
                      fontSize: 20,
                      fontWeight: FontWeight.w700,
                      color: AppTheme.navy)),
              const SizedBox(height: 4),
              const Text(
                'Choose a planned doctor. The app captures GPS for 10–15 seconds and '
                'checks you are within 40 m of the clinic with accuracy better than 30 m.',
                style: TextStyle(color: AppTheme.muted, height: 1.5),
              ),
              const SizedBox(height: 16),
              ...state.todaysPlan.map(
                (TourPlanEntry e) => Card(
                  child: RadioListTile<TourPlanEntry>(
                    value: e,
                    groupValue: _selectedEntry,
                    onChanged: (TourPlanEntry? v) =>
                        setState(() => _selectedEntry = v),
                    title: Text(e.doctor.name,
                        style: const TextStyle(fontWeight: FontWeight.w600)),
                    subtitle: Text(
                        '${e.doctor.clinic.name}\n${e.startTime}–${e.endTime}'),
                    isThreeLine: true,
                    secondary: CircleAvatar(
                      backgroundColor: AppTheme.navy,
                      child: Text(e.doctor.doctorClass,
                          style: const TextStyle(color: Colors.white)),
                    ),
                  ),
                ),
              ),
              if (state.todaysPlan.isEmpty)
                const EmptyState(
                  icon: Icons.event_busy_outlined,
                  message: 'No visits planned for today.',
                ),
              const SizedBox(height: 8),
              TextField(
                decoration: const InputDecoration(
                  labelText:
                      'Visiting outside the plan? Give a reason (optional)',
                  hintText: 'e.g. Doctor requested an urgent visit',
                ),
                onChanged: (String v) => _outsideReason = v,
              ),
              const SizedBox(height: 8),
              const Text(
                'A visit outside the plan is Flagged for your manager to review (TPL-7).',
                style: TextStyle(fontSize: 12, color: AppTheme.muted),
              ),
              const SizedBox(height: 16),
              if (_captureMessage != null)
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(16),
                    child: Text(_captureMessage!),
                  ),
                ),
              if (_failures >= 2)
                Card(
                  color: const Color(0xFFFEF3C7),
                  child: ListTile(
                    leading: const Icon(Icons.warning_amber,
                        color: AppTheme.warning),
                    title: const Text('GPS keeps failing?',
                        style: TextStyle(fontWeight: FontWeight.w700)),
                    subtitle: const Text(
                      'Move to open sky and try again. If it still fails, send a Request Review '
                      'with a photo and a reason — your work is not blocked.',
                    ),
                    trailing: TextButton(
                      onPressed: _selectedEntry == null
                          ? null
                          : () =>
                              _requestReviewForEntry(context, _selectedEntry!),
                      child: const Text('Request Review'),
                    ),
                  ),
                ),
              const SizedBox(height: 16),
              ElevatedButton(
                onPressed:
                    (_selectedEntry == null || _capturing) ? null : _startVisit,
                child: _capturing
                    ? const SizedBox(
                        height: 20,
                        width: 20,
                        child: CircularProgressIndicator(
                            color: Colors.white, strokeWidth: 2))
                    : const Text('Start Visit'),
              ),
              if (state.demoMode) ...<Widget>[
                const SizedBox(height: 12),
                const Text(
                  'Demo mode: GPS is simulated at the clinic so the flow can be tried end-to-end. '
                  'On a real phone the GPS comes from the device.',
                  style: TextStyle(fontSize: 12, color: AppTheme.muted),
                  textAlign: TextAlign.center,
                ),
              ],
            ],
            if (endedNeedingDcr != null &&
                widget.visitForDcr == null) ...<Widget>[
              const SizedBox(height: 16),
              Card(
                child: ListTile(
                  leading: const Icon(Icons.assignment_outlined,
                      color: AppTheme.warning),
                  title: Text('DCR pending — ${endedNeedingDcr.doctor.name}'),
                  subtitle: const Text(
                      'Submit the Daily Call Report for this visit.'),
                  trailing: TextButton(
                    onPressed: () => Navigator.of(context).push(
                      MaterialPageRoute<void>(
                        builder: (_) =>
                            VisitFlowScreen(visitForDcr: endedNeedingDcr),
                      ),
                    ),
                    child: const Text('Write DCR'),
                  ),
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }

  Scaffold _dcrScaffold(BuildContext context, Visit visit) {
    final AppState state = context.watch<AppState>();
    return Scaffold(
      appBar: AppBar(title: Text('DCR — ${visit.doctor.name}')),
      body: SingleChildScrollView(
        padding: const EdgeInsets.all(16),
        child: Form(
          key: _dcrKey,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: <Widget>[
              Text(
                'Visit ${formatDate(visit.startedAtUtc.toLocal())} · '
                '${visit.duration != null ? '${visit.duration!.inMinutes} min' : ''} · '
                '${visit.status.label}',
                style: const TextStyle(color: AppTheme.muted),
              ),
              const SizedBox(height: 16),
              TextFormField(
                controller: _summary,
                decoration: const InputDecoration(
                  labelText: 'Discussion summary',
                  hintText: 'What did you discuss with the doctor?',
                ),
                maxLines: 4,
                validator: validateDcrSummary,
              ),
              const SizedBox(height: 16),
              const Text('Products discussed',
                  style: TextStyle(fontWeight: FontWeight.w700)),
              ...SeedData.products.map(
                (String p) => CheckboxListTile(
                  value: _products.contains(p),
                  title: Text(p),
                  onChanged: (bool? v) => setState(() {
                    if (v == true) {
                      _products.add(p);
                    } else {
                      _products.remove(p);
                    }
                  }),
                ),
              ),
              TextFormField(
                controller: _samples,
                decoration: const InputDecoration(
                  labelText: 'Samples given',
                  hintText: 'e.g. CardioPlus 10mg x 5',
                ),
              ),
              const SizedBox(height: 16),
              TextFormField(
                controller: _feedback,
                decoration: const InputDecoration(
                  labelText: 'Doctor feedback',
                  hintText: 'What did the doctor say?',
                ),
                maxLines: 3,
              ),
              const SizedBox(height: 16),
              DropdownButtonFormField<String>(
                value: _outcome,
                decoration: const InputDecoration(labelText: 'Outcome'),
                items: const <String>[
                  'Productive',
                  'Follow-up needed',
                  'Not interested',
                  'Doctor not met'
                ]
                    .map((String o) =>
                        DropdownMenuItem<String>(value: o, child: Text(o)))
                    .toList(),
                onChanged: (String? v) =>
                    setState(() => _outcome = v ?? 'Productive'),
              ),
              const SizedBox(height: 16),
              ListTile(
                contentPadding: EdgeInsets.zero,
                title: const Text('Next follow-up date'),
                subtitle: Text(
                    _followUp == null ? 'Not set' : formatDate(_followUp!)),
                trailing: TextButton(
                  onPressed: () async {
                    final DateTime? picked = await showDatePicker(
                      context: context,
                      initialDate: DateTime.now().add(const Duration(days: 7)),
                      firstDate: DateTime.now(),
                      lastDate: DateTime.now().add(const Duration(days: 90)),
                    );
                    if (picked != null) setState(() => _followUp = picked);
                  },
                  child: const Text('Choose'),
                ),
              ),
              const SizedBox(height: 16),
              ElevatedButton(
                onPressed: state.loading ? null : () => _submitDcr(visit),
                child: const Text('Submit DCR'),
              ),
              const SizedBox(height: 8),
              const Text(
                'The DCR is saved on this phone first and synced in the background. '
                'It is never shown as Verified until the server judges the visit.',
                style: TextStyle(fontSize: 12, color: AppTheme.muted),
                textAlign: TextAlign.center,
              ),
            ],
          ),
        ),
      ),
    );
  }

  Future<void> _requestReview(BuildContext context, Visit visit) async {
    final bool ok = await context.read<AppState>().requestVisitReview(
          visit,
          'GPS/geofence check failed repeatedly at the clinic.',
        );
    if (context.mounted) {
      showAppSnack(
        context,
        ok
            ? 'Review requested — your manager will see this visit as Flagged.'
            : 'Could not send the request.',
        isError: !ok,
      );
    }
  }

  Future<void> _requestReviewForEntry(
      BuildContext context, TourPlanEntry entry) async {
    final bool ok = await context.read<AppState>().requestReviewForPlanned(
          entry,
          'GPS/geofence check failed repeatedly at the clinic. Please review.',
        );
    if (context.mounted) {
      showAppSnack(
        context,
        ok
            ? 'Review requested — the visit is recorded as Flagged for your manager. Your work is not blocked.'
            : 'Could not send the request.',
        isError: !ok,
      );
      if (ok) setState(() => _failures = 0);
    }
  }
}
