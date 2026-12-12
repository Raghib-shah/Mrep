import 'package:http/http.dart' as http;

/// Web has no dart:io HttpClient; the browser enforces TLS itself and
/// pinning is not available. Mobile (the shipping target) uses the IO
/// implementation.
http.Client? createPinnedHttpClient({
  required String pin,
  required String apiHost,
}) =>
    null;
