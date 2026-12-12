// Demo data — seed data from CONTRACT.md (Nova Pharma). Used ONLY when the
// API at VITE_API_URL is unreachable. Labelled in the UI as demo data.
// Real API data replaces this automatically when the backend responds.
import type {
  ApprovalItem, AttendanceRecord, AuditEntry, Clinic, ClinicRequest, Company,
  DeviceRequest, Doctor, Employee, JoinerRequest, Policy, TourPlan, TourPlanEntry, User, Visit,
} from '../types';

export const DEMO_COMPANY_ID = 'cmp-nova-001';

// SECURITY-AUDIT fix (web F1): demo users previously carried the REAL seed
// passwords and the login page rendered them in plaintext with one-click
// autofill — the whole credential set shipped in the JS bundle. Demo
// personas now have NO password anywhere in the web code. Demo login (demo
// builds only, VITE_DEMO_MODE=true) picks a persona by login ID; it is a
// local showcase with no real data.
export const demoUsers: User[] = [
  { id: 'u-super', name: 'Platform Administrator', loginId: 'super.admin', role: 'SUPER_ADMIN', companyId: null, companyName: null, mustChangePassword: false, avatarInitials: 'SA' },
  { id: 'u-admin', name: 'Ayesha Siddiqui', loginId: 'admin.nova', role: 'COMPANY_ADMIN', companyId: DEMO_COMPANY_ID, companyName: 'Nova Pharma (Pvt) Ltd', mustChangePassword: false, avatarInitials: 'AS' },
  { id: 'u-asm', name: 'Ahmed Raza', loginId: 'asm.ahmed', role: 'ASM', companyId: DEMO_COMPANY_ID, companyName: 'Nova Pharma (Pvt) Ltd', territory: 'Karachi South', managerName: 'Ayesha Siddiqui', mustChangePassword: false, avatarInitials: 'AR' },
  { id: 'u-ali', name: 'Ali Khan', loginId: 'mr.ali', role: 'MR', companyId: DEMO_COMPANY_ID, companyName: 'Nova Pharma (Pvt) Ltd', territory: 'Clifton / Defence', managerName: 'Ahmed Raza', mustChangePassword: false, avatarInitials: 'AK' },
  { id: 'u-sara', name: 'Sara Malik', loginId: 'mr.sara', role: 'MR', companyId: DEMO_COMPANY_ID, companyName: 'Nova Pharma (Pvt) Ltd', territory: 'Gulshan / North Nazimabad', managerName: 'Ahmed Raza', mustChangePassword: false, avatarInitials: 'SM' },
  { id: 'u-bilal', name: 'Bilal Hussain', loginId: 'mr.bilal', role: 'MR', companyId: DEMO_COMPANY_ID, companyName: 'Nova Pharma (Pvt) Ltd', territory: 'Saddar / Korangi', managerName: 'Ahmed Raza', mustChangePassword: false, avatarInitials: 'BH' },
];

export const companies: Company[] = [
  { id: DEMO_COMPANY_ID, name: 'Nova Pharma (Pvt) Ltd', legalName: 'Nova Pharma (Private) Limited', city: 'Karachi', country: 'Pakistan', timezone: 'Asia/Karachi', industry: 'Pharma', plan: 'GROWTH', userLimit: 50, users: 6, status: 'ACTIVE', createdAt: '2026-11-02', adminName: 'Ayesha Siddiqui', adminLoginId: 'admin.nova' },
  { id: 'cmp-002', name: 'MediCore Distributors', legalName: 'MediCore Distributors (Pvt) Ltd', city: 'Lahore', country: 'Pakistan', timezone: 'Asia/Karachi', industry: 'Distribution', plan: 'STARTER', userLimit: 15, users: 9, status: 'ACTIVE', createdAt: '2026-11-18', adminName: 'Usman Tariq', adminLoginId: 'admin.medicore' },
  { id: 'cmp-003', name: 'HealthPlus FMCG', legalName: 'HealthPlus Consumer (Pvt) Ltd', city: 'Islamabad', country: 'Pakistan', timezone: 'Asia/Karachi', industry: 'FMCG', plan: 'GROWTH', userLimit: 50, users: 23, status: 'ACTIVE', createdAt: '2026-11-25', adminName: 'Hina Raza', adminLoginId: 'admin.healthplus' },
  { id: 'cmp-004', name: 'CareWell Pharma', legalName: 'CareWell Pharma Ltd', city: 'Hyderabad', country: 'Pakistan', timezone: 'Asia/Karachi', industry: 'Pharma', plan: 'STARTER', userLimit: 15, users: 4, status: 'SUSPENDED', createdAt: '2026-12-01', adminName: 'Faisal Qureshi', adminLoginId: 'admin.carewell' },
];

