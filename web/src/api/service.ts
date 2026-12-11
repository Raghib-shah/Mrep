// Service layer: tries the live API first; when the API is unreachable it
// falls back to the seed demo data (CONTRACT.md) so the app runs end-to-end.
// Demo mutations update the in-memory demo store, so approve/reject flows
// work in demo mode too. `isDemo` is surfaced in the UI banner.
import { api, ApiError, setTokens, clearTokens, checkHealth } from './client';
import * as demo from './demoData';
import type {
  ApprovalItem, AttendanceRecord, AuditEntry, Clinic, ClinicRequest, Company,
  DashboardToday, DeviceRequest, Doctor, Employee, JoinerRequest, Policy,
  TourPlan, User, Visit,
} from '../types';

let demoMode = true;
export const isDemoMode = (): boolean => demoMode;
export async function probeApi(): Promise<boolean> {
  demoMode = !(await checkHealth());
  return !demoMode;
}
export function forceDemoMode(): void { demoMode = true; }

export interface LoginResult { user: User; mustChangePassword: boolean }
interface LoginResponse { accessToken: string; refreshToken: string; user: User; mustChangePassword: boolean }

const stripPassword = (u: (typeof demo.demoUsers)[number]): User => {
  const { password: _pw, ...rest } = u;
  return rest;
};

export async function login(loginId: string, password: string): Promise<LoginResult> {
  // Try live API first (unless we already know we are in demo mode and the
  // credentials are the demo temp-password case — that is demo-only anyway).
  if (!demoMode) {
    try {
      const r = await api.post<LoginResponse>('/auth/login', { loginId, password });
      setTokens(r.accessToken, r.refreshToken);
      return { user: r.user, mustChangePassword: r.mustChangePassword };
    } catch (e) {
      if (e instanceof ApiError && e.isNetwork) { demoMode = true; }
      else throw e;
    }
  }
  // Demo login against seed accounts.
  const found = demo.demoUsers.find((u) => u.loginId === loginId);
  if (loginId === 'mr.sara' && password === 'Temp@123' && found) {
    return { user: { ...stripPassword(found), mustChangePassword: true }, mustChangePassword: true };
  }
  if (!found || found.password !== password) {
    throw new ApiError('UNAUTHORIZED', 'Invalid login ID or password.', 401);
  }
  return { user: stripPassword(found), mustChangePassword: false };
}

