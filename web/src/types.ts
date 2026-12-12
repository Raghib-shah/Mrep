// Shared types — mirror CONTRACT.md (roles, account states, visit/attendance statuses).
export type Role = 'SUPER_ADMIN' | 'COMPANY_ADMIN' | 'MD' | 'GM' | 'RSM' | 'ASM' | 'MR';
export type AccountState =
  | 'REQUESTED' | 'HEAD_OFFICE_APPROVED' | 'ACCOUNT_CREATED' | 'SCHEDULED'
  | 'ACTIVATED' | 'DEVICE_PENDING' | 'ACTIVE' | 'SUSPENDED'
  | 'EXIT_REQUESTED' | 'EXIT_APPROVED' | 'ARCHIVED';
export type VisitStatus =
  | 'Planned' | 'In Progress' | 'Provisional' | 'Verified'
  | 'Flagged' | 'Rejected' | 'Missed' | 'Cancelled';
export type PlanStatus = 'Draft' | 'Submitted' | 'Approved' | 'Active' | 'Completed';

export interface User {
  id: string;
  name: string;
  loginId: string;
  role: Role;
  companyId: string | null;
  companyName: string | null;
  territory?: string;
  managerName?: string;
  mustChangePassword: boolean;
  avatarInitials: string;
}

export interface Company {
  id: string;
  name: string;
  legalName: string;
  city: string;
  country: string;
  timezone: string;
  industry: string;
  plan: string;
  userLimit: number;
  users: number;
  status: 'ACTIVE' | 'SUSPENDED' | 'PENDING' | 'ARCHIVED';
  createdAt: string;
  adminName: string;
  adminLoginId: string;
}

export interface Employee {
  id: string;
  name: string;
  loginId: string;
  role: Role;
  territory: string;
  managerName: string;
  phone: string;
  joiningDate: string;
  state: AccountState;
  deviceStatus: 'Approved' | 'Pending' | 'Blocked' | 'None';
  deviceModel?: string;
  todayStatus: 'On duty' | 'Not started' | 'Off duty' | 'On leave';
}

export interface JoinerRequest {
  id: string;
  name: string;
  phone: string;
  role: Role;
  territory: string;
  managerName: string;
  joiningDate: string;
  requestedBy: string;
  requestedAt: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
}

export interface DeviceRequest {
  id: string;
  employeeName: string;
  loginId: string;
  model: string;
  os: string;
  integrity: 'Passed' | 'Failed';
  requestedAt: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'BLOCKED';
}

export interface Doctor {
  id: string;
  name: string;
  specialization: string;
  doctorClass: 'A' | 'B' | 'C';
  clinicId: string;
  clinicName: string;
  assignedMr: string;
  territory: string;
  status: 'Active' | 'Inactive';
  suggestedVisitsPerMonth: number;
}

export interface Clinic {
  id: string;
  name: string;
  address: string;
  lat: number;
  lng: number;
  radiusM: number;
  territory: string;
  visitingHours: string;
  status: 'Approved' | 'Pending' | 'Inactive';
}

export interface ClinicRequest {
  id: string;
  doctorName: string;
  specialization: string;
  doctorClass: 'A' | 'B' | 'C';
  clinicName: string;
  address: string;
  lat: number;
  lng: number;
  requestedBy: string;
  requestedAt: string;
  integrity: 'Passed' | 'Failed';
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
}

export interface TourPlanEntry {
  id: string;
  date: string; // YYYY-MM-DD
  startTime: string;
  endTime: string;
  doctorId: string;
  doctorName: string;
  clinicName: string;
  priority: 'A' | 'B' | 'C';
  status: VisitStatus;
}

export interface TourPlan {
  id: string;
  employeeId: string;
  employeeName: string;
  month: string; // YYYY-MM
  status: PlanStatus;
  entries: TourPlanEntry[];
  updatedAt: string;
}

export interface AttendanceRecord {
  id: string;
  employeeId: string;
  employeeName: string;
  date: string;
  startTime: string | null;
  endTime: string | null;
  status: 'Present' | 'Late' | 'Early departure' | 'Absent' | 'On leave' | 'Auto-closed';
  lateMinutes: number;
  earlyMinutes: number;
  location: string;
}

export interface Visit {
  id: string;
  employeeId: string;
  employeeName: string;
  doctorId: string;
  doctorName: string;
  clinicName: string;
  date: string;
  startTime: string;
  endTime: string | null;
  durationMinutes: number | null;
  status: VisitStatus;
  distanceM: number | null;
  accuracyM: number | null;
  policyVersion: string;
  reasons: string[];
  dcrSummary: string;
  productsDiscussed: string[];
  planned: boolean;
  serverTime: string;
  deviceTime: string;
}

export interface ApprovalItem {
  id: string;
  kind: 'Joiner' | 'Device' | 'Clinic pinning' | 'Exit' | 'Extended duty' | 'Visit review' | 'Leave';
  title: string;
  detail: string;
  requestedBy: string;
  requestedAt: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
}

export interface AuditEntry {
  id: string;
  at: string;
  actor: string;
  actorRole: Role;
  action: string;
  entity: string;
  detail: string;
  oldValue?: string;
  newValue?: string;
}

export interface Policy {
  version: string;
  effectiveFrom: string;
  dutyWindows: string;
  graceMinutes: number;
  geofenceRadiusM: number;
  maxGpsAccuracyM: number;
  minVisitMinutes: number;
  trackingMode: string;
  trackingIntervalMinutes: string;
  planTimeToleranceMinutes: number;
  outsideDutyVisit: string;
  extendedDuty: boolean;
  autoRecovery: boolean;
  autoRecoveryLimit: number;
  mockLocationAction: string;
  deviceApprovalBy: string;
  visitSuggestionA: number;
  visitSuggestionB: number;
  visitSuggestionC: number;
}

export interface ApiErrorShape { code: string; message: string }
export interface PageMeta { page: number; limit: number; total: number; totalPages: number }

export interface DashboardToday {
  onDuty: number;
  totalMrs: number;
  visitsPlannedToday: number;
  visitsCompletedToday: number;
  visitsFlagged: number;
  attendanceRate: number;
}
