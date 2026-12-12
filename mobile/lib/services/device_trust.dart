import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:uuid/uuid.dart';

import 'p256.dart';
import 'secure_store.dart';

/// Device identity (SRS §6, DEV-1..DEV-3) — real EC P-256 device key.
///
/// Production default is [PlatformDeviceKeyService]: Android Keystore
/// (StrongBox when available, else TEE/software Keystore) or iOS Secure
/// Enclave, via the `mrep/security` platform channel. The private key
/// never leaves the hardware; Dart only sees the SPKI public key and
/// signatures. Desktop/tests (and a platform without the channel) fall
/// back to [SoftwareDeviceKeyService], a real P-256 keypair whose private
/// seed lives only in secure storage — honestly reported as
/// keyStorage='software'. There is no hash-stub signature anywhere in the
/// production path anymore (audit B3/M15/M18 residual).
///
/// Registration contract: publicKey = base64 SubjectPublicKeyInfo DER,
/// keyAlgorithm='ES256', keyStorage='hardware'|'software'. Signatures are
/// base64 raw ECDSA r||s (64 bytes) over SHA-256.
abstract class DeviceKeyService {
  /// Creates (or loads) the device key pair. Returns the public key
  /// (base64 SPKI DER).
  Future<String> ensureKeyPair();

  /// The stored public key (base64 SPKI DER), or null if none exists yet.
  Future<String?> get publicKey;

  /// 'hardware' (StrongBox/TEE/Secure Enclave) or 'software'.
  Future<String> get keyStorage;

  /// Signs [bytes] (the canonical signed bytes). Returns base64 raw
  /// ECDSA r||s.
  Future<String> signBytes(List<int> bytes);

  /// Convenience for signing a UTF-8 string.
  Future<String> sign(String payload) => signBytes(utf8.encode(payload));

  /// Stable device identifier for auto-recovery matching (DEV-7): a
  /// random install id in secure storage. Never IMEI or MAC (DEV-2).
  Future<String> get deviceId;

  /// Deletes the key (device replacement / deprovisioning, DEV-5).
  /// NOT called on ordinary logout: the same approved phone must be able
  /// to log back in with the same registered key.
  Future<void> wipe();
}

/// Builds base64 SubjectPublicKeyInfo DER for an uncompressed P-256 point.
String spkiBase64FromPoint(List<int> x, List<int> y) {
  const List<int> prefix = <int>[
    0x30,
    0x59,
    0x30,
    0x13,
    0x06,
    0x07,
    0x2A,
    0x86,
    0x48,
    0xCE,
    0x3D,
    0x02,
    0x01,
    0x06,
    0x08,
    0x2A,
    0x86,
    0x48,
    0xCE,
    0x3D,
    0x03,
    0x01,
    0x07,
    0x03,
    0x42,
    0x00,
    0x04,
  ];
  List<int> pad32(List<int> v) => v.length >= 32
      ? v.sublist(v.length - 32)
      : <int>[...List<int>.filled(32 - v.length, 0), ...v];
  return base64Encode(<int>[...prefix, ...pad32(x), ...pad32(y)]);
}

const String _kInstallId = 'mrep.device.installId';

Future<String> _installId(SecureStore store) async {
  String? id = await store.read(_kInstallId);
  if (id == null || id.isEmpty) {
    id = const Uuid().v4();
    await store.write(_kInstallId, id);
  }
  return id;
}

/// Software P-256 keypair (desktop, tests, channel-less fallback).
/// Private seed (d, with x/y) is stored ONLY in secure storage.
class SoftwareDeviceKeyService implements DeviceKeyService {
  SoftwareDeviceKeyService(this._store);

  final SecureStore _store;
  static const String _kKey = 'mrep.device.softwareKey.v1';

  List<int>? _privateKey;
  String? _publicKey;

  Future<List<int>> _loadOrCreate() async {
    final List<int>? existing = _privateKey;
    if (existing != null) return existing;
    final String? stored = await _store.read(_kKey);
    if (stored != null) {
      final Map<String, dynamic> json =
          jsonDecode(stored) as Map<String, dynamic>;
      _privateKey = base64Decode(json['d'] as String);
    } else {
      _privateKey = P256.generatePrivateKey();
      final ({List<int> x, List<int> y}) point = P256.publicPoint(_privateKey!);
      await _store.write(
        _kKey,
        jsonEncode(<String, String>{
          'd': base64Encode(_privateKey!),
          'x': base64Encode(point.x),
          'y': base64Encode(point.y),
        }),
      );
    }
    final ({List<int> x, List<int> y}) point = P256.publicPoint(_privateKey!);
    _publicKey = spkiBase64FromPoint(point.x, point.y);
    return _privateKey!;
  }

  @override
  Future<String> ensureKeyPair() async {
    await _loadOrCreate();
    return _publicKey!;
  }

  @override
  Future<String?> get publicKey async {
    if (_publicKey != null) return _publicKey;
    if (await _store.read(_kKey) == null) return null;
    return ensureKeyPair();
  }

  @override
  Future<String> get keyStorage async => 'software';

  @override
  Future<String> signBytes(List<int> bytes) async {
    final List<int> privateKey = await _loadOrCreate();
    return base64Encode(P256.sign(privateKey, bytes));
  }

