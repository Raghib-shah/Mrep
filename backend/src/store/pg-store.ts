import { Injectable, NestInterceptor, ExecutionContext, CallHandler } from '@nestjs/common';
import { Pool, PoolClient, QueryResultRow } from 'pg';
import { Observable, defer, from, throwError } from 'rxjs';
import { catchError, mergeMap } from 'rxjs/operators';
import { Store } from './store';
import * as t from './types';

/**
 * Postgres adapter (Step 2).
 *
 * Design — why it looks like this (see STEP2-REPORT.md for the full reasoning):
 * - The service layer uses the Store SYNCHRONOUSLY in ~322 places
 *   (`store.users.get(id)`, `store.visits.values()`, and — critically —
 *   in-place mutations such as `user.failedAttempts += 1` and
 *   `device.status = 'APPROVED'` that never call Map.set again).
 *   An async repository rewrite of all 322 call sites was rejected as
 *   too risky for one step. So PgStore EXTENDS the in-memory Store:
 *   the Maps stay the live working set (all call sites unchanged), and
 *   flush() persists the full state to Postgres.
 * - flush() is called after seed, after every non-GET request (via
 *   PgFlushInterceptor, which also flushes on errors — e.g. a failed
 *   login that increments failedAttempts must still be persisted),
 *   and on shutdown. Demo-scale data makes a full sync cheap.
 * - Every DB session sets tenant context (SET LOCAL
 *   app.current_company_id) so RLS enforces isolation on the
 *   database itself. Rows with company_id NULL (Super Admin users,
 *   platform audit rows) go through the privileged platform pool
 *   (mrep_platform, BYPASSRLS) — RLS structurally cannot express
 *   them, and the migration itself anticipates a separate privileged
 *   connection for platform work.
 * - Single-instance dev adapter: two PgStore instances in different
 *   processes do NOT see each other's writes until restart/reload.
 *   Production needs a proper repository layer with targeted writes.
 */

const NIL_UUID = '00000000-0000-0000-0000-000000000000';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);
/** Non-UUID actor/creator ids (only the seed uses 'seed') are stored as the nil UUID and mapped back on load. */
const uuidOrNil = (v: unknown): string => (isUuid(v) ? (v as string) : NIL_UUID);
const uuidOrSeed = (v: unknown): string => (v === NIL_UUID ? 'seed' : String(v ?? ''));
const iso = (v: unknown): string | undefined =>
  v instanceof Date ? v.toISOString() : typeof v === 'string' ? v : undefined;
const isoOrNull = (v: unknown): string | null => iso(v) ?? null;
const dateOnly = (v: unknown): string | undefined => {
  const s = iso(v);
  return s ? s.slice(0, 10) : undefined;
};
const timeOnly = (v: unknown): string | undefined => (typeof v === 'string' ? v.slice(0, 5) : undefined);
const j = (v: unknown): unknown => (v === undefined || v === null ? null : JSON.stringify(v));
const un = (v: unknown): undefined | unknown => (v === null || v === undefined ? undefined : v);
const unStr = (v: unknown): string | undefined => (v === null || v === undefined ? undefined : String(v));

type Row = Record<string, unknown>;
type Route = 'tenant' | 'platform' | 'plain';

interface TableDef<T> {
  table: string;
  field: string; // Store field name holding the Map for this table
  cols: string[];
  geoCols?: Set<string>; // cols holding [lng, lat] geography
  conflict: string; // ON CONFLICT target: 'id' | 'token' | 'key' | '(company_id, version)'
  toRow(e: T): Record<string, unknown>;
  fromRow(r: Row): T;
  companyOf(e: T): string | null;
  sortKey?: (e: T) => number;
  isPolicies?: boolean; // Map value is PolicyVersion[] keyed by companyId
  isIdempotency?: boolean; // Map<string, unknown> keyed by composite key
}

function selectList(def: TableDef<any>): string {
  const parts: string[] = [];
  for (const c of def.cols) {
    if (def.geoCols?.has(c)) {
      parts.push(`ST_X("${c}"::geometry) AS "${c}_lng"`, `ST_Y("${c}"::geometry) AS "${c}_lat"`);
    } else parts.push(`"${c}"`);
  }
  return parts.join(', ');
}

function insertSql<T>(def: TableDef<T>, e: T): { text: string; values: unknown[] } {
  const row = def.toRow(e);
  const values: unknown[] = [];
  const holders: string[] = [];
  for (const c of def.cols) {
    const v = row[c];
    if (def.geoCols?.has(c)) {
      if (Array.isArray(v) && v.length === 2) {
        holders.push(`ST_SetSRID(ST_MakePoint($${values.length + 1}, $${values.length + 2}), 4326)::geography`);
        values.push(v[0], v[1]);
      } else holders.push('NULL');
    } else {
      holders.push(`$${values.length + 1}`);
      values.push(v === undefined ? null : v);
    }
  }
  const conflictCols = def.conflict.startsWith('(')
    ? def.conflict.slice(1, -1).split(',').map((s) => s.trim())
    : [def.conflict];
  const setClause = def.cols
    .filter((c) => !conflictCols.includes(c))
    .map((c) => `"${c}" = EXCLUDED."${c}"`)
    .join(', ');
  const target = def.conflict.startsWith('(') ? def.conflict : `(${def.conflict})`;
  const text =
    `INSERT INTO ${def.table} (${def.cols.map((c) => `"${c}"`).join(', ')}) ` +
    `VALUES (${holders.join(', ')}) ON CONFLICT ${target} DO UPDATE SET ${setClause}`;
  return { text, values };
}

function routeOf<T>(def: TableDef<T>, e: T): Route {
  if (def.table === 'companies' || def.table === 'refresh_tokens' || def.table === 'idempotency_keys') return 'plain';
  return def.companyOf(e) ? 'tenant' : 'platform';
}

/** Map that records deletions so flush() can remove the row from Postgres. */
class PgMap<K, V> extends Map<K, V> {
  constructor(private onDeleteKey: (key: unknown) => void) {
    super();
  }
  delete(key: K): boolean {
    const had = super.delete(key);
    if (had) this.onDeleteKey(key);
    return had;
  }
}

