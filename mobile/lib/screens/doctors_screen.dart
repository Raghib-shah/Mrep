import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:uuid/uuid.dart';

import '../config/theme.dart';
import '../models/models.dart';
import '../services/geolocator_location_service.dart';
import '../services/location_service.dart';
import '../state/app_state.dart';
import '../utils/validators.dart';
import '../widgets/app_widgets.dart';

/// Doctors (SRS §7): list + detail + request new doctor/clinic + pin location.
class DoctorsScreen extends StatelessWidget {
  const DoctorsScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final AppState state = context.watch<AppState>();
    if (state.loading && state.doctors.isEmpty) return const LoadingState();
    if (state.doctors.isEmpty) {
      return EmptyState(
        icon: Icons.local_hospital_outlined,
        message:
            'No doctors yet. Ask your manager to assign doctors, or request a new one below.',
        actionLabel: 'Request new doctor',
        onAction: () => Navigator.of(context).push(
          MaterialPageRoute<void>(builder: (_) => const RequestDoctorScreen()),
        ),
      );
    }
    return ListView(
      padding: const EdgeInsets.all(16),
      children: <Widget>[
        ...state.doctors.map(
          (Doctor d) => Card(
            child: ListTile(
              leading: CircleAvatar(
                backgroundColor:
                    d.doctorClass == 'A' ? AppTheme.navy : AppTheme.teal,
                child: Text(d.doctorClass,
                    style: const TextStyle(
                        color: Colors.white, fontWeight: FontWeight.w700)),
              ),
              title: Text(d.name,
                  style: const TextStyle(fontWeight: FontWeight.w600)),
              subtitle: Text(
                  '${d.specialization} · Class ${d.doctorClass}\n${d.clinic.name}'),
              isThreeLine: true,
              trailing: Text(
                '${d.visitFrequencyPerMonth}x/mo',
                style: const TextStyle(color: AppTheme.muted, fontSize: 12),
              ),
              onTap: () => Navigator.of(context).push(
                MaterialPageRoute<void>(
                    builder: (_) => DoctorDetailScreen(doctor: d)),
              ),
            ),
          ),
        ),
        const SizedBox(height: 8),
        OutlinedButton.icon(
          onPressed: () => Navigator.of(context).push(
            MaterialPageRoute<void>(
                builder: (_) => const RequestDoctorScreen()),
          ),
          icon: const Icon(Icons.add),
          label: const Text('Request new doctor / clinic'),
        ),
      ],
    );
  }
}

class DoctorDetailScreen extends StatelessWidget {
  const DoctorDetailScreen({required this.doctor, super.key});

  final Doctor doctor;

