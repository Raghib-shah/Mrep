import { Body, Controller, Get, Headers, Param, Post, Query, UseGuards } from '@nestjs/common';
import { Store } from '../store/store';
import { JwtAuthGuard, Roles, RolesGuard } from '../common/guards';
import { CurrentUser } from '../common/auth-context';
import { badRequest, conflict, forbidden, notFound, paginate, parsePage, requireFields } from '../common/errors';
import { ScopeService } from '../common/scope';
import { NotificationsService } from '../notifications/notifications.service';
import { PolicyService } from '../policy/policy.service';
import { assertDeviceSignature } from '../common/device-signature';
import { LEAVE_TYPES, isValidDateOnly, leaveDayCount, rangesOverlap } from '../common/leave';
import type { LeaveRequest, LeaveType, User } from '../store/types';

/**
 * Leave (Paid Leave + Weather Leave slice, 2026-12-12).
 *
 * Flow: employee applies (type, date range, reason) -> manager (ASM or
 * above, never self) approves/rejects. Approved leave days are not
 * absent and planned visits on those days are not missed (reports /
 * dashboard / plan-compliance consult common/leave.ts).
 *
 * Offline: the mobile app queues the application in its signed,
 * encrypted outbox and replays this exact payload on sync. When a
 * device signature is present it is verified against the approved
 * device key (tampered queued payloads are rejected); web applications
 * carry no device signature and rely on auth + manager approval, the
 * same trust level as other web-originated requests.
 */
const MAX_LEAVE_DAYS = 60;
const MAX_PAST_DAYS = 31;

@Controller('leave-requests')
@UseGuards(JwtAuthGuard, RolesGuard)
export class LeaveController {
  constructor(
    private store: Store,
    private scope: ScopeService,
    private notifications: NotificationsService,
    private policy: PolicyService,
  ) {}

  private todayKey(): string {
    return this.policy.karachiParts(new Date().toISOString()).date;
  }

  private get(id: string): LeaveRequest {
    const l = this.store.leaveRequests.get(id);
    if (!l) throw notFound('Leave request not found');
    return l;
  }

  private withEmployee(l: LeaveRequest): LeaveRequest & { employeeName?: string; days: number } {
    const emp = this.store.users.get(l.employeeId);
    return { ...l, employeeName: emp?.name, days: leaveDayCount(l.startDate, l.endDate) };
  }

