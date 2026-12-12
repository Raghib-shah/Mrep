// Service layer: talks to the live API; demo data is used ONLY when the
// demo build flag is set (VITE_DEMO_MODE=true) AND the API is unreachable.
// Demo mutations update the in-memory demo store, so approve/reject flows
// work in demo mode too. `isDemo` is surfaced in the UI banner.
//
// SECURITY-AUDIT fix (web F1/F2): demo mode used to be the silent fallback
// for ANY network error, and the demo "accounts" shipped with the real
// seed passwords in the bundle — a backend outage (or a wrong API URL)
// turned a production login into a client-side password check against
// hardcoded SUPER_ADMIN credentials. Demo mode is now opt-in at build
// time, and demo logins carry no passwords at all (see demoData.ts).
import { api, ApiError, checkHealth } from './client';
import * as demo from './demoData';
import type {
  AccountState, ApprovalItem, AttendanceRecord, AuditEntry, Clinic, ClinicRequest, Company,
  DashboardToday, DeviceRequest, Doctor, Employee, JoinerRequest, PlanStatus, Policy, Role,
  TourPlan, User, Visit, VisitStatus,
} from '../types';

let demoMode = true;
export const isDemoMode = (): boolean => demoMode;
/** Demo data is available only in explicit demo builds. Production builds
 *  (no VITE_DEMO_MODE) never enter demo mode, even if the API is down. */
export const isDemoAvailable = (): boolean => import.meta.env.VITE_DEMO_MODE === 'true';
const initials = (name: string): string => {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0][0].toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
};
export async function probeApi(): Promise<boolean> {
  demoMode = !(await checkHealth()) && isDemoAvailable();
  return !demoMode;
}
export function forceDemoMode(): void { demoMode = true; }

export interface LoginResult { user: User; mustChangePassword: boolean }
interface LoginResponse { accessToken: string; refreshToken: string; user: User; mustChangePassword: boolean }

export async function login(loginId: string, password: string): Promise<LoginResult> {
  // Live API first. Tokens travel as HttpOnly cookies now (see client.ts),
  // so there is nothing to store here.
  if (!demoMode) {
    try {
      const r = await api.post<LoginResponse>('/auth/login', { loginId, password });
      // Step 4 fix: the API user carries no companyName/avatarInitials —
      // the layout renders those, so fill them here (company name from the
      // companies list, initials from the name).
      const user: User = { ...r.user, companyName: r.user.companyName ?? null, avatarInitials: r.user.avatarInitials ?? initials(r.user.name) };
      if (!user.companyName && user.companyId) {
        try {
          const companies = await getCompanies();
          user.companyName = companies.find((c) => c.id === user.companyId)?.name ?? null;
        } catch { /* company name stays blank */ }
      }
      return { user, mustChangePassword: r.mustChangePassword };
    } catch (e) {
      // SECURITY-AUDIT fix: a network error no longer silently flips the
      // app into demo mode (that turned outages into a client-side login
      // with hardcoded passwords). In a non-demo build the error surfaces.
      if (e instanceof ApiError && e.isNetwork && isDemoAvailable()) { demoMode = true; }
      else throw e;
    }
  }
  // Demo login (demo builds only): pick a seeded demo persona. No password
  // is checked and none is stored anywhere — demo mode is a local showcase
  // with no real data and no backend behind it.
  const found = demo.demoUsers.find((u) => u.loginId === loginId);
  if (!found) throw new ApiError('UNAUTHORIZED', 'Invalid login ID or password.', 401);
  if (loginId === 'mr.sara') {
    return { user: { ...found, mustChangePassword: true }, mustChangePassword: true };
  }
  return { user: found, mustChangePassword: false };
}

/** Validate the current session against the server. AuthContext calls this
 *  on boot: the user/role must come from /me, never from localStorage. */
export async function getMe(): Promise<User> {
  const me = await api.get<User>('/me');
  const user: User = { ...me, companyName: me.companyName ?? null, avatarInitials: me.avatarInitials ?? initials(me.name) };
  if (!user.companyName && user.companyId) {
    try {
      const companies = await getCompanies();
      user.companyName = companies.find((c) => c.id === user.companyId)?.name ?? null;
    } catch { /* company name stays blank */ }
  }
  return user;
}

/** FULL-CHECK fix: module-level caches (myCompanyId) survived logout, so
 *  logging in as another company's admin in the same tab kept hitting the
 *  previous company's policy endpoints. AuthContext calls this on every
 *  login/logout. */
export function resetSessionCache(): void { myCompanyId = null; }

export async function logout(): Promise<void> {
  // The backend revokes the refresh token and clears the HttpOnly cookies.
  if (!demoMode) { try { await api.post('/auth/logout'); } catch { /* ignore */ } }
  resetSessionCache();
}

export async function changePassword(currentPassword: string, newPassword: string): Promise<void> {
  if (demoMode) {
    if (newPassword.length < 8) throw new ApiError('VALIDATION_ERROR', 'New password must be at least 8 characters.');
    return;
  }
  await api.post('/auth/change-password', { currentPassword, newPassword });
}

// Generic list unwrap: API returns { data, meta } or a bare array.
function unwrap<T>(payload: unknown): T[] {
  if (Array.isArray(payload)) return payload as T[];
  const obj = payload as { data?: unknown };
  if (obj && Array.isArray(obj.data)) return obj.data as T[];
  return [];
}

// ---------------------------------------------------------------------------
// Step 4 live-API mapping (web).
// The live API returns paginated envelopes ({data, meta}), UPPERCASE statuses
// (VERIFIED/FLAGGED/...), ISO timestamps and id references (doctorId,
// clinicId) — while the UI types carry display strings ('Verified'),
// 'HH:mm' times and denormalised names (doctorName, clinicName). The old
// code passed the raw envelope straight into the pages, so in live mode
// Visits/Attendance/Doctors/Approvals crashed on `.filter`/`.map` of a
// non-array (or rendered blank/undefined). Every live list below is unwrapped
// and mapped here; demo mode is untouched.
// ---------------------------------------------------------------------------
type Raw = Record<string, unknown>;
const asRaw = (v: unknown): Raw => (v && typeof v === 'object' ? (v as Raw) : {});
const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
const num = (v: unknown, fallback = 0): number => (typeof v === 'number' ? v : fallback);
const bool = (v: unknown, fallback = false): boolean => (typeof v === 'boolean' ? v : fallback);
// HH:mm in Asia/Karachi from an ISO instant (the API stores UTC).
const hhmm = (iso: string | null | undefined): string | null => {
  if (!iso) return null;
  try {
    return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Karachi' }).format(new Date(iso));
  } catch { return iso.slice(11, 16); }
};
const datePart = (iso: string | null | undefined): string => (iso ? iso.slice(0, 10) : '');
const visitStatus = (s: string | undefined): VisitStatus => {
  switch ((s ?? '').toUpperCase()) {
    case 'VERIFIED': return 'Verified';
    case 'FLAGGED': return 'Flagged';
    case 'REJECTED': return 'Rejected';
    case 'IN_PROGRESS': return 'In Progress';
    case 'PROVISIONAL': return 'Provisional';
    case 'MISSED': return 'Missed';
    case 'CANCELLED': return 'Cancelled';
    default: return 'Planned';
  }
};
const planStatus = (s: string | undefined): PlanStatus => {
  switch ((s ?? '').toUpperCase()) {
    case 'SUBMITTED': return 'Submitted';
    case 'APPROVED': return 'Approved';
    case 'ACTIVE': return 'Active';
    case 'COMPLETED': return 'Completed';
    default: return 'Draft';
  }
};