export const employees: Employee[] = [
  { id: 'u-admin', name: 'Ayesha Siddiqui', loginId: 'admin.nova', role: 'COMPANY_ADMIN', territory: 'Head Office — Karachi', managerName: '—', phone: '+92 300 111 2233', joiningDate: '2026-11-02', state: 'ACTIVE', deviceStatus: 'Approved', deviceModel: 'Samsung Galaxy A55', todayStatus: 'On duty' },
  { id: 'u-asm', name: 'Ahmed Raza', loginId: 'asm.ahmed', role: 'ASM', territory: 'Karachi South', managerName: 'Ayesha Siddiqui', phone: '+92 301 222 3344', joiningDate: '2026-11-05', state: 'ACTIVE', deviceStatus: 'Approved', deviceModel: 'Google Pixel 8', todayStatus: 'On duty' },
  { id: 'u-ali', name: 'Ali Khan', loginId: 'mr.ali', role: 'MR', territory: 'Clifton / Defence', managerName: 'Ahmed Raza', phone: '+92 302 333 4455', joiningDate: '2026-11-10', state: 'ACTIVE', deviceStatus: 'Approved', deviceModel: 'Xiaomi Redmi Note 13', todayStatus: 'On duty' },
  { id: 'u-sara', name: 'Sara Malik', loginId: 'mr.sara', role: 'MR', territory: 'Gulshan / North Nazimabad', managerName: 'Ahmed Raza', phone: '+92 303 444 5566', joiningDate: '2026-11-10', state: 'ACTIVE', deviceStatus: 'Approved', deviceModel: 'Samsung Galaxy A34', todayStatus: 'On duty' },
  { id: 'u-bilal', name: 'Bilal Hussain', loginId: 'mr.bilal', role: 'MR', territory: 'Saddar / Korangi', managerName: 'Ahmed Raza', phone: '+92 304 555 6677', joiningDate: '2026-11-12', state: 'ACTIVE', deviceStatus: 'Approved', deviceModel: 'Infinix Note 40', todayStatus: 'Not started' },
  { id: 'e-7', name: 'Omar Farooq', loginId: 'mr.omar', role: 'MR', territory: 'Malir / Landhi', managerName: 'Ahmed Raza', phone: '+92 305 666 7788', joiningDate: '2026-12-15', state: 'DEVICE_PENDING', deviceStatus: 'Pending', deviceModel: 'Tecno Camon 30', todayStatus: 'Not started' },
];

export const joinerRequests: JoinerRequest[] = [
  { id: 'jr-1', name: 'Hassan Javed', phone: '+92 306 777 8899', role: 'MR', territory: 'Orangi / SITE', managerName: 'Ahmed Raza', joiningDate: '2026-12-15', requestedBy: 'Ahmed Raza (ASM)', requestedAt: '2026-12-09 11:20', status: 'PENDING' },
  { id: 'jr-2', name: 'Maryam Nawaz', phone: '+92 307 888 9900', role: 'MR', territory: 'PECHS / Tariq Road', managerName: 'Ahmed Raza', joiningDate: '2026-12-18', requestedBy: 'Ahmed Raza (ASM)', requestedAt: '2026-12-10 09:05', status: 'PENDING' },
];

export const deviceRequests: DeviceRequest[] = [
  { id: 'dv-1', employeeName: 'Omar Farooq', loginId: 'mr.omar', model: 'Tecno Camon 30', os: 'Android 14', integrity: 'Passed', requestedAt: '2026-12-11 08:12', status: 'PENDING' },
  { id: 'dv-2', employeeName: 'Bilal Hussain', loginId: 'mr.bilal', model: 'Infinix Note 40 (replacement)', os: 'Android 14', integrity: 'Passed', requestedAt: '2026-12-10 17:40', status: 'PENDING' },
];

