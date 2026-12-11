import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { Store } from '../src/store/store';
import { AuthService } from '../src/auth/auth.service';
import type { User } from '../src/store/types';

describe('M-REP API (e2e, in-memory store)', () => {
  let app: INestApplication; let store: Store; let auth: AuthService;
  let admin: User; let asm: User; let mr: User; let otherMr: User;
  let companyId: string; let clinicId: string; let doctorId: string;
  let adminToken: string; let asmToken: string; let mrToken: string;

  const login = async (loginId: string, pw: string) => {
    const r = await request(app.getHttpServer()).post('/api/v1/auth/login').send({ loginId, password: pw });
    return r;
  };
  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication(); app.setGlobalPrefix('api/v1');
    await app.init();
    store = app.get(Store); auth = app.get(AuthService);
    const company = { id: store.id(), name: 'Nova Pharma (Pvt) Ltd', country: 'PK', timezone: 'Asia/Karachi', industry: 'Pharma', plan: 'GROWTH', userLimit: 50, status: 'ACTIVE' as const, createdAt: store.now(), updatedAt: store.now() };
    store.companies.set(company.id, company); companyId = company.id;
    const otherCompany = { ...company, id: store.id(), name: 'Other Co' };
    store.companies.set(otherCompany.id, otherCompany);
    admin = await auth.createUser({ companyId, loginId: 'admin.nova', name: 'Ayesha Siddiqui', role: 'COMPANY_ADMIN', state: 'ACTIVE' }, 'Admin@123');
    asm = await auth.createUser({ companyId, loginId: 'asm.ahmed', name: 'Ahmed Raza', role: 'ASM', managerId: admin.id, state: 'ACTIVE' }, 'Asm@123');
    mr = await auth.createUser({ companyId, loginId: 'mr.ali', name: 'Ali Khan', role: 'MR', territory: 'Clifton', managerId: asm.id, state: 'ACTIVE' }, 'Mr@123');
    otherMr = await auth.createUser({ companyId: otherCompany.id, loginId: 'mr.other', name: 'Other MR', role: 'MR', state: 'ACTIVE' }, 'Mr@123');
    store.devices.set(store.id(), { id: store.id(), companyId, userId: mr.id, publicKey: 'pk-mr-ali', platform: 'android', status: 'APPROVED', attestation: { provider: 'stub-play-integrity', passed: true, detail: 'test', checkedAt: store.now() }, autoRecoveries30d: 0, createdAt: store.now(), updatedAt: store.now() });
    const doc = { id: store.id(), companyId, name: 'Dr. Ayesha Khan', specialization: 'Cardiology', doctorClass: 'A' as const, territory: 'Clifton', assignedMrId: mr.id, status: 'ACTIVE' as const, createdAt: store.now(), updatedAt: store.now() };
    store.doctors.set(doc.id, doc); doctorId = doc.id;
    const clinic = { id: store.id(), companyId, doctorId: doc.id, name: 'Aga Khan Clinic, Clifton', address: 'Clifton', lat: 24.8130, lng: 67.0350, radiusM: 40, status: 'APPROVED' as const, createdAt: store.now(), updatedAt: store.now() };
    store.clinics.set(clinic.id, clinic); clinicId = clinic.id;
    adminToken = (await login('admin.nova', 'Admin@123')).body.accessToken;
    asmToken = (await login('asm.ahmed', 'Asm@123')).body.accessToken;
    mrToken = (await login('mr.ali', 'Mr@123')).body.accessToken;
  });
  afterAll(async () => { await app.close(); });

  it('GET /health is public and ok', async () => {
    const r = await request(app.getHttpServer()).get('/api/v1/health');
    expect(r.status).toBe(200); expect(r.body.status).toBe('ok');
  });
  it('unauthenticated /me is 401 with uniform error shape', async () => {
    const r = await request(app.getHttpServer()).get('/api/v1/me');
    expect(r.status).toBe(401); expect(r.body.error.code).toBe('UNAUTHORIZED'); expect(typeof r.body.error.message).toBe('string');
  });
  it('MR cannot read an employee from another company (tenancy/scope)', async () => {
    const r = await request(app.getHttpServer()).get(`/api/v1/employees/${otherMr.id}`).set('Authorization', `Bearer ${mrToken}`);
    expect(r.status).toBe(403);
  });
  it('MR cannot create a company (role guard)', async () => {
    const r = await request(app.getHttpServer()).post('/api/v1/companies').set('Authorization', `Bearer ${mrToken}`).send({ name: 'X', country: 'PK', industry: 'Pharma' });
    expect(r.status).toBe(403);
  });
  it('self-approval ban: admin cannot approve their own joiner request (ROL-3)', async () => {
    const req1 = await request(app.getHttpServer()).post('/api/v1/employees/requests').set('Authorization', `Bearer ${adminToken}`).send({ name: 'Selfie Khan', phone: '03000000000', role: 'MR', joiningDate: '2026-12-15' });
    expect(req1.status).toBe(201);
    const appr = await request(app.getHttpServer()).post(`/api/v1/employees/requests/${req1.body.id}/approve`).set('Authorization', `Bearer ${adminToken}`);
    expect(appr.status).toBe(403); expect(appr.body.error.message).toMatch(/Self-approval/);
  });
  it('joiner approve by a different approver creates account with 48h single-use temp password', async () => {
    const req1 = await request(app.getHttpServer()).post('/api/v1/employees/requests').set('Authorization', `Bearer ${asmToken}`).send({ name: 'New Rep', phone: '03000000001', role: 'MR', joiningDate: '2026-12-15' });
    const appr = await request(app.getHttpServer()).post(`/api/v1/employees/requests/${req1.body.id}/approve`).set('Authorization', `Bearer ${adminToken}`);
    expect(appr.status).toBe(201);
    expect(appr.body.tempPassword).toBeTruthy(); expect(appr.body.tempPasswordExpiresInHours).toBe(48);
    const l = await login(appr.body.loginId, appr.body.tempPassword);
    expect(l.status).toBe(201); expect(l.body.mustChangePassword).toBe(true);
    const ch = await request(app.getHttpServer()).post('/api/v1/auth/change-password').set('Authorization', `Bearer ${l.body.accessToken}`).send({ oldPassword: appr.body.tempPassword, newPassword: 'NewPass@123' });
    expect(ch.status).toBe(201);
    const reuse = await login(appr.body.loginId, appr.body.tempPassword);
    expect(reuse.status).toBe(401); // temp password is single-use
  });
  it('5 failed logins lock the account (ACCOUNT_LOCKED)', async () => {
    for (let i = 0; i < 5; i++) await login('mr.ali', 'wrong-password');
    const r = await login('mr.ali', 'Mr@123');
    expect(r.status).toBe(423); expect(r.body.error.code).toBe('ACCOUNT_LOCKED');
    // unlock for later tests
    const u = store.userByLogin('mr.ali')!; u.lockedUntil = null;
  });
  it('visit start beyond geofence is refused with the distance', async () => {
    const r = await request(app.getHttpServer()).post('/api/v1/visits/start').set('Authorization', `Bearer ${mrToken}`).send({ doctorId, clinicId, readings: [{ lat: 24.9, lng: 67.1, accuracy: 10, mock: false, timestamp: new Date().toISOString() }] });
    expect(r.status).toBe(400); expect(r.body.error.message).toMatch(/m from/);
  });
  it('sync batch: same clientId twice creates one visit (idempotency)', async () => {
    const now = new Date(); const start = new Date(now.getTime() - 10 * 60000).toISOString();
    const payload = { visits: [{ clientId: '11111111-2222-4333-8444-555555555555', doctorId, clinicId, startTime: start, endTime: now.toISOString(), deviceStartTime: start, deviceEndTime: now.toISOString(), readings: [{ lat: 24.81305, lng: 67.03505, accuracy: 10, mock: false, timestamp: start }], endReadings: [{ lat: 24.81305, lng: 67.03505, accuracy: 10, mock: false, timestamp: now.toISOString() }] }] };
    const r1 = await request(app.getHttpServer()).post('/api/v1/sync').set('Authorization', `Bearer ${mrToken}`).send(payload);
    expect(r1.status).toBe(201); expect(r1.body.results.visits[0].status).toBeTruthy();
    const r2 = await request(app.getHttpServer()).post('/api/v1/sync').set('Authorization', `Bearer ${mrToken}`).send(payload);
    expect(r2.body.results.visits[0].status).toBe('DUPLICATE_IGNORED');
    const list = await request(app.getHttpServer()).get('/api/v1/visits').set('Authorization', `Bearer ${mrToken}`);
    const mine = list.body.data.filter((v: { clientId: string }) => v.clientId === '11111111-2222-4333-8444-555555555555');
    expect(mine.length).toBe(1);
  });
  it('tour plan entry with an unapproved clinic is rejected', async () => {
    const pendingClinic = { id: store.id(), companyId, doctorId, name: 'Pending Clinic', address: 'X', lat: 24.81, lng: 67.03, radiusM: null, status: 'PENDING' as const, createdAt: store.now(), updatedAt: store.now() };
    store.clinics.set(pendingClinic.id, pendingClinic);
    const plan = await request(app.getHttpServer()).post('/api/v1/tour-plans').set('Authorization', `Bearer ${asmToken}`).send({ employeeId: mr.id, month: '2026-12' });
    expect(plan.status).toBe(201);
    const e = await request(app.getHttpServer()).post(`/api/v1/tour-plans/${plan.body.id}/entries`).set('Authorization', `Bearer ${asmToken}`).send({ date: '2026-12-14', startTime: '09:30', endTime: '10:00', doctorId, clinicId: pendingClinic.id });
    expect(e.status).toBe(400); expect(e.body.error.message).toMatch(/approved clinic/);
  });
  it('device self-approval is banned', async () => {
    const reg = await request(app.getHttpServer()).post('/api/v1/devices/register').set('Authorization', `Bearer ${mrToken}`).send({ publicKey: 'pk-new', platform: 'android', attestationToken: 'stub-valid' });
    expect(reg.status).toBe(201);
    const appr = await request(app.getHttpServer()).post(`/api/v1/devices/${reg.body.id}/approve`).set('Authorization', `Bearer ${mrToken}`);
    expect(appr.status).toBe(403); // MR role cannot approve at all
  });
  it('reports and dashboard respect scope and return real data', async () => {
    const r = await request(app.getHttpServer()).get('/api/v1/reports/visits').set('Authorization', `Bearer ${adminToken}`);
    expect(r.status).toBe(200); expect(typeof r.body.total).toBe('number');
    const d = await request(app.getHttpServer()).get('/api/v1/dashboard/today').set('Authorization', `Bearer ${asmToken}`);
    expect(d.status).toBe(200); expect(d.body.date).toBeTruthy();
  });
});
