import { Injectable, Logger } from '@nestjs/common';
import type { AttestationProvider } from '../notifications/providers';
import type { HttpTransport } from './google-auth';
import { httpsTransport } from './google-auth';

/**
 * Real Play Integrity verification (Step 5) — Android only.
 *
 * Calls Google's Play Integrity API (`decodeIntegrityToken`) with an
 * OAuth2 access token from a service account that has the Play Integrity
 * role. A token is accepted ONLY when Google says so:
 *  - requestPackageName matches the configured Android package, AND
 *  - deviceRecognitionVerdict contains MEETS_DEVICE_INTEGRITY, AND
 *  - appRecognitionVerdict is PLAY_RECOGNIZED.
 * Anything else — including the demo token `stub-valid` — fails CLOSED
 * without ever calling Google (a stub token is not a real integrity
 * token, so there is nothing for Google to decode).
 *
 * iOS App Attest is deliberately NOT implemented here. Correct server
 * verification of an App Attest attestation object requires CBOR parsing
 * and x5c certificate-chain validation against Apple's root — a
 * half-implemented version would be a security hole, not a feature.
 * iOS therefore stays on the stub (which only ever passes `stub-valid`
 * in dev) until a proper App Attest verifier library is added.
 * See STEP5-REPORT.md for the exact account/key checklist.
 */
@Injectable()
export class PlayIntegrityAttestationProvider implements AttestationProvider {
  private log = new Logger('PlayIntegrityAttestationProvider');

  constructor(
    private opts: {
      packageName: string;
      getAccessToken: () => Promise<string>;
      transport?: HttpTransport;
    },
  ) {}

  async verify(platform: 'android' | 'ios', token: string): Promise<{ passed: boolean; provider: string; detail: string }> {
    if (platform !== 'android') {
      return { passed: false, provider: 'app-attest-not-implemented', detail: 'iOS App Attest server verification is not implemented yet — see STEP5-REPORT.md' };
    }
    if (!token || token === 'stub-valid' || token === 'stub-attestation-demo-token') {
      return { passed: false, provider: 'play-integrity', detail: 'Not a real Play Integrity token (stub/demo token rejected without calling Google)' };
    }
    try {
      const accessToken = await this.opts.getAccessToken();
      const transport = this.opts.transport ?? httpsTransport;
      const url = `https://playintegrity.googleapis.com/v1/${encodeURIComponent(this.opts.packageName)}:decodeIntegrityToken`;
      const res = await transport(
        url,
        { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        JSON.stringify({ integrityToken: token }),
      );
      if (res.status < 200 || res.status >= 300) {
        this.log.error(`[Play Integrity] decode failed (HTTP ${res.status})`);
        return { passed: false, provider: 'play-integrity', detail: `Google Play Integrity API returned HTTP ${res.status}` };
      }
      const payload = (JSON.parse(res.body) as { tokenPayloadExternal?: Record<string, any> }).tokenPayloadExternal ?? {};
      const requestPackage = (payload.requestDetails as Record<string, any> | undefined)?.requestPackageName;
      const deviceVerdicts = ((payload.deviceIntegrity as Record<string, any> | undefined)?.deviceRecognitionVerdict as string[]) ?? [];
      const appVerdict = (payload.appIntegrity as Record<string, any> | undefined)?.appRecognitionVerdict;
      const passed =
        requestPackage === this.opts.packageName &&
        deviceVerdicts.includes('MEETS_DEVICE_INTEGRITY') &&
        appVerdict === 'PLAY_RECOGNIZED';
      return {
        passed,
        provider: 'play-integrity',
        detail: passed
          ? 'Play Integrity: package, device integrity and app recognition all verified by Google'
          : `Play Integrity rejected: package=${String(requestPackage)}, device=${deviceVerdicts.join(',') || 'none'}, app=${String(appVerdict)}`,
      };
    } catch (err) {
      this.log.error(`[Play Integrity] verify error: ${(err as Error).message}`);
      return { passed: false, provider: 'play-integrity', detail: `Play Integrity verification error: ${(err as Error).message}` };
    }
  }
}