// ---------------------------------------------------------------------------
// Table definitions — one per Store collection. Column names mirror
// backend/migrations/001_init.sql. toRow maps entity -> DB row values;
// fromRow maps a DB row back to the entity shape (types.ts).
// ---------------------------------------------------------------------------

const companyOf = (e: { companyId?: string | null }): string | null => e.companyId ?? null;

const COMPANIES: TableDef<t.Company> = {
  table: 'companies',
  field: 'companies',
  cols: ['id', 'name', 'legal_name', 'country', 'timezone', 'address', 'industry', 'plan', 'user_limit', 'status', 'created_at', 'updated_at'],
  conflict: 'id',
  toRow: (e) => ({
    id: e.id, name: e.name, legal_name: e.legalName, country: e.country, timezone: e.timezone,
    address: e.address, industry: e.industry, plan: e.plan, user_limit: e.userLimit,
    status: e.status, created_at: e.createdAt, updated_at: e.updatedAt,
  }),
  fromRow: (r) => ({
    id: String(r.id), name: String(r.name), legalName: unStr(r.legal_name), country: String(r.country),
    timezone: String(r.timezone), address: unStr(r.address), industry: String(r.industry),
    plan: String(r.plan), userLimit: Number(r.user_limit), status: r.status as t.Company['status'],
    createdAt: iso(r.created_at) ?? '', updatedAt: iso(r.updated_at) ?? '',
  }),
  companyOf: () => null,
};

const POLICIES: TableDef<t.PolicyVersion> = {
  table: 'policy_versions',
  field: 'policies',
  cols: ['id', 'company_id', 'version', 'effective_from', 'settings', 'created_by', 'created_at'],
  conflict: '(company_id, version)',
  isPolicies: true,
  toRow: (e) => ({
    id: e.id, company_id: e.companyId, version: e.version, effective_from: e.effectiveFrom,
    settings: j(e.settings), created_by: uuidOrNil(e.createdBy), created_at: e.createdAt,
  }),
  fromRow: (r) => ({
    id: String(r.id), companyId: String(r.company_id), version: Number(r.version),
    effectiveFrom: iso(r.effective_from) ?? '', settings: (r.settings as t.PolicySettings) ?? {},
    createdBy: uuidOrSeed(r.created_by), createdAt: iso(r.created_at) ?? '',
  }),
  companyOf,
};

const USERS: TableDef<t.User> = {
  table: 'users',
  field: 'users',
  cols: ['id', 'company_id', 'login_id', 'password_hash', 'name', 'role', 'phone', 'territory', 'region', 'manager_id', 'state', 'must_change_password', 'temp_password_hash', 'temp_password_expires_at', 'temp_password_used', 'failed_attempts', 'locked_until', 'joining_date', 'created_at', 'updated_at'],
  conflict: 'id',
  toRow: (e) => ({
    id: e.id, company_id: e.companyId, login_id: e.loginId, password_hash: e.passwordHash,
    name: e.name, role: e.role, phone: e.phone, territory: e.territory, region: e.region,
    manager_id: e.managerId, state: e.state, must_change_password: e.mustChangePassword,
    temp_password_hash: e.tempPasswordHash, temp_password_expires_at: e.tempPasswordExpiresAt,
    temp_password_used: e.tempPasswordUsed ?? false, failed_attempts: e.failedAttempts,
    locked_until: e.lockedUntil, joining_date: e.joiningDate, created_at: e.createdAt, updated_at: e.updatedAt,
  }),
  fromRow: (r) => ({
    id: String(r.id), companyId: r.company_id == null ? null : String(r.company_id),
    loginId: String(r.login_id), passwordHash: String(r.password_hash), name: String(r.name),
    role: r.role as t.User['role'], phone: unStr(r.phone), territory: unStr(r.territory),
    region: unStr(r.region), managerId: r.manager_id == null ? null : String(r.manager_id),
    state: r.state as t.User['state'], mustChangePassword: Boolean(r.must_change_password),
    tempPasswordHash: unStr(r.temp_password_hash) ?? null,
    tempPasswordExpiresAt: isoOrNull(r.temp_password_expires_at),
    tempPasswordUsed: Boolean(r.temp_password_used), failedAttempts: Number(r.failed_attempts),
    lockedUntil: isoOrNull(r.locked_until), joiningDate: dateOnly(r.joining_date) ?? null,
    createdAt: iso(r.created_at) ?? '', updatedAt: iso(r.updated_at) ?? '',
  }),
  companyOf,
  // Manager-depth ordering is applied in flush() (needs the whole users map).
  sortKey: undefined,
};

const EMPLOYEE_REQUESTS: TableDef<t.EmployeeRequest> = {
  table: 'employee_requests',
  field: 'employeeRequests',
  cols: ['id', 'company_id', 'name', 'phone', 'role', 'territory', 'region', 'manager_id', 'joining_date', 'duty_schedule', 'status', 'requested_by', 'decided_by', 'decision_reason', 'login_id', 'created_at', 'updated_at'],
  conflict: 'id',
  toRow: (e) => ({
    id: e.id, company_id: e.companyId, name: e.name, phone: e.phone, role: e.role,
    territory: e.territory, region: e.region, manager_id: e.managerId, joining_date: e.joiningDate,
    duty_schedule: e.dutySchedule, status: e.status, requested_by: e.requestedBy,
    decided_by: e.decidedBy, decision_reason: e.decisionReason, login_id: e.loginId,
    created_at: e.createdAt, updated_at: e.updatedAt,
  }),
  fromRow: (r) => ({
    id: String(r.id), companyId: String(r.company_id), name: String(r.name), phone: String(r.phone),
    role: r.role as t.EmployeeRequest['role'], territory: unStr(r.territory), region: unStr(r.region),
    managerId: r.manager_id == null ? null : String(r.manager_id),
    joiningDate: dateOnly(r.joining_date) ?? '', dutySchedule: unStr(r.duty_schedule),
    status: r.status as t.EmployeeRequest['status'], requestedBy: String(r.requested_by),
    decidedBy: r.decided_by == null ? null : String(r.decided_by),
    decisionReason: unStr(r.decision_reason) ?? null, loginId: unStr(r.login_id) ?? null,
    createdAt: iso(r.created_at) ?? '', updatedAt: iso(r.updated_at) ?? '',
  }),
  companyOf,
};

