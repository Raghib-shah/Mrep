import 'dart:convert';

import 'device_trust.dart';
import 'p256.dart';

export 'device_trust.dart' show spkiBase64FromPoint;
import 'secure_store.dart';

/// Device-signature protocol v1 (fixed cross-client contract; the backend
/// implements the identical reconstruction):
///
/// * Signed payloads carry `deviceSignature` (base64 raw ECDSA r||s,
///   64 bytes), `signatureVersion: 1`, `signedAt` (ISO-8601 UTC) and
///   `sequence` (positive, strictly monotonic per device). The legacy
///   `signature` field mirrors `deviceSignature`.
/// * Canonical signed bytes are UTF-8 `mrep-v1\n<KIND>\n<canonical-json>`.
/// * Canonical JSON recursively sorts object keys, includes explicit
///   nulls, omits only absent fields, preserves array order, and excludes
///   ONLY the top-level `deviceSignature`/`signature` fields.
///   `signedAt`/`sequence`/`signatureVersion` ARE included.
/// * Numbers canonicalise as in JS: finite integral numbers print as
///   integers (24.0 -> `24`); other values use the shortest round-trip
///   representation (Dart and JS agree for normal GPS magnitudes).
///
/// Kinds: attendance.start-day, attendance.end-day, visit.start,
/// visit.end, visit.dcr, visit.request-review, visit.planned-review,
/// clinic.request, and for outbox replay sync.attendance.<type>,
/// sync.visit.<type>, sync.dcr, sync.tracking. Outbox rows are signed at
/// capture/enqueue with the kind they will be replayed as; a merged
/// (start+end) payload is re-signed as the complete merged payload. Live
/// calls send exactly the signed payload fields so the server
/// reconstruction matches byte for byte.
class PayloadKind {
  const PayloadKind._();

  static const String attendanceStartDay = 'attendance.start-day';
  static const String attendanceEndDay = 'attendance.end-day';
  static const String visitStart = 'visit.start';
  static const String visitEnd = 'visit.end';
  static const String visitDcr = 'visit.dcr';
  static const String visitRequestReview = 'visit.request-review';
  static const String visitPlannedReview = 'visit.planned-review';
  static const String clinicRequest = 'clinic.request';
  static const String leaveRequest = 'leave.request';

  /// The kind an outbox row of [outboxKind] is replayed as via POST /sync.
  /// Clinic / planned-review / visit-review rows are replayed through
  /// their live endpoints instead, so they keep their live kind.
  static String syncKindFor(String outboxKind, Map<String, dynamic> payload) {
    switch (outboxKind) {
      case 'attendance':
        return 'sync.attendance.${payload['type'] ?? 'attendance'}';
      case 'visit':
        if (payload['type'] == 'request-review') return visitPlannedReview;
        return 'sync.visit.${payload['type'] ?? 'visit'}';
      case 'dcr':
        return 'sync.dcr';
      case 'tracking':
        return 'sync.tracking';
      case 'clinic_request':
        return clinicRequest;
      case 'visit_review':
        return visitRequestReview;
      case 'leave_request':
        return leaveRequest;
      default:
        return 'sync.$outboxKind';
    }
  }
}

/// Canonical JSON encoding per the protocol above.
String canonicalJson(Object? value) {
  final StringBuffer out = StringBuffer();
  _writeCanonical(value, out, topLevel: false);
  return out.toString();
}

void _writeCanonical(Object? value, StringBuffer out,
    {required bool topLevel}) {
  if (value == null) {
    out.write('null');
  } else if (value is bool) {
    out.write(value ? 'true' : 'false');
  } else if (value is int) {
    out.write(value.toString());
  } else if (value is double) {
    out.write(_canonicalNumber(value));
  } else if (value is num) {
    out.write(_canonicalNumber(value.toDouble()));
  } else if (value is String) {
    // jsonEncode matches JS JSON.stringify string escaping for the
    // strings this app sends (ids, ISO times, free text).
    out.write(jsonEncode(value));
  } else if (value is List) {
    out.write('[');
    for (int i = 0; i < value.length; i++) {
      if (i > 0) out.write(',');
      _writeCanonical(value[i], out, topLevel: false);
    }
    out.write(']');
  } else if (value is Map) {
    final List<String> keys = value.keys
        .map((Object? k) => k.toString())
        .where((String k) =>
            !topLevel || (k != 'deviceSignature' && k != 'signature'))
        .toList()
      ..sort();
    out.write('{');
    for (int i = 0; i < keys.length; i++) {
      if (i > 0) out.write(',');
      out.write(jsonEncode(keys[i]));
      out.write(':');
      _writeCanonical(value[keys[i]], out, topLevel: false);
    }
    out.write('}');
  } else {
    throw ArgumentError('Not canonicalisable: ${value.runtimeType}');
  }
}