export const doctors: Doctor[] = [
  { id: 'dr-1', name: 'Dr. Ayesha Khan', specialization: 'Cardiology', doctorClass: 'A', clinicId: 'cl-1', clinicName: 'Aga Khan Clinic, Clifton', assignedMr: 'Ali Khan', territory: 'Clifton', status: 'Active', suggestedVisitsPerMonth: 4 },
  { id: 'dr-2', name: 'Dr. Bilal Ahmed', specialization: 'Internal Medicine', doctorClass: 'A', clinicId: 'cl-2', clinicName: 'South City Hospital, Clifton', assignedMr: 'Ali Khan', territory: 'Clifton', status: 'Active', suggestedVisitsPerMonth: 4 },
  { id: 'dr-3', name: 'Dr. Sana Malik', specialization: 'Pediatrics', doctorClass: 'B', clinicId: 'cl-3', clinicName: 'Liaquat National Clinic, Gulshan', assignedMr: 'Sara Malik', territory: 'Gulshan', status: 'Active', suggestedVisitsPerMonth: 2 },
  { id: 'dr-4', name: 'Dr. Usman Tariq', specialization: 'Dermatology', doctorClass: 'B', clinicId: 'cl-4', clinicName: 'Ziauddin Clinic, North Nazimabad', assignedMr: 'Sara Malik', territory: 'North Nazimabad', status: 'Active', suggestedVisitsPerMonth: 2 },
  { id: 'dr-5', name: 'Dr. Hina Raza', specialization: 'Gynecology', doctorClass: 'C', clinicId: 'cl-5', clinicName: 'Mamji Hospital, Saddar', assignedMr: 'Bilal Hussain', territory: 'Saddar', status: 'Active', suggestedVisitsPerMonth: 1 },
  { id: 'dr-6', name: 'Dr. Faisal Qureshi', specialization: 'Orthopedics', doctorClass: 'C', clinicId: 'cl-6', clinicName: 'Patel Hospital, Korangi', assignedMr: 'Bilal Hussain', territory: 'Korangi', status: 'Active', suggestedVisitsPerMonth: 1 },
];

export const clinics: Clinic[] = [
  { id: 'cl-1', name: 'Aga Khan Clinic, Clifton', address: 'Stadium Road, Clifton Block 5, Karachi', lat: 24.813, lng: 67.035, radiusM: 40, territory: 'Clifton', visitingHours: '09:00 – 17:00', status: 'Approved' },
  { id: 'cl-2', name: 'South City Hospital, Clifton', address: 'Khayaban-e-Ittehad, DHA Phase 6, Karachi', lat: 24.818, lng: 67.032, radiusM: 80, territory: 'Clifton', visitingHours: '10:00 – 20:00', status: 'Approved' },
  { id: 'cl-3', name: 'Liaquat National Clinic, Gulshan', address: 'University Road, Gulshan-e-Iqbal, Karachi', lat: 24.92, lng: 67.08, radiusM: 40, territory: 'Gulshan', visitingHours: '09:00 – 18:00', status: 'Approved' },
  { id: 'cl-4', name: 'Ziauddin Clinic, North Nazimabad', address: 'Block H, North Nazimabad, Karachi', lat: 24.94, lng: 67.04, radiusM: 40, territory: 'North Nazimabad', visitingHours: '09:00 – 17:00', status: 'Approved' },
  { id: 'cl-5', name: 'Mamji Hospital, Saddar', address: 'M. A. Jinnah Road, Saddar, Karachi', lat: 24.86, lng: 67.01, radiusM: 40, territory: 'Saddar', visitingHours: '10:00 – 18:00', status: 'Approved' },
  { id: 'cl-6', name: 'Patel Hospital, Korangi', address: 'Korangi Industrial Area, Karachi', lat: 24.85, lng: 67.14, radiusM: 40, territory: 'Korangi', visitingHours: '09:00 – 17:00', status: 'Approved' },
];