const DEVICES: TableDef<t.Device> = {
  table: 'devices',
  field: 'devices',
  cols: ['id', 'company_id', 'user_id', 'public_key', 'key_algorithm', 'key_storage', 'model', 'os', 'os_version', 'platform', 'status', 'attestation', 'auto_recoveries_30d', 'created_at', 'updated_at'],
  conflict: 'id',
  toRow: (e) => ({
    id: e.id, company_id: e.companyId, user_id: e.userId, public_key: e.publicKey,
    key_algorithm: e.keyAlgorithm, key_storage: e.keyStorage,
    model: e.model, os: e.os, os_version: e.osVersion, platform: e.platform, status: e.status,
    attestation: j(e.attestation), auto_recoveries_30d: e.autoRecoveries30d,
    created_at: e.createdAt, updated_at: e.updatedAt,
  }),
  fromRow: (r) => ({
    id: String(r.id), companyId: String(r.company_id), userId: String(r.user_id),
    publicKey: String(r.public_key),
    keyAlgorithm: r.key_algorithm === 'ES256' ? 'ES256' : undefined,
    keyStorage: r.key_storage === 'hardware' || r.key_storage === 'software' ? r.key_storage : undefined,
    model: unStr(r.model), os: unStr(r.os),
    osVersion: unStr(r.os_version), platform: r.platform as t.Device['platform'],
    status: r.status as t.Device['status'],
    attestation: (r.attestation as t.Device['attestation']) ?? null,
    autoRecoveries30d: Number(r.auto_recoveries_30d),
    createdAt: iso(r.created_at) ?? '', updatedAt: iso(r.updated_at) ?? '',
  }),
  companyOf,
  // The partial unique index allows one APPROVED device per user: upsert
  // non-APPROVED rows first so an approval never collides mid-transaction.
  sortKey: (e) => (e.status === 'APPROVED' ? 1 : 0),
};

const DOCTORS: TableDef<t.Doctor> = {
  table: 'doctors',
  field: 'doctors',
  cols: ['id', 'company_id', 'name', 'specialization', 'qualification', 'contact', 'doctor_class', 'territory', 'assigned_mr_id', 'status', 'created_at', 'updated_at'],
  conflict: 'id',
  toRow: (e) => ({
    id: e.id, company_id: e.companyId, name: e.name, specialization: e.specialization,
    qualification: e.qualification, contact: e.contact, doctor_class: e.doctorClass,
    territory: e.territory, assigned_mr_id: e.assignedMrId, status: e.status,
    created_at: e.createdAt, updated_at: e.updatedAt,
  }),
  fromRow: (r) => ({
    id: String(r.id), companyId: String(r.company_id), name: String(r.name),
    specialization: String(r.specialization), qualification: unStr(r.qualification),
    contact: unStr(r.contact), doctorClass: String(r.doctor_class) as t.Doctor['doctorClass'],
    territory: unStr(r.territory),
    assignedMrId: r.assigned_mr_id == null ? null : String(r.assigned_mr_id),
    status: r.status as t.Doctor['status'],
    createdAt: iso(r.created_at) ?? '', updatedAt: iso(r.updated_at) ?? '',
  }),
  companyOf,
};

const CLINICS: TableDef<t.Clinic> = {
  table: 'clinics',
  field: 'clinics',
  cols: ['id', 'company_id', 'doctor_id', 'name', 'address', 'location', 'radius_m', 'working_days', 'visiting_hours', 'territory', 'status', 'created_at', 'updated_at'],
  geoCols: new Set(['location']),
  conflict: 'id',
  toRow: (e) => ({
    id: e.id, company_id: e.companyId, doctor_id: e.doctorId, name: e.name, address: e.address,
    location: [e.lng, e.lat], radius_m: e.radiusM,
    working_days: e.workingDays, visiting_hours: e.visitingHours, territory: e.territory,
    status: e.status, created_at: e.createdAt, updated_at: e.updatedAt,
  }),
  fromRow: (r) => ({
    id: String(r.id), companyId: String(r.company_id), doctorId: String(r.doctor_id),
    name: String(r.name), address: String(r.address),
    lat: Number(r.location_lat), lng: Number(r.location_lng),
    radiusM: r.radius_m == null ? null : Number(r.radius_m),
    workingDays: (r.working_days as string[] | null) ?? undefined,
    visitingHours: unStr(r.visiting_hours), territory: unStr(r.territory),
    status: r.status as t.Clinic['status'],
    createdAt: iso(r.created_at) ?? '', updatedAt: iso(r.updated_at) ?? '',
  }),
  companyOf,
};

const CLINIC_REQUESTS: TableDef<t.ClinicRequest> = {
  table: 'clinic_requests',
  field: 'clinicRequests',
  cols: ['id', 'company_id', 'doctor_id', 'doctor_name', 'specialization', 'doctor_class', 'clinic_name', 'address', 'readings', 'lat', 'lng', 'signboard_photo_key', 'radius_requested', 'status', 'requested_by', 'decided_by', 'decision_reason', 'clinic_id', 'created_at', 'updated_at'],
  conflict: 'id',
  toRow: (e) => ({
    id: e.id, company_id: e.companyId, doctor_id: e.doctorId, doctor_name: e.doctorName,
    specialization: e.specialization, doctor_class: e.doctorClass, clinic_name: e.clinicName,
    address: e.address, readings: j(e.readings), lat: e.lat, lng: e.lng,
    signboard_photo_key: e.signboardPhotoKey, radius_requested: e.radiusRequested,
    status: e.status, requested_by: e.requestedBy, decided_by: e.decidedBy,
    decision_reason: e.decisionReason, clinic_id: e.clinicId,
    created_at: e.createdAt, updated_at: e.updatedAt,
  }),
  fromRow: (r) => ({
    id: String(r.id), companyId: String(r.company_id),
    doctorId: r.doctor_id == null ? null : String(r.doctor_id),
    doctorName: String(r.doctor_name), specialization: String(r.specialization),
    doctorClass: String(r.doctor_class) as t.ClinicRequest['doctorClass'],
    clinicName: String(r.clinic_name), address: String(r.address),
    readings: (r.readings as t.GpsReading[]) ?? [],
    lat: Number(r.lat), lng: Number(r.lng),
    signboardPhotoKey: unStr(r.signboard_photo_key) ?? null,
    radiusRequested: r.radius_requested == null ? null : Number(r.radius_requested),
    status: r.status as t.ClinicRequest['status'], requestedBy: String(r.requested_by),
    decidedBy: r.decided_by == null ? null : String(r.decided_by),
    decisionReason: unStr(r.decision_reason) ?? null,
    clinicId: r.clinic_id == null ? null : String(r.clinic_id),
    createdAt: iso(r.created_at) ?? '', updatedAt: iso(r.updated_at) ?? '',
  }),
  companyOf,
};

