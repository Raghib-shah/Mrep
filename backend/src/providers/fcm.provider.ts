import { Injectable, Logger } from '@nestjs/common';
import type { NotificationProvider } from '../notifications/providers';
import type { HttpTransport } from './google-auth';
import { httpsTransport } from './google-auth';

/**
 * Real FCM push client (Step 5) — FCM HTTP v1 API, no new dependencies.
 *
 * Sends to ONE device token per call. The server today stores no FCM
 * device token for any user (no push-token field exists in the API or the
 * database — see STEP5-REPORT.md), so `resolveToken` currently has nothing
 * to return and this provider honestly reports `delivered: false` with
 * provider `fcm-no-device-token` without ever calling Google. Once the
 * mobile app registers its FCM token (POST /devices/:id/push-token, a
 * Step 4/6 addition), the factory wires a resolver that reads it and
 * delivery starts working with no change to this class.
 *
 * APNs needs no separate server client: iOS push goes through FCM, and
 * the APNs key (.p8) is uploaded in Firebase Console → Cloud Messaging →
 * Apple app configuration. There is deliberately no APNS_* server code.
 */
@Injectable()
export class FcmNotificationProvider implements NotificationProvider {
  private log = new Logger('FcmNotificationProvider');

  constructor(
    private opts: {
      projectId: string;
      getAccessToken: () => Promise<string>;
      resolveToken: (userId: string) => Promise<string | null>;
      transport?: HttpTransport;
    },
  ) {}

  async send(userId: string, title: string, body: string): Promise<{ delivered: boolean; provider: string }> {
    const token = await this.opts.resolveToken(userId);
    if (!token) {
      this.log.warn(`[FCM] no device token registered for user=${userId} — push not sent (device-token registration pending)`);
      return { delivered: false, provider: 'fcm-no-device-token' };
    }
    try {
      const accessToken = await this.opts.getAccessToken();
      const transport = this.opts.transport ?? httpsTransport;
      const url = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(this.opts.projectId)}/messages:send`;
      const payload = JSON.stringify({
        message: {
          token,
          notification: { title, body },
          android: { priority: 'HIGH' },
          apns: { payload: { aps: { sound: 'default' } } },
        },
      });
      const res = await transport(url, { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' }, payload);
      if (res.status >= 200 && res.status < 300) {
        return { delivered: true, provider: 'fcm' };
      }
      this.log.error(`[FCM] send failed (HTTP ${res.status}) for user=${userId}`);
      return { delivered: false, provider: 'fcm-error' };
    } catch (err) {
      this.log.error(`[FCM] send error for user=${userId}: ${(err as Error).message}`);
      return { delivered: false, provider: 'fcm-error' };
    }
  }
}