export const clinicRequests: ClinicRequest[] = [
  { id: 'cr-1', doctorName: 'Dr. Nadia Hussain', specialization: 'General Physician', doctorClass: 'B', clinicName: 'Hussain Medical Centre, Orangi', address: 'Sector 11-E, Orangi Town, Karachi', lat: 24.95, lng: 67.0, requestedBy: 'Ali Khan (MR)', requestedAt: '2026-12-10 15:30', integrity: 'Passed', status: 'PENDING' },
  { id: 'cr-2', doctorName: 'Dr. Kamran Ali', specialization: 'ENT', doctorClass: 'C', clinicName: 'Ali ENT Clinic, PECHS', address: 'Block 2, PECHS, Karachi', lat: 24.87, lng: 67.06, requestedBy: 'Sara Malik (MR)', requestedAt: '2026-12-11 10:15', integrity: 'Passed', status: 'PENDING' },
];

// December 2026 tour plans — 4 visits/month Class A, 2 Class B, 1 Class C per MR.
function entry(id: string, date: string, start: string, end: string, doctorId: string, doctorName: string, clinicName: string, priority: 'A' | 'B' | 'C', status: TourPlanEntry['status']): TourPlanEntry {
  return { id, date, startTime: start, endTime: end, doctorId, doctorName, clinicName, priority, status };
}

export const tourPlans: TourPlan[] = [
  {
    id: 'tp-ali-dec', employeeId: 'u-ali', employeeName: 'Ali Khan', month: '2026-12', status: 'Approved',
    updatedAt: '2026-12-01 09:00',
    entries: [
      entry('e-ali-1', '2026-12-01', '09:30', '10:15', 'dr-1', 'Dr. Ayesha Khan', 'Aga Khan Clinic, Clifton', 'A', 'Verified'),
      entry('e-ali-2', '2026-12-02', '10:00', '10:45', 'dr-2', 'Dr. Bilal Ahmed', 'South City Hospital, Clifton', 'A', 'Verified'),
      entry('e-ali-3', '2026-12-08', '09:30', '10:15', 'dr-1', 'Dr. Ayesha Khan', 'Aga Khan Clinic, Clifton', 'A', 'Planned'),
      entry('e-ali-4', '2026-12-11', '09:30', '10:15', 'dr-1', 'Dr. Ayesha Khan', 'Aga Khan Clinic, Clifton', 'A', 'Planned'),
      entry('e-ali-5', '2026-12-15', '10:00', '10:45', 'dr-2', 'Dr. Bilal Ahmed', 'South City Hospital, Clifton', 'A', 'Planned'),
      entry('e-ali-6', '2026-12-18', '09:30', '10:15', 'dr-1', 'Dr. Ayesha Khan', 'Aga Khan Clinic, Clifton', 'A', 'Planned'),
      entry('e-ali-7', '2026-12-22', '10:00', '10:45', 'dr-2', 'Dr. Bilal Ahmed', 'South City Hospital, Clifton', 'A', 'Planned'),
      entry('e-ali-8', '2026-12-29', '10:00', '10:45', 'dr-2', 'Dr. Bilal Ahmed', 'South City Hospital, Clifton', 'A', 'Planned'),
    ],
  },
  {
    id: 'tp-sara-dec', employeeId: 'u-sara', employeeName: 'Sara Malik', month: '2026-12', status: 'Approved',
    updatedAt: '2026-12-01 09:00',
    entries: [
      entry('e-sara-1', '2026-12-03', '09:30', '10:15', 'dr-3', 'Dr. Sana Malik', 'Liaquat National Clinic, Gulshan', 'B', 'Flagged'),
      entry('e-sara-2', '2026-12-10', '11:00', '11:45', 'dr-4', 'Dr. Usman Tariq', 'Ziauddin Clinic, North Nazimabad', 'B', 'Planned'),
      entry('e-sara-3', '2026-12-17', '09:30', '10:15', 'dr-3', 'Dr. Sana Malik', 'Liaquat National Clinic, Gulshan', 'B', 'Planned'),
      entry('e-sara-4', '2026-12-24', '11:00', '11:45', 'dr-4', 'Dr. Usman Tariq', 'Ziauddin Clinic, North Nazimabad', 'B', 'Planned'),
    ],
  },
  {
    id: 'tp-bilal-dec', employeeId: 'u-bilal', employeeName: 'Bilal Hussain', month: '2026-12', status: 'Submitted',
    updatedAt: '2026-12-10 16:20',
    entries: [
      entry('e-bilal-1', '2026-12-11', '14:00', '14:45', 'dr-5', 'Dr. Hina Raza', 'Mamji Hospital, Saddar', 'C', 'Planned'),
      entry('e-bilal-2', '2026-12-28', '14:00', '14:45', 'dr-6', 'Dr. Faisal Qureshi', 'Patel Hospital, Korangi', 'C', 'Planned'),
    ],
  },
];