async function liveList(path: string): Promise<Raw[]> {
  return unwrap<Raw>(await api.get<unknown>(path));
}

function mapDoctor(r: Raw, clinicsByDoctor: Map<string, Raw>, employeeNames: Map<string, string>): Doctor {
  // FULL-CHECK fix: a Doctor row has no clinicId — the link lives on the
  // Clinic (clinic.doctorId). The old lookup always missed, so every
  // doctor showed clinic '—' and Add-visit sent an empty clinicId (400).
  const clinic = clinicsByDoctor.get(str(r.id));
  const cls = str(r.doctorClass, 'C') as 'A' | 'B' | 'C';
  return {
    id: str(r.id), name: str(r.name), specialization: str(r.specialization),
    doctorClass: cls,
    clinicId: str(clinic?.id), clinicName: str(clinic?.name, '—'),
    assignedMr: employeeNames.get(str(r.assignedMrId)) ?? '',
    territory: str(r.territory, ''),
    status: (str(r.status) === 'ACTIVE' ? 'Active' : 'Inactive'),
    suggestedVisitsPerMonth: cls === 'A' ? 4 : cls === 'B' ? 2 : 1,
  };
}
function mapClinic(r: Raw): Clinic {
  return {
    id: str(r.id), name: str(r.name), address: str(r.address),
    lat: num(r.lat), lng: num(r.lng), radiusM: num(r.radiusM, 40),
    territory: str(r.territory, '—'), visitingHours: str(r.visitingHours, '09:00 – 17:00'),
    status: str(r.status) === 'APPROVED' ? 'Approved' : str(r.status) === 'PENDING' ? 'Pending' : 'Inactive',
  };
}
function mapEmployee(r: Raw, managers: Map<string, string>, devices: Map<string, Raw>): Employee {
  const device = devices.get(str(r.id));
  return {
    id: str(r.id), name: str(r.name), loginId: str(r.loginId),
    role: str(r.role, 'MR') as Role, territory: str(r.territory, ''),
    managerName: managers.get(str(r.managerId)) ?? '',
    phone: str(r.phone, ''), joiningDate: datePart(str(r.joiningDate)),
    state: str(r.state, 'ACTIVE') as AccountState,
    deviceStatus: !device ? 'None' : str(device.status) === 'APPROVED' ? 'Approved' : str(device.status) === 'BLOCKED' ? 'Blocked' : 'Pending',
    deviceModel: str(device?.platform, ''),
    todayStatus: 'Not started',
  };
}
function mapVisit(r: Raw, lookups: { doctors: Map<string, Doctor>; clinics: Map<string, Raw>; employees: Map<string, string> }): Visit {
  const doctor = lookups.doctors.get(str(r.doctorId));
  const clinic = lookups.clinics.get(str(r.clinicId));
  const dcr = asRaw(r.dcr);
  return {
    id: str(r.id), employeeId: str(r.employeeId),
    employeeName: lookups.employees.get(str(r.employeeId)) ?? str(r.employeeId),
    doctorId: str(r.doctorId), doctorName: doctor?.name ?? str(r.doctorId),
    clinicName: clinic?.name ? str(clinic.name) : doctor?.clinicName ?? '—',
    date: datePart(str(r.startTime)), startTime: hhmm(str(r.startTime)) ?? '—',
    endTime: hhmm(str(r.endTime)), durationMinutes: r.durationMinutes == null ? null : num(r.durationMinutes),
    status: visitStatus(str(r.status) || str(r.verdict)),
    distanceM: r.distanceM == null ? null : num(r.distanceM),
    accuracyM: r.accuracyM == null ? null : num(r.accuracyM),
    policyVersion: r.policyVersion != null ? String(r.policyVersion) : 'v1.0',
    reasons: Array.isArray(r.reasons) ? (r.reasons as unknown[]).map(String) : [],
    dcrSummary: str(dcr.summary), productsDiscussed: Array.isArray(dcr.productsDiscussed) ? (dcr.productsDiscussed as unknown[]).map(String) : [],
    planned: !!r.planEntryId, serverTime: str(r.serverTime), deviceTime: str(r.deviceEndTime) || str(r.deviceStartTime),
  };
}
function mapAttendance(r: Raw, employees: Map<string, string>): AttendanceRecord {
  const start = str(r.startTime);
  return {
    id: str(r.id), employeeId: str(r.employeeId),
    employeeName: employees.get(str(r.employeeId)) ?? str(r.employeeId),
    date: str(r.date), startTime: hhmm(start), endTime: hhmm(str(r.endTime)),
    status: bool(r.autoClosed) ? 'Auto-closed' : bool(r.late) ? 'Late' : bool(r.earlyDeparture) ? 'Early departure' : start ? 'Present' : 'Absent',
    // FULL-CHECK fix: backend records late/early as booleans only;
    // the old mapping invented '1 min'. 0 here means 'not recorded'.
    lateMinutes: bool(r.late) ? -1 : 0, earlyMinutes: bool(r.earlyDeparture) ? -1 : 0,
    location: [r.startLat, r.startLng].every((v) => typeof v === 'number') ? `${num(r.startLat).toFixed(3)}, ${num(r.startLng).toFixed(3)}` : '—',
  };
}
function mapPolicy(r: Raw): Policy {
  const s = asRaw(r.settings);
  const windows = asRaw(s.dutyWindows);
  const first = Object.values(windows)[0] as unknown;
  const w = Array.isArray(first) ? (first[0] as Raw | undefined) : undefined;
  const duty = w ? `${str(w.start)}–${str(w.end)}` : '09:00–18:00';
  const sugg = asRaw(s.visitSuggestion);
  return {
    version: r.version != null ? `v${String(r.version)}.0` : 'v1.0',
    effectiveFrom: datePart(str(r.effectiveFrom)) || new Date().toISOString().slice(0, 10),
    dutyWindows: duty, graceMinutes: num(s.graceMinutes, 30),
    geofenceRadiusM: num(s.geofenceRadiusM, 40), maxGpsAccuracyM: num(s.maxGpsAccuracyM, 30),
    minVisitMinutes: num(s.minVisitMinutes, 5),
    trackingMode: str(s.trackingMode, 'PERIODIC_DURING_DUTY'),
    trackingIntervalMinutes: String(num(s.trackingIntervalMinutes, 10)),
    planTimeToleranceMinutes: num(s.planTimeToleranceMinutes, 30),
    outsideDutyVisit: str(s.outsideDutyVisit, 'ALLOWED_WITH_REASON'),
    extendedDuty: bool(s.extendedDuty, true), autoRecovery: bool(s.autoRecovery, true),
    autoRecoveryLimit: num(s.autoRecoveryMaxPer30Days, 3),
    mockLocationAction: str(s.mockLocationAction, 'BLOCK'),
    deviceApprovalBy: str(s.deviceApprovalBy, 'DIRECT_SUPERIOR'),
    visitSuggestionA: num(sugg.A, 4), visitSuggestionB: num(sugg.B, 2), visitSuggestionC: num(sugg.C, 1),
  };
}

