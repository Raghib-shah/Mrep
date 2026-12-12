import 'dart:io' show Platform;

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:safe_device/safe_device.dart';

/// HARDENING (2026-12-12) — code-only device integrity signals.
///
/// Everything here is a client-side tripwire, never proof: code running
/// on a phone the attacker controls can be lied to. A rooted device that
/// hides root (Magisk + Shamiko/Zygisk denylist), a repackaged app that
/// also removes these checks, or a kernel-level GPS spoofer can evade
/// every signal in this file. The only real fix for those is Play
/// Integrity (Android) / App Attest (iOS) verified server-side, which
/// needs paid developer accounts and is still outstanding. What this
/// DOES stop: casual root/jailbreak, emulators, common hooking tools,
/// an app re-signed with a different key, and (via the network
/// cross-check in models.dart) naive GPS spoofing.
///
/// Signals:
///  * rooted / jailbroken, emulator, developer mode, USB debugging —
///    via the maintained `safe_device` package (1.4.1);
///  * signing-certificate SHA-256, debugger attached, Frida/Xposed/
///    LSPosed traces, and the Android NETWORK_PROVIDER position — via
///    our own `mrep/security` platform channel (MainActivity.kt).
///    iOS has no equivalent self-signature check and no separate
///    network provider exposed this way, so those return null there
///    and never block on absence alone.

/// Expected signing-certificate SHA-256 (hex, no separators, any case).
///
/// Default is this workspace's DEBUG keystore hash so the debug APK we
/// ship passes its own check. For a release build you MUST pass the
/// release keystore's hash, e.g.:
///
///   keytool -list -v -keystore release.jks -alias <alias>   # copy SHA256
///   flutter build apk --release --obfuscate \
///     --split-debug-info=build/symbols \
///     --dart-define=EXPECTED_SIGNING_SHA256=<sha256-hex-no-colons> \
///     --dart-define=DEMO_MODE=false \
///     --dart-define=API_URL=https://your-server/api/v1
///
/// A comma-separated list is accepted (e.g. debug,release during a
/// transition). Anyone building on another machine gets a different
/// debug keystore — their debug build will (correctly) fail this check
/// until they pass their own hash the same way.
const String kExpectedSigningSha256 = String.fromEnvironment(
  'EXPECTED_SIGNING_SHA256',
  defaultValue:
      '18831267be11dc53df20ed23c1b11994401491179a6e3b4c8aaebf4668e690a7',
);

/// One snapshot of device-integrity signals. Nullables mean "could not
/// determine on this platform" and must never block by themselves.
class DeviceHardeningSignals {
  const DeviceHardeningSignals({
    this.rootedOrJailbroken = false,
    this.emulator = false,
    this.developerMode = false,
    this.usbDebugging = false,
    this.debuggerAttached = false,
    this.hookDetected = false,
    this.hookDetails = '',
    this.signatureSha256,
  });

  final bool rootedOrJailbroken;
  final bool emulator;
  final bool developerMode;
  final bool usbDebugging;
  final bool debuggerAttached;
  final bool hookDetected;
  final String hookDetails;

  /// Lowercase hex SHA-256 of the signing certificate, or null when the
  /// platform cannot provide it (iOS / desktop / tests).
  final String? signatureSha256;

  static const DeviceHardeningSignals clean = DeviceHardeningSignals();

  /// True when a signature was obtained AND it matches none of the
  /// expected hashes. No signature (null) is not a mismatch.
  bool get signatureMismatch {
    final String? actual = signatureSha256;
    if (actual == null || actual.isEmpty) return false;
    final String norm =
        actual.replaceAll(RegExp(r'[^0-9a-fA-F]'), '').toLowerCase();
    return !kExpectedSigningSha256
        .split(',')
        .map((String h) =>
            h.replaceAll(RegExp(r'[^0-9a-fA-F]'), '').toLowerCase())
        .contains(norm);
  }
}

/// Independent cell/Wi-Fi position (Android NETWORK_PROVIDER).
class NetworkPosition {
  const NetworkPosition({
    required this.latitude,
    required this.longitude,
    this.accuracyM,
    this.timestampUtc,
    this.mockLocation,
  });

  final double latitude;
  final double longitude;
  final double? accuracyM;
  final DateTime? timestampUtc;
  final bool? mockLocation;
}

/// Seam so tests inject fakes without platform channels.
abstract class DeviceHardeningService {
  Future<DeviceHardeningSignals> check();

  /// Best-effort network-provider position; null when unavailable.
  /// Never throws — absence must not block (indoors it is often absent).
  Future<NetworkPosition?> networkPosition();
}

/// Production implementation: safe_device + `mrep/security` channel.
class SafeDeviceHardeningService implements DeviceHardeningService {
  SafeDeviceHardeningService({MethodChannel? channel})
      : _channel = channel ?? const MethodChannel('mrep/security');

  final MethodChannel _channel;

  bool get _isMobile => !kIsWeb && (Platform.isAndroid || Platform.isIOS);

  @override
  Future<DeviceHardeningSignals> check() async {
    if (!_isMobile) {
      // Desktop / test host: no meaningful signals; never block.
      return DeviceHardeningSignals.clean;
    }
    bool rooted = false;
    bool emulator = false;
    bool devMode = false;
    bool usbDebug = false;
    try {
      rooted = await SafeDevice.isJailBroken;
    } catch (_) {
      // safe_device already fails open internally (returns false on
      // error); documented in HARDENING-REPORT.md. The native signals
      // below are a second, independent line.
    }
    try {
      emulator = !await SafeDevice.isRealDevice;
    } catch (_) {
      emulator = false;
    }
    try {
      devMode = await SafeDevice.isDevelopmentModeEnable;
    } catch (_) {}
    try {
      usbDebug = await SafeDevice.isUsbDebuggingEnabled;
    } catch (_) {}

    String? signature;
    bool debugger = false;
    bool hook = false;
    String hookDetails = '';
    try {
      final Map<Object?, Object?>? native =
          await _channel.invokeMapMethod<Object?, Object?>('deviceSignals');
      if (native != null) {
        signature = native['signatureSha256'] as String?;
        debugger = native['debuggerAttached'] == true;
        hook = native['hookDetected'] == true;
        hookDetails = native['hookDetails'] as String? ?? '';
      }
    } on MissingPluginException {
      // iOS / unregistered channel: signature + hook signals absent.
    } catch (_) {
      // A broken channel must not crash the gate; absence != mismatch.
    }
    return DeviceHardeningSignals(
      rootedOrJailbroken: rooted,
      emulator: emulator,
      developerMode: devMode,
      usbDebugging: usbDebug,
      debuggerAttached: debugger,
      hookDetected: hook,
      hookDetails: hookDetails,
      signatureSha256: signature,
    );
  }

  @override
  Future<NetworkPosition?> networkPosition() async {
    if (kIsWeb || !Platform.isAndroid) return null;
    try {
      final Map<Object?, Object?>? r =
          await _channel.invokeMapMethod<Object?, Object?>('networkPosition');
      if (r == null) return null;
      final num? lat = r['lat'] as num?;
      final num? lng = r['lng'] as num?;
      if (lat == null || lng == null) return null;
      final num? ts = r['timestampMs'] as num?;
      return NetworkPosition(
        latitude: lat.toDouble(),
        longitude: lng.toDouble(),
        accuracyM: (r['accuracy'] as num?)?.toDouble(),
        timestampUtc: ts == null
            ? null
            : DateTime.fromMillisecondsSinceEpoch(ts.toInt(), isUtc: true),
        mockLocation: r['mock'] as bool?,
      );
    } catch (_) {
      return null;
    }
  }
}
