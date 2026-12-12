/** Seed script — creates EXACTLY the demo data in docs/CONTRACT.md.
 *  Run: npm run seed   (prints demo credentials ONCE; never logs them in audit)
 *  Idempotent for a fresh store: refuses to run twice in the same process
 *  if Nova Pharma already exists. */
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { Store } from './store/store';
import { AuthService } from './auth/auth.service';
import { PolicyService } from './policy/policy.service';
import { VerificationService } from './verification/verification.service';
import { loadEnvFiles } from './store/pg-env';
import { PgStore } from './store/pg-store';
import type { Clinic, Doctor, TourPlan, TourPlanEntry, User, Visit } from './store/types';

/** Seed the given store. Returns true when the demo data was created,
 *  false when Nova Pharma already exists (idempotent). */
export async function seedStore(store: Store, auth: AuthService, policy: PolicyService, verify: VerificationService): Promise<boolean> {
  if ([...store.companies.values()].some(c => c.name === 'Nova Pharma (Pvt) Ltd')) {
    console.log('Seed already applied: Nova Pharma (Pvt) Ltd exists.');
    return false;
  }
  const company = { id: store.id(), name: 'Nova Pharma (Pvt) Ltd', legalName: 'Nova Pharma (Pvt) Ltd', country: 'PK', timezone: 'Asia/Karachi', address: 'Karachi, Pakistan', industry: 'Pharma', plan: 'GROWTH', userLimit: 50, status: 'ACTIVE' as const, createdAt: store.now(), updatedAt: store.now() };
  store.companies.set(company.id, company);
  policy.create(company.id, {}, 'seed');
  const mkUser = async (loginId: string, password: string, name: string, role: User['role'], extra: Partial<User> = {}): Promise<User> => {
    const u = await auth.createUser({ companyId: role === 'SUPER_ADMIN' ? null : company.id, loginId, name, role, state: 'ACTIVE', ...extra }, password);
    u.mustChangePassword = false; return u;
  };
  const superAdmin = await mkUser('super.admin', 'Super@123', 'Super Admin', 'SUPER_ADMIN');
  const admin = await mkUser('admin.nova', 'Admin@123', 'Ayesha Siddiqui', 'COMPANY_ADMIN');
  const asm = await mkUser('asm.ahmed', 'Asm@123', 'Ahmed Raza', 'ASM', { territory: 'Karachi South', managerId: admin.id });
  const ali = await mkUser('mr.ali', 'Mr@123', 'Ali Khan', 'MR', { territory: 'Clifton/Defence', managerId: asm.id });
  const sara = await mkUser('mr.sara', 'Mr@123', 'Sara Malik', 'MR', { territory: 'Gulshan/North Nazimabad', managerId: asm.id });
  const bilal = await mkUser('mr.bilal', 'Mr@123', 'Bilal Hussain', 'MR', { territory: 'Saddar/Korangi', managerId: asm.id });
  // NO seeded devices. The seed used to create APPROVED devices with
  // fake keys (`demo-public-key-…`); under the device-signature
  // protocol such a legacy key can never verify a signature, so field
  // actions from it are rejected (DEVICE_KEY_INVALID) — seeding one
  // would only look approved while being unusable, and a PENDING fake
  // would block real registration. Seeded MRs register their real
  // EC P-256 device key after login and a manager approves it, exactly
  // like production. (Seeded visit history below is judged directly by
  // the verification engine and does not need a device row.)
  const doctorsData: { name: string; spec: string; cls: 'A' | 'B' | 'C'; clinic: string; lat: number; lng: number; mr: User }[] = [
    { name: 'Dr. Ayesha Khan', spec: 'Cardiology', cls: 'A', clinic: 'Aga Khan Clinic, Clifton', lat: 24.8130, lng: 67.0350, mr: ali },
    { name: 'Dr. Bilal Ahmed', spec: 'Internal Medicine', cls: 'A', clinic: 'South City Hospital, Clifton', lat: 24.8180, lng: 67.0320, mr: ali },
    { name: 'Dr. Sana Malik', spec: 'Pediatrics', cls: 'B', clinic: 'Liaquat National Clinic, Gulshan', lat: 24.92, lng: 67.08, mr: sara },
    { name: 'Dr. Usman Tariq', spec: 'Dermatology', cls: 'B', clinic: 'Ziauddin Clinic, North Nazimabad', lat: 24.94, lng: 67.04, mr: sara },
    { name: 'Dr. Hina Raza', spec: 'Gynecology', cls: 'C', clinic: 'Mamji Hospital, Saddar', lat: 24.86, lng: 67.01, mr: bilal },
    { name: 'Dr. Faisal Qureshi', spec: 'Orthopedics', cls: 'C', clinic: 'Patel Hospital, Korangi', lat: 24.85, lng: 67.14, mr: bilal },
  ];
  const doctors: Doctor[] = []; const clinics: Clinic[] = [];
  for (const d of doctorsData) {
    const doc: Doctor = { id: store.id(), companyId: company.id, name: d.name, specialization: d.spec, doctorClass: d.cls, territory: d.mr.territory, assignedMrId: d.mr.id, status: 'ACTIVE', createdAt: store.now(), updatedAt: store.now() };
    store.doctors.set(doc.id, doc); doctors.push(doc);
    const cl: Clinic = { id: store.id(), companyId: company.id, doctorId: doc.id, name: d.clinic, address: d.clinic, lat: d.lat, lng: d.lng, radiusM: 40, status: 'APPROVED', createdAt: store.now(), updatedAt: store.now() };
    store.clinics.set(cl.id, cl); clinics.push(cl);
  }
  // December 2026 tour plans: A=4, B=2, C=1 visits per MR (weekdays 09:30-17:30)
  const planCounts: Record<string, number> = { A: 4, B: 2, C: 1 };
  for (const mr of [ali, sara, bilal]) {
    const plan: TourPlan = { id: store.id(), companyId: company.id, employeeId: mr.id, month: '2026-12', status: 'APPROVED', createdBy: asm.id, createdAt: store.now(), updatedAt: store.now() };
    store.tourPlans.set(plan.id, plan);
    const myDocs = doctors.filter(d => d.assignedMrId === mr.id);
    let day = 1;
    for (const doc of myDocs) {
      const n = planCounts[doc.doctorClass];
      const clinic = clinics.find(c => c.doctorId === doc.id)!;
      for (let i = 0; i < n; i++) {
        day += 1; if (day > 28) day = 1;
        const date = `2026-12-${String(day).padStart(2, '0')}`;
        const entry: TourPlanEntry = { id: store.id(), companyId: company.id, planId: plan.id, date, startTime: '09:30', endTime: '17:30', doctorId: doc.id, clinicId: clinic.id, purpose: 'Routine visit', priority: doc.doctorClass, status: 'PLANNED', createdAt: store.now(), updatedAt: store.now() };
        store.tourPlanEntries.set(entry.id, entry);
      }
    }
  }
  // History: 2 Verified + 1 Flagged visits (judged by the real engine)
  // NOTE (Step 2 fix): the seed used to pass deviceTime=start while
  // serverTime=end, so the 10/12-minute "good" visits were FLAGGED for
  // CLOCK_DRIFT (> 5 min) and the seed never actually produced the
  // 2 Verified + 1 Flagged history its own log claimed. A historical
  // record's device clock agreed with the server at the time it was
  // made, so deviceTime must equal serverTime here.
  const seededVisits: Visit[] = [];
  const { settings, version } = policy.effective(company.id);
  const mkVisit = (mr: User, doc: Doctor, clinic: Clinic, start: string, end: string, lat: number, lng: number, acc: number, mock: boolean, reason: string | null): Visit => {
    const readings = [{ lat, lng, accuracy: acc, mock, timestamp: start }];
    const v: Visit = { id: store.id(), companyId: company.id, employeeId: mr.id, doctorId: doc.id, clinicId: clinic.id, planEntryId: null, clientId: null, status: 'PROVISIONAL', verdict: 'PROVISIONAL', reasons: [], startTime: start, endTime: end, deviceStartTime: start, deviceEndTime: end, readings, endReadings: readings, policyVersion: version, serverTime: end, outsideDutyReason: reason, reviewRequested: false, createdAt: end, updatedAt: end };
    const r = verify.verify({ readings, endReadings: readings, clinicLat: clinic.lat, clinicLng: clinic.lng, clinicRadiusM: clinic.radiusM, startTime: start, endTime: end, deviceTime: end, serverTime: end, policy: settings, policyVersion: version, deviceApproved: true, deviceAttested: true, isDuplicate: false, previousPoint: null, outsideDuty: false, outsideDutyReason: reason });
    v.verdict = r.verdict === 'VERIFIED' ? 'VERIFIED' : r.verdict === 'REJECTED' ? 'REJECTED' : 'FLAGGED';
    v.status = v.verdict; v.reasons = r.reasons; v.distanceM = r.distanceM; v.accuracyM = r.accuracyM; v.durationMinutes = r.durationMinutes;
    v.dcr = { summary: 'Discussed new product range and collected feedback.', productsDiscussed: ['Product A'], outcome: 'Positive', submittedAt: end };
    store.visits.set(v.id, v); seededVisits.push(v); return v;
  };
  mkVisit(ali, doctors[0], clinics[0], '2026-12-01T09:35:00Z', '2026-12-01T09:45:00Z', 24.81305, 67.03505, 12, false, null);
  mkVisit(sara, doctors[2], clinics[2], '2026-12-02T09:40:00Z', '2026-12-02T09:52:00Z', 24.92005, 67.08005, 15, false, null);
  // Flagged: 3-minute visit (< 5 min minimum)
  mkVisit(bilal, doctors[4], clinics[4], '2026-12-03T10:00:00Z', '2026-12-03T10:03:00Z', 24.86005, 67.01005, 10, false, null);
  store.attendance.set(store.id(), { id: store.id(), companyId: company.id, employeeId: ali.id, date: '2026-12-01', clientId: null, startTime: '2026-12-01T09:30:00Z', endTime: '2026-12-01T18:00:00Z', startLat: 24.813, startLng: 67.035, endLat: 24.813, endLng: 67.035, late: false, earlyDeparture: false, autoClosed: false, status: 'CLOSED', policyVersion: version, deviceTime: '2026-12-01T09:30:00Z', serverTime: '2026-12-01T18:00:00Z', createdAt: store.now() });
  console.log('Seed complete.');
  const verifiedCount = seededVisits.filter((v) => v.verdict === 'VERIFIED').length;
  const flaggedCount = seededVisits.filter((v) => v.verdict === 'FLAGGED').length;
  console.log(`Company: Nova Pharma (Pvt) Ltd (GROWTH, limit 50) — doctors: 6, clinics: 6, tour plans: 3 (Dec 2026), visits: ${verifiedCount} Verified + ${flaggedCount} Flagged.`);
  console.log('Demo logins (DEMO ONLY — force-change on first login in real use):');
  console.log('  super.admin / Super@123 | admin.nova / Admin@123 | asm.ahmed / Asm@123');
  console.log('  mr.ali / Mr@123 | mr.sara / Mr@123 | mr.bilal / Mr@123');
  void superAdmin; void admin;
  return true;
}

async function main(): Promise<void> {
  loadEnvFiles();
  const app = await NestFactory.createApplicationContext(AppModule, { logger: false });
  const store = app.get(Store);
  await seedStore(store, app.get(AuthService), app.get(PolicyService), app.get(VerificationService));
  if (store instanceof PgStore) {
    await store.flush();
    await store.close();
  }
  await app.close();
}
// Only auto-run when executed directly (`npm run seed`); importing
// seedStore from tests must NOT boot a second app context.
if (require.main === module) void main();
