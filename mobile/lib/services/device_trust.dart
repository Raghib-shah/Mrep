import 'dart:convert';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';

/// Device identity (SRS §6, DEV-1..DEV-3) behind an explicit interface.
///
/// On a real device the implementation uses Android Keystore / iOS Secure
/// Enclave via platform channels; the private key never leaves the phone.
/// On desktop / in tests [StubDeviceKeyService] generates an ephemeral
/// in-memory key and signs with a clearly-labelled demo signature — it must
/// never be shipped as real device binding.
abstract class DeviceKeyService {
  /// Creates (or loads) the device key pair. Returns the public key (base64).
  Future<String> ensureKeyPair();

  /// Returns the stored public key, or null if no key exists yet.
  Future<String?> get publicKey;

  /// Signs [payload] with the device private key. Returns a base64 signature.
  Future<String> sign(String payload);

  /// Stable device identifier for auto-recovery matching (DEV-7).
  /// Android ID / Keychain-stored identifier on device; a random install id
  /// in the stub. Never IMEI or MAC (DEV-2).
  Future<String> get deviceId;

  /// Wipes the key (logout / device replacement, DEV-5).
  Future<void> wipe();
}

/// Stub used on desktop, in tests and until the native modules land.
/// Clearly labelled: signatures from this class are NOT hardware-backed.
class StubDeviceKeyService implements DeviceKeyService {
  StubDeviceKeyService() : _random = math.Random(42);

  final math.Random _random;
  String? _publicKey;
  String? _deviceId;

  @override
  Future<String> ensureKeyPair() async {
    _publicKey ??= base64Encode(
      List<int>.generate(32, (_) => _random.nextInt(256)),
    );
    return _publicKey!;
  }

  @override
  Future<String?> get publicKey async => _publicKey;

  @override
  Future<String> sign(String payload) async {
    final String key = await ensureKeyPair();
    // Demo signature only: payload hash mixed with the stub key.
    // A real implementation signs with the hardware key via MethodChannel.
    final List<int> bytes = utf8.encode('$key:$payload');
    int hash = 0;
    for (final int b in bytes) {
      hash = (hash * 31 + b) & 0x7fffffff;
    }
    return 'stub-sig-$hash';
  }

  @override
  Future<String> get deviceId async {
    _deviceId ??= 'stub-device-${_random.nextInt(1 << 30)}';
    return _deviceId!;
  }

  @override
  Future<void> wipe() async {
    _publicKey = null;
    _deviceId = null;
  }
}

/// Attestation (SRS §11, DEV-4): Play Integrity (Android) / App Attest (iOS),
/// verified by the server at registration and on sensitive actions.
abstract class AttestationService {
  /// Returns an attestation token for the server to verify.
  /// Throws [AttestationException] when attestation fails.
  Future<String> attest();
}

class AttestationException implements Exception {
  AttestationException(this.message);

  final String message;

  @override
  String toString() => 'AttestationException: $message';
}

/// Stub attestation: returns a clearly-labelled demo token.
/// The server must treat a stub token as untrusted in production.
class StubAttestationService implements AttestationService {
  @override
  Future<String> attest() async {
    debugPrint('[StubAttestation] demo token issued (not Play Integrity / App Attest)');
    return 'stub-attestation-demo-token';
  }
}

/// On-device integrity checks (SRS §11, SEC-1..SEC-6).
/// Detection on real devices comes from platform channels; on desktop and
/// in tests the stub reports a clean device unless forced otherwise.
class IntegrityResult {
  const IntegrityResult({
    required this.isClean,
    this.mockLocationDetected = false,
    this.emulatorDetected = false,
    this.rootDetected = false,
    this.hookDetected = false,
    this.details = '',
  });

  final bool isClean;
  final bool mockLocationDetected;
  final bool emulatorDetected;
  final bool rootDetected;
  final bool hookDetected;
  final String details;

  /// SEC-1 fix guidance, by cause. Emulator/root cannot be fixed by the
  /// user (SEC-5) — the message says to contact the manager.
  String get fixGuidance {
    if (mockLocationDetected) {
      return 'Fake location detected.\n\n'
          'Open Settings → Developer Options → Select mock location app → '
          'choose None, then tap Check Again.\n\n'
          'M-REP cannot switch mock location off for you — only you can, '
          'in Settings.';
    }
    if (emulatorDetected) {
      return 'This looks like an emulator, which is not allowed for field work.\n\n'
          'Please use a real phone and contact your manager if you need help.';
    }
    if (rootDetected) {
      return 'This phone looks rooted or jailbroken, which is not allowed.\n\n'
          'Please use a different phone and contact your manager.';
    }
    if (hookDetected) {
      return 'A hooking / tampering tool was detected on this phone.\n\n'
          'Remove it and contact your manager.';
    }
    return 'Device checks passed.';
  }

  String get shortReason {
    if (mockLocationDetected) return 'Mock location';
    if (emulatorDetected) return 'Emulator';
    if (rootDetected) return 'Root / jailbreak';
    if (hookDetected) return 'Hooking tool';
    return 'Clean';
  }
}

abstract class IntegrityService {
  Future<IntegrityResult> check();
}

/// Stub integrity service. [forceResult] lets tests and the demo drive the
/// integrity-block screen without a real tampered device.
class StubIntegrityService implements IntegrityService {
  StubIntegrityService({IntegrityResult? forceResult}) : _forceResult = forceResult;

  final IntegrityResult? _forceResult;

  @override
  Future<IntegrityResult> check() async {
    if (_forceResult != null) return _forceResult!;
    debugPrint('[StubIntegrity] clean (stubbed detection — real checks need platform channels)');
    return const IntegrityResult(isClean: true, details: 'Stub check: clean');
  }
}
