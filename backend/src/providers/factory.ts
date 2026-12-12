import { Logger } from '@nestjs/common';
import type { AttestationProvider, NotificationProvider, OtpProvider } from '../notifications/providers';
import { StubAttestationService, StubNotificationService, StubOtpService } from '../notifications/providers';
import { FcmNotificationProvider } from './fcm.provider';
import { TwilioOtpProvider } from './twilio.provider';
import { PlayIntegrityAttestationProvider } from './play-integrity.provider';
import { S3StorageProvider, StubStorageProvider } from './storage.provider';
import type { StorageProvider } from './storage.provider';
import { createGoogleAccessTokenProvider, serviceAccountFromEnv } from './google-auth';

/**
 * Provider factory (Step 5) — the single place that decides stub vs real.
 *
 * Rule: a real provider is selected ONLY when its full config is present
 * in the environment. With no config, the stub stays the default and the
 * server behaves exactly as before (in-memory tests, demo seed). Nothing
 * here makes a network call at startup; the first real call happens only
 * when a request actually needs that provider.
 *
 * Env vars (documented in backend/.env.example):
 *  Push:        FCM_PROJECT_ID + FCM_SERVICE_ACCOUNT_JSON (or GOOGLE_APPLICATION_CREDENTIALS)
 *  OTP:         OTP_PROVIDER=twilio|whatsapp + TWILIO_ACCOUNT_SID + TWILIO_AUTH_TOKEN + TWILIO_FROM_NUMBER
 *  Attestation: PLAY_INTEGRITY_PACKAGE_NAME + PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON (or GOOGLE_APPLICATION_CREDENTIALS)
 *  Storage:     S3_ENDPOINT + S3_BUCKET + S3_ACCESS_KEY_ID + S3_SECRET_ACCESS_KEY (+ S3_REGION, S3_PATH_STYLE)
 *  Maps (web):  VITE_GOOGLE_MAPS_API_KEY — no backend code; the web placeholder stays until it is set.
 */
export const NOTIFICATION_PROVIDER = 'NOTIFICATION_PROVIDER';
export const OTP_PROVIDER_TOKEN = 'OTP_PROVIDER';
export const ATTESTATION_PROVIDER = 'ATTESTATION_PROVIDER';
export const STORAGE_PROVIDER = 'STORAGE_PROVIDER';

export type ProviderStatus = Record<'push' | 'otp' | 'attestationAndroid' | 'attestationIos' | 'storage', string>;

export interface ProviderSet {
  notification: NotificationProvider;
  otp: OtpProvider;
  attestation: AttestationProvider;
  storage: StorageProvider;
  status: ProviderStatus;
}

/** Attestation dispatcher: Android goes to the real verifier when it is
 *  configured, iOS always goes to the stub — App Attest server verification
 *  is not implemented yet (see play-integrity.provider.ts). */
class ConfigurableAttestationService implements AttestationProvider {
  constructor(
    private android: AttestationProvider,
    private ios: AttestationProvider,
  ) {}

  verify(platform: 'android' | 'ios', token: string): Promise<{ passed: boolean; provider: string; detail: string }> {
    return (platform === 'android' ? this.android : this.ios).verify(platform, token);
  }
}

/**
 * SECURITY-AUDIT fix: fail-closed attestation in production.
 *
 * The stub attestation accepts the publicly-known token 'stub-valid'
 * (the string is in this public repo). In dev/test that is the intended
 * demo behaviour. In production it would let ANYONE register ANY device
 * as "attested" — the whole device-trust story collapses. So in
 * production, when no real attestation provider is configured, device
 * registration is refused outright instead of silently trusting the stub.
 */
class FailClosedAttestationService implements AttestationProvider {
  async verify(): Promise<{ passed: boolean; provider: string; detail: string }> {
    return { passed: false, provider: 'fail-closed', detail: 'No real attestation provider is configured in production — device registration is disabled until Play Integrity / App Attest is wired (see STEP5-REPORT.md §6)' };
  }
}

