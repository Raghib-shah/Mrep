import 'dart:math' as math;

import 'package:cryptography/cryptography.dart';

/// Minimal pure-Dart EC P-256 (secp256r1) ECDSA over SHA-256.
///
/// Why hand-rolled: package:cryptography's pure-Dart ECDSA is
/// UnimplementedError, and the software device-key fallback (desktop /
/// tests / no hardware channel) must produce REAL ES256 signatures the
/// server can verify — never stub hashes. Hardware keys on Android/iOS
/// do not use this code; they sign in Keystore/Secure Enclave.
///
/// Signing uses RFC 6979 deterministic k (HMAC-SHA256), so no RNG
/// failure can leak the private key through a repeated/biased nonce,
/// and low-s normalisation. Point math is BigInt affine — not
/// constant-time; acceptable for the software fallback, which is
/// honestly reported as keyStorage='software' (hardware is preferred).
class P256 {
  const P256._();

  static final BigInt _p = BigInt.parse(
    'FFFFFFFF00000001000000000000000000000000FFFFFFFFFFFFFFFFFFFFFFFF',
    radix: 16,
  );
  static final BigInt _a = _p - BigInt.from(3);
  static final BigInt _b = BigInt.parse(
    '5AC635D8AA3A93E7B3EBBD55769886BC651D06B0CC53B0F63BCE3C3E27D2604B',
    radix: 16,
  );
  static final BigInt _gx = BigInt.parse(
    '6B17D1F2E12C4247F8BCE6E563A440F277037D812DEB33A0F4A13945D898C296',
    radix: 16,
  );
  static final BigInt _gy = BigInt.parse(
    '4FE342E2FE1A7F9B8EE7EB4A7C0F9E162BCE33576B315ECECBB6406837BF51F5',
    radix: 16,
  );
  static final BigInt _n = BigInt.parse(
    'FFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551',
    radix: 16,
  );

  /// Generates a private key scalar in [1, n-1] (32 bytes).
  static List<int> generatePrivateKey() {
    final math.Random random = math.Random.secure();
    while (true) {
      final List<int> bytes =
          List<int>.generate(32, (_) => random.nextInt(256));
      final BigInt d = _bytesToInt(bytes);
      if (d > BigInt.zero && d < _n) return bytes;
    }
  }

  /// Public point (x, y) as 32-byte big-endian lists.
  static ({List<int> x, List<int> y}) publicPoint(List<int> privateKey) {
    final _Point q = _multiply(_bytesToInt(privateKey), _Point(_gx, _gy));
    return (x: _intToBytes(q.x!), y: _intToBytes(q.y!));
  }

  /// ECDSA/SHA-256 signature, raw r||s (64 bytes), low-s.
  static List<int> sign(List<int> privateKey, List<int> message) {
    final BigInt d = _bytesToInt(privateKey);
    final List<int> hash = Sha256().toSync().hashSync(message).bytes;
    final BigInt z = _bytesToInt(hash);
    for (final BigInt k in _rfc6979Candidates(privateKey, hash)) {
      final _Point point = _multiply(k, _Point(_gx, _gy));
      final BigInt r = point.x! % _n;
      if (r == BigInt.zero) continue;
      BigInt s = (k.modInverse(_n) * ((z + r * d) % _n)) % _n;
      if (s == BigInt.zero) continue;
      if (s > _n ~/ BigInt.two) s = _n - s; // low-s
      return <int>[..._intToBytes(r), ..._intToBytes(s)];
    }
    throw StateError('ECDSA signing failed');
  }

  /// Verifies a raw r||s ECDSA/SHA-256 signature.
  static bool verify({
    required List<int> x,
    required List<int> y,
    required List<int> message,
    required List<int> signature,
  }) {
    if (signature.length != 64) return false;
    final BigInt r = _bytesToInt(signature.sublist(0, 32));
    final BigInt s = _bytesToInt(signature.sublist(32));
    if (r <= BigInt.zero || r >= _n || s <= BigInt.zero || s >= _n) {
      return false;
    }
    final _Point q = _Point(_bytesToInt(x), _bytesToInt(y));
    if (!_isOnCurve(q)) return false;
    final BigInt z = _bytesToInt(Sha256().toSync().hashSync(message).bytes);
    final BigInt w = s.modInverse(_n);
    final BigInt u1 = (z * w) % _n;
    final BigInt u2 = (r * w) % _n;
    final _Point point =
        _add(_multiply(u1, _Point(_gx, _gy)), _multiply(u2, q));
    if (point.isInfinity) return false;
    return point.x! % _n == r;
  }