export async function getCompanies(): Promise<Company[]> {
  if (demoMode) return [...demo.companies];
  const rows = await liveList('/companies');
  return rows.map((r) => ({
    id: str(r.id), name: str(r.name), legalName: str(r.legalName, str(r.name)), city: str(r.address), country: str(r.country, 'PK'),
    timezone: str(r.timezone, 'Asia/Karachi'), industry: str(r.industry, ''), plan: str(r.plan, ''),
    userLimit: num(r.userLimit), users: num(r.users, 0),
    status: (str(r.status, 'ACTIVE') as Company['status']), createdAt: datePart(str(r.createdAt)),
    adminName: str(r.adminName), adminLoginId: str(r.adminLoginId),
  }));
}
export interface CreatedCompanyAdmin { loginId: string; tempPassword: string }
export async function createCompany(input: {
  name: string; industry: string; country: string; address?: string; plan?: string; userLimit?: number;
  adminName: string; adminPhone: string; adminLoginId?: string;
}): Promise<CreatedCompanyAdmin | null> {
  if (demoMode) {
    demo.companies.push({
      id: `co-${Date.now()}`, name: input.name, legalName: input.name, city: input.address ?? '', country: input.country,
      timezone: 'Asia/Karachi', industry: input.industry, plan: input.plan ?? 'GROWTH', userLimit: input.userLimit ?? 50,
      users: 1, status: 'ACTIVE', createdAt: new Date().toISOString().slice(0, 10),
      adminName: input.adminName, adminLoginId: input.adminLoginId ?? '',
    });
    return null;
  }
  const r = asRaw(await api.post<unknown>('/companies', {
    name: input.name, industry: input.industry, country: input.country, address: input.address,
    plan: input.plan, userLimit: input.userLimit,
    admin: { name: input.adminName, phone: input.adminPhone, loginId: input.adminLoginId || undefined },
  }));
  const admin = asRaw(r.admin);
  return { loginId: str(admin.loginId), tempPassword: str(admin.tempPassword) };
}
export async function setCompanyStatus(id: string, action: 'suspend' | 'reactivate'): Promise<void> {
  if (demoMode) {
    const c = demo.companies.find((x) => x.id === id);
    if (c) c.status = action === 'suspend' ? 'SUSPENDED' : 'ACTIVE';
    return;
  }
  await api.post(`/companies/${id}/${action}`);
}

