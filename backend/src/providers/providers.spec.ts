import * as crypto from 'crypto';
import { createProviders, providerStatus } from './factory';
import { StubAttestationService, StubNotificationService, StubOtpService } from '../notifications/providers';
import { FcmNotificationProvider } from './fcm.provider';
import { TwilioOtpProvider } from './twilio.provider';
import { PlayIntegrityAttestationProvider } from './play-integrity.provider';
import { S3StorageProvider, StubStorageProvider } from './storage.provider';
import { createGoogleAccessTokenProvider } from './google-auth';
import type { HttpTransport } from './google-auth';

/** Step 5 — provider wiring. No test here touches the network: every real
 *  client is driven through a fake transport and/or a fake token provider. */

function fakeTransport(responses: Array<{ status: number; body: string }>): { transport: HttpTransport; calls: Array<{ url: string; headers: Record<string, string>; body: string }> } {
  const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
  let i = 0;
  const transport: HttpTransport = async (url, headers, body) => {
    calls.push({ url, headers, body });
    return responses[Math.min(i++, responses.length - 1)];
  };
  return { transport, calls };
}

function testServiceAccountJson(): string {
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  return JSON.stringify({ client_email: 'test@mrep-test.iam.gserviceaccount.com', private_key: pem, project_id: 'mrep-test' });
}

describe('provider factory — stub is the default', () => {
  it('selects all stubs with an empty environment', () => {
    const { notification, otp, attestation, storage, status } = createProviders({});
    expect(notification).toBeInstanceOf(StubNotificationService);
    expect(otp).toBeInstanceOf(StubOtpService);
    expect(storage).toBeInstanceOf(StubStorageProvider);
    expect(status.push).toBe('stub');
    expect(status.otp).toBe('stub');
    expect(status.attestationAndroid).toBe('stub');
    expect(status.storage).toBe('stub');
    // iOS attestation is stub by design (App Attest verifier not implemented).
    expect(status.attestationIos).toContain('stub');
    expect(attestation).toBeDefined();
  });

  it('providerStatus() reports stub for every provider with no config', () => {
    const s = providerStatus({});
    expect(Object.values(s).every((v) => v.includes('stub'))).toBe(true);
  });

  it('stub attestation still passes only the demo token (unchanged behaviour)', async () => {
    const stub = new StubAttestationService();
    expect((await stub.verify('android', 'stub-valid')).passed).toBe(true);
    expect((await stub.verify('android', 'anything-else')).passed).toBe(false);
    expect((await stub.verify('ios', 'stub-valid')).passed).toBe(true);
  });
});

describe('S3 storage provider — real presigned PUT, no network', () => {
  const fixedNow = () => new Date('2026-12-11T10:00:00.000Z');
  const base = {
    endpoint: 'https://s3.ap-south-1.amazonaws.com',
    bucket: 'mrep-dev',
    region: 'ap-south-1',
    accessKeyId: 'AKIDEXAMPLE',
    secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
    now: fixedNow,
  };
  it('builds a well-formed SigV4 presigned URL and is deterministic', () => {
    const s3 = new S3StorageProvider(base);
    const a = s3.signUpload('uploads/c1/u1/photo.jpg', 'image/jpeg');
    const b = s3.signUpload('uploads/c1/u1/photo.jpg', 'image/jpeg');
    expect(a).toEqual(b);
    expect(a.provider).toBe('s3');
    expect(a.expiresInSeconds).toBe(900);
    expect(a.uploadUrl).toContain('https://s3.ap-south-1.amazonaws.com/mrep-dev/uploads/c1/u1/photo.jpg');
    expect(a.uploadUrl).toContain('X-Amz-Algorithm=AWS4-HMAC-SHA256');
    expect(a.uploadUrl).toContain('X-Amz-Credential=AKIDEXAMPLE%2F20261211%2Fap-south-1%2Fs3%2Faws4_request');
    expect(a.uploadUrl).toContain('X-Amz-Date=20261211T100000Z');
    expect(a.uploadUrl).toContain('X-Amz-Expires=900');
    expect(a.uploadUrl).toMatch(/X-Amz-Signature=[0-9a-f]{64}/);
  });

  it('a different secret key produces a different signature', () => {
    const a = new S3StorageProvider(base).signUpload('k', 'image/jpeg');
    const b = new S3StorageProvider({ ...base, secretAccessKey: 'different-secret-key-1234567890' }).signUpload('k', 'image/jpeg');
    expect(a.uploadUrl).not.toBe(b.uploadUrl);
  });

  it('factory selects S3 only when all four S3 vars are present', () => {
    const full = createProviders({
      S3_ENDPOINT: 'https://s3.ap-south-1.amazonaws.com',
      S3_BUCKET: 'mrep-dev',
      S3_ACCESS_KEY_ID: 'AKID',
      S3_SECRET_ACCESS_KEY: 'secret',
    });
    expect(full.storage).toBeInstanceOf(S3StorageProvider);
    expect(full.status.storage).toBe('s3 (ready)');
    const partial = createProviders({ S3_BUCKET: 'mrep-dev', S3_ACCESS_KEY_ID: 'AKID' });
    expect(partial.storage).toBeInstanceOf(StubStorageProvider);
    expect(partial.status.storage).toBe('stub');
  });
});

