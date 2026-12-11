import { Injectable, Logger } from '@nestjs/common';
import type { OtpProvider } from '../notifications/providers';
import type { HttpTransport } from './google-auth';
import { httpsTransport } from './google-auth';

/**
 * Real OTP client (Step 5) — Twilio Messages API, no new dependencies.
 *
 * SMS when channel is 'sms', WhatsApp when channel is 'whatsapp' (same
 * API, `whatsapp:`-prefixed To/From). Selected only when OTP_PROVIDER is
 * `twilio` or `whatsapp` AND the Twilio credentials are configured;
 * otherwise the stub stays in place and nothing is sent.
 *
 * NOTE (honest scope): this client is ready, but today NO auth endpoint
 * calls it — the v1.0 auth flow has no OTP step (SRS ACC-5 says OTP is
 * required "when enabled"). Wiring an OTP challenge into first login /
 * recovery is a small auth change for Step 6 / pilot, not a provider
 * change. Until then this class is exercised only by its unit tests.
 */
@Injectable()
export class TwilioOtpProvider implements OtpProvider {
  private log = new Logger('TwilioOtpProvider');

  constructor(
    private opts: {
      accountSid: string;
      authToken: string;
      fromNumber: string;
      channel: 'sms' | 'whatsapp';
      transport?: HttpTransport;
    },
  ) {}

  async sendOtp(phone: string, code: string): Promise<{ sent: boolean; channel: string }> {
    const channelName = this.opts.channel === 'whatsapp' ? 'twilio-whatsapp' : 'twilio-sms';
    const to = this.opts.channel === 'whatsapp' ? `whatsapp:${phone}` : phone;
    const from = this.opts.channel === 'whatsapp' ? `whatsapp:${this.opts.fromNumber}` : this.opts.fromNumber;
    const body = new URLSearchParams({
      To: to,
      From: from,
      Body: `M-REP verification code: ${code}. It expires in 10 minutes. Do not share it.`,
    }).toString();
    const auth = Buffer.from(`${this.opts.accountSid}:${this.opts.authToken}`).toString('base64');
    try {
      const transport = this.opts.transport ?? httpsTransport;
      const url = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(this.opts.accountSid)}/Messages.json`;
      const res = await transport(url, { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body);
      if (res.status === 201) return { sent: true, channel: channelName };
      this.log.error(`[Twilio OTP] send failed (HTTP ${res.status}) for phone ending ${phone.slice(-4)}`);
      return { sent: false, channel: channelName };
    } catch (err) {
      this.log.error(`[Twilio OTP] send error: ${(err as Error).message}`);
      return { sent: false, channel: channelName };
    }
  }
}