  @Post()
  create(@CurrentUser() u: User, @Body() b: Record<string, unknown>, @Headers('x-device-id') deviceId: string | undefined) {
    requireFields(b, ['type', 'startDate', 'endDate', 'reason']);
    if (!u.companyId) throw badRequest('No company');
    // Idempotent replay of an offline-queued application (clientId).
    if (b.clientId) {
      const existing = [...this.store.leaveRequests.values()].find(
        (l) => l.employeeId === u.id && l.clientId === String(b.clientId),
      );
      if (existing) return this.withEmployee(existing);
    }
    // Signed offline payload: verify before trusting any field. A
    // present-but-invalid signature is a tampered queue entry.
    if (b.deviceSignature !== undefined) {
      const device = this.store.activeDeviceFor(u.id);
      if (!device) throw forbidden('No approved device for this signed leave application');
      if (deviceId && device.id !== deviceId) throw forbidden('Device mismatch for this signed leave application');
      assertDeviceSignature(device, 'leave.request', b);
    }
    const type = String(b.type).toUpperCase();
    if (!(LEAVE_TYPES as readonly string[]).includes(type)) {
      throw badRequest("type must be 'PAID' or 'WEATHER'");
    }
    const startDate = String(b.startDate);
    const endDate = String(b.endDate);
    if (!isValidDateOnly(startDate) || !isValidDateOnly(endDate)) {
      throw badRequest('startDate and endDate must be yyyy-MM-dd dates');
    }
    if (endDate < startDate) throw badRequest('endDate must be on or after startDate');
    const days = leaveDayCount(startDate, endDate);
    if (days > MAX_LEAVE_DAYS) throw badRequest(`Leave cannot exceed ${MAX_LEAVE_DAYS} days in one request`);
    const today = this.todayKey();
    const earliest = new Date(Date.parse(`${today}T12:00:00Z`) - MAX_PAST_DAYS * 86400000)
      .toISOString().slice(0, 10);
    if (startDate < earliest) {
      throw badRequest(`Leave cannot start more than ${MAX_PAST_DAYS} days in the past`);
    }
    const reason = String(b.reason).trim();
    if (!reason) throw badRequest("Field 'reason' is required");
    const overlap = [...this.store.leaveRequests.values()].find(
      (l) => l.employeeId === u.id && l.status === 'APPROVED' &&
        rangesOverlap(startDate, endDate, l.startDate, l.endDate),
    );
    if (overlap) {
      throw conflict(
        `Overlaps your approved ${overlap.type.toLowerCase()} leave ${overlap.startDate} to ${overlap.endDate}`,
      );
    }
    const rec: LeaveRequest = {
      id: this.store.id(), companyId: u.companyId, employeeId: u.id,
      type: type as LeaveType, startDate, endDate, reason,
      status: 'PENDING', clientId: b.clientId ? String(b.clientId) : null,
      decidedBy: null, decidedAt: null, decisionReason: null,
      createdAt: this.store.now(), updatedAt: this.store.now(),
    };
    this.store.leaveRequests.set(rec.id, rec);
    this.store.audit(u.companyId, u.id, u.role, 'LEAVE_REQUESTED', 'LeaveRequest', rec.id, null,
      `${rec.type} ${rec.startDate}..${rec.endDate}`);
    this.notifications.notifyManagers(
      u.companyId, u.id, 'Leave request',
      `${u.name} applied for ${rec.type.toLowerCase()} leave ${rec.startDate} to ${rec.endDate}.`,
      'LEAVE',
    );
    return this.withEmployee(rec);
  }

  /** Own requests. Managers may pass ?employeeId= for a team member. */
  @Get('mine')
  mine(@CurrentUser() u: User, @Query() q: Record<string, unknown>) {
    let employeeId = u.id;
    if (q.employeeId && String(q.employeeId) !== u.id) {
      const emp = this.store.users.get(String(q.employeeId));
      if (!emp) throw notFound('Employee not found');
      this.scope.requireCanSeeEmployee(u, emp);
      employeeId = emp.id;
    }
    let all = [...this.store.leaveRequests.values()].filter((l) => l.employeeId === employeeId);
    if (q.status) all = all.filter((l) => l.status === String(q.status).toUpperCase());
    all.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const page = paginate(all.map((l) => this.withEmployee(l)), parsePage(q).page, parsePage(q).limit);
    return page;
  }

  /** Manager queue: pending (or filtered) requests from the team. */
  @Get('team')
  @Roles('COMPANY_ADMIN', 'MD', 'GM', 'RSM', 'ASM')
  team(@CurrentUser() u: User, @Query() q: Record<string, unknown>) {
    const status = q.status ? String(q.status).toUpperCase() : 'PENDING';
    const all = [...this.store.leaveRequests.values()]
      .filter((l) => l.companyId === u.companyId && l.status === status)
      .filter((l) => {
        const emp = this.store.users.get(l.employeeId);
        return !!emp && this.scope.canSeeEmployee(u, emp);
      })
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return paginate(all.map((l) => this.withEmployee(l)), parsePage(q).page, parsePage(q).limit);
  }

  @Post(':id/cancel')
  cancel(@CurrentUser() u: User, @Param('id') id: string) {
    const l = this.get(id);
    this.scope.requireSameCompany(u, l.companyId);
    if (l.employeeId !== u.id) throw forbidden('Only the applicant can cancel this leave request');
    if (l.status !== 'PENDING') throw conflict(`Leave request is ${l.status}; only a pending request can be cancelled`);
    l.status = 'CANCELLED';
    l.updatedAt = this.store.now();
    this.store.audit(l.companyId, u.id, u.role, 'LEAVE_CANCELLED', 'LeaveRequest', l.id, 'PENDING', 'CANCELLED');
    return this.withEmployee(l);
  }