String _canonicalNumber(double value) {
  if (!value.isFinite) {
    throw ArgumentError('Non-finite number cannot be signed: $value');
  }
  // JS: String(24.0) === "24"; String(-0) === "0".
  if (value == value.truncateToDouble() && value.abs() < 9007199254740992) {
    return value.toInt().toString();
  }
  // Shortest round-trip. Dart prints e.g. 24.81305 and 1e-7 the same way
  // JS does for the magnitudes GPS/accuracy values take.
  return value.toString();
}

/// The exact bytes that get signed for [kind] + [payload].
List<int> canonicalSignedBytes(String kind, Map<String, dynamic> payload) {
  final StringBuffer out = StringBuffer('mrep-v1\n$kind\n');
  _writeCanonical(payload, out, topLevel: true);
  return utf8.encode(out.toString());
}

/// Signs payloads with the device key, stamping signedAt + a persistent
/// monotonic sequence. The sequence counter lives in secure storage so it
/// survives restarts and logout (it is device state, not session state);
/// a replayed/rolled-back sequence is for the server to reject.
class PayloadSigner {
  PayloadSigner({
    required DeviceKeyService deviceKeys,
    required SecureStore secureStore,
    DateTime Function()? clock,
  })  : _deviceKeys = deviceKeys,
        _store = secureStore,
        _clock = clock ?? (() => DateTime.now().toUtc());

  final DeviceKeyService _deviceKeys;
  final SecureStore _store;
  final DateTime Function() _clock;

  static const String _kSequence = 'mrep.signing.sequence';

  int? _sequence;
  Future<void> _chain = Future<void>.value();

  Future<int> _nextSequence() {
    // Serialise increments so concurrent signings never reuse a sequence.
    final Future<int> result = _chain.then((_) async {
      _sequence ??= int.tryParse(await _store.read(_kSequence) ?? '') ?? 0;
      _sequence = _sequence! + 1;
      await _store.write(_kSequence, _sequence.toString());
      return _sequence!;
    });
    _chain = result.then((_) {}, onError: (_) {});
    return result;
  }

  /// Returns a NEW map: [payload] plus signatureVersion/signedAt/sequence
  /// and deviceSignature (mirrored into legacy `signature`). Any stale
  /// signature fields in [payload] are replaced (merged payloads are
  /// re-signed as a whole).
  Future<Map<String, dynamic>> signPayload(
    String kind,
    Map<String, dynamic> payload,
  ) async {
    final Map<String, dynamic> stamped = Map<String, dynamic>.from(payload)
      ..remove('deviceSignature')
      ..remove('signature')
      ..['signatureVersion'] = 1
      ..['signedAt'] = _clock().toUtc().toIso8601String()
      ..['sequence'] = await _nextSequence();
    final String signature =
        await _deviceKeys.signBytes(canonicalSignedBytes(kind, stamped));
    stamped['deviceSignature'] = signature;
    stamped['signature'] = signature;
    return stamped;
  }
}

/// Verifies a signed payload against a base64 SPKI P-256 public key.
/// Used by tests (tamper detection); the server does the same check.
Future<bool> verifySignedPayload({
  required String kind,
  required Map<String, dynamic> payload,
  required String publicKeySpkiBase64,
}) async {
  final Object? sig = payload['deviceSignature'];
  if (sig is! String || sig.isEmpty) return false;
  final List<int> spki = base64Decode(publicKeySpkiBase64);
  // SPKI for P-256 ends with 0x04 || x(32) || y(32).
  if (spki.length < 65 || spki[spki.length - 65] != 0x04) return false;
  return P256.verify(
    x: spki.sublist(spki.length - 64, spki.length - 32),
    y: spki.sublist(spki.length - 32),
    message: canonicalSignedBytes(kind, payload),
    signature: base64Decode(sig),
  );
}
