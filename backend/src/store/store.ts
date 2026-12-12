import { Injectable } from '@nestjs/common';
import { v4 as uuid } from 'uuid';
import * as t from './types';

/** In-memory store used for dev/test on machines without Postgres.
 *  It implements the same entity shapes as migrations/001_init.sql.
 *  Production wires PostgreSQL 16 + PostGIS (see README + migrations);
 *  the service layer only depends on this store's shape, never on SQL. */
@Injectable()
export class Store {
  companies = new Map<string, t.Company>();
  policies = new Map<string, t.PolicyVersion[]>(); // by companyId
  users = new Map<string, t.User>();
  employeeRequests = new Map<string, t.EmployeeRequest>();
  devices = new Map<string, t.Device>();
  doctors = new Map<string, t.Doctor>();
  clinics = new Map<string, t.Clinic>();
  clinicRequests = new Map<string, t.ClinicRequest>();
  tourPlans = new Map<string, t.TourPlan>();
  tourPlanEntries = new Map<string, t.TourPlanEntry>();
  planChanges = new Map<string, t.PlanChange>();
  attendance = new Map<string, t.Attendance>();
  visits = new Map<string, t.Visit>();
  tracking = new Map<string, t.TrackingPoint>();
  trackingGaps = new Map<string, t.TrackingGap>();
  auditLogs: t.AuditLog[] = [];
  notifications = new Map<string, t.Notification>();
  leaveRequests = new Map<string, t.LeaveRequest>();
  refreshTokens = new Map<string, t.RefreshToken>();
  /** Idempotency: key = `${userId}:${scope}:${clientId}` -> stored result */
  idempotency = new Map<string, unknown>();
  now(): string { return new Date().toISOString(); }
  id(): string { return uuid(); }
  audit(companyId: string | null, actorId: string, actorRole: string | undefined, action: string, entityType: string, entityId: string, oldValue?: string | null, newValue?: string | null): t.AuditLog {
    const e: t.AuditLog = { id: this.id(), companyId, actorId, actorRole, action, entityType, entityId, oldValue: oldValue ?? null, newValue: newValue ?? null, createdAt: this.now() };
    this.auditLogs.push(e); return e;
  }
  userByLogin(loginId: string): t.User | undefined {
    for (const u of this.users.values()) if (u.loginId === loginId) return u;
    return undefined;
  }
  activeDeviceFor(userId: string): t.Device | undefined {
    for (const d of this.devices.values()) if (d.userId === userId && d.status === 'APPROVED') return d;
    return undefined;
  }
  usersInCompany(companyId: string): t.User[] { return [...this.users.values()].filter(u => u.companyId === companyId); }
  /** Downline: all users whose manager chain passes through managerId (incl. direct). */
  downlineIds(managerId: string): Set<string> {
    const out = new Set<string>(); let frontier = [managerId];
    while (frontier.length) {
      const next: string[] = [];
      for (const u of this.users.values()) if (u.managerId && frontier.includes(u.managerId) && !out.has(u.id)) { out.add(u.id); next.push(u.id); }
      frontier = next;
    }
    return out;
  }
}
