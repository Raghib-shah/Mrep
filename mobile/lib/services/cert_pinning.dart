import 'dart:convert';

import 'package:cryptography/cryptography.dart';

/// SSL pinning (audit M8), config-gated.
///
/// Enable at build time with the API server's SPKI SHA-256 pin:
///   flutter build apk --dart-define=API_CERT_SHA256=<pin>
/// where <pin> is base64 (44 chars, the usual `openssl` SPKI pin format)
/// or hex (64 chars) of SHA-256(SubjectPublicKeyInfo DER). Get it with:
///   openssl s_client -connect api.example.com:443 -servername api.example.com </dev/null 2>/dev/null \
///     | openssl x509 -pubkey -noout \
///     | openssl pkey -pubin -outform der \
///     | openssl dgst -sha256 -binary | openssl enc -base64
///
/// When the define is unset/empty, behaviour is exactly as before
/// (platform CA validation, debug/demo friendly). When set, the HTTP
/// client only accepts a certificate for the API host whose SPKI hash
/// equals the pin — see pinned_http_client*.dart. Note the Dart
/// implementation accepts on pin match alone (no expiry/hostname check
/// beyond the API host): an exact SPKI pin is the stronger check, but a
/// leaked server key + expired cert would still pass until the pin is
/// rotated in a new build.

/// Parses a base64 or hex pin into 32 bytes; null when unset/invalid.
List<int>? parseCertPin(String pin) {
  final String trimmed = pin.trim();
  if (trimmed.isEmpty) return null;
  if (RegExp(r'^[0-9a-fA-F]{64}$').hasMatch(trimmed)) {
    return <int>[
      for (int i = 0; i < 64; i += 2)
        int.parse(trimmed.substring(i, i + 2), radix: 16),
    ];
  }
  try {
    final List<int> decoded = base64Decode(trimmed);
    return decoded.length == 32 ? decoded : null;
  } catch (_) {
    return null;
  }
}

/// Extracts the raw SubjectPublicKeyInfo TLV from an X.509 certificate
/// DER. Certificate ::= SEQUENCE { tbsCertificate SEQUENCE { [0] version
/// OPTIONAL, serial, signature, issuer, validity, subject,
/// subjectPublicKeyInfo, ... }, ... }. Returns null on malformed input.
List<int>? extractSubjectPublicKeyInfo(List<int> certDer) {
  try {
    final _Tlv cert = _readTlv(certDer, 0);
    if (cert.tag != 0x30) return null;
    final _Tlv tbs = _readTlv(certDer, cert.contentStart);
    if (tbs.tag != 0x30) return null;
    int offset = tbs.contentStart;
    // Optional [0] EXPLICIT version.
    _Tlv field = _readTlv(certDer, offset);
    if (field.tag == 0xA0) {
      offset = field.end;
      field = _readTlv(certDer, offset);
    }
    // serial, signature, issuer, validity, subject — skip 5 fields.
    for (int i = 0; i < 5; i++) {
      offset = field.end;
      field = _readTlv(certDer, offset);
    }
    if (field.tag != 0x30) return null; // SPKI is a SEQUENCE
    return certDer.sublist(field.start, field.end);
  } catch (_) {
    return null;
  }
}

class _Tlv {
  const _Tlv(this.tag, this.start, this.contentStart, this.end);

  final int tag;
  final int start;
  final int contentStart;
  final int end;
}

_Tlv _readTlv(List<int> der, int offset) {
  if (offset + 2 > der.length) throw const FormatException('short DER');
  final int tag = der[offset];
  int cursor = offset + 1;
  // Multi-byte tags do not occur in the certificate header fields we walk.
  int length = der[cursor++];
  if (length & 0x80 != 0) {
    final int lengthBytes = length & 0x7F;
    if (lengthBytes == 0 ||
        lengthBytes > 4 ||
        cursor + lengthBytes > der.length) {
      throw const FormatException('bad DER length');
    }
    length = 0;
    for (int i = 0; i < lengthBytes; i++) {
      length = (length << 8) | der[cursor++];
    }
  }
  final int end = cursor + length;
  if (end > der.length) throw const FormatException('DER overrun');
  return _Tlv(tag, offset, cursor, end);
}

/// True when [certDer]'s SPKI SHA-256 equals [pinBytes].
Future<bool> certMatchesPin(List<int> certDer, List<int> pinBytes) async {
  final List<int>? spki = extractSubjectPublicKeyInfo(certDer);
  if (spki == null) return false;
  final Hash hash = await Sha256().hash(spki);
  return constantTimeBytesEqual(hash.bytes, pinBytes);
}

/// Synchronous SPKI SHA-256 of a certificate (for the sync
/// badCertificateCallback). Null when the DER cannot be parsed.
List<int>? spkiSha256Sync(List<int> certDer) {
  final List<int>? spki = extractSubjectPublicKeyInfo(certDer);
  if (spki == null) return null;
  return Sha256().toSync().hashSync(spki).bytes;
}

bool constantTimeBytesEqual(List<int> a, List<int> b) {
  if (a.length != b.length) return false;
  int diff = 0;
  for (int i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff == 0;
}

/// Synchronous pin decision used by the HTTP client callback, where the
/// SPKI hash must be computed inline. [spkiSha256] is injected so the
/// decision logic is unit-testable without a real certificate.
bool pinDecision({
  required String? configuredPin,
  required String host,
  required String apiHost,
  required List<int>? certSpkiSha256,
}) {
  final List<int>? pin =
      configuredPin == null ? null : parseCertPin(configuredPin);
  if (pin == null) return true; // pinning not configured: platform rules
  if (host != apiHost) return false;
  if (certSpkiSha256 == null) return false;
  return constantTimeBytesEqual(certSpkiSha256, pin);
}
