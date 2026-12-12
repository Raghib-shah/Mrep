import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { Store } from '../store/store';
import { JwtAuthGuard } from '../common/guards';
import { CurrentUser } from '../common/auth-context';
import { ScopeService } from '../common/scope';
import { PolicyService } from '../policy/policy.service';
import type { User } from '../store/types';
import { approvedLeaveOn, approvedLeaveDaysIn } from '../common/leave';

@Controller('dashboard')
@UseGuards(JwtAuthGuard)
export class DashboardController {
  constructor(private store: Store, private scope: ScopeService, private policy: PolicyService) {}
  @Get('today') today(@CurrentUser() u: User) {
    const date = this.policy.karachiParts(new Date().toISOString()).date;
    const companyId = u.companyId ?? '';
    const employees = u.role === 'MR' ? [u] : this.store.usersInCompany(companyId).filter(e => this.scope.canSeeEmployee(u, e));
    const ids = new Set(employees.map(e => e.id));
    const attendance = [...this.store.attendance.values()].filter(a => ids.has(a.employeeId) && a.date === date);
    const visits = [...this.store.visits.values()].filter(v => ids.has(v.employeeId) && v.startTime.slice(0, 10) === date);
    const plans = [...this.store.tourPlans.values()].filter(p => ids.has(p.employeeId) && p.month === date.slice(0, 7));
    const plannedToday = plans.flatMap(p => [...this.store.tourPlanEntries.values()].filter(e => e.planId === p.id && e.date === date));
    // Approved leave today: those employees are on leave, not absent,
    // and their planned visits today are not missed.
    const onLeaveToday = employees
      .map(e => ({ employee: e, leave: approvedLeaveOn(this.store, e.id, date) }))
      .filter(x => x.leave)
      .map(x => ({ employeeId: x.employee.id, name: x.employee.name, type: x.leave!.type, startDate: x.leave!.startDate, endDate: x.leave!.endDate }));
    const onLeaveIds = new Set(onLeaveToday.map(x => x.employeeId));
    const plannedOnLeave = plannedToday.filter(e => {
      const plan = plans.find(p => p.id === e.planId);
      return !!plan && onLeaveIds.has(plan.employeeId);
    }).length;
    return { date, employeesOnDuty: attendance.filter(a => a.startTime).length, employeesOnLeave: onLeaveToday.length, onLeaveToday, totalEmployees: employees.length, visitsToday: visits.length, verifiedToday: visits.filter(v => v.verdict === 'VERIFIED').length, flaggedToday: visits.filter(v => v.verdict === 'FLAGGED').length, plannedToday: plannedToday.length - plannedOnLeave, plannedOnLeave, attendance, visits };
  }
  @Get('approvals') approvals(@CurrentUser() u: User) {
    const companyId = u.companyId ?? '';
    const isManager = ['COMPANY_ADMIN', 'MD', 'GM', 'RSM', 'ASM'].includes(u.role);
    if (!isManager && u.role !== 'SUPER_ADMIN') return { joinerRequests: [], devices: [], clinicRequests: [], flaggedVisits: [], leaveRequests: [], exitRequests: [] };
    // FULL-CHECK fix: a brand-new company's admin cannot approve their
    // own joiner requests (no self-approval), so Super Admin must see
    // pending joiners + exit requests across tenants to bootstrap a
    // tenant. Device/clinic/visit/leave decisions stay company-scoped.
    const isSuperAdmin = u.role === 'SUPER_ADMIN';
    return {
      joinerRequests: [...this.store.employeeRequests.values()]
        .filter(r => (isSuperAdmin || r.companyId === companyId) && r.status === 'PENDING')
        .map(r => ({ ...r, requestedByName: this.store.users.get(r.requestedBy)?.name ?? r.requestedBy, companyName: r.companyId ? this.store.companies.get(r.companyId)?.name ?? '' : '' })),
      devices: [...this.store.devices.values()].filter(d => d.companyId === companyId && d.status === 'PENDING'),
      clinicRequests: [...this.store.clinicRequests.values()].filter(r => r.companyId === companyId && r.status === 'PENDING'),
      flaggedVisits: [...this.store.visits.values()].filter(v => v.companyId === companyId && (v.verdict === 'FLAGGED' || v.reviewRequested)),
      // FULL-CHECK fix: exit requests never appeared in any approval
      // queue, so an exit submitted from the web could never be decided
      // from the web (exitApprove existed with no UI path to it).
      exitRequests: (isSuperAdmin ? [...this.store.users.values()] : this.store.usersInCompany(companyId))
        .filter(e => e.state === 'EXIT_REQUESTED' && this.scope.canSeeEmployee(u, e))
        .map(e => ({ id: e.id, employeeId: e.id, name: e.name, loginId: e.loginId, role: e.role, territory: e.territory, updatedAt: e.updatedAt, companyName: e.companyId ? this.store.companies.get(e.companyId)?.name ?? '' : '' })),
      leaveRequests: [...this.store.leaveRequests.values()]
        .filter(l => l.companyId === companyId && l.status === 'PENDING')
        .filter(l => { const emp = this.store.users.get(l.employeeId); return !!emp && this.scope.canSeeEmployee(u, emp); })
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    };
  }
  @Get('team-performance') team(@CurrentUser() u: User, @Query() q: Record<string, unknown>) {
    const from = String(q.from ?? new Date().toISOString().slice(0, 7) + '-01');
    const to = String(q.to ?? new Date().toISOString().slice(0, 10));
    const companyId = u.companyId ?? '';
    const employees = this.store.usersInCompany(companyId).filter(e => e.role === 'MR' && this.scope.canSeeEmployee(u, e));
    return employees.map(e => {
      const visits = [...this.store.visits.values()].filter(v => v.employeeId === e.id && v.startTime.slice(0, 10) >= from && v.startTime.slice(0, 10) <= to);
      const att = [...this.store.attendance.values()].filter(a => a.employeeId === e.id && a.date >= from && a.date <= to);
      return { employeeId: e.id, name: e.name, territory: e.territory, visits: visits.length, verified: visits.filter(v => v.verdict === 'VERIFIED').length, flagged: visits.filter(v => v.verdict === 'FLAGGED').length, rejected: visits.filter(v => v.verdict === 'REJECTED').length, daysPresent: att.filter(a => a.startTime).length, lateDays: att.filter(a => a.late).length, leaveDays: approvedLeaveDaysIn(this.store, e.id, from, to) };
    });
  }
}