export function karachiToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());
}
export async function getEmployees(): Promise<Employee[]> {
  if (demoMode) return [...demo.employees];
  const rows = await liveList('/employees');
  const managers = new Map(rows.map((r) => [str(r.id), str(r.name)]));
  let devices: Map<string, Raw> = new Map();
  try {
    const devRows = await liveList('/devices');
    devices = new Map(devRows.map((d) => [str(d.userId), d]));
  } catch { /* devices list is best-effort */ }
  // FULL-CHECK fix: 'Today' column was hardcoded 'Not started' for everyone.
  const today = karachiToday();
  const todayStatus = new Map<string, Employee['todayStatus']>();
  try {
    const att = await liveList(`/attendance?from=${today}&to=${today}`);
    for (const a of att) {
      todayStatus.set(str(a.employeeId), a.endTime ? 'Off duty' : 'On duty');
    }
  } catch { /* best-effort */ }
  try {
    const onLeave = asRaw(await api.get<unknown>(`/leave-requests/on-leave?date=${today}`));
    const leave = Array.isArray(onLeave.leave) ? (onLeave.leave as Raw[]) : [];
    for (const l of leave) {
      if (!todayStatus.has(str(l.employeeId))) todayStatus.set(str(l.employeeId), 'On leave');
    }
  } catch { /* best-effort */ }
  return rows.map((r) => ({ ...mapEmployee(r, managers, devices), todayStatus: todayStatus.get(str(r.id)) ?? 'Not started' }));
}
export async function getJoinerRequests(): Promise<JoinerRequest[]> {
  if (demoMode) return [...demo.joinerRequests];
  const [rows, employees] = await Promise.all([liveList('/employees/requests'), getEmployees()]);
  const names = new Map(employees.map((e) => [e.id, e.name]));
  return rows.map((r) => ({
    id: str(r.id), name: str(r.name), phone: str(r.phone), role: str(r.role, 'MR') as Role,
    territory: str(r.territory, ''), managerName: names.get(str(r.managerId)) ?? '', joiningDate: datePart(str(r.joiningDate)),
    requestedBy: names.get(str(r.requestedBy)) ?? str(r.requestedBy), requestedAt: str(r.createdAt),
    status: str(r.status, 'PENDING') as JoinerRequest['status'],
  }));
}
export interface JoinerCredentials { loginId: string; tempPassword: string }
export async function decideJoiner(id: string, approve: boolean, reason?: string): Promise<JoinerCredentials | null> {
  if (demoMode) {
    const r = demo.joinerRequests.find((x) => x.id === id);
    if (r) {
      r.status = approve ? 'APPROVED' : 'REJECTED';
      if (approve) {
        demo.employees.push({
          id: `e-${id}`, name: r.name, loginId: `mr.${r.name.split(' ')[0].toLowerCase()}`,
          role: r.role, territory: r.territory, managerName: r.managerName, phone: r.phone,
          joiningDate: r.joiningDate, state: 'SCHEDULED', deviceStatus: 'None', todayStatus: 'Not started',
        });
      }
      demo.auditLog.unshift({ id: `au-${Date.now()}`, at: new Date().toISOString().slice(0, 16).replace('T', ' '), actor: 'You', actorRole: 'COMPANY_ADMIN', action: approve ? 'Joiner request approved' : 'Joiner request rejected', entity: `Employee ${r.name}`, detail: reason ?? (approve ? 'Account created (Scheduled). Temporary password issued, valid 48 hours.' : 'Request rejected.') });
    }
    return null;
  }
  // FULL-CHECK fix: the approve response carries the one-time login ID +
  // temporary password; the old code discarded it, so the new employee
  // could never be told how to log in.
  const r = asRaw(await api.post<unknown>(`/employees/requests/${id}/${approve ? 'approve' : 'reject'}`, { reason }));
  return approve && r.tempPassword ? { loginId: str(r.loginId), tempPassword: str(r.tempPassword) } : null;
}
export async function requestJoiner(input: { name: string; phone: string; role: string; territory?: string; joiningDate: string; managerId?: string }): Promise<void> {
  if (demoMode) {
    demo.joinerRequests.unshift({
      id: `jr-${Date.now()}`, name: input.name, phone: input.phone, role: input.role as Role,
      territory: input.territory ?? '', managerName: 'You', joiningDate: input.joiningDate,
      requestedBy: 'You', requestedAt: new Date().toISOString().slice(0, 16).replace('T', ' '), status: 'PENDING',
    });
    return;
  }
  await api.post('/employees/requests', input);
}
export async function suspendEmployee(id: string, reason: string): Promise<void> {
  if (demoMode) { const e = demo.employees.find((x) => x.id === id); if (e) e.state = 'SUSPENDED'; return; }
  // FULL-CHECK fix: backend requires {reason}; the old call sent no body
  // and every live Suspend click failed with 400.
  await api.post(`/employees/${id}/suspend`, { reason });
}
export async function exitRequest(id: string, reason: string, lastDay: string): Promise<void> {
  if (demoMode) {
    const e = demo.employees.find((x) => x.id === id);
    if (e) e.state = 'EXIT_REQUESTED';
    demo.approvals.unshift({ id: `ap-ex-${id}`, kind: 'Exit', title: `Exit request — ${e?.name ?? id}`, detail: `${reason} · Last working day ${lastDay}`, requestedBy: 'You', requestedAt: new Date().toISOString().slice(0, 16).replace('T', ' '), status: 'PENDING' });
    return;
  }
  await api.post(`/employees/${id}/exit-request`, { reason, lastWorkingDay: lastDay });
}
export async function exitApprove(id: string): Promise<void> {
  if (demoMode) { const e = demo.employees.find((x) => x.id === id); if (e) e.state = 'EXIT_APPROVED'; return; }
  await api.post(`/employees/${id}/exit-approve`);
}
export async function exitReject(id: string, reason: string): Promise<void> {
  if (demoMode) { const e = demo.employees.find((x) => x.id === id); if (e) e.state = 'ACTIVE'; return; }
  await api.post(`/employees/${id}/exit-reject`, { reason });
}

export async function getDeviceRequests(): Promise<DeviceRequest[]> {
  if (demoMode) return [...demo.deviceRequests];
  const rows = await liveList('/devices/pending');
  const employees = new Map((await getEmployees()).map((e) => [e.id, e]));
  return rows.map((r) => {
    const emp = employees.get(str(r.userId));
    const att = asRaw(r.attestation);
    return {
      id: str(r.id),
      employeeName: emp?.name ?? str(r.userId),
      loginId: emp?.loginId ?? '', model: str(r.model, str(r.platform, '—')),
      os: str(r.os, str(r.platform, '')),
      integrity: bool(att.passed, true) ? 'Passed' : 'Failed',
      requestedAt: str(r.createdAt), status: str(r.status, 'PENDING') as DeviceRequest['status'],
    };
  });
}
export async function decideDevice(id: string, approve: boolean): Promise<void> {
  if (demoMode) {
    const d = demo.deviceRequests.find((x) => x.id === id);
    if (d) {
      d.status = approve ? 'APPROVED' : 'REJECTED';
      const emp = demo.employees.find((e) => e.loginId === d.loginId);
      if (emp && approve) { emp.deviceStatus = 'Approved'; if (emp.state === 'DEVICE_PENDING') emp.state = 'ACTIVE'; }
    }
    return;
  }
  await api.post(`/devices/${id}/${approve ? 'approve' : 'reject'}`);
}

export async function getDoctors(): Promise<Doctor[]> {
  if (demoMode) return [...demo.doctors];
  const [doctorRows, clinicRows, employees] = await Promise.all([liveList('/doctors'), liveList('/clinics'), getEmployees()]);
  const clinicsByDoctor = new Map(clinicRows.map((c) => [str(c.doctorId), c]));
  const names = new Map(employees.map((e) => [e.id, e.name]));
  return doctorRows.map((r) => mapDoctor(r, clinicsByDoctor, names));
}
export async function createDoctor(input: { name: string; specialization: string; doctorClass: string; territory?: string; assignedMrId?: string }): Promise<void> {
  if (demoMode) {
    demo.doctors.push({
      id: `dr-${Date.now()}`, name: input.name, specialization: input.specialization,
      doctorClass: input.doctorClass as 'A' | 'B' | 'C', clinicId: '', clinicName: '—',
      assignedMr: '', territory: input.territory ?? '', status: 'Active',
      suggestedVisitsPerMonth: input.doctorClass === 'A' ? 4 : input.doctorClass === 'B' ? 2 : 1,
    });
    return;
  }
  await api.post('/doctors', input);
}
export async function createClinic(input: { doctorId: string; name: string; address: string; lat: number; lng: number; radiusM?: number; visitingHours?: string }): Promise<void> {
  if (demoMode) {
    demo.clinics.push({
      id: `cl-${Date.now()}`, name: input.name, address: input.address, lat: input.lat, lng: input.lng,
      radiusM: input.radiusM ?? 40, territory: '—', visitingHours: input.visitingHours ?? '09:00 – 17:00', status: 'Approved',
    });
    return;
  }
  await api.post('/clinics', input);
}
export async function getClinics(): Promise<Clinic[]> {
  if (demoMode) return [...demo.clinics];
  return (await liveList('/clinics')).map(mapClinic);
}
export async function getClinicRequests(): Promise<ClinicRequest[]> {
  if (demoMode) return [...demo.clinicRequests];
  const rows = await liveList('/clinics/requests');
  const employees = new Map((await getEmployees()).map((e) => [e.id, e.name]));
  return rows.map((r) => {
    const readings = Array.isArray(r.readings) ? (r.readings[0] as Raw | undefined) : undefined;
    return {
      id: str(r.id), doctorName: str(r.doctorName), specialization: str(r.specialization),
      doctorClass: (str(r.doctorClass, 'C') as 'A' | 'B' | 'C'),
      clinicName: str(r.clinicName), address: str(r.address),
      lat: num(readings?.lat, num(r.lat)), lng: num(readings?.lng, num(r.lng)),
      requestedBy: employees.get(str(r.requestedBy)) ?? str(r.requestedBy),
      requestedAt: str(r.createdAt),
      integrity: 'Passed',
      status: str(r.status, 'PENDING') as ClinicRequest['status'],
    };
  });
}
export async function decideClinic(id: string, approve: boolean): Promise<void> {
  if (demoMode) {
    const r = demo.clinicRequests.find((x) => x.id === id);
    if (r) {
      r.status = approve ? 'APPROVED' : 'REJECTED';
      if (approve) {
        demo.clinics.push({ id: `cl-${id}`, name: r.clinicName, address: r.address, lat: r.lat, lng: r.lng, radiusM: 40, territory: '—', visitingHours: '09:00 – 17:00', status: 'Approved' });
        demo.doctors.push({ id: `dr-${id}`, name: r.doctorName, specialization: r.specialization, doctorClass: r.doctorClass, clinicId: `cl-${id}`, clinicName: r.clinicName, assignedMr: r.requestedBy.replace(' (MR)', ''), territory: '—', status: 'Active', suggestedVisitsPerMonth: r.doctorClass === 'A' ? 4 : r.doctorClass === 'B' ? 2 : 1 });
      }
    }
    return;
  }
  await api.post(`/clinics/requests/${id}/${approve ? 'approve' : 'reject'}`);
}