  private decide(u: User, id: string, approve: boolean, reason?: string): LeaveRequest {
    const l = this.get(id);
    this.scope.requireSameCompany(u, l.companyId);
    // ROL-3: nobody approves their own leave — an ASM's leave goes to
    // the next manager up (or Company Admin).
    this.scope.requireNotSelf(u, l.employeeId, 'leave request');
    const emp = this.store.users.get(l.employeeId);
    if (!emp) throw notFound('Employee not found');
    this.scope.requireCanSeeEmployee(u, emp);
    if (l.status !== 'PENDING') throw conflict(`Leave request is ${l.status}`);
    if (!approve && !reason?.trim()) throw badRequest("Field 'reason' is required when rejecting leave");
    if (approve) {
      const overlap = [...this.store.leaveRequests.values()].find(
        (o) => o.id !== l.id && o.employeeId === l.employeeId && o.status === 'APPROVED' &&
          rangesOverlap(l.startDate, l.endDate, o.startDate, o.endDate),
      );
      if (overlap) {
        throw conflict(
          `Overlaps approved ${overlap.type.toLowerCase()} leave ${overlap.startDate} to ${overlap.endDate}`,
        );
      }
    }
    l.status = approve ? 'APPROVED' : 'REJECTED';
    l.decidedBy = u.id;
    l.decidedAt = this.store.now();
    l.decisionReason = reason?.trim() ? reason.trim() : null;
    l.updatedAt = this.store.now();
    this.store.audit(l.companyId, u.id, u.role,
      approve ? 'LEAVE_APPROVED' : 'LEAVE_REJECTED', 'LeaveRequest', l.id, 'PENDING', l.status);
    this.notifications.create(
      l.companyId, l.employeeId,
      approve ? 'Leave approved' : 'Leave rejected',
      `Your ${l.type.toLowerCase()} leave ${l.startDate} to ${l.endDate} was ${approve ? 'approved' : 'rejected'} by ${u.name}.${l.decisionReason ? ` Reason: ${l.decisionReason}` : ''}`,
      'LEAVE',
    );
    return l;
  }

  @Post(':id/approve')
  @Roles('COMPANY_ADMIN', 'MD', 'GM', 'RSM', 'ASM')
  approve(@CurrentUser() u: User, @Param('id') id: string, @Body() b: Record<string, unknown>) {
    return this.withEmployee(this.decide(u, id, true, b?.reason ? String(b.reason) : undefined));
  }

  @Post(':id/reject')
  @Roles('COMPANY_ADMIN', 'MD', 'GM', 'RSM', 'ASM')
  reject(@CurrentUser() u: User, @Param('id') id: string, @Body() b: Record<string, unknown>) {
    return this.withEmployee(this.decide(u, id, false, b?.reason ? String(b.reason) : undefined));
  }

  /** Who is on approved leave on a date (default today), scoped. */
  @Get('on-leave')
  onLeave(@CurrentUser() u: User, @Query() q: Record<string, unknown>) {
    const date = q.date ? String(q.date) : this.todayKey();
    if (!isValidDateOnly(date)) throw badRequest('date must be a yyyy-MM-dd date');
    const all = [...this.store.leaveRequests.values()]
      .filter((l) => this.scope.sameCompany(u, l.companyId) && l.status === 'APPROVED' &&
        l.startDate <= date && date <= l.endDate)
      .filter((l) => {
        if (u.role === 'MR') return l.employeeId === u.id;
        const emp = this.store.users.get(l.employeeId);
        return !!emp && this.scope.canSeeEmployee(u, emp);
      });
    return { date, leave: all.map((l) => this.withEmployee(l)) };
  }
}