const TOUR_PLANS: TableDef<t.TourPlan> = {
  table: 'tour_plans',
  field: 'tourPlans',
  cols: ['id', 'company_id', 'employee_id', 'month', 'status', 'created_by', 'created_at', 'updated_at'],
  conflict: 'id',
  toRow: (e) => ({
    id: e.id, company_id: e.companyId, employee_id: e.employeeId, month: e.month,
    status: e.status, created_by: e.createdBy, created_at: e.createdAt, updated_at: e.updatedAt,
  }),
  fromRow: (r) => ({
    id: String(r.id), companyId: String(r.company_id), employeeId: String(r.employee_id),
    month: String(r.month), status: r.status as t.TourPlan['status'],
    createdBy: String(r.created_by),
    createdAt: iso(r.created_at) ?? '', updatedAt: iso(r.updated_at) ?? '',
  }),
  companyOf,
};

const TOUR_PLAN_ENTRIES: TableDef<t.TourPlanEntry> = {
  table: 'tour_plan_entries',
  field: 'tourPlanEntries',
  cols: ['id', 'company_id', 'plan_id', 'date', 'start_time', 'end_time', 'doctor_id', 'clinic_id', 'purpose', 'priority', 'status', 'created_at', 'updated_at'],
  conflict: 'id',
  toRow: (e) => ({
    id: e.id, company_id: e.companyId, plan_id: e.planId, date: e.date,
    start_time: e.startTime, end_time: e.endTime, doctor_id: e.doctorId, clinic_id: e.clinicId,
    purpose: e.purpose, priority: e.priority, status: e.status,
    created_at: e.createdAt, updated_at: e.updatedAt,
  }),
  fromRow: (r) => ({
    id: String(r.id), companyId: String(r.company_id), planId: String(r.plan_id),
    date: dateOnly(r.date) ?? '', startTime: timeOnly(r.start_time) ?? '',
    endTime: timeOnly(r.end_time) ?? '', doctorId: String(r.doctor_id), clinicId: String(r.clinic_id),
    purpose: unStr(r.purpose), priority: String(r.priority) as t.TourPlanEntry['priority'],
    status: r.status as t.TourPlanEntry['status'],
    createdAt: iso(r.created_at) ?? '', updatedAt: iso(r.updated_at) ?? '',
  }),
  companyOf,
};

const PLAN_CHANGES: TableDef<t.PlanChange> = {
  table: 'plan_changes',
  field: 'planChanges',
  cols: ['id', 'company_id', 'plan_id', 'entry_id', 'changed_by', 'old_value', 'new_value', 'created_at'],
  conflict: 'id',
  toRow: (e) => ({
    id: e.id, company_id: e.companyId, plan_id: e.planId, entry_id: e.entryId,
    changed_by: e.changedBy, old_value: e.oldValue, new_value: e.newValue, created_at: e.createdAt,
  }),
  fromRow: (r) => ({
    id: String(r.id), companyId: String(r.company_id), planId: String(r.plan_id),
    entryId: r.entry_id == null ? null : String(r.entry_id), changedBy: String(r.changed_by),
    oldValue: String(r.old_value ?? ''), newValue: String(r.new_value ?? ''),
    createdAt: iso(r.created_at) ?? '',
  }),
  companyOf,
};

const ATTENDANCE: TableDef<t.Attendance> = {
  table: 'attendance',
  field: 'attendance',
  cols: ['id', 'company_id', 'employee_id', 'date', 'client_id', 'start_time', 'end_time', 'start_location', 'end_location', 'late', 'early_departure', 'auto_closed', 'status', 'anomaly_reasons', 'policy_version', 'device_time', 'server_time', 'created_at'],
  geoCols: new Set(['start_location', 'end_location']),
  conflict: 'id',
  toRow: (e) => ({
    id: e.id, company_id: e.companyId, employee_id: e.employeeId, date: e.date,
    client_id: e.clientId, start_time: e.startTime, end_time: e.endTime,
    start_location: e.startLat != null && e.startLng != null ? [e.startLng, e.startLat] : null,
    end_location: e.endLat != null && e.endLng != null ? [e.endLng, e.endLat] : null,
    late: e.late, early_departure: e.earlyDeparture, auto_closed: e.autoClosed,
    status: e.status, anomaly_reasons: e.anomalyReasons ?? [], policy_version: e.policyVersion, device_time: e.deviceTime,
    server_time: e.serverTime, created_at: e.createdAt,
  }),
  fromRow: (r) => ({
    id: String(r.id), companyId: String(r.company_id), employeeId: String(r.employee_id),
    date: dateOnly(r.date) ?? '', clientId: unStr(r.client_id) ?? null,
    startTime: isoOrNull(r.start_time), endTime: isoOrNull(r.end_time),
    startLat: r.start_location_lat == null ? null : Number(r.start_location_lat),
    startLng: r.start_location_lng == null ? null : Number(r.start_location_lng),
    endLat: r.end_location_lat == null ? null : Number(r.end_location_lat),
    endLng: r.end_location_lng == null ? null : Number(r.end_location_lng),
    late: Boolean(r.late), earlyDeparture: Boolean(r.early_departure),
    autoClosed: Boolean(r.auto_closed), status: r.status as t.Attendance['status'],
    anomalyReasons: (r.anomaly_reasons as string[]) ?? [],
    policyVersion: Number(r.policy_version), deviceTime: isoOrNull(r.device_time),
    serverTime: iso(r.server_time) ?? '', createdAt: iso(r.created_at) ?? '',
  }),
  companyOf,
};

