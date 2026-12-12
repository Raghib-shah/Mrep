/// Pure-Dart validators — unit-testable without Flutter.
String? validateLoginId(String? value) {
  if (value == null || value.trim().isEmpty) {
    return 'Login ID is required';
  }
  if (value.trim().length < 3) {
    return 'Login ID must be at least 3 characters';
  }
  return null;
}

String? validatePassword(String? value) {
  if (value == null || value.isEmpty) return 'Password is required';
  if (value.length < 6) return 'Password must be at least 6 characters';
  return null;
}

String? validateNewPassword(String? value) {
  if (value == null || value.isEmpty) return 'New password is required';
  if (value.length < 8) return 'Password must be at least 8 characters';
  if (!RegExp(r'[A-Z]').hasMatch(value)) {
    return 'Password must contain an uppercase letter';
  }
  if (!RegExp(r'[a-z]').hasMatch(value)) {
    return 'Password must contain a lowercase letter';
  }
  if (!RegExp(r'[0-9]').hasMatch(value)) return 'Password must contain a digit';
  return null;
}

String? validateDcrSummary(String? value) {
  if (value == null || value.trim().isEmpty) {
    return 'Discussion summary is required';
  }
  if (value.trim().length < 10) {
    return 'Please write at least a short summary (10 characters)';
  }
  return null;
}

String? validateRequired(String? value, String fieldName) {
  if (value == null || value.trim().isEmpty) return '$fieldName is required';
  return null;
}

/// Duty-window / grace maths (SRS §9.2, OPS-3/OPS-5). Pure functions.
///
/// Duty window is Mon-Sat 09:00-18:00 Asia/Karachi, Sunday off, grace 30 min.
/// [nowLocal] must already be in the company timezone.
({bool inWindow, bool inGrace, bool isLate, bool isEarly, String message})
    dutyStatus({
  required DateTime nowLocal,
  String dutyStart = '09:00',
  String dutyEnd = '18:00',
  int graceMinutes = 30,
}) {
  if (nowLocal.weekday == DateTime.sunday) {
    return (
      inWindow: false,
      inGrace: false,
      isLate: false,
      isEarly: false,
      message: 'Sunday is a non-working day.',
    );
  }
  final (int, int) startParts = _parseHm(dutyStart);
  final (int, int) endParts = _parseHm(dutyEnd);
  final DateTime start = DateTime(
    nowLocal.year,
    nowLocal.month,
    nowLocal.day,
    startParts.$1,
    startParts.$2,
  );
  final DateTime end = DateTime(
    nowLocal.year,
    nowLocal.month,
    nowLocal.day,
    endParts.$1,
    endParts.$2,
  );
  final DateTime graceStart = start.subtract(Duration(minutes: graceMinutes));
  final DateTime graceEnd = end.add(Duration(minutes: graceMinutes));
  final bool inWindow = !nowLocal.isBefore(start) && !nowLocal.isAfter(end);
  final bool inGrace =
      !nowLocal.isBefore(graceStart) && !nowLocal.isAfter(graceEnd);
  final bool isLate = nowLocal.isAfter(start);
  final bool isEarly = nowLocal.isBefore(end);
  final String message;
  if (inWindow) {
    message = isLate
        ? 'You are starting late (after $dutyStart). This will be recorded.'
        : 'Within duty window $dutyStart-$dutyEnd.';
  } else if (inGrace) {
    message = nowLocal.isBefore(start)
        ? 'Before duty window — within the $graceMinutes-minute grace period.'
        : 'After duty window — within the $graceMinutes-minute grace period.';
  } else {
    message = 'Outside the duty window ($dutyStart-$dutyEnd) plus '
        '$graceMinutes min grace. A visit now needs a reason and is Flagged.';
  }
  return (
    inWindow: inWindow,
    inGrace: inGrace,
    isLate: isLate,
    isEarly: isEarly,
    message: message,
  );
}

(int, int) _parseHm(String hm) {
  final List<String> parts = hm.split(':');
  return (int.parse(parts[0]), int.parse(parts[1]));
}

/// Formats a [Duration] as MM:SS for the prominent visit timer.
String formatTimer(Duration duration) {
  final int totalSeconds = duration.inSeconds;
  final int minutes = totalSeconds ~/ 60;
  final int seconds = totalSeconds % 60;
  return '${minutes.toString().padLeft(2, '0')}:${seconds.toString().padLeft(2, '0')}';
}

String formatClock(DateTime dt) =>
    '${dt.hour.toString().padLeft(2, '0')}:${dt.minute.toString().padLeft(2, '0')}';

String formatDate(DateTime dt) =>
    '${dt.day.toString().padLeft(2, '0')} ${_monthName(dt.month)} ${dt.year}';

String _monthName(int month) => const <String>[
      'Jan',
      'Feb',
      'Mar',
      'Apr',
      'May',
      'Jun',
      'Jul',
      'Aug',
      'Sep',
      'Oct',
      'Nov',
      'Dec',
    ][month - 1];

/// Returns the first element or null when empty.
/// (Defined here so the code does not depend on the Dart SDK version
/// shipping `Iterable.firstOrNull` in dart:core; a core member, when
/// present, takes precedence over this extension.)
extension FirstOrNullExtension<E> on Iterable<E> {
  E? get firstOrNull => isEmpty ? null : first;
}
