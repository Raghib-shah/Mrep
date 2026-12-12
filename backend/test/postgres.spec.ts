/**
 * Step 2 — live Postgres adapter tests.
 *
 * Runs ONLY when a live Postgres is reachable (DATABASE_URL set, or
 * .env.local present — `npm run test:pg`). Plain `npm test` skips this
 * suite and keeps the fast in-memory 32 tests.
 *
 * Covers, against the REAL database (not the in-memory store):
 *  - adapter round-trip: write via Maps -> flush -> fresh PgStore -> loadAll
 *  - in-place mutations (the design risk: `user.failedAttempts += 1`
 *    never calls Map.set) survive flush + reload
 *  - idempotency keys round-trip
 *  - RLS via the adapter's own tenant pool (tenant A sees only A;
 *    cross-tenant INSERT is rejected; Super Admin invisible to tenants)
 *  - the dead RLS clause in the users policy is gone (Step 1 note)
 *  - seed is idempotent against live Postgres (Nova created exactly once)
 *  - platform audit rows (company_id NULL) persist via the platform pool
 */
import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { AppModule } from '../src/app.module';
import { Store } from '../src/store/store';
import { PgStore } from '../src/store/pg-store';
import { loadEnvFiles, pgUrls } from '../src/store/pg-env';
import { AuthService } from '../src/auth/auth.service';
import { PolicyService } from '../src/policy/policy.service';
import { VerificationService } from '../src/verification/verification.service';
import { seedStore } from '../src/seed';
import type { Clinic, Company, Device, Doctor, LeaveRequest, User } from '../src/store/types';
import { makeDeviceKey } from './device-signing';

loadEnvFiles();
const { databaseUrl, platformDatabaseUrl } = pgUrls();
const describePg = databaseUrl ? describe : describe.skip;
if (!databaseUrl) {
  // eslint-disable-next-line no-console
  console.warn('[postgres.spec] Skipped: no DATABASE_URL (run `npm run test:pg` with .env.local present).');
}

const RUN_ID = Date.now().toString(36);
const TEST_COMPANY_A = `Step2 Test Co A-${RUN_ID}`;
const TEST_COMPANY_B = `Step2 Test Co B-${RUN_ID}`;