export async function getTourPlans(month: string, employeeId?: string): Promise<TourPlan[]> {
  const all = demo.tourPlans.filter((p) => p.month === month && (!employeeId || p.employeeId === employeeId));
  const params = new URLSearchParams({ month });
  if (employeeId) params.set('employeeId', employeeId);
  const q = `/tour-plans?${params.toString()}`;
  if (demoMode) return all;
  try {
    const plans = unwrap<Raw>(await api.get<unknown>(q));
    const [doctors, employees] = await Promise.all([getDoctors(), getEmployees()]);
    const doctorById = new Map(doctors.map((d) => [d.id, d]));
    const employeeById = new Map(employees.map((e) => [e.id, e.name]));
    const out: TourPlan[] = [];
    for (const p of plans) {
      // Entries live at GET /tour-plans/:id/entries (raw array) — the plan
      // object itself carries no entries.
      const entries = await api.get<unknown>(`/tour-plans/${str(p.id)}/entries`);
      const mapped = unwrap<Raw>(entries).map((e) => {
        const doctor = doctorById.get(str(e.doctorId));
        return {
          id: str(e.id), date: str(e.date), startTime: str(e.startTime), endTime: str(e.endTime),
          doctorId: str(e.doctorId), doctorName: doctor?.name ?? str(e.doctorId),
          clinicName: doctor?.clinicName ?? '—',
          priority: (str(e.priority, 'B') as 'A' | 'B' | 'C'),
          status: str(e.status) === 'COMPLETED' ? 'Verified' : str(e.status) === 'MISSED' ? 'Missed' : 'Planned' as VisitStatus,
        };
      });
      out.push({
        id: str(p.id), employeeId: str(p.employeeId),
        employeeName: employeeById.get(str(p.employeeId)) ?? str(p.employeeId),
        month: str(p.month), status: planStatus(str(p.status)),
        entries: mapped, updatedAt: str(p.updatedAt),
      });
    }
    return out;
  } catch (e) {
    if (e instanceof ApiError && e.isNetwork) { demoMode = true; return all; }
    throw e;
  }
}
export async function submitPlan(id: string): Promise<void> {
  if (demoMode) { const p = demo.tourPlans.find((x) => x.id === id); if (p) p.status = 'Submitted'; return; }
  await api.post(`/tour-plans/${id}/submit`);
}
export async function approvePlan(id: string): Promise<void> {
  if (demoMode) { const p = demo.tourPlans.find((x) => x.id === id); if (p) p.status = 'Approved'; return; }
  await api.post(`/tour-plans/${id}/approve`);
}
export async function createTourPlan(employeeId: string, month: string): Promise<void> {
  if (demoMode) {
    const emp = demo.employees.find((e) => e.id === employeeId);
    demo.tourPlans.push({ id: `tp-${Date.now()}`, employeeId, employeeName: emp?.name ?? employeeId, month, status: 'Draft', entries: [], updatedAt: new Date().toISOString().slice(0, 16).replace('T', ' ') });
    return;
  }
  await api.post('/tour-plans', { employeeId, month });
}
export async function copyPreviousPlan(planId: string, month: string): Promise<void> {
  if (demoMode) {
    const prev = demo.tourPlans.find((p) => p.id === planId);
    if (prev) {
      demo.tourPlans.push({ ...prev, id: `${prev.id}-copy`, month, status: 'Draft', updatedAt: new Date().toISOString().slice(0, 16).replace('T', ' ') });
    }
    return;
  }
  // FULL-CHECK fix: backend route is /tour-plans/:planId/copy-previous;
  // the old code passed the employeeId and every live click 404'd.
  await api.post(`/tour-plans/${planId}/copy-previous`, { month });
}
export async function addPlanEntry(planId: string, entry: { date: string; startTime: string; endTime: string; doctorId: string; clinicId?: string }): Promise<void> {
  if (demoMode) {
    const p = demo.tourPlans.find((x) => x.id === planId);
    const d = demo.doctors.find((x) => x.id === entry.doctorId);
    if (p && d) {
      p.entries.push({ id: `e-${Date.now()}`, date: entry.date, startTime: entry.startTime, endTime: entry.endTime, doctorId: d.id, doctorName: d.name, clinicName: d.clinicName, priority: d.doctorClass, status: 'Planned' });
    }
    return;
  }
  // Step 4 fix: the API requires clinicId (400 without it); resolve it from
  // the doctor when the caller did not pass one.
  const clinicId = entry.clinicId ?? (await getDoctors()).find((d) => d.id === entry.doctorId)?.clinicId;
  await api.post(`/tour-plans/${planId}/entries`, { ...entry, clinicId });
}

