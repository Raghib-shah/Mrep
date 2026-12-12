import 'package:http/http.dart' as http;

import 'pinned_http_client_stub.dart'
    if (dart.library.io) 'pinned_http_client_io.dart' as impl;

/// Returns an HTTP client enforcing the SPKI pin, or null when pinning
/// is not configured / not supported on this platform (caller then uses
/// a plain client with platform CA validation).
http.Client? createPinnedHttpClient({
  required String pin,
  required String apiHost,
}) =>
    impl.createPinnedHttpClient(pin: pin, apiHost: apiHost);