const VISITS: TableDef<t.Visit> = {
  table: 'visits',
  field: 'visits',
  cols: ['id', 'company_id', 'employee_id', 'doctor_id', 'clinic_id', 'plan_entry_id', 'client_id', 'status', 'verdict', 'reasons', 'start_time', 'end_time', 'device_start_time', 'device_end_time', 'readings', 'end_readings', 'distance_m', 'accuracy_m', 'duration_minutes', 'policy_version', 'server_time', 'outside_duty_reason', 'unplanned_reason', 'dcr', 'review_requested', 'review_note', 'reviewed_by', 'review_decision', 'created_at', 'updated_at'],
  conflict: 'id',
  toRow: (e) => ({
    id: e.id, company_id: e.companyId, employee_id: e.employeeId, doctor_id: e.doctorId,
    clinic_id: e.clinicId, plan_entry_id: e.planEntryId, client_id: e.clientId,
    status: e.status, verdict: e.verdict, reasons: e.reasons, start_time: e.startTime,
    end_time: e.endTime, device_start_time: e.deviceStartTime, device_end_time: e.deviceEndTime,
    readings: j(e.readings), end_readings: j(e.endReadings), distance_m: e.distanceM,
    accuracy_m: e.accuracyM, duration_minutes: e.durationMinutes, policy_version: e.policyVersion,
    server_time: e.serverTime, outside_duty_reason: e.outsideDutyReason,
    unplanned_reason: e.unplannedReason, dcr: j(e.dcr), review_requested: e.reviewRequested,
    review_note: e.reviewNote, reviewed_by: e.reviewedBy, review_decision: e.reviewDecision,
    created_at: e.createdAt, updated_at: e.updatedAt,
  }),
  fromRow: (r) => ({
    id: String(r.id), companyId: String(r.company_id), employeeId: String(r.employee_id),
    doctorId: String(r.doctor_id), clinicId: String(r.clinic_id),
    planEntryId: r.plan_entry_id == null ? null : String(r.plan_entry_id),
    clientId: unStr(r.client_id) ?? null,
    status: r.status as t.Visit['status'], verdict: r.verdict as t.Visit['verdict'],
    reasons: (r.reasons as string[]) ?? [],
    startTime: iso(r.start_time) ?? '', endTime: isoOrNull(r.end_time),
    deviceStartTime: isoOrNull(r.device_start_time), deviceEndTime: isoOrNull(r.device_end_time),
    readings: (r.readings as t.GpsReading[]) ?? [], endReadings: (r.end_readings as t.GpsReading[]) ?? [],
    distanceM: r.distance_m == null ? null : Number(r.distance_m),
    accuracyM: r.accuracy_m == null ? null : Number(r.accuracy_m),
    durationMinutes: r.duration_minutes == null ? null : Number(r.duration_minutes),
    policyVersion: Number(r.policy_version), serverTime: iso(r.server_time) ?? '',
    outsideDutyReason: unStr(r.outside_duty_reason) ?? null,
    unplannedReason: unStr(r.unplanned_reason) ?? null,
    dcr: (r.dcr as t.Dcr | null) ?? null, reviewRequested: Boolean(r.review_requested),
    reviewNote: unStr(r.review_note) ?? null,
    reviewedBy: r.reviewed_by == null ? null : String(r.reviewed_by),
    reviewDecision: unStr(r.review_decision) ?? null,
    createdAt: iso(r.created_at) ?? '', updatedAt: iso(r.updated_at) ?? '',
  }),
  companyOf,
};

const TRACKING: TableDef<t.TrackingPoint> = {
  table: 'tracking_points',
  field: 'tracking',
  cols: ['id', 'company_id', 'employee_id', 'client_id', 'location', 'accuracy', 'mock', 'battery_pct', 'timestamp', 'server_time'],
  geoCols: new Set(['location']),
  conflict: 'id',
  toRow: (e) => ({
    id: e.id, company_id: e.companyId, employee_id: e.employeeId, client_id: e.clientId,
    location: [e.lng, e.lat], accuracy: e.accuracy, mock: e.mock, battery_pct: e.batteryPct,
    timestamp: e.timestamp, server_time: e.serverTime,
  }),
  fromRow: (r) => ({
    id: String(r.id), companyId: String(r.company_id), employeeId: String(r.employee_id),
    clientId: unStr(r.client_id) ?? null,
    lat: Number(r.location_lat), lng: Number(r.location_lng),
    accuracy: Number(r.accuracy), mock: Boolean(r.mock),
    batteryPct: r.battery_pct == null ? undefined : Number(r.battery_pct),
    timestamp: iso(r.timestamp) ?? '', serverTime: iso(r.server_time) ?? '',
  }),
  companyOf,
};

const TRACKING_GAPS: TableDef<t.TrackingGap> = {
  table: 'tracking_gaps',
  field: 'trackingGaps',
  cols: ['id', 'company_id', 'employee_id', 'date', 'gap_start', 'gap_end', 'minutes', 'reason', 'created_at'],
  conflict: 'id',
  toRow: (e) => ({
    id: e.id, company_id: e.companyId, employee_id: e.employeeId, date: e.date,
    gap_start: e.gapStart, gap_end: e.gapEnd, minutes: e.minutes, reason: e.reason,
    created_at: e.createdAt,
  }),
  fromRow: (r) => ({
    id: String(r.id), companyId: String(r.company_id), employeeId: String(r.employee_id),
    date: dateOnly(r.date) ?? '', gapStart: iso(r.gap_start) ?? '', gapEnd: iso(r.gap_end) ?? '',
    minutes: Number(r.minutes), reason: String(r.reason ?? ''),
    createdAt: iso(r.created_at) ?? '',
  }),
  companyOf,
};

