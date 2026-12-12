// Shared entity types. Every tenant-owned record carries companyId (ARC-3).
// Column names mirror backend/migrations/001_init.sql so the Postgres
// adapter can replace the in-memory store without changing the API shape.
export type Role = 'SUPER_ADMIN'|'COMPANY_ADMIN'|'MD'|'GM'|'RSM'|'ASM'|'MR';
export type AccountState = 'REQUESTED'|'HEAD_OFFICE_APPROVED'|'ACCOUNT_CREATED'|'SCHEDULED'|'ACTIVATED'|'DEVICE_PENDING'|'ACTIVE'|'SUSPENDED'|'EXIT_REQUESTED'|'EXIT_APPROVED'|'ARCHIVED';
export type Verdict = 'VERIFIED'|'FLAGGED'|'REJECTED'|'PROVISIONAL';
export type VisitStatus = 'PLANNED'|'IN_PROGRESS'|'PROVISIONAL'|'VERIFIED'|'FLAGGED'|'REJECTED'|'MISSED'|'CANCELLED';

export interface Company { id:string; name:string; legalName?:string; country:string; timezone:string; address?:string; industry:string; plan:string; userLimit:number; status:'PENDING'|'ACTIVE'|'SUSPENDED'|'ARCHIVED'; createdAt:string; updatedAt:string; }
export interface PolicyVersion { id:string; companyId:string; version:number; effectiveFrom:string; settings:PolicySettings; createdBy:string; createdAt:string; }
export interface PolicySettings {
  dutyWindows: Record<string,{start:string;end:string}[]>; // 'Mon'..'Sun', HH:MM Asia/Karachi
  graceMinutes:number; geofenceRadiusM:number; maxGpsAccuracyM:number; minVisitMinutes:number;
  trackingMode:'OFF'|'EVENTS_ONLY'|'PERIODIC_DURING_DUTY'|'ACTIVE_VISIT_ONLY';
  trackingIntervalMinutes:number; planTimeToleranceMinutes:number;
  outsideDutyVisit:'ALLOWED'|'ALLOWED_WITH_REASON'|'FLAGGED'|'BLOCKED';
  extendedDuty:boolean; autoRecovery:boolean; autoRecoveryMaxPer30Days:number;
  visitSuggestion:{A:number;B:number;C:number}; mockLocationAction:'BLOCK'|'FLAG';
  deviceApprovalBy:'DIRECT_SUPERIOR'|'COMPANY_ADMIN';
}
export interface User {
  id:string; companyId:string|null; loginId:string; passwordHash:string; name:string; role:Role;
  phone?:string; territory?:string; region?:string; managerId?:string|null;
  state:AccountState; mustChangePassword:boolean;
  tempPasswordHash?:string|null; tempPasswordExpiresAt?:string|null; tempPasswordUsed?:boolean;
  failedAttempts:number; lockedUntil?:string|null; joiningDate?:string|null;
  createdAt:string; updatedAt:string;
}
export interface EmployeeRequest { id:string; companyId:string; name:string; phone:string; role:Role; territory?:string; region?:string; managerId?:string|null; joiningDate:string; dutySchedule?:string; status:'PENDING'|'APPROVED'|'REJECTED'|'CHANGES_REQUESTED'; requestedBy:string; decidedBy?:string|null; decisionReason?:string|null; loginId?:string|null; createdAt:string; updatedAt:string; }
export interface Device { id:string; companyId:string; userId:string; publicKey:string; keyAlgorithm?:'ES256'; keyStorage?:'hardware'|'software'; model?:string; os?:string; osVersion?:string; platform:'android'|'ios'|'web'; status:'PENDING'|'APPROVED'|'REJECTED'|'BLOCKED'; attestation:{provider:string; passed:boolean; detail:string; checkedAt:string}|null; autoRecoveries30d:number; createdAt:string; updatedAt:string; }
export interface Doctor { id:string; companyId:string; name:string; specialization:string; qualification?:string; contact?:string; doctorClass:'A'|'B'|'C'; territory?:string; assignedMrId?:string|null; status:'ACTIVE'|'INACTIVE'|'ARCHIVED'; createdAt:string; updatedAt:string; }
export interface Clinic { id:string; companyId:string; doctorId:string; name:string; address:string; lat:number; lng:number; radiusM?:number|null; workingDays?:string[]; visitingHours?:string; territory?:string; status:'PENDING'|'APPROVED'|'REJECTED'|'INACTIVE'|'ARCHIVED'; createdAt:string; updatedAt:string; }
export interface ClinicRequest { id:string; companyId:string; doctorId?:string|null; doctorName:string; specialization:string; doctorClass:'A'|'B'|'C'; clinicName:string; address:string; readings:GpsReading[]; lat:number; lng:number; signboardPhotoKey?:string|null; radiusRequested?:number|null; status:'PENDING'|'APPROVED'|'REJECTED'|'CHANGES_REQUESTED'; requestedBy:string; decidedBy?:string|null; decisionReason?:string|null; clinicId?:string|null; createdAt:string; updatedAt:string; }
export interface GpsReading { lat:number; lng:number; accuracy:number; mock:boolean; timestamp:string; batteryPct?:number; networkLat?:number; networkLng?:number; networkAccuracy?:number; networkTimestamp?:string; networkMock?:boolean; networkCrossCheckDistanceM?:number; networkMismatch?:boolean; }
export interface TourPlan { id:string; companyId:string; employeeId:string; month:string; status:'DRAFT'|'SUBMITTED'|'APPROVED'|'ACTIVE'|'COMPLETED'; createdBy:string; createdAt:string; updatedAt:string; }
export interface TourPlanEntry { id:string; companyId:string; planId:string; date:string; startTime:string; endTime:string; doctorId:string; clinicId:string; purpose?:string; priority:'A'|'B'|'C'; status:'PLANNED'|'COMPLETED'|'MISSED'|'CANCELLED'; createdAt:string; updatedAt:string; }
export interface PlanChange { id:string; companyId:string; planId:string; entryId?:string|null; changedBy:string; oldValue:string; newValue:string; createdAt:string; }
export interface Attendance { id:string; companyId:string; employeeId:string; date:string; clientId?:string|null; startTime?:string|null; endTime?:string|null; startLat?:number|null; startLng?:number|null; endLat?:number|null; endLng?:number|null; late:boolean; earlyDeparture:boolean; autoClosed:boolean; status:'OPEN'|'CLOSED'|'AUTO_CLOSED'; anomalyReasons?:string[]; policyVersion:number; deviceTime?:string|null; serverTime:string; createdAt:string; }
export interface Visit {
  id:string; companyId:string; employeeId:string; doctorId:string; clinicId:string; planEntryId?:string|null;
  clientId?:string|null; status:VisitStatus; verdict:Verdict; reasons:string[];
  startTime:string; endTime?:string|null; deviceStartTime?:string|null; deviceEndTime?:string|null;
  readings:GpsReading[]; endReadings:GpsReading[];
  distanceM?:number|null; accuracyM?:number|null; durationMinutes?:number|null;
  policyVersion:number; serverTime:string; outsideDutyReason?:string|null; unplannedReason?:string|null;
  dcr?:Dcr|null; reviewRequested:boolean; reviewNote?:string|null; reviewedBy?:string|null; reviewDecision?:string|null;
  createdAt:string; updatedAt:string;
}
export interface Dcr { summary:string; productsDiscussed?:string[]; samplesGiven?:string[]; doctorFeedback?:string; nextFollowUpDate?:string|null; outcome?:string; submittedAt:string; }
export interface TrackingPoint { id:string; companyId:string; employeeId:string; clientId?:string|null; lat:number; lng:number; accuracy:number; mock:boolean; batteryPct?:number; timestamp:string; serverTime:string; }
export interface TrackingGap { id:string; companyId:string; employeeId:string; date:string; gapStart:string; gapEnd:string; minutes:number; reason:string; createdAt:string; }
export interface AuditLog { id:string; companyId:string|null; actorId:string; actorRole?:string; action:string; entityType:string; entityId:string; oldValue?:string|null; newValue?:string|null; createdAt:string; }
export interface Notification { id:string; companyId:string; userId:string; title:string; body:string; type:string; read:boolean; createdAt:string; }
export type LeaveType = 'PAID'|'WEATHER';
export type LeaveStatus = 'PENDING'|'APPROVED'|'REJECTED'|'CANCELLED';
export interface LeaveRequest { id:string; companyId:string; employeeId:string; type:LeaveType; startDate:string; endDate:string; reason:string; status:LeaveStatus; clientId?:string|null; decidedBy?:string|null; decidedAt?:string|null; decisionReason?:string|null; createdAt:string; updatedAt:string; }
export interface RefreshToken { token:string; userId:string; expiresAt:string; revoked:boolean; }
