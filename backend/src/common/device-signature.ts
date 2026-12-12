import * as crypto from 'crypto';
import { Store } from '../store/store';
import type { Device, User } from '../store/types';
import { apiError, deviceNotApproved } from './errors';
import { HttpStatus } from '@nestjs/common';
import { assertDeviceBinding } from './device-binding';

/**
 * Device payload signatures (SECURITY-AUDIT B3 residual / M15 / M18).
 *
 * Fixed cross-client protocol (mobile implements the same):
 * - Device registration sends `publicKey` = base64 SubjectPublicKeyInfo
 *   DER for an EC P-256 key, `keyAlgorithm: 'ES256'`,
 *   `keyStorage: 'hardware' | 'software'`.
 * - Every signed field payload carries `deviceSignature` (base64 raw
 *   ECDSA r||s, 64 bytes), `signatureVersion: 1`, `signedAt` (ISO) and
 *   `sequence` (positive integer). A legacy `signature` field may mirror
 *   `deviceSignature`; the server NEVER trusts it.
 * - Signed bytes are UTF-8 `mrep-v1\n<KIND>\n<canonical-json>` where the
 *   canonical JSON recursively sorts object keys, omits `undefined`,
 *   preserves array order, and excludes only the top-level
 *   `deviceSignature` and `signature` fields. `signedAt`, `sequence`
 *   and `signatureVersion` ARE part of the signed bytes, so they cannot
 *   be altered after signing. Numbers: finite integral values render as
 *   integers, everything else as the shortest JS JSON number.
 * - Verification is ECDSA P-256 / SHA-256 with IEEE P1363 (r||s)
 *   encoding — exactly what hardware Keystore / Secure Enclave produce.
 *
 * A bound/approved device whose stored key is not a valid EC P-256 SPKI
 * (legacy stub keys such as `demo-public-key-…` / `pk-…`) can never
 * produce a verifiable signature: its field actions are rejected, never
 * silently verified. Such a device must be replaced by registering a
 * real key and getting manager approval.
 *
 * `sequence` is validated as a positive integer and is covered by the
 * signature, but monotonicity is deliberately NOT enforced server-side:
 * offline outbox retries legitimately re-send the same sequence
 * (idempotency) and sync categories are processed out of capture order,
 * so a strict "greater than last seen" rule would reject valid work.
 */

export type SignedKind =
  | 'attendance.start-day' | 'attendance.end-day'
  | 'visit.start' | 'visit.end' | 'visit.dcr'
  | 'visit.request-review' | 'visit.planned-review'
  | 'clinic.request'
  | string; // sync kinds: sync.attendance.<type>, sync.visit.<type>, sync.dcr, sync.tracking

export interface SignatureVerdict { ok: boolean; code?: string; reason?: string }

const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** Strict base64: canonical alphabet/padding only, re-encodes identically. */
function decodeBase64Strict(value: unknown): Buffer | null {
  if (typeof value !== 'string' || value.length === 0 || value.length % 4 !== 0) return null;
  if (!BASE64_RE.test(value)) return null;
  const buf = Buffer.from(value, 'base64');
  if (buf.toString('base64') !== value) return null;
  return buf;
}

