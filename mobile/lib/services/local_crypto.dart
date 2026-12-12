import 'dart:convert';
import 'dart:math' as math;

import 'package:cryptography/cryptography.dart';

import 'secure_store.dart';

/// At-rest encryption for the local database (audit M9/M15).
///
/// Field-level AES-256-GCM: every sensitive column value stored in SQLite
/// is `enc:v1:<base64(nonce || ciphertext || mac)>`, so the database file
/// contains no plaintext GPS, DCR text, doctor names or outbox payloads.
/// (SQLCipher was considered; field encryption was chosen because it
/// needs no extra native library and can be verified in unit tests
/// without rebuilding the APK. The trade-off: table names, row counts,
/// clientIds, outbox kind/attempts/timestamps remain visible metadata.)
///
/// The 256-bit key is generated once and kept ONLY in platform secure
/// storage. It deliberately survives ordinary logout (same phone, same
/// encrypted outbox); wiping it would orphan every queued record.
class LocalCrypto {
  LocalCrypto(this._store);

  final SecureStore _store;
  static const String _kKey = 'mrep.db.key.v1';
  static const String prefix = 'enc:v1:';

  final AesGcm _algorithm = AesGcm.with256bits();
  SecretKey? _key;

  Future<SecretKey> _loadOrCreateKey() async {
    final SecretKey? existing = _key;
    if (existing != null) return existing;
    String? stored = await _store.read(_kKey);
    if (stored == null || stored.isEmpty) {
      final math.Random random = math.Random.secure();
      stored = base64Encode(
        List<int>.generate(32, (_) => random.nextInt(256)),
      );
      await _store.write(_kKey, stored);
    }
    _key = SecretKey(base64Decode(stored));
    return _key!;
  }

  Future<String> encryptString(String plaintext, {String aad = ''}) async {
    final SecretBox box = await _algorithm.encrypt(
      utf8.encode(plaintext),
      secretKey: await _loadOrCreateKey(),
      aad: utf8.encode(aad),
    );
    return '$prefix${base64Encode(<int>[
          ...box.nonce,
          ...box.cipherText,
          ...box.mac.bytes
        ])}';
  }

  /// Decrypts an `enc:v1:` value. A value without the prefix is returned
  /// as-is ONLY so pre-encryption (v1) rows remain readable during
  /// migration; new writes are always encrypted. Tampered ciphertext
  /// throws (GCM authentication) instead of returning garbage.
  Future<String> decryptString(String stored, {String aad = ''}) async {
    if (!stored.startsWith(prefix)) return stored;
    final List<int> raw = base64Decode(stored.substring(prefix.length));
    const int nonceLength = 12;
    const int macLength = 16;
    if (raw.length < nonceLength + macLength) {
      throw const FormatException('Encrypted value too short');
    }
    final SecretBox box = SecretBox(
      raw.sublist(nonceLength, raw.length - macLength),
      nonce: raw.sublist(0, nonceLength),
      mac: Mac(raw.sublist(raw.length - macLength)),
    );
    final List<int> clear = await _algorithm.decrypt(
      box,
      secretKey: await _loadOrCreateKey(),
      aad: utf8.encode(aad),
    );
    return utf8.decode(clear);
  }

  bool isEncrypted(String? value) => value != null && value.startsWith(prefix);
}
