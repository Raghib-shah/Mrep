import * as crypto from 'crypto';
import { canonicalSignedBytes } from '../src/common/device-signature';

/**
 * Test fixtures for the device-signature protocol: real EC P-256
 * keypairs and payload signing exactly as the mobile client does
 * (base64 SPKI DER public key; base64 raw r||s signature over
 * `mrep-v1\n<KIND>\n<canonical-json>`).
 */
export interface TestDeviceKey {
  publicKey: string; // base64 SPKI DER
  privateKey: crypto.KeyObject;
  keyAlgorithm: 'ES256';
  keyStorage: 'software';
}

export function makeDeviceKey(): TestDeviceKey {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return {
    publicKey: (publicKey.export({ type: 'spki', format: 'der' }) as Buffer).toString('base64'),
    privateKey,
    keyAlgorithm: 'ES256',
    keyStorage: 'software',
  };
}

let sequence = 0;

/** Return a copy of `payload` carrying a valid device signature. */
export function signPayload<T extends Record<string, unknown>>(
  key: TestDeviceKey,
  kind: string,
  payload: T,
): T & { deviceSignature: string; signatureVersion: number; signedAt: string; sequence: number } {
  const signed = {
    ...payload,
    signatureVersion: 1,
    signedAt: new Date().toISOString(),
    sequence: ++sequence,
  };
  const sig = crypto.sign('sha256', canonicalSignedBytes(kind, signed), {
    key: key.privateKey,
    dsaEncoding: 'ieee-p1363',
  });
  return { ...signed, deviceSignature: sig.toString('base64') };
}