/** Canonical JSON per the fixed protocol (see header). */
export function canonicalJson(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('canonical JSON: non-finite number');
    // Integral values as integers (also normalises -0 to 0 and avoids
    // exponent notation for large integers); otherwise the shortest
    // JSON number JS produces (e.g. 24.813, 0.000001).
    return Number.isInteger(value) ? BigInt(value).toString() : JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => (v === undefined ? 'null' : canonicalJson(v))).join(',')}]`;
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const parts: string[] = [];
    for (const key of Object.keys(obj).sort()) {
      if (obj[key] === undefined) continue;
      parts.push(`${JSON.stringify(key)}:${canonicalJson(obj[key])}`);
    }
    return `{${parts.join(',')}}`;
  }
  throw new Error(`canonical JSON: unsupported value type ${typeof value}`);
}

/** Exact bytes the device signs for `payload` under `kind`. */
export function canonicalSignedBytes(kind: SignedKind, payload: Record<string, unknown>): Buffer {
  const { deviceSignature, signature, ...rest } = payload;
  void deviceSignature; void signature; // excluded from the signed bytes; never trusted
  return Buffer.from(`mrep-v1\n${kind}\n${canonicalJson(rest)}`, 'utf8');
}

/**
 * Validate a registration public key: base64 SPKI DER, EC P-256 only.
 * Returns the parsed key, or null when invalid/stub/legacy.
 */
export function parseDevicePublicKey(publicKey: unknown): crypto.KeyObject | null {
  const der = decodeBase64Strict(publicKey);
  if (!der) return null;
  let key: crypto.KeyObject;
  try {
    key = crypto.createPublicKey({ key: der, format: 'der', type: 'spki' });
  } catch {
    return null;
  }
  if (key.asymmetricKeyType !== 'ec') return null;
  let jwk: crypto.JsonWebKey;
  try { jwk = key.export({ format: 'jwk' }); } catch { return null; }
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256') return null;
  // Reject non-canonical DER / trailing garbage: re-export must match.
  try {
    const reExported = key.export({ type: 'spki', format: 'der' }) as Buffer;
    if (!reExported.equals(der)) return null;
  } catch { return null; }
  return key;
}

export function isValidDevicePublicKey(publicKey: unknown): boolean {
  return parseDevicePublicKey(publicKey) !== null;
}

/**
 * Validate new-registration key material. Throws 400 DEVICE_KEY_INVALID
 * for stub/invalid keys, a non-ES256 algorithm, or unknown key storage.
 */
export function assertRegistrationKey(body: Record<string, unknown>): { keyAlgorithm: 'ES256'; keyStorage: 'hardware' | 'software' } {
  if (body.keyAlgorithm !== 'ES256') {
    throw apiError('DEVICE_KEY_INVALID', "keyAlgorithm must be 'ES256' (EC P-256 device key)", HttpStatus.BAD_REQUEST);
  }
  if (body.keyStorage !== 'hardware' && body.keyStorage !== 'software') {
    throw apiError('DEVICE_KEY_INVALID', "keyStorage must be 'hardware' or 'software'", HttpStatus.BAD_REQUEST);
  }
  if (!parseDevicePublicKey(body.publicKey)) {
    throw apiError('DEVICE_KEY_INVALID', 'publicKey must be base64 SubjectPublicKeyInfo DER for an EC P-256 key', HttpStatus.BAD_REQUEST);
  }
  return { keyAlgorithm: 'ES256', keyStorage: body.keyStorage };
}

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;

/**
 * Verify one signed payload against the approved device's stored key.
 * Returns a verdict (sync turns it into a per-record REJECTED); live
 * endpoints use assertDeviceSignature() which throws instead.
 */
export function verifyDeviceSignature(
  device: Device,
  kind: SignedKind,
  payload: Record<string, unknown>,
): SignatureVerdict {
  const fail = (code: string, reason: string): SignatureVerdict => ({ ok: false, code, reason: `${code}: ${reason}` });

  if (device.keyAlgorithm !== undefined && device.keyAlgorithm !== 'ES256') {
    return fail('DEVICE_KEY_INVALID', `approved device keyAlgorithm '${device.keyAlgorithm}' is not ES256; register a replacement device`);
  }
  const key = parseDevicePublicKey(device.publicKey);
  if (!key) {
    return fail('DEVICE_KEY_INVALID', 'approved device has a legacy/invalid public key that cannot verify signatures; register a replacement device with a real EC P-256 key');
  }
  if (payload.deviceSignature === undefined || payload.deviceSignature === null || payload.deviceSignature === '') {
    return fail('DEVICE_SIGNATURE_MISSING', 'deviceSignature is required for field actions from an approved device');
  }
  if (payload.signatureVersion !== 1) {
    return fail('DEVICE_SIGNATURE_INVALID', 'signatureVersion must be 1');
  }
  if (typeof payload.sequence !== 'number' || !Number.isInteger(payload.sequence) || payload.sequence <= 0) {
    return fail('DEVICE_SIGNATURE_INVALID', 'sequence must be a positive integer');
  }
  if (typeof payload.signedAt !== 'string' || !ISO_RE.test(payload.signedAt) || !Number.isFinite(Date.parse(payload.signedAt))) {
    return fail('DEVICE_SIGNATURE_INVALID', 'signedAt must be an ISO timestamp');
  }
  const sig = decodeBase64Strict(payload.deviceSignature);
  if (!sig || sig.length !== 64) {
    return fail('DEVICE_SIGNATURE_INVALID', 'deviceSignature must be base64 raw ECDSA r||s (64 bytes)');
  }
  let bytes: Buffer;
  try {
    bytes = canonicalSignedBytes(kind, payload);
  } catch (e) {
    return fail('DEVICE_SIGNATURE_INVALID', `payload cannot be canonicalised (${e instanceof Error ? e.message : 'error'})`);
  }
  let ok = false;
  try {
    ok = crypto.verify('sha256', bytes, { key, dsaEncoding: 'ieee-p1363' }, sig);
  } catch {
    ok = false;
  }
  if (!ok) return fail('DEVICE_SIGNATURE_INVALID', 'device signature does not match the payload (tampered or signed by another key)');
  return { ok: true };
}

/** Live-endpoint variant: throws 403 with a clear code/message. */
export function assertDeviceSignature(device: Device, kind: SignedKind, payload: Record<string, unknown>): void {
  const v = verifyDeviceSignature(device, kind, payload);
  if (!v.ok) {
    throw apiError(
      (v.code as 'DEVICE_SIGNATURE_INVALID' | 'DEVICE_SIGNATURE_MISSING' | 'DEVICE_KEY_INVALID') ?? 'DEVICE_SIGNATURE_INVALID',
      v.reason ?? 'Device signature verification failed',
      HttpStatus.FORBIDDEN,
    );
  }
}

/**
 * Full field-action gate for live endpoints: the caller must have an
 * APPROVED device, the X-Device-Id header (when sent / when strict)
 * must match it, and the payload must carry a valid device signature.
 * Call this BEFORE any idempotency/duplicate shortcut so an unsigned or
 * tampered replay can never claim DUPLICATE_IGNORED for a signed
 * original.
 */
export function assertSignedFieldAction(
  store: Store,
  user: User,
  deviceId: string | undefined,
  kind: SignedKind,
  payload: Record<string, unknown>,
): Device {
  assertDeviceBinding(store, user, deviceId, { requireApprovedDevice: true });
  const device = store.activeDeviceFor(user.id);
  if (!device) throw deviceNotApproved('No approved device. Register your phone and wait for manager approval before field actions.');
  assertDeviceSignature(device, kind, payload);
  return device;
}
