import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import * as crypto from 'crypto';
import { AppModule } from '../src/app.module';
import { Store } from '../src/store/store';
import { AuthService } from '../src/auth/auth.service';
import type { Device, User } from '../src/store/types';
import { canonicalJson, canonicalSignedBytes, parseDevicePublicKey, verifyDeviceSignature } from '../src/common/device-signature';
import { REFRESH_TOKEN_TTL_DAYS } from '../src/common/session';
import { makeDeviceKey, signPayload, type TestDeviceKey } from './device-signing';

/**
 * Device signatures (B3 residual / M15 / M18) + persistent login.
 * Real EC P-256 keys; payloads signed exactly as the mobile client
 * signs them. Unsigned/tampered/legacy-key field actions must be
 * rejected — never silently verified, never DUPLICATE_IGNORED.
 */
describe('M-REP device signatures + persistent login', () => {
  let app: INestApplication; let store: Store; let auth: AuthService;
  let admin: User; let mr: User; let legacyMr: User; let newUser: User; let otherCoUser: User;
  let companyId: string; let otherCompanyId: string; let clinicId: string; let doctorId: string;
  let adminToken: string; let mrToken: string; let legacyToken: string; let newUserToken: string;
  let mrKey: TestDeviceKey = makeDeviceKey();
  let liveVisitId = '';

  const login = (loginId: string, pw: string) =>
    request(app.getHttpServer()).post('/api/v1/auth/login').send({ loginId, password: pw });
  const signed = (kind: string, payload: Record<string, unknown>) => signPayload(mrKey, kind, payload);
  const reading = () => ({ lat: 24.81305, lng: 67.03505, accuracy: 10, mock: false, timestamp: new Date().toISOString() });

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication(); app.setGlobalPrefix('api/v1');
    await app.init();
    store = app.get(Store); auth = app.get(AuthService);
    const company = { id: store.id(), name: 'Nova Pharma (Pvt) Ltd', country: 'PK', timezone: 'Asia/Karachi', industry: 'Pharma', plan: 'GROWTH', userLimit: 50, status: 'ACTIVE' as const, createdAt: store.now(), updatedAt: store.now() };
    store.companies.set(company.id, company); companyId = company.id;
    const otherCompany = { ...company, id: store.id(), name: 'Other Co' };
    store.companies.set(otherCompany.id, otherCompany); otherCompanyId = otherCompany.id;
    admin = await auth.createUser({ companyId, loginId: 'admin.nova', name: 'Ayesha Siddiqui', role: 'COMPANY_ADMIN', state: 'ACTIVE' }, 'Admin@123');
    mr = await auth.createUser({ companyId, loginId: 'mr.ali', name: 'Ali Khan', role: 'MR', managerId: admin.id, state: 'ACTIVE' }, 'Mr@123');
    legacyMr = await auth.createUser({ companyId, loginId: 'mr.legacy', name: 'Legacy Rep', role: 'MR', managerId: admin.id, state: 'ACTIVE' }, 'Mr@123');
    newUser = await auth.createUser({ companyId, loginId: 'mr.new', name: 'New Rep', role: 'MR', managerId: admin.id, state: 'DEVICE_PENDING' }, 'Mr@123');
    otherCoUser = await auth.createUser({ companyId: otherCompanyId, loginId: 'mr.otherco', name: 'Other Co Rep', role: 'MR', state: 'ACTIVE' }, 'Mr@123');
    const mkDevice = (u: User, publicKey: string, status: Device['status'], meta: Partial<Device> = {}): Device => {
      const d: Device = { id: store.id(), companyId: u.companyId!, userId: u.id, publicKey, platform: 'android', status, attestation: { provider: 'stub-play-integrity', passed: true, detail: 'test', checkedAt: store.now() }, autoRecoveries30d: 0, createdAt: store.now(), updatedAt: store.now(), ...meta };
      store.devices.set(d.id, d); return d;
    };
    mkDevice(mr, mrKey.publicKey, 'APPROVED', { keyAlgorithm: 'ES256', keyStorage: 'hardware' });
    // Legacy approved device with a stub key (pre-protocol seed shape).
    mkDevice(legacyMr, 'demo-public-key-mr.legacy', 'APPROVED');
    const doc = { id: store.id(), companyId, name: 'Dr. Ayesha Khan', specialization: 'Cardiology', doctorClass: 'A' as const, assignedMrId: mr.id, status: 'ACTIVE' as const, createdAt: store.now(), updatedAt: store.now() };
    store.doctors.set(doc.id, doc); doctorId = doc.id;
    const clinic = { id: store.id(), companyId, doctorId: doc.id, name: 'Aga Khan Clinic, Clifton', address: 'Clifton', lat: 24.8130, lng: 67.0350, radiusM: 40, status: 'APPROVED' as const, createdAt: store.now(), updatedAt: store.now() };
    store.clinics.set(clinic.id, clinic); clinicId = clinic.id;
    adminToken = (await login('admin.nova', 'Admin@123')).body.accessToken;
    mrToken = (await login('mr.ali', 'Mr@123')).body.accessToken;
    legacyToken = (await login('mr.legacy', 'Mr@123')).body.accessToken;
    newUserToken = (await login('mr.new', 'Mr@123')).body.accessToken;
  });
  afterAll(async () => { await app.close(); });

  it('canonical bytes match the fixed protocol exactly', () => {
    const payload = {
      b: [2, { y: 'x' }], a: 1, lat: 24.8130, n: 10.0,
      signature: 'legacy-mirror', deviceSignature: 'excluded',
      signatureVersion: 1, signedAt: '2026-12-12T00:00:00.000Z', sequence: 7,
    };
    const expectedJson = '{"a":1,"b":[2,{"y":"x"}],"lat":24.813,"n":10,"sequence":7,"signatureVersion":1,"signedAt":"2026-12-12T00:00:00.000Z"}';
    expect(canonicalSignedBytes('visit.start', payload).toString('utf8'))
      .toBe(`mrep-v1\nvisit.start\n${expectedJson}`);
    expect(canonicalJson({ x: undefined, a: 1 })).toBe('{"a":1}');
    // Only the TOP-LEVEL signature fields are excluded.
    expect(canonicalJson({ a: { signature: 's' } })).toBe('{"a":{"signature":"s"}}');
    // A signature over the manually-built bytes verifies.
    const key = makeDeviceKey();
    const device = { publicKey: key.publicKey, keyAlgorithm: 'ES256' } as Device;
    const sig = crypto.sign('sha256', Buffer.from(`mrep-v1\nvisit.start\n${expectedJson}`, 'utf8'),
      { key: key.privateKey, dsaEncoding: 'ieee-p1363' });
    expect(verifyDeviceSignature(device, 'visit.start', { ...payload, deviceSignature: sig.toString('base64') }).ok).toBe(true);
    expect(verifyDeviceSignature(device, 'visit.end', { ...payload, deviceSignature: sig.toString('base64') }).ok).toBe(false);
  });

  it('public-key validation accepts only EC P-256 SPKI', () => {
    expect(parseDevicePublicKey(makeDeviceKey().publicKey)).not.toBeNull();
    expect(parseDevicePublicKey('pk-new')).toBeNull();
    expect(parseDevicePublicKey('demo-public-key-mr.ali')).toBeNull();
    const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    expect(parseDevicePublicKey((rsa.publicKey.export({ type: 'spki', format: 'der' }) as Buffer).toString('base64'))).toBeNull();
    const p384 = crypto.generateKeyPairSync('ec', { namedCurve: 'P-384' });
    expect(parseDevicePublicKey((p384.publicKey.export({ type: 'spki', format: 'der' }) as Buffer).toString('base64'))).toBeNull();
  });

  it('registration rejects stub/invalid keys and wrong algorithm/storage', async () => {
    const reg = (body: Record<string, unknown>) =>
      request(app.getHttpServer()).post('/api/v1/devices/register').set('Authorization', `Bearer ${newUserToken}`).send(body);
    const stub = await reg({ publicKey: 'pk-new', keyAlgorithm: 'ES256', keyStorage: 'software', platform: 'android', attestationToken: 'stub-valid' });
    expect(stub.status).toBe(400); expect(stub.body.error.code).toBe('DEVICE_KEY_INVALID');
    const good = makeDeviceKey();
    const wrongAlg = await reg({ publicKey: good.publicKey, keyAlgorithm: 'RS256', keyStorage: 'software', platform: 'android', attestationToken: 'stub-valid' });
    expect(wrongAlg.status).toBe(400); expect(wrongAlg.body.error.code).toBe('DEVICE_KEY_INVALID');
    const noStorage = await reg({ publicKey: good.publicKey, keyAlgorithm: 'ES256', platform: 'android', attestationToken: 'stub-valid' });
    expect(noStorage.status).toBe(400); expect(noStorage.body.error.code).toBe('DEVICE_KEY_INVALID');
    const ok = await reg({ publicKey: good.publicKey, keyAlgorithm: 'ES256', keyStorage: 'hardware', platform: 'android', attestationToken: 'stub-valid' });
    expect(ok.status).toBe(201);
    expect(ok.body.status).toBe('PENDING');
    expect(ok.body.keyAlgorithm).toBe('ES256'); expect(ok.body.keyStorage).toBe('hardware');
    (globalThis as Record<string, unknown>).__newUserDeviceId = ok.body.id;
  });

  it('sync: valid signed visit accepted; tampered replay REJECTED (not DUPLICATE_IGNORED); exact replay duplicates', async () => {
    const now = new Date(); const start = new Date(now.getTime() - 10 * 60000).toISOString();
    const entry = signed('sync.visit.visit', {
      clientId: 'sig-sync-visit-1', doctorId, clinicId, startTime: start, endTime: now.toISOString(),
      deviceStartTime: start, deviceEndTime: now.toISOString(),
      readings: [{ ...reading(), timestamp: start }], endReadings: [reading()],
    });
    const r1 = await request(app.getHttpServer()).post('/api/v1/sync').set('Authorization', `Bearer ${mrToken}`).send({ visits: [entry] });
    expect(r1.status).toBe(201);
    expect(['VERIFIED', 'FLAGGED']).toContain(r1.body.results.visits[0].status);
    const tampered = { ...entry, readings: [{ ...reading(), lat: 25.5, timestamp: start }] };
    const r2 = await request(app.getHttpServer()).post('/api/v1/sync').set('Authorization', `Bearer ${mrToken}`).send({ visits: [tampered] });
    expect(r2.body.results.visits[0].status).toBe('REJECTED');
    expect(r2.body.results.visits[0].reason).toMatch(/DEVICE_SIGNATURE_INVALID/);
    const unsigned = { ...entry } as Record<string, unknown>; delete unsigned.deviceSignature;
    const r3 = await request(app.getHttpServer()).post('/api/v1/sync').set('Authorization', `Bearer ${mrToken}`).send({ visits: [unsigned] });
    expect(r3.body.results.visits[0].status).toBe('REJECTED');
    expect(r3.body.results.visits[0].reason).toMatch(/DEVICE_SIGNATURE_MISSING/);
    const r4 = await request(app.getHttpServer()).post('/api/v1/sync').set('Authorization', `Bearer ${mrToken}`).send({ visits: [entry] });
    expect(r4.body.results.visits[0].status).toBe('DUPLICATE_IGNORED');
  });

  it('sync tracking: bad signature REJECTED even outside duty; valid signed outside duty is IGNORED_OUTSIDE_DUTY', async () => {
    // 2026-12-13 is a Sunday (no duty window) in Asia/Karachi.
    const point = signed('sync.tracking', { clientId: 'sig-track-1', lat: 24.813, lng: 67.035, accuracy: 10, mock: false, timestamp: '2026-12-13T04:00:00.000Z' });
    const ok = await request(app.getHttpServer()).post('/api/v1/sync').set('Authorization', `Bearer ${mrToken}`).send({ tracking: [point] });
    expect(ok.body.results.tracking[0].status).toBe('IGNORED_OUTSIDE_DUTY');
    const tampered = { ...point, clientId: 'sig-track-2', lat: 25.5 };
    const bad = await request(app.getHttpServer()).post('/api/v1/sync').set('Authorization', `Bearer ${mrToken}`).send({ tracking: [tampered] });
    expect(bad.body.results.tracking[0].status).toBe('REJECTED');
    expect(bad.body.results.tracking[0].reason).toMatch(/DEVICE_SIGNATURE_INVALID/);
  });

  it('signed attendance start/end-day and signed sync attendance/DCR are accepted', async () => {
    const start = await request(app.getHttpServer()).post('/api/v1/attendance/start-day').set('Authorization', `Bearer ${mrToken}`)
      .send(signed('attendance.start-day', { clientId: 'sig-att-1', readings: [reading()], deviceTime: new Date().toISOString() }));
    expect(start.status).toBe(201);
    const unsignedEnd = await request(app.getHttpServer()).post('/api/v1/attendance/end-day').set('Authorization', `Bearer ${mrToken}`)
      .send({ readings: [reading()] });
    expect(unsignedEnd.status).toBe(403); expect(unsignedEnd.body.error.code).toBe('DEVICE_SIGNATURE_MISSING');
    const end = await request(app.getHttpServer()).post('/api/v1/attendance/end-day').set('Authorization', `Bearer ${mrToken}`)
      .send(signed('attendance.end-day', { readings: [reading()], deviceTime: new Date().toISOString() }));
    expect(end.status).toBe(201); expect(end.body.status).toBe('CLOSED');

    const karachiDate = new Date(Date.now() + 5 * 3600000).toISOString().slice(0, 10);
    const nowIso = new Date().toISOString();
    const syncAtt = await request(app.getHttpServer()).post('/api/v1/sync').set('Authorization', `Bearer ${mrToken}`)
      .send({ attendance: [signed('sync.attendance.attendance', { clientId: 'sig-att-sync-1', date: karachiDate, startTime: nowIso, deviceTime: nowIso, readings: [reading()] })] });
    expect(syncAtt.body.results.attendance[0].status).toBe('ACCEPTED');
  });

  it('live visit start: valid signature accepted, missing/tampered/wrong-version rejected', async () => {
    const ok = await request(app.getHttpServer()).post('/api/v1/visits/start').set('Authorization', `Bearer ${mrToken}`)
      .send(signed('visit.start', { clientId: 'sig-live-visit-1', doctorId, clinicId, readings: [reading()] }));
    expect(ok.status).toBe(201); expect(ok.body.status).toBe('IN_PROGRESS');
    liveVisitId = ok.body.id;

    const missing = await request(app.getHttpServer()).post('/api/v1/visits/start').set('Authorization', `Bearer ${mrToken}`)
      .send({ doctorId, clinicId, readings: [reading()] });
    expect(missing.status).toBe(403); expect(missing.body.error.code).toBe('DEVICE_SIGNATURE_MISSING');

    const legacyOnly = signed('visit.start', { doctorId, clinicId, readings: [reading()] }) as Record<string, unknown>;
    legacyOnly.signature = legacyOnly.deviceSignature; delete legacyOnly.deviceSignature;
    const legacy = await request(app.getHttpServer()).post('/api/v1/visits/start').set('Authorization', `Bearer ${mrToken}`).send(legacyOnly);
    expect(legacy.status).toBe(403); expect(legacy.body.error.code).toBe('DEVICE_SIGNATURE_MISSING');

    const tamperedPayload = signed('visit.planned-review', { clientId: 'sig-tamper-1', doctorId, reason: 'Clinic closed' });
    const tampered = await request(app.getHttpServer()).post('/api/v1/visits/planned-review').set('Authorization', `Bearer ${mrToken}`)
      .send({ ...tamperedPayload, reason: 'Edited after signing' });
    expect(tampered.status).toBe(403); expect(tampered.body.error.code).toBe('DEVICE_SIGNATURE_INVALID');

    const wrongVersion = { ...signed('visit.planned-review', { clientId: 'sig-ver-1', doctorId, reason: 'x' }), signatureVersion: 2 };
    const wv = await request(app.getHttpServer()).post('/api/v1/visits/planned-review').set('Authorization', `Bearer ${mrToken}`).send(wrongVersion);
    expect(wv.status).toBe(403); expect(wv.body.error.code).toBe('DEVICE_SIGNATURE_INVALID');

    const wrongSeq = { ...signed('visit.planned-review', { clientId: 'sig-seq-1', doctorId, reason: 'x' }), sequence: 0 };
    const ws = await request(app.getHttpServer()).post('/api/v1/visits/planned-review').set('Authorization', `Bearer ${mrToken}`).send(wrongSeq);
    expect(ws.status).toBe(403); expect(ws.body.error.code).toBe('DEVICE_SIGNATURE_INVALID');
  });

  it('signed DCR, clinic request and request-review are accepted; unsigned clinic request rejected', async () => {
    const dcr = await request(app.getHttpServer()).post(`/api/v1/visits/${liveVisitId}/dcr`).set('Authorization', `Bearer ${mrToken}`)
      .send(signed('visit.dcr', { summary: 'Discussed Product A', outcome: 'Positive' }));
    expect(dcr.status).toBe(201); expect(dcr.body.dcr.summary).toBe('Discussed Product A');
    const syncDcr = await request(app.getHttpServer()).post('/api/v1/sync').set('Authorization', `Bearer ${mrToken}`)
      .send({ dcrs: [signed('sync.dcr', { visitId: liveVisitId, summary: 'Updated via sync' })] });
    expect(syncDcr.body.results.dcrs[0].status).toBe('ACCEPTED');

    const pin = { doctorName: 'Dr. New', specialization: 'Cardiology', doctorClass: 'B', clinicName: 'New Clinic', address: 'Clifton', readings: [reading()] };
    const unsignedPin = await request(app.getHttpServer()).post('/api/v1/clinics/requests').set('Authorization', `Bearer ${mrToken}`).send(pin);
    expect(unsignedPin.status).toBe(403); expect(unsignedPin.body.error.code).toBe('DEVICE_SIGNATURE_MISSING');
    const signedPin = await request(app.getHttpServer()).post('/api/v1/clinics/requests').set('Authorization', `Bearer ${mrToken}`)
      .send(signed('clinic.request', pin));
    expect(signedPin.status).toBe(201); expect(signedPin.body.status).toBe('PENDING');

    const rr = await request(app.getHttpServer()).post(`/api/v1/visits/${liveVisitId}/request-review`).set('Authorization', `Bearer ${mrToken}`)
      .send(signed('visit.request-review', { reason: 'GPS drifted' }));
    expect(rr.status).toBe(201); expect(rr.body.reviewRequested).toBe(true);
  });

  it('employee ending own visit needs a signature; manager ending another user’s visit is exempt', async () => {
    const v = { id: store.id(), companyId, employeeId: mr.id, doctorId, clinicId, planEntryId: null, clientId: 'sig-end-1', status: 'IN_PROGRESS' as const, verdict: 'PROVISIONAL' as const, reasons: [], startTime: new Date(Date.now() - 10 * 60000).toISOString(), readings: [reading()], endReadings: [], policyVersion: 1, serverTime: store.now(), reviewRequested: false, createdAt: store.now(), updatedAt: store.now() };
    store.visits.set(v.id, v);
    const unsigned = await request(app.getHttpServer()).post(`/api/v1/visits/${v.id}/end`).set('Authorization', `Bearer ${mrToken}`).send({ readings: [reading()] });
    expect(unsigned.status).toBe(403); expect(unsigned.body.error.code).toBe('DEVICE_SIGNATURE_MISSING');
    expect(store.visits.get(v.id)?.status).toBe('IN_PROGRESS');
    const byManager = await request(app.getHttpServer()).post(`/api/v1/visits/${v.id}/end`).set('Authorization', `Bearer ${adminToken}`).send({ readings: [reading()] });
    expect(byManager.status).toBe(201);
    expect(store.visits.get(v.id)?.status).not.toBe('IN_PROGRESS');
  });

  it('legacy approved stub key: field actions and sync are rejected, approval of legacy pending refused', async () => {
    const dummySig = Buffer.alloc(64, 1).toString('base64');
    const live = await request(app.getHttpServer()).post('/api/v1/visits/start').set('Authorization', `Bearer ${legacyToken}`)
      .send({ doctorId, clinicId, readings: [reading()], deviceSignature: dummySig, signatureVersion: 1, signedAt: new Date().toISOString(), sequence: 1 });
    expect(live.status).toBe(403); expect(live.body.error.code).toBe('DEVICE_KEY_INVALID');

    const sync = await request(app.getHttpServer()).post('/api/v1/sync').set('Authorization', `Bearer ${legacyToken}`)
      .send({ tracking: [{ clientId: 'legacy-track-1', lat: 24.813, lng: 67.035, accuracy: 10, mock: false, timestamp: new Date().toISOString(), deviceSignature: dummySig, signatureVersion: 1, signedAt: new Date().toISOString(), sequence: 2 }] });
    expect(sync.body.results.tracking[0].status).toBe('REJECTED');
    expect(sync.body.results.tracking[0].reason).toMatch(/DEVICE_KEY_INVALID/);

    const pending: Device = { id: store.id(), companyId, userId: legacyMr.id, publicKey: 'pk-legacy-pending', platform: 'android', status: 'PENDING', attestation: null, autoRecoveries30d: 0, createdAt: store.now(), updatedAt: store.now() };
    store.devices.set(pending.id, pending);
    const approve = await request(app.getHttpServer()).post(`/api/v1/devices/${pending.id}/approve`).set('Authorization', `Bearer ${adminToken}`);
    expect(approve.status).toBe(400); expect(approve.body.error.code).toBe('DEVICE_KEY_INVALID');
    expect(store.devices.get(pending.id)?.status).toBe('PENDING');
  });

  it('refresh lifetime is 180 days (JWT, stored expiry and cookie)', async () => {
    expect(REFRESH_TOKEN_TTL_DAYS).toBe(180);
    const l = await login('mr.ali', 'Mr@123');
    expect(l.status).toBe(201);
    const payload = JSON.parse(Buffer.from(String(l.body.refreshToken).split('.')[1], 'base64url').toString('utf8')) as { iat: number; exp: number };
    expect(payload.exp - payload.iat).toBe(180 * 86400);
    expect(payload.exp - payload.iat).toBeGreaterThan(7 * 86400);
    const stored = store.refreshTokens.get(l.body.refreshToken);
    expect(stored).toBeDefined();
    expect(new Date(stored!.expiresAt).getTime()).toBeGreaterThan(Date.now() + 179 * 86400000);
    const cookies = ([] as string[]).concat(l.headers['set-cookie'] ?? []).join('; ');
    expect(cookies).toContain(`mrep_refresh=`);
    expect(cookies).toContain(`Max-Age=${180 * 86400}`);
  });

  it('refresh rejects suspended user / suspended company and revokes the presented token', async () => {
    const l1 = await login('mr.legacy', 'Mr@123');
    const t1 = l1.body.refreshToken as string;
    legacyMr.state = 'SUSPENDED'; // bypass endpoint revocation: refresh itself must refuse
    const r1 = await request(app.getHttpServer()).post('/api/v1/auth/refresh').send({ refreshToken: t1 });
    expect(r1.status).toBe(401);
    expect(store.refreshTokens.get(t1)?.revoked).toBe(true);
    legacyMr.state = 'ACTIVE';
    const replay = await request(app.getHttpServer()).post('/api/v1/auth/refresh').send({ refreshToken: t1 });
    expect(replay.status).toBe(401); // revoked token cannot be replayed after re-enable

    const l2 = await login('mr.otherco', 'Mr@123');
    const t2 = l2.body.refreshToken as string;
    store.companies.get(otherCompanyId)!.status = 'SUSPENDED';
    const r2 = await request(app.getHttpServer()).post('/api/v1/auth/refresh').send({ refreshToken: t2 });
    expect(r2.status).toBe(401);
    expect(store.refreshTokens.get(t2)?.revoked).toBe(true);
    store.companies.get(otherCompanyId)!.status = 'ACTIVE';
  });

  it('first device approval keeps the session; replacement approval revokes refresh tokens', async () => {
    // newUser registered a first device above; log in, then approve.
    const l1 = await login('mr.new', 'Mr@123');
    const deviceId = (globalThis as Record<string, unknown>).__newUserDeviceId as string;
    const approveFirst = await request(app.getHttpServer()).post(`/api/v1/devices/${deviceId}/approve`).set('Authorization', `Bearer ${adminToken}`);
    expect(approveFirst.status).toBe(201); expect(approveFirst.body.status).toBe('APPROVED');
    const stillValid = await request(app.getHttpServer()).post('/api/v1/auth/refresh').send({ refreshToken: l1.body.refreshToken });
    expect(stillValid.status).toBe(201);

    // mr.ali: replacement device approval ends the old session.
    const l2 = await login('mr.ali', 'Mr@123');
    const oldRefresh = l2.body.refreshToken as string;
    const replacementKey = makeDeviceKey();
    const reg = await request(app.getHttpServer()).post('/api/v1/devices/register').set('Authorization', `Bearer ${mrToken}`)
      .send({ publicKey: replacementKey.publicKey, keyAlgorithm: 'ES256', keyStorage: 'hardware', platform: 'android', attestationToken: 'stub-valid' });
    expect(reg.status).toBe(201); expect(reg.body.status).toBe('PENDING');
    const approve = await request(app.getHttpServer()).post(`/api/v1/devices/${reg.body.id}/approve`).set('Authorization', `Bearer ${adminToken}`);
    expect(approve.status).toBe(201); expect(approve.body.status).toBe('APPROVED');
    expect(store.refreshTokens.get(oldRefresh)?.revoked).toBe(true);
    const after = await request(app.getHttpServer()).post('/api/v1/auth/refresh').send({ refreshToken: oldRefresh });
    expect(after.status).toBe(401);
    mrKey = replacementKey; // approved device is now the replacement
  });

  it('live tracking batch and location-off require device signatures', async () => {
    const unsigned = await request(app.getHttpServer()).post('/api/v1/tracking/batch').set('Authorization', `Bearer ${mrToken}`)
      .send({ points: [{ clientId: 'live-track-unsigned', lat: 24.813, lng: 67.035, accuracy: 10, mock: false, timestamp: new Date().toISOString() }] });
    expect(unsigned.status).toBe(201);
    expect(unsigned.body.accepted).toBe(0);
    expect(unsigned.body.rejected).toBe(1);
    expect(unsigned.body.rejectedReasons.join(' ')).toMatch(/DEVICE_SIGNATURE_MISSING/);

    const point = signed('tracking.batch', { clientId: 'live-track-signed', lat: 24.813, lng: 67.035, accuracy: 10, mock: false, timestamp: new Date().toISOString() });
    const ok = await request(app.getHttpServer()).post('/api/v1/tracking/batch').set('Authorization', `Bearer ${mrToken}`).send({ points: [point] });
    expect(ok.status).toBe(201);
    expect(ok.body.rejected).toBe(0);
    expect(ok.body.accepted + ok.body.ignoredOutsideDuty).toBe(1);

    const offUnsigned = await request(app.getHttpServer()).post('/api/v1/tracking/location-off').set('Authorization', `Bearer ${mrToken}`)
      .send({ at: new Date().toISOString() });
    expect(offUnsigned.status).toBe(403);
    expect(offUnsigned.body.error.code).toBe('DEVICE_SIGNATURE_MISSING');
    const off = await request(app.getHttpServer()).post('/api/v1/tracking/location-off').set('Authorization', `Bearer ${mrToken}`)
      .send(signed('tracking.location-off', { at: new Date().toISOString() }));
    expect(off.status).toBe(201);
  });
});
