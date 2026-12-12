import { Store } from '../store/store';
import type { User } from '../store/types';
import { deviceNotApproved, forbidden } from './errors';

/**
 * Device binding enforcement (SECURITY-AUDIT fix).
 *
 * The SRS requires "1 user = 1 phone": a field request must come from the
 * user's approved device, not just from anyone holding a bearer token.
 * Previously the server stored a device public key but never verified
 * anything about the calling device — a stolen JWT worked from any
 * phone, emulator or script, and the `signature` field the app sends
 * was accepted and ignored.
 *
 * The mobile app now registers its device (POST /devices/register) and
 * sends the server-issued device id as the `X-Device-Id` header on every
 * field request (see mobile/lib/services/api_client.dart).
 *
 * Two modes:
 * - Lenient (default, DEVICE_BINDING_STRICT != 'true'): a request that
 *   carries an X-Device-Id which does NOT match the user's approved
 *   device is rejected. A request with no header is allowed (legacy /
 *   web clients) but the caller must still have an approved device
 *   where the endpoint requires one.
 * - Strict (DEVICE_BINDING_STRICT=true — set this in production): the
 *   header is mandatory and must match an APPROVED device of the user.
 *   Requests without it, or from a pending/blocked/replaced device,
 *   are rejected with 403 DEVICE_NOT_APPROVED.
 */
export function assertDeviceBinding(
  store: Store,
  user: User,
  deviceId: string | undefined,
  opts: { requireApprovedDevice?: boolean } = {},
): void {
  const strict = process.env.DEVICE_BINDING_STRICT === 'true';
  const approved = store.activeDeviceFor(user.id);
  if (deviceId) {
    if (!approved || approved.id !== deviceId) {
      throw forbidden('Request did not come from your approved device');
    }
    return;
  }
  if (strict) throw deviceNotApproved('No device id supplied. Send X-Device-Id of your approved device.');
  if (opts.requireApprovedDevice && !approved) throw deviceNotApproved();
}