const AUDIT_LOGS: TableDef<t.AuditLog> = {
  table: 'audit_logs',
  field: 'auditLogs',
  cols: ['id', 'company_id', 'actor_id', 'actor_role', 'action', 'entity_type', 'entity_id', 'old_value', 'new_value', 'created_at'],
  conflict: 'id',
  toRow: (e) => ({
    id: e.id, company_id: e.companyId, actor_id: uuidOrNil(e.actorId), actor_role: e.actorRole,
    action: e.action, entity_type: e.entityType, entity_id: e.entityId,
    old_value: e.oldValue, new_value: e.newValue, created_at: e.createdAt,
  }),
  fromRow: (r) => ({
    id: String(r.id), companyId: r.company_id == null ? null : String(r.company_id),
    actorId: uuidOrSeed(r.actor_id), actorRole: unStr(r.actor_role),
    action: String(r.action), entityType: String(r.entity_type), entityId: String(r.entity_id),
    oldValue: unStr(r.old_value) ?? null, newValue: unStr(r.new_value) ?? null,
    createdAt: iso(r.created_at) ?? '',
  }),
  companyOf,
};

const NOTIFICATIONS: TableDef<t.Notification> = {
  table: 'notifications',
  field: 'notifications',
  cols: ['id', 'company_id', 'user_id', 'title', 'body', 'type', 'read', 'created_at'],
  conflict: 'id',
  toRow: (e) => ({
    id: e.id, company_id: e.companyId, user_id: e.userId, title: e.title, body: e.body,
    type: e.type, read: e.read, created_at: e.createdAt,
  }),
  fromRow: (r) => ({
    id: String(r.id), companyId: String(r.company_id), userId: String(r.user_id),
    title: String(r.title), body: String(r.body), type: String(r.type),
    read: Boolean(r.read), createdAt: iso(r.created_at) ?? '',
  }),
  companyOf,
};


const LEAVE_REQUESTS: TableDef<t.LeaveRequest> = {
  table: 'leave_requests',
  field: 'leaveRequests',
  cols: ['id', 'company_id', 'employee_id', 'type', 'start_date', 'end_date', 'reason', 'status', 'client_id', 'decided_by', 'decided_at', 'decision_reason', 'created_at', 'updated_at'],
  conflict: 'id',
  toRow: (e) => ({
    id: e.id, company_id: e.companyId, employee_id: e.employeeId, type: e.type,
    start_date: e.startDate, end_date: e.endDate, reason: e.reason, status: e.status,
    client_id: e.clientId, decided_by: e.decidedBy, decided_at: e.decidedAt,
    decision_reason: e.decisionReason, created_at: e.createdAt, updated_at: e.updatedAt,
  }),
  fromRow: (r) => ({
    id: String(r.id), companyId: String(r.company_id), employeeId: String(r.employee_id),
    type: r.type as t.LeaveRequest['type'],
    startDate: dateOnly(r.start_date) ?? '', endDate: dateOnly(r.end_date) ?? '',
    reason: String(r.reason ?? ''), status: r.status as t.LeaveRequest['status'],
    clientId: unStr(r.client_id) ?? null,
    decidedBy: r.decided_by == null ? null : String(r.decided_by),
    decidedAt: isoOrNull(r.decided_at),
    decisionReason: unStr(r.decision_reason) ?? null,
    createdAt: iso(r.created_at) ?? '', updatedAt: iso(r.updated_at) ?? '',
  }),
  companyOf,
};

const REFRESH_TOKENS: TableDef<t.RefreshToken> = {
  table: 'refresh_tokens',
  field: 'refreshTokens',
  cols: ['token', 'user_id', 'expires_at', 'revoked'],
  conflict: 'token',
  toRow: (e) => ({ token: e.token, user_id: e.userId, expires_at: e.expiresAt, revoked: e.revoked }),
  fromRow: (r) => ({
    token: String(r.token), userId: String(r.user_id),
    expiresAt: iso(r.expires_at) ?? '', revoked: Boolean(r.revoked),
  }),
  companyOf: () => null,
};

const IDEMPOTENCY: TableDef<{ key: string; userId: string; result: unknown }> = {
  table: 'idempotency_keys',
  field: 'idempotency',
  cols: ['key', 'user_id', 'result'],
  conflict: 'key',
  isIdempotency: true,
  toRow: (e) => ({ key: e.key, user_id: e.userId, result: j(e.result) }),
  fromRow: (r) => ({ key: String(r.key), userId: String(r.user_id), result: r.result }),
  companyOf: () => null,
};

/** Flush order = FK-safe order (parents before children). */
const TABLE_DEFS: TableDef<any>[] = [
  COMPANIES, POLICIES, USERS, EMPLOYEE_REQUESTS, DEVICES, DOCTORS, CLINICS,
  CLINIC_REQUESTS, TOUR_PLANS, TOUR_PLAN_ENTRIES, PLAN_CHANGES, ATTENDANCE,
  VISITS, TRACKING, TRACKING_GAPS, AUDIT_LOGS, NOTIFICATIONS, LEAVE_REQUESTS, REFRESH_TOKENS, IDEMPOTENCY,
];
const DEF_BY_TABLE = new Map(TABLE_DEFS.map((d) => [d.table, d]));

// ---------------------------------------------------------------------------
// PgStore
// ---------------------------------------------------------------------------

function sortUsersByManagerDepth(rows: t.User[]): t.User[] {
  const byId = new Map(rows.map((u) => [u.id, u]));
  const depth = (u: t.User): number => {
    let d = 0;
    let cur: t.User | undefined = u;
    const seen = new Set<string>();
    while (cur?.managerId && byId.has(cur.managerId) && !seen.has(cur.id) && d < 20) {
      seen.add(cur.id);
      d += 1;
      cur = byId.get(cur.managerId);
    }
    return d;
  };
  return [...rows].sort((a, b) => depth(a) - depth(b));
}