export async function logout(): Promise<void> {
  if (!demoMode) { try { await api.post('/auth/logout'); } catch { /* ignore */ } }
  clearTokens();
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

async function getOrDemo<T>(path: string, demoValue: T): Promise<T> {
  if (demoMode) return demoValue;
  try { return await api.get<T>(path); } catch (e) {
    if (e instanceof ApiError && e.isNetwork) { demoMode = true; return demoValue; }
    throw e;
  }
}

export async function getCompanies(): Promise<Company[]> {
  return getOrDemo('/companies', [...demo.companies]);
}
export async function setCompanyStatus(id: string, action: 'suspend' | 'reactivate'): Promise<void> {
  if (demoMode) {
    const c = demo.companies.find((x) => x.id === id);
    if (c) c.status = action === 'suspend' ? 'SUSPENDED' : 'ACTIVE';
    return;
  }
  await api.post(`/companies/${id}/${action}`);
}

export async function getEmployees(): Promise<Employee[]> {
  return getOrDemo('/employees', [...demo.employees]);
}
export async function getJoinerRequests(): Promise<JoinerRequest[]> {
  return getOrDemo('/employees/requests', [...demo.joinerRequests]);
}
export async function decideJoiner(id: string, approve: boolean, reason?: string): Promise<void> {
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
    return;
  }
  await api.post(`/employees/requests/${id}/${approve ? 'approve' : 'reject'}`, { reason });
}
export async function suspendEmployee(id: string): Promise<void> {
  if (demoMode) { const e = demo.employees.find((x) => x.id === id); if (e) e.state = 'SUSPENDED'; return; }
  await api.post(`/employees/${id}/suspend`);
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

export async function getDeviceRequests(): Promise<DeviceRequest[]> {
  return getOrDemo('/devices/pending', [...demo.deviceRequests]);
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
  return getOrDemo('/doctors', [...demo.doctors]);
}
export async function getClinics(): Promise<Clinic[]> {
  return getOrDemo('/clinics', [...demo.clinics]);
}
export async function getClinicRequests(): Promise<ClinicRequest[]> {
  return getOrDemo('/clinics/requests', [...demo.clinicRequests]);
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
  const q = `/tour-plans?month=${month}${employeeId ? `&employeeId=${employeeId}` : ''}`;
  if (demoMode) return all;
  try { return unwrap<TourPlan>(await api.get<unknown>(q)); } catch (e) {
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
export async function copyPreviousPlan(employeeId: string, month: string): Promise<void> {
  if (demoMode) {
    const prev = demo.tourPlans.find((p) => p.employeeId === employeeId);
    if (prev) {
      demo.tourPlans.push({ ...prev, id: `${prev.id}-copy`, month, status: 'Draft', updatedAt: new Date().toISOString().slice(0, 16).replace('T', ' ') });
    }
    return;
  }
  await api.post(`/tour-plans/${employeeId}/copy-previous`, { month });
}
export async function addPlanEntry(planId: string, entry: { date: string; startTime: string; endTime: string; doctorId: string }): Promise<void> {
  if (demoMode) {
    const p = demo.tourPlans.find((x) => x.id === planId);
    const d = demo.doctors.find((x) => x.id === entry.doctorId);
    if (p && d) {
      p.entries.push({ id: `e-${Date.now()}`, date: entry.date, startTime: entry.startTime, endTime: entry.endTime, doctorId: d.id, doctorName: d.name, clinicName: d.clinicName, priority: d.doctorClass, status: 'Planned' });
    }
    return;
  }
  await api.post(`/tour-plans/${planId}/entries`, entry);
}

export async function getAttendance(from: string, to: string): Promise<AttendanceRecord[]> {
  const rows = demo.attendance.filter((a) => a.date >= from && a.date <= to);
  return getOrDemo(`/attendance?from=${from}&to=${to}`, rows);
}
export async function getVisits(status?: string): Promise<Visit[]> {
  const rows = status ? demo.visits.filter((v) => v.status === status) : [...demo.visits];
  return getOrDemo(`/visits${status ? `?status=${status}` : ''}`, rows);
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
  return getOrDemo('/dashboard/approvals', [...demo.approvals]);
}
export async function decideApproval(id: string, approve: boolean): Promise<void> {
  if (demoMode) {
    const a = demo.approvals.find((x) => x.id === id);
    if (a) a.status = approve ? 'APPROVED' : 'REJECTED';
    // Mirror into the underlying queue so both screens stay consistent.
    const jr = demo.joinerRequests.find((x) => `ap-jr-${x.id.slice(3)}` === id || a?.title.includes(x.name));
    if (jr) void decideJoiner(jr.id, approve);
    return;
  }
  await api.post(`/dashboard/approvals/${id}/${approve ? 'approve' : 'reject'}`);
}

export async function getAuditLogs(): Promise<AuditEntry[]> {
  return getOrDemo('/audit-logs', [...demo.auditLog]);
}

export async function getPolicy(): Promise<Policy> {
  return getOrDemo('/me/policy', { ...demo.defaultPolicy });
}
export async function getPolicyHistory(): Promise<Policy[]> {
  return demoMode ? [...demo.policyHistory] : [await getPolicy()];
}
export async function savePolicy(next: Policy): Promise<Policy> {
  if (demoMode) {
    const saved: Policy = { ...next, version: `v1.${demo.policyHistory.length}`, effectiveFrom: new Date().toISOString().slice(0, 10) };
    demo.policyHistory.push(saved);
    Object.assign(demo.defaultPolicy, saved);
    demo.auditLog.unshift({ id: `au-${Date.now()}`, at: new Date().toISOString().slice(0, 16).replace('T', ' '), actor: 'You', actorRole: 'COMPANY_ADMIN', action: `Policy ${saved.version} published`, entity: 'Policy', detail: `Geofence ${saved.geofenceRadiusM} m, accuracy ${saved.maxGpsAccuracyM} m, min visit ${saved.minVisitMinutes} min.`, oldValue: 'v1.0', newValue: saved.version });
    return saved;
  }
  return api.post<Policy>('/companies/me/policies', next);
}

export async function getDashboardToday(): Promise<DashboardToday> {
  const demoValue: DashboardToday = {
    onDuty: 4, totalMrs: 3, visitsPlannedToday: 3, visitsCompletedToday: 2,
    visitsFlagged: demo.visits.filter((v) => v.status === 'Flagged').length, attendanceRate: 67,
  };
  return getOrDemo('/dashboard/today', demoValue);
}

export interface ReportRow { [key: string]: string | number }
export async function getReport(kind: 'attendance' | 'plan-compliance' | 'visits' | 'flagged'): Promise<ReportRow[]> {
  if (!demoMode) {
    try { return unwrap<ReportRow>(await api.get<unknown>(`/reports/${kind}`)); } catch (e) {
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
  const esc = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
  return [keys.map(esc).join(','), ...rows.map((r) => keys.map((k) => esc(r[k])).join(','))].join('\n');
}