export function providerStatus(env: NodeJS.ProcessEnv = process.env): ProviderStatus {
  const fcmConfigured = Boolean(env.FCM_PROJECT_ID && (env.FCM_SERVICE_ACCOUNT_JSON || env.GOOGLE_APPLICATION_CREDENTIALS));
  const otpConfigured =
    (env.OTP_PROVIDER === 'twilio' || env.OTP_PROVIDER === 'whatsapp') &&
    Boolean(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_FROM_NUMBER);
  const integrityConfigured = Boolean(
    env.PLAY_INTEGRITY_PACKAGE_NAME && (env.PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON || env.GOOGLE_APPLICATION_CREDENTIALS),
  );
  const s3Configured = Boolean(env.S3_ENDPOINT && env.S3_BUCKET && env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY);
  return {
    push: fcmConfigured ? 'fcm (ready — needs device-token registration to deliver; see STEP5-REPORT.md)' : 'stub',
    otp: otpConfigured
      ? `${env.OTP_PROVIDER === 'whatsapp' ? 'twilio-whatsapp' : 'twilio-sms'} (ready — no auth endpoint calls it yet; see STEP5-REPORT.md)`
      : 'stub',
    attestationAndroid: integrityConfigured ? 'play-integrity (ready)' : 'stub',
    attestationIos: 'stub (app-attest server verification not implemented)',
    storage: s3Configured ? 's3 (ready)' : 'stub',
  };
}

export function createProviders(env: NodeJS.ProcessEnv = process.env): ProviderSet {
  const log = new Logger('ProviderFactory');
  const status = providerStatus(env);

  // Push — FCM HTTP v1. Device-token resolution is not in the API yet, so
  // the resolver returns null and the provider reports fcm-no-device-token
  // instead of pretending to deliver. See fcm.provider.ts.
  let notification: NotificationProvider = new StubNotificationService();
  if (env.FCM_PROJECT_ID && (env.FCM_SERVICE_ACCOUNT_JSON || env.GOOGLE_APPLICATION_CREDENTIALS)) {
    const credentials = serviceAccountFromEnv(env, 'FCM_SERVICE_ACCOUNT_JSON');
    if (credentials) {
      const getAccessToken = createGoogleAccessTokenProvider({
        credentials,
        scopes: ['https://www.googleapis.com/auth/firebase.messaging'],
      });
      notification = new FcmNotificationProvider({
        projectId: env.FCM_PROJECT_ID,
        getAccessToken,
        resolveToken: async () => null,
      });
      log.log('[Providers] push: FCM HTTP v1 selected (delivery blocked until device-token registration lands)');
    }
  }

  // OTP — Twilio (SMS or WhatsApp).
  let otp: OtpProvider = new StubOtpService();
  if ((env.OTP_PROVIDER === 'twilio' || env.OTP_PROVIDER === 'whatsapp') && env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_FROM_NUMBER) {
    otp = new TwilioOtpProvider({
      accountSid: env.TWILIO_ACCOUNT_SID,
      authToken: env.TWILIO_AUTH_TOKEN,
      fromNumber: env.TWILIO_FROM_NUMBER,
      channel: env.OTP_PROVIDER === 'whatsapp' ? 'whatsapp' : 'sms',
    });
    log.log(`[Providers] otp: Twilio (${env.OTP_PROVIDER}) selected`);
  }

  // Attestation — Android: Play Integrity when configured; iOS: stub.
  let androidAttestation: AttestationProvider = new StubAttestationService();
  const integrityConfigured = Boolean(env.PLAY_INTEGRITY_PACKAGE_NAME && (env.PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON || env.GOOGLE_APPLICATION_CREDENTIALS));
  if (integrityConfigured) {
    const credentials = serviceAccountFromEnv(env, 'PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON');
    if (credentials) {
      const getAccessToken = createGoogleAccessTokenProvider({
        credentials,
        scopes: ['https://www.googleapis.com/auth/playintegrity'],
      });
      androidAttestation = new PlayIntegrityAttestationProvider({
        packageName: env.PLAY_INTEGRITY_PACKAGE_NAME as string,
        getAccessToken,
      });
      log.log('[Providers] attestation (android): Play Integrity selected');
    }
  }
  const attestation: AttestationProvider = process.env.NODE_ENV === 'production' && !integrityConfigured
    ? new FailClosedAttestationService()
    : new ConfigurableAttestationService(androidAttestation, new StubAttestationService());

  // Storage — S3-compatible presigned PUTs.
  let storage: StorageProvider = new StubStorageProvider();
  if (env.S3_ENDPOINT && env.S3_BUCKET && env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY) {
    storage = new S3StorageProvider({
      endpoint: env.S3_ENDPOINT,
      bucket: env.S3_BUCKET,
      region: env.S3_REGION || 'ap-south-1',
      accessKeyId: env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY,
      pathStyle: env.S3_PATH_STYLE ? env.S3_PATH_STYLE !== 'false' : true,
    });
    log.log('[Providers] storage: S3 presigned URLs selected');
  }

  return { notification, otp, attestation, storage, status };
}