describePg('M-REP Postgres adapter (live)', () => {
  let store: PgStore;
  let companyAId = '';
  let companyBId = '';
  let adminAId = '';

  const now = () => new Date().toISOString();

  beforeAll(async () => {
    if (!platformDatabaseUrl) throw new Error('PLATFORM_DATABASE_URL is required for Step 2 tests');
    store = new PgStore(databaseUrl as string, platformDatabaseUrl);
    await store.loadAll();
  }, 60000);

  afterAll(async () => {
    // No row cleanup: audit rows are append-only AND referenced by FKs
    // (audit_logs.company_id / actor_id), so companies/users that have
    // audit rows cannot be deleted at all. Test companies use a unique
    // RUN_ID name per run, so leftovers never collide with a later run.
    // For a truly clean dev DB, drop + recreate mrep_dev (see
    // backend/scripts/reset-dev-db.sh).
    await store.close();
  }, 60000);

  it('persists a company + users + doctor + clinic across a fresh store instance', async () => {
    const mkCompany = (name: string): Company => ({
      id: store.id(), name, legalName: name, country: 'PK', timezone: 'Asia/Karachi',
      industry: 'Pharma', plan: 'GROWTH', userLimit: 10, status: 'ACTIVE',
      createdAt: now(), updatedAt: now(),
    });
    const companyA = mkCompany(TEST_COMPANY_A);
    const companyB = mkCompany(TEST_COMPANY_B);
    store.companies.set(companyA.id, companyA);
    store.companies.set(companyB.id, companyB);
    companyAId = companyA.id;
    companyBId = companyB.id;
    const admin: User = {
      id: store.id(), companyId: companyA.id, loginId: `test.admin-${RUN_ID}`, passwordHash: 'x',
      name: 'Test Admin', role: 'COMPANY_ADMIN', state: 'ACTIVE', mustChangePassword: false,
      tempPasswordHash: null, tempPasswordExpiresAt: null, tempPasswordUsed: false,
      failedAttempts: 0, lockedUntil: null, joiningDate: null, createdAt: now(), updatedAt: now(),
    };
    store.users.set(admin.id, admin);
    adminAId = admin.id;
    const doc: Doctor = {
      id: store.id(), companyId: companyA.id, name: 'Dr. Test A', specialization: 'Cardiology',
      doctorClass: 'A', territory: 'Clifton', assignedMrId: null, status: 'ACTIVE',
      createdAt: now(), updatedAt: now(),
    };
    store.doctors.set(doc.id, doc);
    const clinic: Clinic = {
      id: store.id(), companyId: companyA.id, doctorId: doc.id, name: 'Test Clinic A',
      address: 'Clifton', lat: 24.8130, lng: 67.0350, radiusM: 40, status: 'APPROVED',
      createdAt: now(), updatedAt: now(),
    };
    store.clinics.set(clinic.id, clinic);
    // Device key metadata (migration 004) round-trips through Postgres.
    const deviceKey = makeDeviceKey();
    const device: Device = {
      id: store.id(), companyId: companyA.id, userId: admin.id, publicKey: deviceKey.publicKey,
      keyAlgorithm: 'ES256', keyStorage: 'hardware', platform: 'android', status: 'APPROVED',
      attestation: null, autoRecoveries30d: 0, createdAt: now(), updatedAt: now(),
    };
    store.devices.set(device.id, device);
    // Leave (migration 005) round-trips through Postgres.
    const leave: LeaveRequest = {
      id: store.id(), companyId: companyA.id, employeeId: admin.id,
      type: 'WEATHER', startDate: '2026-12-20', endDate: '2026-12-21',
      reason: 'Flood', status: 'APPROVED', clientId: `leave-${RUN_ID}`,
      decidedBy: admin.id, decidedAt: now(), decisionReason: null,
      createdAt: now(), updatedAt: now(),
    };
    store.leaveRequests.set(leave.id, leave);
    // Company B gets one doctor (RLS probe target).
    const docB: Doctor = {
      id: store.id(), companyId: companyB.id, name: 'Dr. Test B', specialization: 'Neurology',
      doctorClass: 'B', status: 'ACTIVE', createdAt: now(), updatedAt: now(),
    };
    store.doctors.set(docB.id, docB);
    await store.flush();

    const fresh = new PgStore(databaseUrl as string, platformDatabaseUrl);
    try {
      await fresh.loadAll();
      expect(fresh.companies.get(companyA.id)?.name).toBe(TEST_COMPANY_A);
      expect(fresh.users.get(admin.id)?.loginId).toBe(`test.admin-${RUN_ID}`);
      expect(fresh.doctors.get(doc.id)?.name).toBe('Dr. Test A');
      const loadedClinic = fresh.clinics.get(clinic.id);
      expect(loadedClinic?.lat).toBeCloseTo(24.8130, 4);
      expect(loadedClinic?.lng).toBeCloseTo(67.0350, 4);
      expect(loadedClinic?.radiusM).toBe(40);
      const loadedDevice = fresh.devices.get(device.id);
      expect(loadedDevice?.publicKey).toBe(deviceKey.publicKey);
      expect(loadedDevice?.keyAlgorithm).toBe('ES256');
      expect(loadedDevice?.keyStorage).toBe('hardware');
      const loadedLeave = [...fresh.leaveRequests.values()].find((l) => l.clientId === `leave-${RUN_ID}`);
      expect(loadedLeave?.type).toBe('WEATHER');
      expect(loadedLeave?.startDate).toBe('2026-12-20');
      expect(loadedLeave?.endDate).toBe('2026-12-21');
      expect(loadedLeave?.status).toBe('APPROVED');
    } finally {
      await fresh.close();
    }
  }, 30000);

  it('in-place mutations survive flush + reload (the key adapter risk)', async () => {
    const user = store.users.get(adminAId);
    expect(user).toBeDefined();
    user!.failedAttempts = 3; // in-place: no Map.set call
    user!.lockedUntil = '2030-01-01T00:00:00.000Z';
    const clinic = [...store.clinics.values()].find((c) => c.companyId === companyAId);
    expect(clinic).toBeDefined();
    clinic!.radiusM = 80; // in-place: no Map.set call
    await store.flush();

    const fresh = new PgStore(databaseUrl as string, platformDatabaseUrl);
    try {
      await fresh.loadAll();
      expect(fresh.users.get(adminAId)?.failedAttempts).toBe(3);
      expect(fresh.users.get(adminAId)?.lockedUntil).toBe('2030-01-01T00:00:00.000Z');
      expect(fresh.clinics.get(clinic!.id)?.radiusM).toBe(80);
    } finally {
      await fresh.close();
    }
  }, 30000);

  it('idempotency keys round-trip through Postgres', async () => {
    store.idempotency.set(`${adminAId}:visit:client-1`, { ok: true, visitId: 'v-1' });
    await store.flush();
    const fresh = new PgStore(databaseUrl as string, platformDatabaseUrl);
    try {
      await fresh.loadAll();
      expect(fresh.idempotency.get(`${adminAId}:visit:client-1`)).toEqual({ ok: true, visitId: 'v-1' });
    } finally {
      await fresh.close();
    }
  }, 30000);

  it('RLS: tenant A sees only A, cross-tenant INSERT is rejected, Super Admin is invisible', async () => {
    const doctorsA = await store.queryAsTenant<{ id: string }>(companyAId, 'SELECT id FROM doctors');
    expect(doctorsA.length).toBe(1);
    const doctorsBAsA = await store.queryAsTenant<{ id: string }>(
      companyAId,
      'SELECT id FROM doctors WHERE company_id = $1',
      [companyBId],
    );
    expect(doctorsBAsA.length).toBe(0);
    await expect(
      store.queryAsTenant(
        companyAId,
        'INSERT INTO doctors (company_id, name, specialization, doctor_class) VALUES ($1, $2, $3, $4)',
        [companyBId, 'Dr Evil', 'X', 'C'],
      ),
    ).rejects.toThrow(/row-level security/);
    // Leave rows are tenant-isolated too (migration 005 RLS).
    const leaveA = await store.queryAsTenant<{ id: string }>(companyAId, 'SELECT id FROM leave_requests');
    expect(leaveA.length).toBe(1);
    const leaveAsB = await store.queryAsTenant<{ id: string }>(
      companyBId,
      'SELECT id FROM leave_requests WHERE company_id = $1',
      [companyAId],
    );
    expect(leaveAsB.length).toBe(0);
    const usersA = await store.queryAsTenant<{ login_id: string }>(companyAId, 'SELECT login_id FROM users');
    expect(usersA.map((u) => u.login_id)).toEqual([`test.admin-${RUN_ID}`]);
    const noTenant = await store.queryAsTenant<{ id: string }>(
      '00000000-0000-0000-0000-000000000000',
      'SELECT id FROM doctors',
    );
    expect(noTenant.length).toBe(0);
  }, 30000);

  it('the dead RLS clause in the users policy is gone (Step 1 note)', async () => {
    const rows = await store
      .getTenantPool()
      .query<{ qual: string }>(`SELECT qual FROM pg_policies WHERE schemaname = 'public' AND tablename = 'users'`);
    expect(rows.rows.length).toBe(1);
    expect(rows.rows[0].qual).not.toContain('app_current_company()::UUID');
    expect(rows.rows[0].qual).toContain('company_id = app_current_company()');
  }, 30000);

  it('platform audit rows (company_id NULL) persist via the platform pool', async () => {
    const before = await store
      .getPlatformPool()
      .query<{ n: string }>(`SELECT count(*)::text AS n FROM audit_logs WHERE action = 'STEP2_TEST_PLATFORM_AUDIT'`);
    store.audit(null, adminAId, 'SUPER_ADMIN', 'STEP2_TEST_PLATFORM_AUDIT', 'Company', companyAId);
    await store.flush();
    const after = await store
      .getPlatformPool()
      .query<{ n: string }>(`SELECT count(*)::text AS n FROM audit_logs WHERE action = 'STEP2_TEST_PLATFORM_AUDIT'`);
    expect(Number(after.rows[0].n)).toBe(Number(before.rows[0].n) + 1);
  }, 30000);

  it('seed is idempotent against live Postgres (Nova created exactly once)', async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(Store)
      .useValue(store)
      .compile();
    const app: INestApplication = mod.createNestApplication();
    app.setGlobalPrefix('api/v1');
    await app.init();
    try {
      const auth = app.get(AuthService);
      const policy = app.get(PolicyService);
      const verify = app.get(VerificationService);
      // Idempotent by construction: seed (creating Nova if absent, or a
      // no-op if a previous run already seeded it), then seed again.
      await seedStore(store, auth, policy, verify);
      await store.flush();
      const countOnce = await store
        .getPlatformPool()
        .query<{ n: string }>(
          `SELECT count(*)::text AS n FROM companies WHERE name = 'Nova Pharma (Pvt) Ltd'`,
        );
      expect(Number(countOnce.rows[0].n)).toBe(1);
      const second = await seedStore(store, auth, policy, verify);
      expect(second).toBe(false);
      await store.flush();
      const countTwice = await store
        .getPlatformPool()
        .query<{ n: string }>(
          `SELECT count(*)::text AS n FROM companies WHERE name = 'Nova Pharma (Pvt) Ltd'`,
        );
      expect(Number(countTwice.rows[0].n)).toBe(1);
      // Seeded users are loadable through a fresh store (incl. Super Admin
      // via the platform pool, which RLS cannot express for NULL-company rows).
      const fresh = new PgStore(databaseUrl as string, platformDatabaseUrl);
      try {
        await fresh.loadAll();
        expect(fresh.userByLogin('super.admin')?.role).toBe('SUPER_ADMIN');
        expect(fresh.userByLogin('mr.ali')?.role).toBe('MR');
        const novaId = [...fresh.companies.values()].find((c) => c.name === 'Nova Pharma (Pvt) Ltd')?.id;
        expect(novaId).toBeDefined();
        const novaDoctors = [...fresh.doctors.values()].filter((d) => d.companyId === novaId);
        expect(novaDoctors.length).toBe(6);
        const novaVisits = [...fresh.visits.values()].filter((v) => v.companyId === novaId);
        expect(novaVisits.filter((v) => v.verdict === 'VERIFIED').length).toBe(2);
        expect(novaVisits.filter((v) => v.verdict === 'FLAGGED').length).toBe(1);
      } finally {
        await fresh.close();
      }
    } finally {
      await app.close();
    }
  }, 60000);
});