  @override
  Future<String> sign(String payload) => signBytes(utf8.encode(payload));

  @override
  Future<String> get deviceId => _installId(_store);

  @override
  Future<void> wipe() async {
    _privateKey = null;
    _publicKey = null;
    await _store.delete(_kKey);
    await _store.delete(_kInstallId);
  }
}

/// Platform hardware key via the `mrep/security` channel
/// (MainActivity.kt / AppDelegate.swift):
///   deviceKeyEnsure -> {publicKey, keyStorage, keyAlgorithm}
///   deviceKeySign {data: base64} -> {signature: base64 raw r||s}
///   deviceKeyWipe -> null
/// If the channel is missing (desktop/test host) it delegates to
/// [SoftwareDeviceKeyService] and reports 'software' honestly. A channel
/// that exists but errors also falls back to software rather than
/// bricking login — the server sees keyStorage='software' and can apply
/// stricter policy; it never sees a fake 'hardware' claim.
class PlatformDeviceKeyService implements DeviceKeyService {
  PlatformDeviceKeyService({
    required SecureStore secureStore,
    MethodChannel? channel,
    SoftwareDeviceKeyService? softwareFallback,
  })  : _store = secureStore,
        _channel = channel ?? const MethodChannel('mrep/security'),
        _software = softwareFallback ?? SoftwareDeviceKeyService(secureStore);

  final SecureStore _store;
  final MethodChannel _channel;
  final SoftwareDeviceKeyService _software;

  String? _publicKey;
  String? _keyStorage;
  bool _useSoftware = false;

  Future<void> _ensure() async {
    if (_publicKey != null || _useSoftware) return;
    try {
      final Map<Object?, Object?>? result =
          await _channel.invokeMapMethod<Object?, Object?>('deviceKeyEnsure');
      final String? publicKey = result?['publicKey'] as String?;
      if (publicKey == null || publicKey.isEmpty) {
        throw PlatformException(code: 'NO_KEY', message: 'No device key');
      }
      _publicKey = publicKey;
      _keyStorage = (result?['keyStorage'] as String?) == 'hardware'
          ? 'hardware'
          : 'software';
    } on MissingPluginException {
      _useSoftware = true;
    } on PlatformException catch (e) {
      debugPrint('[DeviceKey] platform key unavailable (${e.code}); '
          'falling back to software key');
      _useSoftware = true;
    }
  }

  @override
  Future<String> ensureKeyPair() async {
    await _ensure();
    if (_useSoftware) return _software.ensureKeyPair();
    return _publicKey!;
  }

  @override
  Future<String?> get publicKey async {
    if (_publicKey != null) return _publicKey;
    if (_useSoftware) return _software.publicKey;
    return null;
  }

  @override
  Future<String> get keyStorage async {
    await _ensure();
    if (_useSoftware) return 'software';
    return _keyStorage ?? 'software';
  }

  @override
  Future<String> signBytes(List<int> bytes) async {
    await _ensure();
    if (_useSoftware) return _software.signBytes(bytes);
    final Map<Object?, Object?>? result =
        await _channel.invokeMapMethod<Object?, Object?>(
      'deviceKeySign',
      <String, String>{'data': base64Encode(bytes)},
    );
    final String? signature = result?['signature'] as String?;
    if (signature == null || signature.isEmpty) {
      throw PlatformException(
          code: 'SIGN_FAILED', message: 'Device key signing failed');
    }
    return signature;
  }

  @override
  Future<String> sign(String payload) => signBytes(utf8.encode(payload));

  @override
  Future<String> get deviceId => _installId(_store);

  @override
  Future<void> wipe() async {
    try {
      await _channel.invokeMethod<void>('deviceKeyWipe');
    } catch (_) {
      // Channel absent: software wipe below still applies.
    }
    await _software.wipe();
    _publicKey = null;
    _keyStorage = null;
    _useSoftware = false;
  }
}

/// Test/demo fake: a REAL software P-256 key over in-memory storage.
/// (The old stub returned hash strings like 'stub-sig-123' — signatures
/// that verified against nothing. This keeps the injectable-fake seam
/// without shipping fake cryptography.)
class StubDeviceKeyService extends SoftwareDeviceKeyService {
  StubDeviceKeyService() : super(InMemorySecureStore());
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

/// Stub attestation: returns the dev server's stub token.
/// The server must treat a stub token as untrusted in production
/// (FailClosedAttestationService refuses it when NODE_ENV=production).
/// SECURITY-AUDIT fix: the stub previously returned
/// 'stub-attestation-demo-token', which the server stub REJECTS (it expects
/// 'stub-valid') — so a dev registration with the real app always failed
/// attestation and device binding never actually worked end to end.
class StubAttestationService implements AttestationService {
  @override
  Future<String> attest() async {
    debugPrint(
        '[StubAttestation] demo token issued (not Play Integrity / App Attest)');
    return 'stub-valid';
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
  StubIntegrityService({IntegrityResult? forceResult})
      : _forceResult = forceResult;

  final IntegrityResult? _forceResult;

  @override
  Future<IntegrityResult> check() async {
    if (_forceResult != null) return _forceResult;
    debugPrint(
        '[StubIntegrity] clean (stubbed detection — real checks need platform channels)');
    return const IntegrityResult(isClean: true, details: 'Stub check: clean');
  }
}