describe('Twilio OTP provider — request shape, no network', () => {
  it('sends SMS via the Messages API with Basic auth', async () => {
    const { transport, calls } = fakeTransport([{ status: 201, body: '{"sid":"SM123"}' }]);
    const twilio = new TwilioOtpProvider({
      accountSid: 'AC123',
      authToken: 'tok',
      fromNumber: '+923001234567',
      channel: 'sms',
      transport,
    });
    const r = await twilio.sendOtp('+923339999999', '123456');
    expect(r).toEqual({ sent: true, channel: 'twilio-sms' });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.twilio.com/2010-04-01/Accounts/AC123/Messages.json');
    expect(Buffer.from(calls[0].headers.Authorization.replace('Basic ', ''), 'base64').toString()).toBe('AC123:tok');
    expect(calls[0].body).toContain('To=%2B923339999999');
    expect(calls[0].body).toContain('Body=M-REP+verification+code%3A+123456');
  });

  it('WhatsApp prefixes To/From with whatsapp: and a non-201 is a failure, not a success', async () => {
    const { transport, calls } = fakeTransport([{ status: 400, body: '{"code":21211}' }]);
    const twilio = new TwilioOtpProvider({
      accountSid: 'AC123',
      authToken: 'tok',
      fromNumber: '+14155238886',
      channel: 'whatsapp',
      transport,
    });
    const r = await twilio.sendOtp('+923339999999', '654321');
    expect(r).toEqual({ sent: false, channel: 'twilio-whatsapp' });
    expect(calls[0].body).toContain('To=whatsapp%3A%2B923339999999');
  });

  it('factory selects Twilio only with OTP_PROVIDER + all three Twilio vars', () => {
    const full = createProviders({
      OTP_PROVIDER: 'twilio',
      TWILIO_ACCOUNT_SID: 'AC1',
      TWILIO_AUTH_TOKEN: 't',
      TWILIO_FROM_NUMBER: '+1',
    });
    expect(full.otp).toBeInstanceOf(TwilioOtpProvider);
    const partial = createProviders({ OTP_PROVIDER: 'twilio', TWILIO_ACCOUNT_SID: 'AC1' });
    expect(partial.otp).toBeInstanceOf(StubOtpService);
  });
});

describe('FCM provider — request shape, no network, no fake delivery', () => {
  it('sends an FCM HTTP v1 message to the registered token', async () => {
    const { transport, calls } = fakeTransport([{ status: 200, body: '{"name":"projects/p/messages/1"}' }]);
    const fcm = new FcmNotificationProvider({
      projectId: 'mrep-test',
      getAccessToken: async () => 'ya29.test-token',
      resolveToken: async () => 'device-token-abc',
      transport,
    });
    const r = await fcm.send('user-1', 'Visit flagged', 'A visit needs review');
    expect(r).toEqual({ delivered: true, provider: 'fcm' });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://fcm.googleapis.com/v1/projects/mrep-test/messages:send');
    expect(calls[0].headers.Authorization).toBe('Bearer ya29.test-token');
    const body = JSON.parse(calls[0].body) as { message: { token: string; notification: { title: string } } };
    expect(body.message.token).toBe('device-token-abc');
    expect(body.message.notification.title).toBe('Visit flagged');
  });

  it('with no device token it reports not-delivered and makes NO network call', async () => {
    const { transport, calls } = fakeTransport([{ status: 200, body: '{}' }]);
    const fcm = new FcmNotificationProvider({
      projectId: 'mrep-test',
      getAccessToken: async () => { throw new Error('must not be called'); },
      resolveToken: async () => null,
      transport,
    });
    const r = await fcm.send('user-1', 'Hi', 'No token yet');
    expect(r).toEqual({ delivered: false, provider: 'fcm-no-device-token' });
    expect(calls).toHaveLength(0);
  });

  it('factory selects FCM only with project id + service account', () => {
    const full = createProviders({ FCM_PROJECT_ID: 'mrep-test', FCM_SERVICE_ACCOUNT_JSON: testServiceAccountJson() });
    expect(full.notification).toBeInstanceOf(FcmNotificationProvider);
    expect(full.status.push).toContain('fcm');
    const noProject = createProviders({ FCM_SERVICE_ACCOUNT_JSON: testServiceAccountJson() });
    expect(noProject.notification).toBeInstanceOf(StubNotificationService);
  });
});

