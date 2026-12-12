import 'dart:io';

import 'package:http/http.dart' as http;
import 'package:http/io_client.dart';

import 'cert_pinning.dart';

/// IOClient whose TLS validation accepts ONLY the pinned SPKI for the
/// API host (audit M8).
///
/// Dart's badCertificateCallback fires only when platform validation
/// fails, so a SecurityContext with NO trusted roots is used: every
/// certificate then reaches the callback, and only an exact pin match
/// for the API host is accepted. Any other host, a missing/unparseable
/// SPKI, or a pin mismatch fails the connection.
http.Client? createPinnedHttpClient({
  required String pin,
  required String apiHost,
}) {
  if (parseCertPin(pin) == null) return null;
  final HttpClient inner = HttpClient(
    context: SecurityContext(withTrustedRoots: false),
  );
  inner.badCertificateCallback =
      (X509Certificate cert, String host, int port) => pinDecision(
            configuredPin: pin,
            host: host,
            apiHost: apiHost,
            certSpkiSha256: spkiSha256Sync(cert.der),
          );
  return IOClient(inner);
}