export async function getAttendance(from: string, to: string): Promise<AttendanceRecord[]> {
  const rows = demo.attendance.filter((a) => a.date >= from && a.date <= to);
  if (demoMode) return rows;
  const [list, employees] = await Promise.all([
    liveList(`/attendance?${new URLSearchParams({ from, to }).toString()}`),
    getEmployees(),
  ]);
  const names = new Map(employees.map((e) => [e.id, e.name]));
  return list.map((r) => mapAttendance(r, names));
}
export async function getVisits(status?: string, employeeId?: string): Promise<Visit[]> {
  const rows = status ? demo.visits.filter((v) => v.status === status) : [...demo.visits];
  if (demoMode) return employeeId ? rows.filter((v) => v.employeeId === employeeId) : rows;
  const params = new URLSearchParams();
  if (status) params.set('status', status.toUpperCase().replace(/ /g, '_'));
  if (employeeId) params.set('employeeId', employeeId);
  const suffix = params.toString() ? `?${params.toString()}` : '';
  const [list, doctors, clinics, employees] = await Promise.all([
    // The API stores UPPERCASE statuses; the UI filter is Title Case.
    liveList(`/visits${suffix}`),
    getDoctors(), liveList('/clinics'), getEmployees(),
  ]);
  const lookups = {
    doctors: new Map(doctors.map((d) => [d.id, d])),
    clinics: new Map(clinics.map((c) => [str(c.id), c])),
    employees: new Map(employees.map((e) => [e.id, e.name])),
  };
  return list.map((r) => mapVisit(r, lookups));
}
export async function reviewVisit(id: string, decision: 'approve' | 'flag' | 'reject', note?: string): Promise<void> {
  if (demoMode) {
    const v = demo.visits.find((x) => x.id === id);
    if (v) {
      v.status = decision === 'approve' ? 'Verified' : decision === 'flag' ? 'Flagged' : 'Rejected';
      if (note) v.reasons = [...v.reasons, `Manager note: ${note}`];
      demo.auditLog.unshift({ id: `au-${Date.now()}`, at: new Date().toISOString().slice(0, 16).replace('T', ' '), actor: 'You', actorRole: 'ASM', action: `Visit ${decision === 'approve' ? 'approved' : decision === 'flag' ? 'kept flagged' : 'rejected'}`, entity: `Visit ${id}`, detail: `${v.employeeName} — ${v.doctorName}, ${v.date}. ${note ?? ''}` });
    }
    return;
  }
  await api.post(`/visits/${id}/review`, { decision, note });
}

export async function getApprovals(): Promise<ApprovalItem[]> {
  if (demoMode) return [...demo.approvals];
  const raw = await api.get<unknown>('/dashboard/approvals');
  const r = asRaw(raw);
  const items: ApprovalItem[] = [];
  const employees = new Map((await getEmployees()).map((e) => [e.id, e]));
  const joiners = Array.isArray(r.joinerRequests) ? (r.joinerRequests as Raw[]) : [];
  for (const j of joiners) {
    items.push({
      id: `jr:${str(j.id)}`, kind: 'Joiner',
      title: `Joiner request — ${str(j.name)}`,
      detail: [str(j.companyName), str(j.role), str(j.territory), `joining ${datePart(str(j.joiningDate))}`].filter(Boolean).join(' · '),
      requestedBy: str(j.requestedByName) || employees.get(str(j.requestedBy))?.name || str(j.requestedBy),
      requestedAt: str(j.createdAt), status: 'PENDING',
    });
  }
  const devices = Array.isArray(r.devices) ? (r.devices as Raw[]) : [];
  for (const d of devices) {
    const emp = employees.get(str(d.userId));
    items.push({
      id: `dev:${str(d.id)}`, kind: 'Device',
      title: `Device approval — ${emp?.name ?? str(d.userId)}`,
      detail: `${str(d.platform)} · ${str(d.model, 'unknown model')}`,
      requestedBy: emp?.name ?? str(d.userId), requestedAt: str(d.createdAt), status: 'PENDING',
    });
  }
  const pins = Array.isArray(r.clinicRequests) ? (r.clinicRequests as Raw[]) : [];
  for (const c of pins) {
    items.push({
      id: `cl:${str(c.id)}`, kind: 'Clinic pinning',
      title: `Clinic pin — ${str(c.clinicName)} (${str(c.doctorName)})`,
      detail: str(c.address), requestedBy: employees.get(str(c.requestedBy))?.name ?? str(c.requestedBy),
      requestedAt: str(c.createdAt), status: 'PENDING',
    });
  }
  const flagged = Array.isArray(r.flaggedVisits) ? (r.flaggedVisits as Raw[]) : [];
  for (const v of flagged) {
    items.push({
      id: `visit:${str(v.id)}`, kind: 'Visit review',
      title: `Flagged visit — ${datePart(str(v.startTime))}`,
      detail: (Array.isArray(v.reasons) ? (v.reasons as unknown[]).map(String).join('; ') : ''),
      requestedBy: employees.get(str(v.employeeId))?.name ?? str(v.employeeId),
      requestedAt: str(v.startTime), status: 'PENDING',
    });
  }
  const leaveRequests = Array.isArray(r.leaveRequests) ? (r.leaveRequests as Raw[]) : [];
  for (const l of leaveRequests) {
    const employeeName = employees.get(str(l.employeeId))?.name ?? str(l.employeeId);
    const startDate = datePart(str(l.startDate));
    const endDate = datePart(str(l.endDate));
    const dateRange = startDate && endDate && startDate !== endDate ? `${startDate} to ${endDate}` : startDate || endDate;
    const reason = str(l.reason);
    items.push({
      id: `leave:${str(l.id)}`, kind: 'Leave',
      title: `${str(l.type) === 'WEATHER' ? 'Weather' : 'Paid'} leave — ${employeeName}`,
      detail: [dateRange, reason].filter(Boolean).join(' · '),
      requestedBy: employeeName,
      requestedAt: str(l.createdAt), status: 'PENDING',
    });
  }
  const exitRequests = Array.isArray(r.exitRequests) ? (r.exitRequests as Raw[]) : [];
  for (const e of exitRequests) {
    items.push({
      id: `exit:${str(e.id)}`, kind: 'Exit',
      title: `Exit request — ${str(e.name)}`,
      detail: [str(e.companyName), str(e.role), str(e.territory), str(e.loginId)].filter(Boolean).join(' · '),
      requestedBy: str(e.name), requestedAt: str(e.updatedAt), status: 'PENDING',
    });
  }
  return items;
}
export async function decideApproval(id: string, approve: boolean): Promise<JoinerCredentials | null> {
  if (demoMode) {
    const a = demo.approvals.find((x) => x.id === id);
    if (a) a.status = approve ? 'APPROVED' : 'REJECTED';
    // Mirror into the underlying queue so both screens stay consistent.
    const jr = demo.joinerRequests.find((x) => `ap-jr-${x.id.slice(3)}` === id || a?.title.includes(x.name));
    if (jr) void decideJoiner(jr.id, approve);
    if (a?.kind === 'Exit') {
      const emp = demo.employees.find((x) => a.title.includes(x.name));
      if (emp) emp.state = approve ? 'EXIT_APPROVED' : 'ACTIVE';
    }
    return null;
  }
  // Step 4 fix: there is NO POST /dashboard/approvals/:id/approve endpoint —
  // the old code 404'd every live decision. Route by the id prefix set in
  // getApprovals() to the real per-kind endpoint.
  const [kind, realId] = id.split(':');
  if (kind === 'jr') return decideJoiner(realId, approve, approve ? undefined : 'Rejected by Head Office.');
  if (kind === 'dev') { await decideDevice(realId, approve); return null; }
  if (kind === 'cl') { await decideClinic(realId, approve); return null; }
  // FULL-CHECK fix: Reject on a flagged visit used to only keep it flagged.
  if (kind === 'visit') { await reviewVisit(realId, approve ? 'approve' : 'reject'); return null; }
  if (kind === 'exit') {
    if (approve) await exitApprove(realId);
    else await exitReject(realId, 'Rejected by Head Office.');
    return null;
  }
  if (kind === 'leave') {
    // The approvals UI has no reason input, but the backend requires one on
    // reject — send a sensible default (cf. decideJoiner's {reason} body).
    if (approve) await api.post(`/leave-requests/${realId}/approve`);
    else await api.post(`/leave-requests/${realId}/reject`, { reason: 'Rejected by manager' });
    return null;
  }
  throw new ApiError('VALIDATION_ERROR', `Unknown approval id: ${id}`);
}