  static bool _isOnCurve(_Point point) {
    if (point.isInfinity) return false;
    final BigInt x = point.x!;
    final BigInt y = point.y!;
    if (x < BigInt.zero || x >= _p || y < BigInt.zero || y >= _p) {
      return false;
    }
    return (y * y - (x * x * x + _a * x + _b)) % _p == BigInt.zero;
  }

  static _Point _add(_Point p1, _Point p2) {
    if (p1.isInfinity) return p2;
    if (p2.isInfinity) return p1;
    final BigInt x1 = p1.x!;
    final BigInt y1 = p1.y!;
    final BigInt x2 = p2.x!;
    final BigInt y2 = p2.y!;
    final BigInt slope;
    if (x1 == x2) {
      if ((y1 + y2) % _p == BigInt.zero) return const _Point.infinity();
      slope =
          ((BigInt.from(3) * x1 * x1 + _a) * (BigInt.two * y1).modInverse(_p)) %
              _p;
    } else {
      slope = ((y2 - y1) * (x2 - x1).modInverse(_p)) % _p;
    }
    final BigInt x3 = (slope * slope - x1 - x2) % _p;
    final BigInt y3 = (slope * (x1 - x3) - y1) % _p;
    return _Point(x3, y3);
  }

  static _Point _multiply(BigInt scalar, _Point point) {
    _Point result = const _Point.infinity();
    _Point addend = point;
    BigInt k = scalar % _n;
    while (k > BigInt.zero) {
      if (k.isOdd) result = _add(result, addend);
      addend = _add(addend, addend);
      k >>= 1;
    }
    return result;
  }

  /// RFC 6979 §3.2 deterministic k candidates (HMAC-SHA256).
  static Iterable<BigInt> _rfc6979Candidates(
    List<int> privateKey,
    List<int> hash,
  ) sync* {
    // bits2octets(h1): reduce hash mod n, 32 bytes.
    final List<int> h1 = _intToBytes(_bytesToInt(hash) % _n);
    final List<int> x = _intToBytes(_bytesToInt(privateKey));
    List<int> v = List<int>.filled(32, 0x01);
    List<int> k = List<int>.filled(32, 0x00);
    k = _hmac(k, <int>[...v, 0x00, ...x, ...h1]);
    v = _hmac(k, v);
    k = _hmac(k, <int>[...v, 0x01, ...x, ...h1]);
    v = _hmac(k, v);
    while (true) {
      v = _hmac(k, v);
      final BigInt candidate = _bytesToInt(v);
      if (candidate > BigInt.zero && candidate < _n) yield candidate;
      k = _hmac(k, <int>[...v, 0x00]);
      v = _hmac(k, v);
    }
  }

  static List<int> _hmac(List<int> key, List<int> data) {
    const int blockSize = 64;
    List<int> k = key.length > blockSize
        ? Sha256().toSync().hashSync(key).bytes
        : List<int>.from(key);
    k = <int>[...k, ...List<int>.filled(blockSize - k.length, 0)];
    final List<int> inner = <int>[
      for (final int b in k) b ^ 0x36,
      ...data,
    ];
    final List<int> outer = <int>[
      for (final int b in k) b ^ 0x5C,
      ...Sha256().toSync().hashSync(inner).bytes,
    ];
    return Sha256().toSync().hashSync(outer).bytes;
  }

  static BigInt _bytesToInt(List<int> bytes) {
    BigInt value = BigInt.zero;
    for (final int b in bytes) {
      value = (value << 8) | BigInt.from(b & 0xFF);
    }
    return value;
  }

  static List<int> _intToBytes(BigInt value) {
    final List<int> out = List<int>.filled(32, 0);
    BigInt v = value;
    for (int i = 31; i >= 0 && v > BigInt.zero; i--) {
      out[i] = (v & BigInt.from(0xFF)).toInt();
      v >>= 8;
    }
    return out;
  }
}

class _Point {
  const _Point(this.x, this.y);
  const _Point.infinity()
      : x = null,
        y = null;

  final BigInt? x;
  final BigInt? y;

  bool get isInfinity => x == null;
}