export const attendance: AttendanceRecord[] = [
  { id: 'at-1', employeeId: 'u-ali', employeeName: 'Ali Khan', date: '2026-12-11', startTime: '09:02', endTime: null, status: 'Present', lateMinutes: 0, earlyMinutes: 0, location: 'Clifton, Karachi' },
  { id: 'at-2', employeeId: 'u-sara', employeeName: 'Sara Malik', date: '2026-12-11', startTime: '09:41', endTime: null, status: 'Late', lateMinutes: 11, earlyMinutes: 0, location: 'Gulshan, Karachi' },
  { id: 'at-3', employeeId: 'u-bilal', employeeName: 'Bilal Hussain', date: '2026-12-11', startTime: null, endTime: null, status: 'Absent', lateMinutes: 0, earlyMinutes: 0, location: '—' },
  { id: 'at-4', employeeId: 'u-ali', employeeName: 'Ali Khan', date: '2026-12-10', startTime: '08:58', endTime: '18:05', status: 'Present', lateMinutes: 0, earlyMinutes: 0, location: 'Clifton, Karachi' },
  { id: 'at-5', employeeId: 'u-sara', employeeName: 'Sara Malik', date: '2026-12-10', startTime: '09:12', endTime: '17:20', status: 'Early departure', lateMinutes: 0, earlyMinutes: 40, location: 'Gulshan, Karachi' },
  { id: 'at-6', employeeId: 'u-bilal', employeeName: 'Bilal Hussain', date: '2026-12-10', startTime: '09:05', endTime: '18:00', status: 'Present', lateMinutes: 0, earlyMinutes: 0, location: 'Saddar, Karachi' },
  { id: 'at-7', employeeId: 'u-asm', employeeName: 'Ahmed Raza', date: '2026-12-11', startTime: '09:00', endTime: null, status: 'Present', lateMinutes: 0, earlyMinutes: 0, location: 'Karachi South' },
];

export const visits: Visit[] = [
  {
    id: 'v-1', employeeId: 'u-ali', employeeName: 'Ali Khan', doctorId: 'dr-1', doctorName: 'Dr. Ayesha Khan',
    clinicName: 'Aga Khan Clinic, Clifton', date: '2026-12-01', startTime: '09:32', endTime: '09:47',
    durationMinutes: 15, status: 'Verified', distanceM: 12, accuracyM: 8, policyVersion: 'v1.0',
    reasons: [], dcrSummary: 'Discussed CardioCare range; doctor asked for trial samples for 5 patients and agreed to a follow-up on 8 Dec.',
    productsDiscussed: ['CardioCare 10mg', 'CardioCare Plus'], planned: true,
    serverTime: '2026-12-01T09:47:00Z', deviceTime: '2026-12-01T09:47:00Z',
  },
  {
    id: 'v-2', employeeId: 'u-ali', employeeName: 'Ali Khan', doctorId: 'dr-2', doctorName: 'Dr. Bilal Ahmed',
    clinicName: 'South City Hospital, Clifton', date: '2026-12-02', startTime: '10:04', endTime: '10:22',
    durationMinutes: 18, status: 'Verified', distanceM: 21, accuracyM: 11, policyVersion: 'v1.0',
    reasons: [], dcrSummary: 'Presented new internal-medicine formulary; doctor requested product literature and a CME invite.',
    productsDiscussed: ['MediZyme', 'GlucoSafe'], planned: true,
    serverTime: '2026-12-02T10:22:00Z', deviceTime: '2026-12-02T10:22:00Z',
  },
  {
    id: 'v-3', employeeId: 'u-sara', employeeName: 'Sara Malik', doctorId: 'dr-3', doctorName: 'Dr. Sana Malik',
    clinicName: 'Liaquat National Clinic, Gulshan', date: '2026-12-03', startTime: '09:58', endTime: '10:03',
    durationMinutes: 5, status: 'Flagged', distanceM: 58, accuracyM: 34, policyVersion: 'v1.0',
    reasons: ['Outside geofence — 58 m from clinic pin (limit 40 m)', 'GPS accuracy 34 m exceeds 30 m limit', 'Visit duration 5 min is at the minimum — review DCR'],
    dcrSummary: 'Short visit — doctor was between OPD patients. Discussed pediatric syrup range briefly; doctor asked MR to return on 10 Dec.',
    productsDiscussed: ['PediaSyrup'], planned: true,
    serverTime: '2026-12-03T10:03:00Z', deviceTime: '2026-12-03T10:04:00Z',
  },
  {
    id: 'v-4', employeeId: 'u-sara', employeeName: 'Sara Malik', doctorId: 'dr-4', doctorName: 'Dr. Usman Tariq',
    clinicName: 'Ziauddin Clinic, North Nazimabad', date: '2026-12-05', startTime: '11:05', endTime: '11:19',
    durationMinutes: 14, status: 'Verified', distanceM: 9, accuracyM: 6, policyVersion: 'v1.0',
    reasons: [], dcrSummary: 'Dermatology range discussed; doctor prescribed DermaCalm for 3 patients and requested samples.',
    productsDiscussed: ['DermaCalm'], planned: false,
    serverTime: '2026-12-05T11:19:00Z', deviceTime: '2026-12-05T11:19:00Z',
  },
];