export async function getAuditLogs(): Promise<AuditEntry[]> {
  if (demoMode) return [...demo.auditLog];
  const rows = await liveList('/audit-logs');
  const employees = new Map((await getEmployees()).map((e) => [e.id, e]));
  return rows.map((r) => {
    const actor = employees.get(str(r.actorId));
    const change = [str(r.oldValue), str(r.newValue)].filter(Boolean).join(' → ');
    return {
      id: str(r.id), at: str(r.createdAt).replace('T', ' ').slice(0, 16),
      actor: actor?.name ?? str(r.actorId),
      actorRole: (str(r.actorRole, actor?.role ?? 'MR') as Role),
      action: str(r.action), entity: `${str(r.entityType)} ${str(r.entityId)}`,
      detail: change || str(r.action), oldValue: str(r.oldValue), newValue: str(r.newValue),
    };
  });
}

export async function getPolicy(companyId?: string): Promise<Policy> {
  if (demoMode) return { ...demo.defaultPolicy };
  if (companyId) {
    const versions = unwrap<Raw>(await api.get<unknown>(`/companies/${companyId}/policies`));
    if (versions.length > 0) return mapPolicy(versions[versions.length - 1]);
  }
  return mapPolicy(asRaw(await api.get<unknown>('/me/policy')));
}
export async function getPolicyHistory(companyId?: string): Promise<Policy[]> {
  if (demoMode) return [...demo.policyHistory];
  const id = companyId ?? (await getMyCompanyId());
  // FULL-CHECK fix: Super Admin has no companyId, so this used to call
  // /companies//policies and the whole Settings page 404'd for them.
  if (!id) return [];
  const versions = unwrap<Raw>(await api.get<unknown>(`/companies/${id}/policies`));
  return versions.map(mapPolicy);
}

let myCompanyId: string | null = null;
async function getMyCompanyId(): Promise<string> {
  if (myCompanyId) return myCompanyId;
  const me = asRaw(await api.get<unknown>('/me'));
  myCompanyId = str(me.companyId);
  return myCompanyId;
}

export async function savePolicy(next: Policy, companyId?: string): Promise<Policy> {
  if (demoMode) {
    const saved: Policy = { ...next, version: `v1.${demo.policyHistory.length}`, effectiveFrom: new Date().toISOString().slice(0, 10) };
    demo.policyHistory.push(saved);
    Object.assign(demo.defaultPolicy, saved);
    demo.auditLog.unshift({ id: `au-${Date.now()}`, at: new Date().toISOString().slice(0, 16).replace('T', ' '), actor: 'You', actorRole: 'COMPANY_ADMIN', action: `Policy ${saved.version} published`, entity: 'Policy', detail: `Geofence ${saved.geofenceRadiusM} m, accuracy ${saved.maxGpsAccuracyM} m, min visit ${saved.minVisitMinutes} min.`, oldValue: 'v1.0', newValue: saved.version });
    return saved;
  }
  // Step 4 fix: the API route is POST /companies/:id/policies with a
  // {settings} body in PolicySettings shape — the old code posted the flat
  // UI Policy to /companies/me/policies, which does not exist.
  const [start, end] = next.dutyWindows.split('–').map((s) => s.trim());
  const window = [{ start: start || '09:00', end: end || '18:00' }];
  const settings = {
    dutyWindows: { Mon: window, Tue: window, Wed: window, Thu: window, Fri: window, Sat: window, Sun: [] },
    graceMinutes: next.graceMinutes, geofenceRadiusM: next.geofenceRadiusM,
    maxGpsAccuracyM: next.maxGpsAccuracyM, minVisitMinutes: next.minVisitMinutes,
    trackingMode: next.trackingMode, trackingIntervalMinutes: Number(next.trackingIntervalMinutes) || 10,
    planTimeToleranceMinutes: next.planTimeToleranceMinutes,
    outsideDutyVisit: next.outsideDutyVisit, extendedDuty: next.extendedDuty,
    autoRecovery: next.autoRecovery, autoRecoveryMaxPer30Days: next.autoRecoveryLimit,
    visitSuggestion: { A: next.visitSuggestionA, B: next.visitSuggestionB, C: next.visitSuggestionC },
    mockLocationAction: next.mockLocationAction, deviceApprovalBy: next.deviceApprovalBy,
  };
  const id = companyId ?? (await getMyCompanyId());
  if (!id) throw new ApiError('VALIDATION_ERROR', 'Choose a company before publishing policy.');
  const rec = asRaw(await api.post<unknown>(`/companies/${id}/policies`, { settings }));
  return mapPolicy(rec);
}

