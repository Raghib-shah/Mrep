import { Injectable, Logger } from '@nestjs/common';
import * as crypto from 'crypto';

/** Provider interfaces — explicit stubs only, never faked as real (CONTRACT).
 *  Real FCM/APNs, SMS/WhatsApp and Play Integrity/App Attest are wired
 *  behind these interfaces at procurement; the stub logs and returns a
 *  safe demo result. */
export interface NotificationProvider { send(userId: string, title: string, body: string): Promise<{ delivered: boolean; provider: string }> }
export interface OtpProvider { sendOtp(phone: string, code: string): Promise<{ sent: boolean; channel: string }> }
export interface AttestationProvider { verify(platform: 'android' | 'ios', token: string): Promise<{ passed: boolean; provider: string; detail: string }> }

@Injectable()
export class StubNotificationService implements NotificationProvider {
  private log = new Logger('StubNotificationService');
  async send(userId: string, title: string, body: string): Promise<{ delivered: boolean; provider: string }> {
    this.log.log(`[STUB FCM/APNs] to user=${userId} title=${title} body=${body} — not actually sent`);
    return { delivered: false, provider: 'stub-fcm-apns' };
  }
}
@Injectable()
export class StubOtpService implements OtpProvider {
  private log = new Logger('StubOtpService');
  /** Logs the code for demo/debugging; NEVER sends a real SMS/WhatsApp. */
  async sendOtp(phone: string, code: string): Promise<{ sent: boolean; channel: string }> {
    this.log.log(`[STUB OTP] phone=${phone} code=${code} — not actually sent`);
    return { sent: false, channel: 'stub-sms-whatsapp' };
  }
  // SECURITY-AUDIT fix: Math.random() is predictable — OTP codes must
  // come from a cryptographic RNG.
  generateCode(): string { return String(100000 + crypto.randomInt(900000)); }
}
@Injectable()
export class StubAttestationService implements AttestationProvider {
  private log = new Logger('StubAttestationService');
  /** STUB: returns a demo pass only when token === 'stub-valid'. Real
   *  Play Integrity / App Attest verification is NOT performed here. */
  async verify(platform: 'android' | 'ios', token: string): Promise<{ passed: boolean; provider: string; detail: string }> {
    const passed = token === 'stub-valid';
    this.log.log(`[STUB ATTESTATION] platform=${platform} passed=${passed} — stub, not real ${platform === 'android' ? 'Play Integrity' : 'App Attest'}`);
    return { passed, provider: platform === 'android' ? 'stub-play-integrity' : 'stub-app-attest', detail: passed ? 'Stub attestation token accepted (demo only)' : 'Stub attestation token rejected' };
  }
}