export const approvals: ApprovalItem[] = [
  { id: 'ap-jr-1', kind: 'Joiner', title: 'New MR — Hassan Javed', detail: 'Territory Orangi / SITE · Reporting to Ahmed Raza · Joining 15 Dec 2026', requestedBy: 'Ahmed Raza (ASM)', requestedAt: '2026-12-09 11:20', status: 'PENDING' },
  { id: 'ap-jr-2', kind: 'Joiner', title: 'New MR — Maryam Nawaz', detail: 'Territory PECHS / Tariq Road · Reporting to Ahmed Raza · Joining 18 Dec 2026', requestedBy: 'Ahmed Raza (ASM)', requestedAt: '2026-12-10 09:05', status: 'PENDING' },
  { id: 'ap-dv-1', kind: 'Device', title: 'Device approval — Omar Farooq', detail: 'Tecno Camon 30 · Android 14 · Play Integrity passed', requestedBy: 'Omar Farooq (MR)', requestedAt: '2026-12-11 08:12', status: 'PENDING' },
  { id: 'ap-dv-2', kind: 'Device', title: 'Device replacement — Bilal Hussain', detail: 'Infinix Note 40 · old phone reported lost · Play Integrity passed', requestedBy: 'Bilal Hussain (MR)', requestedAt: '2026-12-10 17:40', status: 'PENDING' },
  { id: 'ap-cr-1', kind: 'Clinic pinning', title: 'Pin — Hussain Medical Centre, Orangi', detail: 'Dr. Nadia Hussain (General Physician, Class B) · pinned by Ali Khan', requestedBy: 'Ali Khan (MR)', requestedAt: '2026-12-10 15:30', status: 'PENDING' },
  { id: 'ap-cr-2', kind: 'Clinic pinning', title: 'Pin — Ali ENT Clinic, PECHS', detail: 'Dr. Kamran Ali (ENT, Class C) · pinned by Sara Malik', requestedBy: 'Sara Malik (MR)', requestedAt: '2026-12-11 10:15', status: 'PENDING' },
  { id: 'ap-ex-1', kind: 'Exit', title: 'Exit request — Imran Sheikh (MR)', detail: 'Resignation · Last working day 31 Dec 2026 · Exit checklist pending', requestedBy: 'Ahmed Raza (ASM)', requestedAt: '2026-12-08 13:45', status: 'PENDING' },
  { id: 'ap-lv-1', kind: 'Leave', title: 'Paid leave — Ali Khan', detail: '2026-12-21 to 2026-12-23 · Family commitment', requestedBy: 'Ali Khan (MR)', requestedAt: '2026-12-11 09:30', status: 'PENDING' },
  { id: 'ap-lv-2', kind: 'Leave', title: 'Weather leave — Sara Malik', detail: '2026-12-12 · Heavy rain — roads in Gulshan flooded', requestedBy: 'Sara Malik (MR)', requestedAt: '2026-12-12 07:05', status: 'PENDING' },
];