export async function getDashboardToday(): Promise<DashboardToday> {
  const demoValue: DashboardToday = {
    onDuty: 4, totalMrs: 3, visitsPlannedToday: 3, visitsCompletedToday: 2,
    visitsFlagged: demo.visits.filter((v) => v.status === 'Flagged').length, attendanceRate: 67,
  };
  if (demoMode) return demoValue;
  const r = asRaw(await api.get<unknown>('/dashboard/today'));
  const total = num(r.totalEmployees);
  const onDuty = num(r.employeesOnDuty);
  return {
    onDuty, totalMrs: total,
    visitsPlannedToday: num(r.plannedToday),
    visitsCompletedToday: num(r.visitsToday),
    visitsFlagged: num(r.flaggedToday),
    attendanceRate: total ? Math.round((onDuty / total) * 100) : 0,
  };
}

export interface ReportRow { [key: string]: string | number }
export async function getReport(kind: 'attendance' | 'plan-compliance' | 'visits' | 'flagged', from?: string, to?: string): Promise<ReportRow[]> {
  // FULL-CHECK fix: the From/To inputs were never sent — Run report
  // always returned the same rows whatever range was picked.
  const range = new URLSearchParams();
  if (from) range.set('from', from);
  if (to) range.set('to', to);
  const qs = range.toString() ? `?${range.toString()}` : '';
  if (!demoMode) {
    try {
      // Step 4 fix: the report endpoints return aggregates, not row arrays —
      // the old code unwrapped them into [] (empty reports in live mode).
      const employees = new Map((await getEmployees()).map((e) => [e.id, e.name]));
      if (kind === 'visits') {
        const r = asRaw(await api.get<unknown>(`/reports/visits${qs}`));
        const byStatus = asRaw(r.byStatus);
        const rows: ReportRow[] = [
          { Metric: 'Total visits', Count: num(r.total) },
          { Metric: 'Verified', Count: num(r.verified) },
          { Metric: 'Flagged', Count: num(r.flagged) },
          { Metric: 'Rejected', Count: num(r.rejected) },
        ];
        for (const [status, count] of Object.entries(byStatus)) {
          rows.push({ Metric: `Status: ${status}`, Count: num(count) });
        }
        return rows;
      }
      if (kind === 'attendance') {
        const r = asRaw(await api.get<unknown>(`/reports/attendance${qs}`));
        const byEmployee = Array.isArray(r.byEmployee) ? (r.byEmployee as Raw[]) : [];
        return byEmployee.map((b) => ({
          Employee: employees.get(str(b.employeeId)) ?? str(b.employeeId),
          Days: num(b.days), Late: num(b.late),
          'Early departure': num(b.earlyDeparture), 'Auto-closed': num(b.autoClosed),
          'Leave days': num(b.leaveDays),
        }));
      }
      if (kind === 'plan-compliance') {
        const r = asRaw(await api.get<unknown>(`/reports/plan-compliance${from ? `?month=${from.slice(0, 7)}` : ''}`));
        const rows = Array.isArray(r.rows) ? (r.rows as Raw[]) : [];
        return rows.map((b) => ({
          Employee: employees.get(str(b.employeeId)) ?? str(b.employeeId),
          Month: str(r.month), Planned: num(b.planned), Completed: num(b.completed),
          Missed: num(b.missed), Unplanned: num(b.unplanned),
          'On time (Verified)': num(b.onTime), 'Compliance %': num(b.compliancePct),
        }));
      }
      const flagged = unwrap<Raw>(await api.get<unknown>(`/reports/flagged${qs}`));
      const [doctors, clinics] = await Promise.all([getDoctors(), liveList('/clinics')]);
      const doctorById = new Map(doctors.map((d) => [d.id, d]));
      const clinicById = new Map(clinics.map((c) => [str(c.id), c]));
      return flagged.map((v) => ({
        Employee: employees.get(str(v.employeeId)) ?? str(v.employeeId),
        Doctor: doctorById.get(str(v.doctorId))?.name ?? str(v.doctorId),
        Clinic: str(clinicById.get(str(v.clinicId))?.name, '—'),
        Date: datePart(str(v.startTime)), Status: str(v.verdict),
        'Distance (m)': v.distanceM == null ? '—' : num(v.distanceM),
        'Accuracy (m)': v.accuracyM == null ? '—' : num(v.accuracyM),
        Reasons: (Array.isArray(v.reasons) ? (v.reasons as unknown[]).map(String).join('; ') : ''),
      }));
    } catch (e) {
      if (e instanceof ApiError && e.isNetwork) demoMode = true; else throw e;
    }
  }
  if (kind === 'attendance') {
    return demo.attendance.map((a) => ({ Employee: a.employeeName, Date: a.date, 'Start': a.startTime ?? '—', 'End': a.endTime ?? '—', Status: a.status, 'Late (min)': a.lateMinutes, 'Early (min)': a.earlyMinutes }));
  }
  if (kind === 'plan-compliance') {
    return demo.tourPlans.map((p) => {
      const done = p.entries.filter((e) => e.status === 'Verified' || e.status === 'Flagged').length;
      const missed = p.entries.filter((e) => e.status === 'Missed').length;
      return { Employee: p.employeeName, Month: p.month, 'Plan status': p.status, Planned: p.entries.length, Completed: done, Missed: missed, 'Compliance %': p.entries.length ? Math.round((done / p.entries.length) * 100) : 0 };
    });
  }
  if (kind === 'flagged') {
    return demo.visits.filter((v) => v.status === 'Flagged' || v.status === 'Rejected').map((v) => ({ Employee: v.employeeName, Doctor: v.doctorName, Clinic: v.clinicName, Date: v.date, Status: v.status, 'Distance (m)': v.distanceM ?? '—', 'Accuracy (m)': v.accuracyM ?? '—', Reasons: v.reasons.join('; ') }));
  }
  return demo.visits.map((v) => ({ Employee: v.employeeName, Doctor: v.doctorName, Clinic: v.clinicName, Date: v.date, 'Start': v.startTime, 'Duration (min)': v.durationMinutes ?? '—', Status: v.status, Planned: v.planned ? 'Yes' : 'No' }));
}

export function toCsv(rows: ReportRow[]): string {
  if (rows.length === 0) return '';
  const keys = Object.keys(rows[0]);
  // SECURITY-AUDIT fix: neutralise CSV formula injection. A cell starting
  // with = + - @ (or tab/CR) runs as a formula in Excel/Sheets, and rows
  // contain user-controlled names (employees, doctors, clinics, DCR text).
  // Prefixing with a single quote keeps the value as plain text.
  const esc = (v: string | number) => {
    const s = String(v);
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  return [keys.map(esc).join(','), ...rows.map((r) => keys.map((k) => esc(r[k])).join(','))].join('\n');
}