export class PgStore extends Store {
  private tenantPool: Pool;
  private platformPool: Pool;
  private deleted = new Map<string, Set<string>>();
  private persistedAuditIds = new Set<string>();
  private flushChain: Promise<void> = Promise.resolve();
  lastFlushAt: string | null = null;
  lastFlushError: string | null = null;

  constructor(
    private databaseUrl: string,
    private platformDatabaseUrl?: string,
  ) {
    super();
    const track = (table: string) => (key: unknown) => {
      let s = this.deleted.get(table);
      if (!s) {
        s = new Set<string>();
        this.deleted.set(table, s);
      }
      s.add(String(key));
    };
    this.companies = new PgMap(track('companies'));
    this.policies = new PgMap(track('policy_versions'));
    this.users = new PgMap(track('users'));
    this.employeeRequests = new PgMap(track('employee_requests'));
    this.devices = new PgMap(track('devices'));
    this.doctors = new PgMap(track('doctors'));
    this.clinics = new PgMap(track('clinics'));
    this.clinicRequests = new PgMap(track('clinic_requests'));
    this.tourPlans = new PgMap(track('tour_plans'));
    this.tourPlanEntries = new PgMap(track('tour_plan_entries'));
    this.planChanges = new PgMap(track('plan_changes'));
    this.attendance = new PgMap(track('attendance'));
    this.visits = new PgMap(track('visits'));
    this.tracking = new PgMap(track('tracking_points'));
    this.trackingGaps = new PgMap(track('tracking_gaps'));
    this.notifications = new PgMap(track('notifications'));
    this.leaveRequests = new PgMap(track('leave_requests'));
    this.refreshTokens = new PgMap(track('refresh_tokens'));
    this.idempotency = new PgMap(track('idempotency_keys'));
    this.tenantPool = new Pool({ connectionString: databaseUrl, max: 5, connectionTimeoutMillis: 5000 });
    this.platformPool = platformDatabaseUrl
      ? new Pool({ connectionString: platformDatabaseUrl, max: 2, connectionTimeoutMillis: 5000 })
      : this.tenantPool;
  }

  getTenantPool(): Pool {
    return this.tenantPool;
  }
  getPlatformPool(): Pool {
    return this.platformPool;
  }