describe('Play Integrity provider — Google is the judge, no network', () => {
  const goodPayload = JSON.stringify({
    tokenPayloadExternal: {
      requestDetails: { requestPackageName: 'com.mrep.app' },
      deviceIntegrity: { deviceRecognitionVerdict: ['MEETS_DEVICE_INTEGRITY'] },
      appIntegrity: { appRecognitionVerdict: 'PLAY_RECOGNIZED' },
    },
  });
  const badPayload = JSON.stringify({
    tokenPayloadExternal: {
      requestDetails: { requestPackageName: 'com.mrep.app' },
      deviceIntegrity: { deviceRecognitionVerdict: ['MEETS_BASIC_INTEGRITY'] },
      appIntegrity: { appRecognitionVerdict: 'UNRECOGNIZED_VERSION' },
    },
  });

  it('passes only when Google reports package + device + app all verified', async () => {
    const { transport, calls } = fakeTransport([{ status: 200, body: goodPayload }]);
    const p = new PlayIntegrityAttestationProvider({
      packageName: 'com.mrep.app',
      getAccessToken: async () => 'ya29.pi',
      transport,
    });
    const r = await p.verify('android', 'real-integrity-token');
    expect(r.passed).toBe(true);
    expect(r.provider).toBe('play-integrity');
    expect(calls[0].url).toBe('https://playintegrity.googleapis.com/v1/com.mrep.app:decodeIntegrityToken');
    expect(JSON.parse(calls[0].body)).toEqual({ integrityToken: 'real-integrity-token' });
  });

  it('fails closed on a weak verdict and on stub/demo tokens without calling Google', async () => {
    const { transport, calls } = fakeTransport([{ status: 200, body: badPayload }]);
    const p = new PlayIntegrityAttestationProvider({
      packageName: 'com.mrep.app',
      getAccessToken: async () => 'ya29.pi',
      transport,
    });
    expect((await p.verify('android', 'real-token')).passed).toBe(false);
    expect(calls).toHaveLength(1);
    expect((await p.verify('android', 'stub-valid')).passed).toBe(false);
    expect((await p.verify('android', 'stub-attestation-demo-token')).passed).toBe(false);
    expect(calls).toHaveLength(1); // stub tokens never reach Google
  });

  it('iOS is never passed by this provider', async () => {
    const { transport } = fakeTransport([{ status: 200, body: goodPayload }]);
    const p = new PlayIntegrityAttestationProvider({
      packageName: 'com.mrep.app',
      getAccessToken: async () => 'ya29.pi',
      transport,
    });
    const r = await p.verify('ios', 'any-token');
    expect(r.passed).toBe(false);
    expect(r.provider).toBe('app-attest-not-implemented');
  });

  it('factory selects Play Integrity for Android only when package + service account are set', () => {
    const full = createProviders({
      PLAY_INTEGRITY_PACKAGE_NAME: 'com.mrep.app',
      PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON: testServiceAccountJson(),
    });
    expect(full.status.attestationAndroid).toBe('play-integrity (ready)');
    expect(full.status.attestationIos).toContain('stub');
  });
});

describe('Google service-account token exchange — JWT shape, no network', () => {
  it('signs a JWT, exchanges it once, and caches the token', async () => {
    const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const { transport, calls } = fakeTransport([{ status: 200, body: '{"access_token":"ya29.cached","expires_in":3600}' }]);
    const getToken = createGoogleAccessTokenProvider({
      credentials: { client_email: 'test@mrep-test.iam.gserviceaccount.com', private_key: pem },
      scopes: ['https://www.googleapis.com/auth/firebase.messaging'],
      transport,
      now: () => 1780000000000,
    });
    expect(await getToken()).toBe('ya29.cached');
    expect(await getToken()).toBe('ya29.cached'); // cached — one exchange only
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://oauth2.googleapis.com/token');
    expect(calls[0].body).toContain('grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer');
  });
});
