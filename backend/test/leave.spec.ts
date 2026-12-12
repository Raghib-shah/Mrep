import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { Store } from '../src/store/store';
import { AuthService } from '../src/auth/auth.service';
import type { User } from '../src/store/types';
import { makeDeviceKey, signPayload, type TestDeviceKey } from './device-signing';

/** Leave (Paid + Weather) e2e, in-memory store. */
describe('M-REP Leave (e2e, in-memory store)', () => {
  let app: INestApplication; let store: Store; let auth: AuthService;
  let admin: User; let asm: User; let mr: User; let otherMr: User;
  let companyId: string;
  let adminToken: string; let asmToken: string; let mrToken: string; let otherToken: string;
  const mrKey: TestDeviceKey = makeDeviceKey();
  const today = new Date().toISOString().slice(0, 10);
  const plusDays = (n: number) =>
    new Date(Date.parse(`${today}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

  const login = async (loginId: string, pw: string) =>
    request(app.getHttpServer()).post('/api/v1/auth/login').send({ loginId, password: pw });
  const apply = (token: string, body: Record<string, unknown>) =>
    request(app.getHttpServer()).post('/api/v1/leave-requests')
      .set('Authorization', `Bearer ${token}`).send(body);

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
    const devId = store.id();
    store.devices.set(devId, { id: devId, companyId, userId: mr.id, publicKey: mrKey.publicKey, keyAlgorithm: mrKey.keyAlgorithm, keyStorage: mrKey.keyStorage, platform: 'android', status: 'APPROVED', attestation: { provider: 'stub-play-integrity', passed: true, detail: 'test', checkedAt: store.now() }, autoRecoveries30d: 0, createdAt: store.now(), updatedAt: store.now() });
    adminToken = (await login('admin.nova', 'Admin@123')).body.accessToken;
    asmToken = (await login('asm.ahmed', 'Asm@123')).body.accessToken;
    mrToken = (await login('mr.ali', 'Mr@123')).body.accessToken;
    otherToken = (await login('mr.other', 'Mr@123')).body.accessToken;
  });
  afterAll(async () => { await app.close(); });

  it('employee applies for Paid leave; manager approves; audit + notification written', async () => {
    const r = await apply(mrToken, { type: 'PAID', startDate: plusDays(7), endDate: plusDays(9), reason: 'Family wedding' });
    expect(r.status).toBe(201);
    expect(r.body.status).toBe('PENDING');
    expect(r.body.days).toBe(3);
    const team = await request(app.getHttpServer()).get('/api/v1/leave-requests/team')
      .set('Authorization', `Bearer ${asmToken}`);
    expect(team.status).toBe(200);
    expect(team.body.data.some((l: { id: string }) => l.id === r.body.id)).toBe(true);
    const appr = await request(app.getHttpServer()).post(`/api/v1/leave-requests/${r.body.id}/approve`)
      .set('Authorization', `Bearer ${asmToken}`).send({});
    expect(appr.status).toBe(201);
    expect(appr.body.status).toBe('APPROVED');
    expect(appr.body.decidedBy).toBe(asm.id);
    const actions = store.auditLogs.filter(a => a.entityId === r.body.id).map(a => a.action);
    expect(actions).toEqual(expect.arrayContaining(['LEAVE_REQUESTED', 'LEAVE_APPROVED']));
    const notif = [...store.notifications.values()].filter(n => n.userId === mr.id && n.type === 'LEAVE');
    expect(notif.length).toBeGreaterThan(0);
  });

  it('overlapping approved leave is rejected at apply time', async () => {
    const r = await apply(mrToken, { type: 'WEATHER', startDate: plusDays(8), endDate: plusDays(10), reason: 'Flood in area' });
    expect(r.status).toBe(409);
    expect(r.body.error.message).toMatch(/Overlaps/);
  });

  it('validation: bad type, end before start, missing reason, distant past', async () => {
    expect((await apply(mrToken, { type: 'SICK', startDate: plusDays(20), endDate: plusDays(21), reason: 'x' })).status).toBe(400);
    expect((await apply(mrToken, { type: 'PAID', startDate: plusDays(21), endDate: plusDays(20), reason: 'x' })).status).toBe(400);
    expect((await apply(mrToken, { type: 'PAID', startDate: plusDays(20), endDate: plusDays(21), reason: '  ' })).status).toBe(400);
    expect((await apply(mrToken, { type: 'PAID', startDate: plusDays(-90), endDate: plusDays(-89), reason: 'x' })).status).toBe(400);
  });

  it('Weather leave: manager rejects with reason; reject without reason is 400', async () => {
    const r = await apply(mrToken, { type: 'WEATHER', startDate: plusDays(14), endDate: plusDays(14), reason: 'Heavy rain, roads blocked' });
    expect(r.status).toBe(201);
    const noReason = await request(app.getHttpServer()).post(`/api/v1/leave-requests/${r.body.id}/reject`)
      .set('Authorization', `Bearer ${asmToken}`).send({});
    expect(noReason.status).toBe(400);
    const rej = await request(app.getHttpServer()).post(`/api/v1/leave-requests/${r.body.id}/reject`)
      .set('Authorization', `Bearer ${asmToken}`).send({ reason: 'Route is passable' });
    expect(rej.status).toBe(201);
    expect(rej.body.status).toBe('REJECTED');
    expect(rej.body.decisionReason).toBe('Route is passable');
  });

  it('employee cancels own pending request; cannot cancel decided or others', async () => {
    const r = await apply(mrToken, { type: 'PAID', startDate: plusDays(30), endDate: plusDays(31), reason: 'Personal work' });
    expect(r.status).toBe(201);
    const byOther = await request(app.getHttpServer()).post(`/api/v1/leave-requests/${r.body.id}/cancel`)
      .set('Authorization', `Bearer ${asmToken}`).send({});
    expect(byOther.status).toBe(403);
    const cancel = await request(app.getHttpServer()).post(`/api/v1/leave-requests/${r.body.id}/cancel`)
      .set('Authorization', `Bearer ${mrToken}`).send({});
    expect(cancel.status).toBe(201);
    expect(cancel.body.status).toBe('CANCELLED');
    const again = await request(app.getHttpServer()).post(`/api/v1/leave-requests/${r.body.id}/cancel`)
      .set('Authorization', `Bearer ${mrToken}`).send({});
    expect(again.status).toBe(409);
  });

  it('no self-approval: ASM leave needs Company Admin', async () => {
    const r = await apply(asmToken, { type: 'PAID', startDate: plusDays(40), endDate: plusDays(41), reason: 'Annual leave' });
    expect(r.status).toBe(201);
    const self = await request(app.getHttpServer()).post(`/api/v1/leave-requests/${r.body.id}/approve`)
      .set('Authorization', `Bearer ${asmToken}`).send({});
    expect(self.status).toBe(403);
    expect(self.body.error.message).toMatch(/Self-approval/);
    const byAdmin = await request(app.getHttpServer()).post(`/api/v1/leave-requests/${r.body.id}/approve`)
      .set('Authorization', `Bearer ${adminToken}`).send({});
    expect(byAdmin.status).toBe(201);
    expect(byAdmin.body.status).toBe('APPROVED');
  });

  it('MR cannot approve; cross-tenant manager cannot see or decide', async () => {
    const r = await apply(mrToken, { type: 'PAID', startDate: plusDays(50), endDate: plusDays(50), reason: 'One day' });
    expect(r.status).toBe(201);
    const byMr = await request(app.getHttpServer()).post(`/api/v1/leave-requests/${r.body.id}/approve`)
      .set('Authorization', `Bearer ${mrToken}`).send({});
    expect(byMr.status).toBe(403);
    // Cross-tenant: other company's MR applying is fine, but deciding
    // Nova's request is blocked, and Nova's team queue is not visible.
    const cross = await request(app.getHttpServer()).post(`/api/v1/leave-requests/${r.body.id}/approve`)
      .set('Authorization', `Bearer ${otherToken}`).send({});
    expect(cross.status).toBe(403);
    const mine = await request(app.getHttpServer()).get('/api/v1/leave-requests/mine')
      .set('Authorization', `Bearer ${otherToken}`);
    expect(mine.body.data).toHaveLength(0);
    // Clean up so later overlap checks stay deterministic.
    await request(app.getHttpServer()).post(`/api/v1/leave-requests/${r.body.id}/cancel`)
      .set('Authorization', `Bearer ${mrToken}`).send({});
  });

  it('signed offline application replays idempotently; tampered signature rejected', async () => {
    const payload = signPayload(mrKey, 'leave.request', {
      clientId: 'leave-offline-1', type: 'WEATHER',
      startDate: plusDays(60), endDate: plusDays(60), reason: 'Storm warning',
    });
    const r1 = await apply(mrToken, payload);
    expect(r1.status).toBe(201);
    const r2 = await apply(mrToken, payload);
    expect(r2.status).toBe(201);
    expect(r2.body.id).toBe(r1.body.id);
    const tampered = { ...payload, clientId: 'leave-offline-2', endDate: plusDays(65) };
    const r3 = await apply(mrToken, tampered);
    expect(r3.status).toBe(403);
  });

  it('approved leave day: not absent, planned visit not missed, surfaced in today/approvals', async () => {
    // Leave covering today + tomorrow, approved by ASM.
    const r = await apply(mrToken, { type: 'WEATHER', startDate: today, endDate: plusDays(1), reason: 'Flooded roads' });
    expect(r.status).toBe(201);
    const appr = await request(app.getHttpServer()).post(`/api/v1/leave-requests/${r.body.id}/approve`)
      .set('Authorization', `Bearer ${asmToken}`).send({});
    expect(appr.status).toBe(201);

    // Attendance today says ON_LEAVE, not absent/NOT_STARTED.
    const att = await request(app.getHttpServer()).get('/api/v1/attendance/today')
      .set('Authorization', `Bearer ${mrToken}`);
    expect(att.body.status).toBe('ON_LEAVE');
    expect(att.body.onLeave).toBe(true);
    expect(att.body.leaveType).toBe('WEATHER');

    // Dashboard today surfaces the leave.
    const dash = await request(app.getHttpServer()).get('/api/v1/dashboard/today')
      .set('Authorization', `Bearer ${asmToken}`);
    expect(dash.body.employeesOnLeave).toBeGreaterThanOrEqual(1);
    expect(dash.body.onLeaveToday.some((x: { employeeId: string }) => x.employeeId === mr.id)).toBe(true);

    // Plan with a MISSED entry on the leave day + one missed outside it.
    const month = today.slice(0, 7);
    const planId = store.id();
    store.tourPlans.set(planId, { id: planId, companyId, employeeId: mr.id, month, status: 'APPROVED', createdBy: asm.id, createdAt: store.now(), updatedAt: store.now() });
    const docId = store.id(); const clinicId = store.id();
    for (const [date, status] of [[today, 'MISSED'], [plusDays(5), 'MISSED']] as const) {
      const eid = store.id();
      store.tourPlanEntries.set(eid, { id: eid, companyId, planId, date, startTime: '09:30', endTime: '10:30', doctorId: docId, clinicId, priority: 'B', status, createdAt: store.now(), updatedAt: store.now() });
    }
    const comp = await request(app.getHttpServer()).get(`/api/v1/reports/plan-compliance?month=${month}`)
      .set('Authorization', `Bearer ${asmToken}`);
    const row = comp.body.rows.find((x: { employeeId: string }) => x.employeeId === mr.id);
    expect(row.missed).toBe(1); // leave-day entry not counted missed
    expect(row.plannedOnLeave).toBe(1);
    expect(row.leaveDays).toBeGreaterThanOrEqual(1);

    // Attendance report counts leave days separately.
    const rep = await request(app.getHttpServer())
      .get(`/api/v1/reports/attendance?employeeId=${mr.id}&from=${today}&to=${plusDays(1)}`)
      .set('Authorization', `Bearer ${asmToken}`);
    expect(rep.body.totalLeaveDays).toBe(2);

    // Approvals queue no longer lists the decided request.
    const queue = await request(app.getHttpServer()).get('/api/v1/dashboard/approvals')
      .set('Authorization', `Bearer ${asmToken}`);
    expect(Array.isArray(queue.body.leaveRequests)).toBe(true);
    expect(queue.body.leaveRequests.some((l: { id: string }) => l.id === r.body.id)).toBe(false);
  });
});