  private async withTx(pool: Pool, companyId: string | null, fn: (c: PoolClient) => Promise<void>): Promise<void> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      if (companyId) await client.query(`SELECT set_config('app.current_company_id', $1, true)`, [companyId]);
      await fn(client);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }

  /** Run a query as a tenant (RLS enforced). Used by tests/probes. */
  async queryAsTenant<T extends QueryResultRow = Row>(companyId: string, text: string, params: unknown[] = []): Promise<T[]> {
    const client = await this.tenantPool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.current_company_id', $1, true)`, [companyId]);
      const res = await client.query(text, params);
      await client.query('COMMIT');
      return res.rows as T[];
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }

  private putLoaded(def: TableDef<any>, r: Row): void {
    if (def.isPolicies) {
      const v = def.fromRow(r) as t.PolicyVersion;
      const list = this.policies.get(v.companyId) ?? [];
      list.push(v);
      this.policies.set(v.companyId, list);
      return;
    }
    if (def.table === 'audit_logs') {
      const a = AUDIT_LOGS.fromRow(r);
      this.auditLogs.push(a);
      this.persistedAuditIds.add(a.id);
      return;
    }
    const e = def.fromRow(r) as { id: string };
    (this as unknown as Record<string, Map<string, unknown>>)[def.field].set(e.id, e);
  }

  /** Load the full state from Postgres into the in-memory Maps. */
  async loadAll(): Promise<void> {
    for (const def of TABLE_DEFS) {
      if (def.table === 'audit_logs') continue; // auditLogs is an array, reset below
      (this as unknown as Record<string, Map<string, unknown>>)[def.field].clear();
    }
    this.auditLogs = [];
    this.persistedAuditIds.clear();
    this.deleted.clear();
    const comp = await this.tenantPool.query(`SELECT ${selectList(COMPANIES)} FROM companies`);
    for (const r of comp.rows) this.companies.set(String(r.id), COMPANIES.fromRow(r));
    const client = await this.tenantPool.connect();
    try {
      for (const company of [...this.companies.values()]) {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.current_company_id', $1, true)`, [company.id]);
        for (const def of TABLE_DEFS) {
          if (def.table === 'companies' || def.table === 'refresh_tokens' || def.table === 'idempotency_keys') continue;
          const order = def.table === 'policy_versions' ? ' ORDER BY version' : def.table === 'audit_logs' ? ' ORDER BY created_at' : '';
          const res = await client.query(
            `SELECT ${selectList(def)} FROM ${def.table} WHERE company_id = $1${order}`,
            [company.id],
          );
          for (const r of res.rows) this.putLoaded(def, r);
        }
        await client.query('COMMIT');
      }
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
    // Platform rows: Super Admin users and NULL-company audit rows.
    const platUsers = await this.platformPool.query(`SELECT ${selectList(USERS)} FROM users WHERE company_id IS NULL`);
    for (const r of platUsers.rows) this.users.set(String(r.id), USERS.fromRow(r));
    const platAudit = await this.platformPool.query(`SELECT ${selectList(AUDIT_LOGS)} FROM audit_logs WHERE company_id IS NULL`);
    for (const r of platAudit.rows) this.putLoaded(AUDIT_LOGS, r);
    const rt = await this.tenantPool.query(`SELECT ${selectList(REFRESH_TOKENS)} FROM refresh_tokens`);
    for (const r of rt.rows) this.refreshTokens.set(String(r.token), REFRESH_TOKENS.fromRow(r));
    const idem = await this.tenantPool.query(`SELECT ${selectList(IDEMPOTENCY)} FROM idempotency_keys`);
    for (const r of idem.rows) {
      const e = IDEMPOTENCY.fromRow(r);
      this.idempotency.set(e.key, e.result);
    }
  }

  /** Persist the current in-memory state to Postgres. Serialized: concurrent
   *  flush() calls run one after another. Throws on failure (caller decides
   *  whether a failed flush is fatal — startup: yes; request-end: log only). */
  flush(): Promise<void> {
    const run = this.flushChain.then(() => this.doFlush());
    this.flushChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async doFlush(): Promise<void> {
    // 1. Deletes, reverse FK order. Deletes go through the platform pool:
    //    the app already scope-checked the delete, and RLS cannot express
    //    "delete a row whose company we no longer know from the key alone".
    for (const def of [...TABLE_DEFS].reverse()) {
      const ids = this.deleted.get(def.table);
      if (!ids || ids.size === 0) continue;
      await this.withTx(this.platformPool, null, async (c) => {
        for (const id of ids) {
          if (def.isPolicies) {
            await c.query('DELETE FROM policy_versions WHERE company_id = $1', [id]);
          } else {
            const idCol = def.conflict.startsWith('(') ? 'id' : def.conflict;
            await c.query(`DELETE FROM ${def.table} WHERE "${idCol}" = $1`, [id]);
          }
        }
      });
      ids.clear();
    }
    // 2. Upserts, FK-safe table order.
    for (const def of TABLE_DEFS) {
      if (def.table === 'audit_logs') continue; // handled in step 3
      const map = (this as unknown as Record<string, Map<string, unknown>>)[def.field];
      if (def.isPolicies) {
        for (const [companyId, versions] of map as Map<string, t.PolicyVersion[]>) {
          const list = [...versions];
          await this.withTx(this.tenantPool, companyId, async (c) => {
            for (const v of list) {
              const s = insertSql(def, v);
              await c.query(s.text, s.values);
            }
          });
        }
        continue;
      }
      if (def.isIdempotency) {
        const entries = [...(map as Map<string, unknown>).entries()];
        if (!entries.length) continue;
        await this.withTx(this.tenantPool, null, async (c) => {
          for (const [key, result] of entries) {
            const userId = String(key).split(':')[0];
            if (!isUuid(userId)) continue; // cannot satisfy NOT NULL user_id
            const s = insertSql(def, { key, userId, result });
            await c.query(s.text, s.values);
          }
        });
        continue;
      }
      let rows = [...map.values()] as unknown[];
      if (!rows.length) continue;
      if (def.table === 'users') rows = sortUsersByManagerDepth(rows as t.User[]);
      else if (def.sortKey) {
        rows = [...rows].sort((a, b) => (def.sortKey as (e: unknown) => number)(a) - (def.sortKey as (e: unknown) => number)(b));
      }
      const groups = new Map<string, { route: Route; company: string | null; rows: unknown[] }>();
      for (const row of rows) {
        const route = routeOf(def, row);
        const company = route === 'tenant' ? def.companyOf(row as never) : null;
        const k = `${route}:${company ?? ''}`;
        let g = groups.get(k);
        if (!g) {
          g = { route, company, rows: [] };
          groups.set(k, g);
        }
        g.rows.push(row);
      }
      for (const g of groups.values()) {
        const pool = g.route === 'platform' ? this.platformPool : this.tenantPool;
        await this.withTx(pool, g.route === 'tenant' ? g.company : null, async (c) => {
          for (const row of g.rows) {
            const s = insertSql(def, row);
            await c.query(s.text, s.values);
          }
        });
      }
    }
    // 3. Audit: insert only rows not yet persisted (append-only; never update).
    const fresh = this.auditLogs.filter((a) => !this.persistedAuditIds.has(a.id));
    if (fresh.length) {
      const groups = new Map<string, { route: Route; company: string | null; rows: t.AuditLog[] }>();
      for (const a of fresh) {
        const route = routeOf(AUDIT_LOGS, a);
        const company = route === 'tenant' ? a.companyId : null;
        const k = `${route}:${company ?? ''}`;
        let g = groups.get(k);
        if (!g) {
          g = { route, company, rows: [] };
          groups.set(k, g);
        }
        g.rows.push(a);
      }
      for (const g of groups.values()) {
        const pool = g.route === 'platform' ? this.platformPool : this.tenantPool;
        await this.withTx(pool, g.route === 'tenant' ? g.company : null, async (c) => {
          for (const a of g.rows) {
            const s = insertSql(AUDIT_LOGS, a);
            await c.query(s.text, s.values);
            this.persistedAuditIds.add(a.id);
          }
        });
      }
    }
    this.lastFlushAt = new Date().toISOString();
    this.lastFlushError = null;
  }

  async close(): Promise<void> {
    await this.tenantPool.end();
    if (this.platformPool !== this.tenantPool) await this.platformPool.end();
  }
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

export async function createStore(): Promise<Store> {
  const { pgUrls } = await import('./pg-env');
  const { databaseUrl, platformDatabaseUrl } = pgUrls();
  if (!databaseUrl) return new Store();
  const pg = new PgStore(databaseUrl, platformDatabaseUrl);
  await pg.loadAll();
  return pg;
}

/** Persists the PgStore after every mutating request (and on errors, so a
 *  failed login that increments failedAttempts is still durable).
 *  Registered in main.ts only — tests use the in-memory Store and are
 *  unaffected. No-op when the store is not a PgStore, and skipped for
 *  GET/HEAD requests. A flush failure is logged, never fails the request. */
@Injectable()
export class PgFlushInterceptor implements NestInterceptor {
  constructor(private readonly store: Store) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<{ method?: string }>();
    const store = this.store;
    if (!(store instanceof PgStore) || req?.method === 'GET' || req?.method === 'HEAD') return next.handle();
    const flushSafe = async (): Promise<void> => {
      try {
        await store.flush();
      } catch (e) {
        store.lastFlushError = (e as Error)?.message ?? String(e);
        // eslint-disable-next-line no-console
        console.error('[PgStore] flush failed:', store.lastFlushError);
      }
    };
    return next.handle().pipe(
      mergeMap(async (data) => {
        await flushSafe();
        return data;
      }),
      catchError((err) =>
        defer(() => from(flushSafe()).pipe(mergeMap(() => throwError(() => err)))),
      ),
    );
  }
}
