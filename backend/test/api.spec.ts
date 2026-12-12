import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { Store } from '../src/store/store';
import { AuthService } from '../src/auth/auth.service';
import type { User } from '../src/store/types';
import { makeDeviceKey, signPayload, type TestDeviceKey } from './device-signing';

describe('M-REP API (e2e, in-memory store)', () => {
  let app: INestApplication; let store: Store; let auth: AuthService;
  let admin: User; let asm: User; let mr: User; let otherMr: User; let superAdmin: User;
  let companyId: string; let clinicId: string; let doctorId: string;
  let adminToken: string; let asmToken: string; let mrToken: string; let superToken: string;
  const mrKey: TestDeviceKey = makeDeviceKey();

  const login = async (loginId: string, pw: string) => {
    const r = await request(app.getHttpServer()).post('/api/v1/auth/login').send({ loginId, password: pw });
    return r;
  };
  const signed = (kind: string, payload: Record<string, unknown>) => signPayload(mrKey, kind, payload);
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
    superAdmin = await auth.createUser({ companyId: null, loginId: 'super.test', name: 'Super Admin', role: 'SUPER_ADMIN', state: 'ACTIVE' }, 'Super@123');
    store.devices.set(store.id(), { id: store.id(), companyId, userId: mr.id, publicKey: mrKey.publicKey, keyAlgorithm: mrKey.keyAlgorithm, keyStorage: mrKey.keyStorage, platform: 'android', status: 'APPROVED', attestation: { provider: 'stub-play-integrity', passed: true, detail: 'test', checkedAt: store.now() }, autoRecoveries30d: 0, createdAt: store.now(), updatedAt: store.now() });
    const doc = { id: store.id(), companyId, name: 'Dr. Ayesha Khan', specialization: 'Cardiology', doctorClass: 'A' as const, territory: 'Clifton', assignedMrId: mr.id, status: 'ACTIVE' as const, createdAt: store.now(), updatedAt: store.now() };
    store.doctors.set(doc.id, doc); doctorId = doc.id;
    const clinic = { id: store.id(), companyId, doctorId: doc.id, name: 'Aga Khan Clinic, Clifton', address: 'Clifton', lat: 24.8130, lng: 67.0350, radiusM: 40, status: 'APPROVED' as const, createdAt: store.now(), updatedAt: store.now() };
    store.clinics.set(clinic.id, clinic); clinicId = clinic.id;
    adminToken = (await login('admin.nova', 'Admin@123')).body.accessToken;
    asmToken = (await login('asm.ahmed', 'Asm@123')).body.accessToken;
    mrToken = (await login('mr.ali', 'Mr@123')).body.accessToken;
    superToken = (await login('super.test', 'Super@123')).body.accessToken;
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
    const ch = await request(app.getHttpServer()).post('/api/v1/auth/change-password').set('Authorization', `Bearer ${l.body.accessToken}`).send({ currentPassword: appr.body.tempPassword, newPassword: 'NewPass@123' }); // FULL-CHECK: web/mobile payload name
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
    const r = await request(app.getHttpServer()).post('/api/v1/visits/start').set('Authorization', `Bearer ${mrToken}`).send(signed('visit.start', { doctorId, clinicId, readings: [{ lat: 24.9, lng: 67.1, accuracy: 10, mock: false, timestamp: new Date().toISOString() }] }));
    expect(r.status).toBe(400); expect(r.body.error.message).toMatch(/m from/);
  });
  it('M13: visit start with no GPS readings is refused (was: started with no GPS)', async () => {
    const r = await request(app.getHttpServer()).post('/api/v1/visits/start').set('Authorization', `Bearer ${mrToken}`).send(signed('visit.start', { doctorId, clinicId, readings: [] }));
    expect(r.status).toBe(400); expect(r.body.error.message).toMatch(/NO_GPS_READINGS/);
  });
  it('M13: visit start with fabricated readings (accuracy 0, future timestamp) is refused', async () => {
    const future = new Date(Date.now() + 60 * 60000).toISOString();
    const r = await request(app.getHttpServer()).post('/api/v1/visits/start').set('Authorization', `Bearer ${mrToken}`).send(signed('visit.start', { doctorId, clinicId, readings: [{ lat: 24.81305, lng: 67.03505, accuracy: 0, mock: false, timestamp: future }] }));
    expect(r.status).toBe(400); expect(r.body.error.message).toMatch(/Invalid GPS readings/);
  });
  it('M13: sync visit with mocked readings is REJECTED, never verified', async () => {
    const now = new Date(); const start = new Date(now.getTime() - 10 * 60000).toISOString();
    const payload = { visits: [signed('sync.visit.visit', { clientId: '66666666-7777-4888-9999-aaaaaaaaaaaa', doctorId, clinicId, startTime: start, endTime: now.toISOString(), deviceStartTime: start, deviceEndTime: now.toISOString(), readings: [{ lat: 24.81305, lng: 67.03505, accuracy: 10, mock: true, timestamp: start }], endReadings: [{ lat: 24.81305, lng: 67.03505, accuracy: 10, mock: false, timestamp: now.toISOString() }] })] };
    const r = await request(app.getHttpServer()).post('/api/v1/sync').set('Authorization', `Bearer ${mrToken}`).send(payload);
    expect(r.status).toBe(201);
    expect(r.body.results.visits[0].status).toBe('REJECTED');
    expect((r.body.results.visits[0].reasons as string[]).join(' ')).toContain('MOCK_LOCATION_DETECTED');
  });
  it('sync batch: same clientId twice creates one visit (idempotency)', async () => {
    const now = new Date(); const start = new Date(now.getTime() - 10 * 60000).toISOString();
    const payload = { visits: [signed('sync.visit.visit', { clientId: '11111111-2222-4333-8444-555555555555', doctorId, clinicId, startTime: start, endTime: now.toISOString(), deviceStartTime: start, deviceEndTime: now.toISOString(), readings: [{ lat: 24.81305, lng: 67.03505, accuracy: 10, mock: false, timestamp: start }], endReadings: [{ lat: 24.81305, lng: 67.03505, accuracy: 10, mock: false, timestamp: now.toISOString() }] })] };
    const r1 = await request(app.getHttpServer()).post('/api/v1/sync').set('Authorization', `Bearer ${mrToken}`).send(payload);
    expect(r1.status).toBe(201); expect(r1.body.results.visits[0].status).toBeTruthy();
    // Step 4 fix: clock-drift is judged on the END device time, not the start
    // device time — a 10-min visit whose device end time matches the server
    // must NOT trip CLOCK_DRIFT (previously every visit >= 5 min flagged).
    expect((r1.body.results.visits[0].reasons as string[]).join(' ')).not.toContain('CLOCK_DRIFT');
    const r2 = await request(app.getHttpServer()).post('/api/v1/sync').set('Authorization', `Bearer ${mrToken}`).send(payload);
    expect(r2.body.results.visits[0].status).toBe('DUPLICATE_IGNORED');
    const list = await request(app.getHttpServer()).get('/api/v1/visits').set('Authorization', `Bearer ${mrToken}`);
    const mine = list.body.data.filter((v: { clientId: string }) => v.clientId === '11111111-2222-4333-8444-555555555555');
    expect(mine.length).toBe(1);
  });
  it('sync batch: visit without deviceEndTime still flags CLOCK_DRIFT (fallback to start time)', async () => {
    // Window 40–30 min ago: no overlap with the earlier test's visit (same
    // doctor), so the only expected flag is CLOCK_DRIFT from the start time.
    const now = new Date(); const end = new Date(now.getTime() - 30 * 60000).toISOString(); const start = new Date(now.getTime() - 40 * 60000).toISOString();
    const payload = { visits: [signed('sync.visit.visit', { clientId: '22222222-3333-4444-8555-666666666666', doctorId, clinicId, startTime: start, endTime: end, deviceStartTime: start, readings: [{ lat: 24.81305, lng: 67.03505, accuracy: 10, mock: false, timestamp: start }], endReadings: [{ lat: 24.81305, lng: 67.03505, accuracy: 10, mock: false, timestamp: end }] })] };
    const r = await request(app.getHttpServer()).post('/api/v1/sync').set('Authorization', `Bearer ${mrToken}`).send(payload);
    expect(r.status).toBe(201);
    expect(r.body.results.visits[0].status).toBe('FLAGGED');
    expect((r.body.results.visits[0].reasons as string[]).join(' ')).toContain('CLOCK_DRIFT');
  });
  it('sync batch: visit already started live is not duplicated by the outbox sync', async () => {
    const clientId = '33333333-4444-4555-8666-777777777777';
    const started = await request(app.getHttpServer()).post('/api/v1/visits/start').set('Authorization', `Bearer ${mrToken}`).send(signed('visit.start', { clientId, doctorId, clinicId, readings: [{ lat: 24.81305, lng: 67.03505, accuracy: 10, mock: false, timestamp: new Date().toISOString() }] }));
    expect(started.status).toBe(201);
    const now = new Date(); const start = new Date(now.getTime() - 10 * 60000).toISOString();
    const payload = { visits: [signed('sync.visit.visit', { clientId, doctorId, clinicId, startTime: start, endTime: now.toISOString(), deviceStartTime: start, deviceEndTime: now.toISOString(), readings: [{ lat: 24.81305, lng: 67.03505, accuracy: 10, mock: false, timestamp: start }], endReadings: [{ lat: 24.81305, lng: 67.03505, accuracy: 10, mock: false, timestamp: now.toISOString() }] })] };
    const r = await request(app.getHttpServer()).post('/api/v1/sync').set('Authorization', `Bearer ${mrToken}`).send(payload);
    expect(r.body.results.visits[0].status).toBe('DUPLICATE_IGNORED');
    const list = await request(app.getHttpServer()).get('/api/v1/visits').set('Authorization', `Bearer ${mrToken}`);
    const mine = list.body.data.filter((v: { clientId: string }) => v.clientId === clientId);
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
    const newKey = makeDeviceKey();
    const reg = await request(app.getHttpServer()).post('/api/v1/devices/register').set('Authorization', `Bearer ${mrToken}`).send({ publicKey: newKey.publicKey, keyAlgorithm: 'ES256', keyStorage: 'hardware', platform: 'android', attestationToken: 'stub-valid' });
    expect(reg.status).toBe(201);
    const appr = await request(app.getHttpServer()).post(`/api/v1/devices/${reg.body.id}/approve`).set('Authorization', `Bearer ${mrToken}`);
    expect(appr.status).toBe(403); // MR role cannot approve at all
  });
  it('GET /devices lists company devices for managers (Step 4 web fix)', async () => {
    const r = await request(app.getHttpServer()).get('/api/v1/devices').set('Authorization', `Bearer ${asmToken}`);
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body.data)).toBe(true);
    expect(r.body.data.some((d: { userId: string }) => d.userId === mr.id)).toBe(true);
    const mrList = await request(app.getHttpServer()).get('/api/v1/devices').set('Authorization', `Bearer ${mrToken}`);
    // FULL-CHECK: MRs list only their OWN devices (was 403, which made
    // every MR web page fire a failing request).
    expect(mrList.status).toBe(200);
    expect(mrList.body.data.every((d: { userId: string }) => d.userId === mr.id)).toBe(true);
  });
  it('GET /clinics/requests lists pin requests (Step 4 route-order fix)', async () => {
    // 'requests' must not be swallowed by GET /clinics/:id (was 404).
    const r = await request(app.getHttpServer()).get('/api/v1/clinics/requests').set('Authorization', `Bearer ${asmToken}`);
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body.data)).toBe(true);
  });
  it('reports and dashboard respect scope and return real data', async () => {
    const r = await request(app.getHttpServer()).get('/api/v1/reports/visits').set('Authorization', `Bearer ${adminToken}`);
    expect(r.status).toBe(200); expect(typeof r.body.total).toBe('number');
    const d = await request(app.getHttpServer()).get('/api/v1/dashboard/today').set('Authorization', `Bearer ${asmToken}`);
    expect(d.status).toBe(200); expect(d.body.date).toBeTruthy();
  });
  it('planned-visit Request Review creates a FLAGGED record and is idempotent (Step 6)', async () => {
    // OPS-9: a planned visit that could never start has no visit id — the
    // old POST /visits/:id/request-review 404d on the local UUID.
    const body = signed('visit.planned-review', { clientId: '44444444-5555-4666-8777-888888888888', doctorId, reason: 'Clinic was closed early' });
    const r1 = await request(app.getHttpServer()).post('/api/v1/visits/planned-review').set('Authorization', `Bearer ${mrToken}`).send(body);
    expect(r1.status).toBe(201);
    expect(r1.body.status).toBe('FLAGGED'); expect(r1.body.verdict).toBe('FLAGGED');
    expect(r1.body.reviewRequested).toBe(true); expect(r1.body.clinicId).toBe(clinicId);
    const r2 = await request(app.getHttpServer()).post('/api/v1/visits/planned-review').set('Authorization', `Bearer ${mrToken}`).send(body);
    expect(r2.status).toBe(201); expect(r2.body.id).toBe(r1.body.id); // same clientId, no duplicate
    const list = await request(app.getHttpServer()).get('/api/v1/visits').set('Authorization', `Bearer ${mrToken}`);
    expect(list.body.data.filter((v: { clientId: string }) => v.clientId === body.clientId).length).toBe(1);
  });
  it('planned-visit Request Review via /sync resolves the clinic and is not rejected (Step 6)', async () => {
    // The offline outbox item carries no clinicId/times/readings — the old
    // sync path rejected it as 'Clinic not found' forever.
    const clientId = '55555555-6666-4777-8888-999999999999';
    const entry = signed('sync.visit.request-review', { clientId, type: 'request-review', doctorId, reason: 'Doctor was on leave' });
    const r = await request(app.getHttpServer()).post('/api/v1/sync').set('Authorization', `Bearer ${mrToken}`).send({ visits: [entry] });
    expect(r.status).toBe(201);
    expect(r.body.results.visits[0].status).toBe('FLAGGED');
    expect(r.body.results.visits[0].verdict).toBe('FLAGGED');
    const again = await request(app.getHttpServer()).post('/api/v1/sync').set('Authorization', `Bearer ${mrToken}`).send({ visits: [entry] });
    expect(again.body.results.visits[0].status).toBe('FLAGGED'); // idempotent retry, still one record
    const list = await request(app.getHttpServer()).get('/api/v1/visits').set('Authorization', `Bearer ${mrToken}`);
    expect(list.body.data.filter((v: { clientId: string }) => v.clientId === clientId).length).toBe(1);
  });
  it('company-less user cannot register a device (Step 6 UUID fix)', async () => {
    // Previously companyId '' was stored — an invalid UUID that made the
    // Postgres flush fail and silently dropped the row. Now rejected early.
    const superKey = makeDeviceKey();
    const r = await request(app.getHttpServer()).post('/api/v1/devices/register').set('Authorization', `Bearer ${superToken}`).send({ publicKey: superKey.publicKey, keyAlgorithm: 'ES256', keyStorage: 'software', platform: 'android', attestationToken: 'stub-valid' });
    expect(r.status).toBe(400); expect(r.body.error.message).toMatch(/No company/);
    const mine = await request(app.getHttpServer()).get('/api/v1/devices/mine').set('Authorization', `Bearer ${superToken}`);
    expect(mine.body.filter((d: { publicKey: string }) => d.publicKey === superKey.publicKey).length).toBe(0);
  });
  it('creating a company also creates its first Company Admin with a one-time temp password (FULL-CHECK)', async () => {
    const noAdmin = await request(app.getHttpServer()).post('/api/v1/companies').set('Authorization', `Bearer ${superToken}`)
      .send({ name: 'Beta Pharma', country: 'PK', industry: 'Pharma' });
    expect(noAdmin.status).toBe(400);
    const r = await request(app.getHttpServer()).post('/api/v1/companies').set('Authorization', `Bearer ${superToken}`)
      .send({ name: 'Beta Pharma', country: 'PK', industry: 'Pharma', admin: { name: 'Beta Admin', phone: '0300-9999999', loginId: 'admin.beta' } });
    expect(r.status).toBe(201);
    expect(r.body.users).toBe(1); expect(r.body.adminLoginId).toBe('admin.beta');
    expect(r.body.admin.tempPassword).toBeTruthy();
    const l = await login('admin.beta', r.body.admin.tempPassword);
    expect(l.status).toBe(201); expect(l.body.mustChangePassword).toBe(true);
    const list = await request(app.getHttpServer()).get('/api/v1/companies').set('Authorization', `Bearer ${superToken}`);
    const beta = list.body.data.find((c: { name: string }) => c.name === 'Beta Pharma');
    expect(beta.users).toBe(1); expect(beta.adminName).toBe('Beta Admin');
    // Beta admin sees only Beta in the companies list.
    const betaToken = l.body.accessToken;
    const betaList = await request(app.getHttpServer()).get('/api/v1/companies').set('Authorization', `Bearer ${betaToken}`);
    expect(betaList.body.data.map((c: { name: string }) => c.name)).toEqual(['Beta Pharma']);
  });
  it('exit request appears in approvals and can be rejected back to ACTIVE (FULL-CHECK)', async () => {
    const req = await request(app.getHttpServer()).post(`/api/v1/employees/${mr.id}/exit-request`).set('Authorization', `Bearer ${asmToken}`)
      .send({ reason: 'Resignation', lastWorkingDay: '2026-12-31' });
    expect(req.status).toBe(201);
    const appr = await request(app.getHttpServer()).get('/api/v1/dashboard/approvals').set('Authorization', `Bearer ${adminToken}`);
    expect(appr.body.exitRequests.map((e: { id: string }) => e.id)).toContain(mr.id);
    const rej = await request(app.getHttpServer()).post(`/api/v1/employees/${mr.id}/exit-reject`).set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Retained after discussion' });
    expect(rej.status).toBe(201); expect(rej.body.state).toBe('ACTIVE');
  });
  it('MR can list only own devices, not 403 (FULL-CHECK)', async () => {
    const r = await request(app.getHttpServer()).get('/api/v1/devices').set('Authorization', `Bearer ${mrToken}`);
    expect(r.status).toBe(200);
    expect(r.body.data.every((d: { userId: string }) => d.userId === mr.id)).toBe(true);
    expect(r.body.data.length).toBeGreaterThan(0);
  });
});