export const auditLog: AuditEntry[] = [
  { id: 'au-1', at: '2026-12-11 10:42', actor: 'Ahmed Raza', actorRole: 'ASM', action: 'Visit flagged for review', entity: 'Visit v-3', detail: 'Sara Malik — Dr. Sana Malik, 3 Dec. Distance 58 m, accuracy 34 m.', oldValue: 'Verified (pending)', newValue: 'Flagged' },
  { id: 'au-2', at: '2026-12-11 08:12', actor: 'Omar Farooq', actorRole: 'MR', action: 'Device registration requested', entity: 'Device dv-1', detail: 'Tecno Camon 30, Android 14. Play Integrity passed.' },
  { id: 'au-3', at: '2026-12-10 17:40', actor: 'Bilal Hussain', actorRole: 'MR', action: 'Device replacement requested', entity: 'Device dv-2', detail: 'Old phone reported lost. New device Infinix Note 40.' },
  { id: 'au-4', at: '2026-12-10 15:30', actor: 'Ali Khan', actorRole: 'MR', action: 'Clinic pin submitted', entity: 'Clinic cr-1', detail: 'Hussain Medical Centre, Orangi — Dr. Nadia Hussain. Awaiting manager approval.' },
  { id: 'au-5', at: '2026-12-10 09:05', actor: 'Ahmed Raza', actorRole: 'ASM', action: 'Joiner request submitted', entity: 'Employee jr-2', detail: 'Maryam Nawaz, MR, PECHS / Tariq Road. Sent to Head Office.' },
  { id: 'au-6', at: '2026-12-09 11:20', actor: 'Ahmed Raza', actorRole: 'ASM', action: 'Joiner request submitted', entity: 'Employee jr-1', detail: 'Hassan Javed, MR, Orangi / SITE. Sent to Head Office.' },
  { id: 'au-7', at: '2026-12-08 13:45', actor: 'Ahmed Raza', actorRole: 'ASM', action: 'Exit request submitted', entity: 'Employee Imran Sheikh', detail: 'Resignation. Last working day 31 Dec 2026.' },
  { id: 'au-8', at: '2026-12-01 09:00', actor: 'Ayesha Siddiqui', actorRole: 'COMPANY_ADMIN', action: 'Policy v1.0 published', entity: 'Policy', detail: 'December policy published for Nova Pharma. Geofence 40 m, accuracy 30 m, min visit 5 min.', oldValue: '—', newValue: 'v1.0' },
];

export const defaultPolicy: Policy = {
  version: 'v1.0',
  effectiveFrom: '2026-12-01',
  dutyWindows: 'Mon–Sat 09:00–18:00 (Asia/Karachi), Sun off',
  graceMinutes: 30,
  geofenceRadiusM: 40,
  maxGpsAccuracyM: 30,
  minVisitMinutes: 5,
  trackingMode: 'PERIODIC_DURING_DUTY',
  trackingIntervalMinutes: '10–15',
  planTimeToleranceMinutes: 30,
  outsideDutyVisit: 'ALLOWED_WITH_REASON',
  extendedDuty: true,
  autoRecovery: true,
  autoRecoveryLimit: 3,
  mockLocationAction: 'BLOCK',
  deviceApprovalBy: 'DIRECT_SUPERIOR',
  visitSuggestionA: 4,
  visitSuggestionB: 2,
  visitSuggestionC: 1,
};

export const policyHistory: Policy[] = [
  { ...defaultPolicy, version: 'v0.9', effectiveFrom: '2026-11-02', geofenceRadiusM: 50, minVisitMinutes: 3 },
  { ...defaultPolicy },
];

// Demo personas shown on the login page in demo builds only. No passwords:
// demo login picks a persona (see service.ts login). Never put real
// credentials in this file.
export const demoCredentialsHint = [
  { loginId: 'super.admin', role: 'Super Admin' },
  { loginId: 'admin.nova', role: 'Company Admin' },
  { loginId: 'asm.ahmed', role: 'ASM' },
  { loginId: 'mr.ali', role: 'MR' },
  { loginId: 'mr.sara', role: 'MR — first login, forced password change' },
];