  @override
  Widget build(BuildContext context) {
    final AppState state = context.watch<AppState>();
    final List<Visit> history =
        state.visits.where((Visit v) => v.doctor.id == doctor.id).toList();
    return Scaffold(
      appBar: AppBar(title: Text(doctor.name)),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: <Widget>[
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: <Widget>[
                  Text(doctor.specialization,
                      style: const TextStyle(
                          fontSize: 16, fontWeight: FontWeight.w700)),
                  Text(
                      'Class ${doctor.doctorClass} · ${doctor.visitFrequencyPerMonth} visit(s) per month'),
                  const SizedBox(height: 12),
                  const Text('Clinic',
                      style: TextStyle(fontWeight: FontWeight.w700)),
                  Text(doctor.clinic.name),
                  Text(doctor.clinic.address,
                      style: const TextStyle(color: AppTheme.muted)),
                  Text(
                    'GPS ${doctor.clinic.latitude}, ${doctor.clinic.longitude} · '
                    'Geofence ${doctor.clinic.radiusM} m · ${doctor.clinic.visitingHours} (${doctor.clinic.workingDays})',
                    style: const TextStyle(color: AppTheme.muted, fontSize: 12),
                  ),
                  const SizedBox(height: 8),
                  Text('Status: ${doctor.status}'),
                ],
              ),
            ),
          ),
          const SectionTitle('Visit history'),
          if (history.isEmpty)
            const EmptyState(
                icon: Icons.history, message: 'No visits to this doctor yet.')
          else
            ...history.map(
              (Visit v) => Card(
                child: ListTile(
                  title: Text(formatDate(v.startedAtUtc.toLocal())),
                  subtitle: Text(
                    '${v.duration != null ? '${v.duration!.inMinutes} min' : 'In progress'}'
                    '${v.distanceM != null ? ' · ${v.distanceM!.round()} m from clinic' : ''}',
                  ),
                  trailing: StatusChip(status: v.status),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

/// Request a new doctor/clinic + pin location (SRS §7.3/§7.4, LOC-1..LOC-3).
/// The MR stands at the clinic and taps Pin Location; the request goes to
/// the manager as Pending. Only an approved location can enter a tour plan.
class RequestDoctorScreen extends StatefulWidget {
  const RequestDoctorScreen({super.key});

  @override
  State<RequestDoctorScreen> createState() => _RequestDoctorScreenState();
}

class _RequestDoctorScreenState extends State<RequestDoctorScreen> {
  final GlobalKey<FormState> _key = GlobalKey<FormState>();
  final TextEditingController _doctor = TextEditingController();
  final TextEditingController _spec = TextEditingController();
  final TextEditingController _clinic = TextEditingController();
  final TextEditingController _address = TextEditingController();
  final TextEditingController _hours =
      TextEditingController(text: '09:00-18:00');
  String _doctorClass = 'B';
  GpsReading? _pin;
  List<GpsReading>? _pinReadings;
  bool _pinning = false;

  @override
  void dispose() {
    _doctor.dispose();
    _spec.dispose();
    _clinic.dispose();
    _address.dispose();
    _hours.dispose();
    super.dispose();
  }

  Future<void> _pinLocation() async {
    setState(() => _pinning = true);
    // 15-second pinning capture (LOC-1): several readings, keep the best.
    // M13 fix: live mode uses REAL device GPS (demo mode: simulated at the
    // clinic, demo data only). A failed capture leaves no pin — the request
    // cannot be sent with a fabricated location.
    try {
      final List<GpsReading> readings = await context
          .read<AppState>()
          .locationService()
          .captureBurst(captureSeconds: 15);
      final GpsReading best = bestReading(readings);
      if (!mounted) return;
      setState(() {
        _pin = best;
        _pinReadings = readings;
        _pinning = false;
      });
      showAppSnack(
        context,
        'Location pinned at ${best.latitude.toStringAsFixed(5)}, ${best.longitude.toStringAsFixed(5)} '
        '(accuracy ${best.accuracyM.round()} m).',
      );
    } on GpsException catch (e) {
      if (!mounted) return;
      setState(() => _pinning = false);
      showAppSnack(context, e.message, isError: true);
    }
  }

  Future<void> _submit() async {
    if (!_key.currentState!.validate()) return;
    if (_pin == null) {
      showAppSnack(context,
          'Pin the location first — stand at the clinic and tap Pin Location.',
          isError: true);
      return;
    }
    final ClinicRequest request = ClinicRequest(
      clientId: const Uuid().v4(),
      doctorName: _doctor.text.trim(),
      specialization: _spec.text.trim(),
      doctorClass: _doctorClass,
      clinicName: _clinic.text.trim(),
      address: _address.text.trim(),
      latitude: _pin!.latitude,
      longitude: _pin!.longitude,
      visitingHours: _hours.text.trim(),
    );
    final bool ok = await context.read<AppState>().requestClinic(
          request,
          readings: _pinReadings,
        );
    if (!mounted) return;
    showAppSnack(
      context,
      ok
          ? 'Request sent to your manager as Pending. Only an approved location can enter your tour plan.'
          : 'Could not send the request.',
      isError: !ok,
    );
    if (ok) Navigator.of(context).pop();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('Request new doctor')),
        body: SingleChildScrollView(
          padding: const EdgeInsets.all(16),
          child: Form(
            key: _key,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: <Widget>[
                const Text(
                  'Stand at the clinic when you pin the location. Your manager sees the map pin, '
                  'the address and your phone integrity result before approving.',
                  style: TextStyle(color: AppTheme.muted, height: 1.5),
                ),
                const SizedBox(height: 16),
                TextFormField(
                    controller: _doctor,
                    decoration: const InputDecoration(labelText: 'Doctor name'),
                    validator: (String? v) =>
                        validateRequired(v, 'Doctor name')),
                const SizedBox(height: 12),
                TextFormField(
                    controller: _spec,
                    decoration:
                        const InputDecoration(labelText: 'Specialization'),
                    validator: (String? v) =>
                        validateRequired(v, 'Specialization')),
                const SizedBox(height: 12),
                DropdownButtonFormField<String>(
                  value: _doctorClass,
                  decoration: const InputDecoration(labelText: 'Doctor class'),
                  items: const <String>['A', 'B', 'C']
                      .map((String c) => DropdownMenuItem<String>(
                          value: c, child: Text('Class $c')))
                      .toList(),
                  onChanged: (String? v) =>
                      setState(() => _doctorClass = v ?? 'B'),
                ),
                const SizedBox(height: 12),
                TextFormField(
                    controller: _clinic,
                    decoration: const InputDecoration(
                        labelText: 'Clinic / hospital name'),
                    validator: (String? v) =>
                        validateRequired(v, 'Clinic name')),
                const SizedBox(height: 12),
                TextFormField(
                    controller: _address,
                    decoration:
                        const InputDecoration(labelText: 'Full address'),
                    validator: (String? v) => validateRequired(v, 'Address')),
                const SizedBox(height: 12),
                TextFormField(
                    controller: _hours,
                    decoration: const InputDecoration(
                        labelText: 'Visiting hours',
                        hintText: '09:00-18:00 — may run past midnight')),
                const SizedBox(height: 16),
                Card(
                  child: ListTile(
                    leading: const Icon(Icons.location_on_outlined,
                        color: AppTheme.teal),
                    title: const Text('Pin location',
                        style: TextStyle(fontWeight: FontWeight.w700)),
                    subtitle: Text(_pin == null
                        ? 'No pin yet — 15-second GPS capture, best reading kept.'
                        : 'Pinned: ${_pin!.latitude.toStringAsFixed(5)}, ${_pin!.longitude.toStringAsFixed(5)} (accuracy ${_pin!.accuracyM.round()} m)'),
                    trailing: _pinning
                        ? const SizedBox(
                            width: 20,
                            height: 20,
                            child: CircularProgressIndicator(strokeWidth: 2))
                        : TextButton(
                            onPressed: _pinLocation,
                            child: const Text('Pin Location')),
                  ),
                ),
                const SizedBox(height: 16),
                ElevatedButton(
                    onPressed: _submit,
                    child: const Text('Send request to manager')),
              ],
            ),
          ),
        ),
      );
}
