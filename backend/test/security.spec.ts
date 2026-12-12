import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import * as jwt from 'jsonwebtoken';
import { AppModule } from '../src/app.module';
import { Store } from '../src/store/store';
import { AuthService } from '../src/auth/auth.service';
import type { User } from '../src/store/types';
import { makeDeviceKey, signPayload, type TestDeviceKey } from './device-signing';

/**
 * Security regression tests (SECURITY-AUDIT 2026-12-12).
 *
 * Each test pins a vulnerability that was found live or in code review
 * and fixed in this audit. If any of these regress, the test fails.
 * The dev JWT secret is deliberately NOT used here — tokens are minted
 * only through the real /auth/login flow, except for the forgery tests.
 */
describe('M-REP security regressions', () => {
  let app: INestApplication; let store: Store; let auth: AuthService;
  let admin: User; let mr: User; let mr2: User; let otherMr: User;
  let companyId: string; let otherCompanyId: string;
  let clinicId: string; let otherClinicId: string; let doctorId: string; let otherDoctorId: string;
  let mrToken: string; let adminToken: string;
  const deviceKeys = new Map<string, TestDeviceKey>();

  const login = async (loginId: string, pw: string) => {
    const r = await request(app.getHttpServer()).post('/api/v1/auth/login').send({ loginId, password: pw });
    return r;
  };
  const reading = (lat = 24.813, lng = 67.035) => ({ lat, lng, accuracy: 5, mock: false, timestamp: new Date().toISOString() });
  const signed = (kind: string, payload: Record<string, unknown>) => signPayload(deviceKeys.get('mr.ali')!, kind, payload);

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
    mr = await auth.createUser({ companyId, loginId: 'mr.ali', name: 'Ali Khan', role: 'MR', territory: 'Clifton', state: 'ACTIVE' }, 'Mr@123');
    mr2 = await auth.createUser({ companyId, loginId: 'mr.sara', name: 'Sara Malik', role: 'MR', territory: 'Gulshan', state: 'ACTIVE' }, 'Mr@123');
    otherMr = await auth.createUser({ companyId: otherCompanyId, loginId: 'mr.other', name: 'Other MR', role: 'MR', state: 'ACTIVE' }, 'Mr@123');
    for (const u of [mr, mr2]) {
      const key = makeDeviceKey(); deviceKeys.set(u.loginId, key);
      store.devices.set(store.id(), { id: store.id(), companyId, userId: u.id, publicKey: key.publicKey, keyAlgorithm: key.keyAlgorithm, keyStorage: key.keyStorage, platform: 'android', status: 'APPROVED', attestation: { provider: 'stub-play-integrity', passed: true, detail: 'test', checkedAt: store.now() }, autoRecoveries30d: 0, createdAt: store.now(), updatedAt: store.now() });
    }
    const doc = { id: store.id(), companyId, name: 'Dr. Ayesha Khan', specialization: 'Cardiology', doctorClass: 'A' as const, territory: 'Clifton', assignedMrId: mr.id, status: 'ACTIVE' as const, createdAt: store.now(), updatedAt: store.now() };
    store.doctors.set(doc.id, doc); doctorId = doc.id;
    const clinic = { id: store.id(), companyId, doctorId: doc.id, name: 'Aga Khan Clinic, Clifton', address: 'Clifton', lat: 24.8130, lng: 67.0350, radiusM: 40, status: 'APPROVED' as const, createdAt: store.now(), updatedAt: store.now() };
    store.clinics.set(clinic.id, clinic); clinicId = clinic.id;
    const otherDoc = { id: store.id(), companyId: otherCompanyId, name: 'Dr. Other', specialization: 'Cardiology', doctorClass: 'A' as const, status: 'ACTIVE' as const, createdAt: store.now(), updatedAt: store.now() };
    store.doctors.set(otherDoc.id, otherDoc); otherDoctorId = otherDoc.id;
    const otherClinic = { id: store.id(), companyId: otherCompanyId, doctorId: otherDoc.id, name: 'Other Clinic', address: 'Elsewhere', lat: 25.0, lng: 67.5, radiusM: 40, status: 'APPROVED' as const, createdAt: store.now(), updatedAt: store.now() };
    store.clinics.set(otherClinic.id, otherClinic); otherClinicId = otherClinic.id;
    adminToken = (await login('admin.nova', 'Admin@123')).body.accessToken;
    mrToken = (await login('mr.ali', 'Mr@123')).body.accessToken;
  });
  afterAll(async () => { await app.close(); });

  it('GET /employees never leaks password hashes', async () => {
    const r = await request(app.getHttpServer()).get('/api/v1/employees').set('Authorization', `Bearer ${adminToken}`);
    expect(r.status).toBe(200);
    expect(JSON.stringify(r.body)).not.toContain('passwordHash');
    expect(JSON.stringify(r.body)).not.toContain('tempPasswordHash');
  });

  it('sync DCR on another MR’s visit is rejected (IDOR)', async () => {
    const v = { id: store.id(), companyId, employeeId: mr2.id, doctorId, clinicId, planEntryId: null, clientId: 'sec-dcr-1', status: 'FLAGGED' as const, verdict: 'FLAGGED' as const, reasons: [], startTime: store.now(), readings: [], endReadings: [], policyVersion: 1, serverTime: store.now(), reviewRequested: false, createdAt: store.now(), updatedAt: store.now() };
    store.visits.set(v.id, v);
    const r = await request(app.getHttpServer()).post('/api/v1/sync').set('Authorization', `Bearer ${mrToken}`)
      .send({ dcrs: [signed('sync.dcr', { visitId: v.id, summary: 'forged DCR' })] });
    expect(r.status).toBe(201);
    expect(r.body.results.dcrs[0].status).toBe('REJECTED');
    expect(store.visits.get(v.id)?.dcr).toBeUndefined();
  });

  it('sync visit at another company’s clinic is rejected', async () => {
    const t = new Date().toISOString();
    const r = await request(app.getHttpServer()).post('/api/v1/sync').set('Authorization', `Bearer ${mrToken}`)
      .send({ visits: [signed('sync.visit.visit', { clientId: 'sec-xclinic-1', doctorId: otherDoctorId, clinicId: otherClinicId, startTime: t, endTime: t, deviceStartTime: t, deviceEndTime: t, readings: [reading(25.0, 67.5)] })] });
    expect(r.status).toBe(201);
    expect(r.body.results.visits[0].status).toBe('REJECTED');
  });

  it('live visit start at another company’s clinic is rejected', async () => {
    const r = await request(app.getHttpServer()).post('/api/v1/visits/start').set('Authorization', `Bearer ${mrToken}`)
      .send(signed('visit.start', { doctorId: otherDoctorId, clinicId: otherClinicId, readings: [reading(25.0, 67.5)] }));
    expect(r.status).toBe(404);
  });

  it('sync attendance without GPS is rejected', async () => {
    const r = await request(app.getHttpServer()).post('/api/v1/sync').set('Authorization', `Bearer ${mrToken}`)
      .send({ attendance: [signed('sync.attendance.attendance', { clientId: 'sec-att-nogps', date: new Date().toISOString().slice(0, 10), startTime: new Date().toISOString(), endTime: new Date().toISOString() })] });
    expect(r.status).toBe(201);
    expect(r.body.results.attendance[0].status).toBe('REJECTED');
  });

  it('sync attendance with a backdated date is rejected', async () => {
    const r = await request(app.getHttpServer()).post('/api/v1/sync').set('Authorization', `Bearer ${mrToken}`)
      .send({ attendance: [signed('sync.attendance.attendance', { clientId: 'sec-att-old', date: '2020-01-05', startTime: '2020-01-05T09:00:00Z', endTime: '2020-01-05T18:00:00Z', latitude: 24.813, longitude: 67.035, accuracyM: 5, deviceTime: '2020-01-05T09:00:00Z' })] });
    expect(r.status).toBe(201);
    expect(r.body.results.attendance[0].status).toBe('REJECTED');
  });

  it('live start-day ignores a client-supplied past date', async () => {
    const r = await request(app.getHttpServer()).post('/api/v1/attendance/start-day').set('Authorization', `Bearer ${mrToken}`)
      .send(signed('attendance.start-day', { date: '2020-01-05', readings: [reading()] }));
    expect(r.status).toBe(201);
    expect(r.body.date).not.toBe('2020-01-05');
  });

  it('uploads sign-url strips path traversal and rejects non-images', async () => {
    const r = await request(app.getHttpServer()).post('/api/v1/uploads/sign-url').set('Authorization', `Bearer ${mrToken}`)
      .send({ fileName: '../../../other-company/evil.jpg', contentType: 'image/jpeg' });
    expect(r.status).toBe(201);
    expect(r.body.objectKey).not.toContain('..');
    expect(r.body.objectKey).not.toContain('other-company');
    const r2 = await request(app.getHttpServer()).post('/api/v1/uploads/sign-url').set('Authorization', `Bearer ${mrToken}`)
      .send({ fileName: 'x.exe', contentType: 'application/x-msdownload' });
    expect(r2.status).toBe(400);
  });

  it('replaying a revoked refresh token revokes all sessions (reuse detection)', async () => {
    const l = await login('mr.ali', 'Mr@123');
    expect(l.status).toBe(201);
    const oldRefresh = l.body.refreshToken as string;
    const r1 = await request(app.getHttpServer()).post('/api/v1/auth/refresh').send({ refreshToken: oldRefresh });
    expect(r1.status).toBe(201);
    const newRefresh = r1.body.refreshToken as string;
    const replay = await request(app.getHttpServer()).post('/api/v1/auth/refresh').send({ refreshToken: oldRefresh });
    expect(replay.status).toBe(401);
    const after = await request(app.getHttpServer()).post('/api/v1/auth/refresh').send({ refreshToken: newRefresh });
    expect(after.status).toBe(401); // reuse detection revoked everything
  });

  it('changing password revokes existing refresh tokens', async () => {
    const l = await login('mr.sara', 'Mr@123');
    expect(l.status).toBe(201);
    const ch = await request(app.getHttpServer()).post('/api/v1/auth/change-password').set('Authorization', `Bearer ${l.body.accessToken}`)
      .send({ oldPassword: 'Mr@123', newPassword: 'NewPass@123' });
    expect(ch.status).toBe(201);
    const r = await request(app.getHttpServer()).post('/api/v1/auth/refresh').send({ refreshToken: l.body.refreshToken });
    expect(r.status).toBe(401);
    // restore mr.sara's password for other tests (state is per-suite)
    const u = store.userByLogin('mr.sara');
    if (u) { const bcrypt = await import('bcryptjs'); u.passwordHash = await bcrypt.hash('Mr@123', 10); }
  });

  it('a token forged with the old published dev secret is rejected', async () => {
    const forged = jwt.sign({ sub: mr.id, loginId: 'mr.ali', role: 'MR', companyId }, 'dev-access-secret-change-me-32-chars', { expiresIn: '15m' });
    const r = await request(app.getHttpServer()).get('/api/v1/me').set('Authorization', `Bearer ${forged}`);
    expect(r.status).toBe(401);
  });

  it('an alg=none token is rejected', async () => {
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ sub: mr.id, loginId: 'mr.ali', role: 'MR', companyId })).toString('base64url');
    const r = await request(app.getHttpServer()).get('/api/v1/me').set('Authorization', `Bearer ${header}.${payload}.`);
    expect(r.status).toBe(401);
  });

  it('health endpoint leaks no counts or error text', async () => {
    const r = await request(app.getHttpServer()).get('/api/v1/health');
    expect(r.status).toBe(200);
    expect(r.body.counts).toBeUndefined();
    expect(r.body.lastFlushError).toBeUndefined();
  });
});
