import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { Store } from '../store/store';
import { JwtAuthGuard } from '../common/guards';
import { CurrentUser } from '../common/auth-context';
import { ScopeService } from '../common/scope';
import type { User } from '../store/types';
import { approvedLeaveDaysIn, isOnApprovedLeave } from '../common/leave';

@Controller('reports')
@UseGuards(JwtAuthGuard)
export class ReportsController {
  constructor(private store: Store, private scope: ScopeService) {}
  private scopedVisits(u: User, q: Record<string, unknown>) {
    let all = [...this.store.visits.values()].filter(v => this.scope.sameCompany(u, v.companyId));
    if (u.role === 'MR') all = all.filter(v => v.employeeId === u.id);
    if (q.employeeId) all = all.filter(v => v.employeeId === String(q.employeeId));
    if (q.from) all = all.filter(v => v.startTime.slice(0, 10) >= String(q.from));
    if (q.to) all = all.filter(v => v.startTime.slice(0, 10) <= String(q.to));
    if (q.doctorId) all = all.filter(v => v.doctorId === String(q.doctorId));
    if (q.clinicId) all = all.filter(v => v.clinicId === String(q.clinicId));
    return all;
  }
  @Get('attendance') attendance(@CurrentUser() u: User, @Query() q: Record<string, unknown>) {
    let all = [...this.store.attendance.values()].filter(a => this.scope.sameCompany(u, a.companyId));
    if (u.role === 'MR') all = all.filter(a => a.employeeId === u.id);
    if (q.employeeId) all = all.filter(a => a.employeeId === String(q.employeeId));
    if (q.from) all = all.filter(a => a.date >= String(q.from));
    if (q.to) all = all.filter(a => a.date <= String(q.to));
    const byEmployee = new Map<string, { employeeId: string; days: number; late: number; earlyDeparture: number; autoClosed: number; leaveDays: number }>();
    for (const a of all) {
      const r = byEmployee.get(a.employeeId) ?? { employeeId: a.employeeId, days: 0, late: 0, earlyDeparture: 0, autoClosed: 0, leaveDays: 0 };
      r.days++; if (a.late) r.late++; if (a.earlyDeparture) r.earlyDeparture++; if (a.autoClosed) r.autoClosed++;
      byEmployee.set(a.employeeId, r);
    }
    // Approved leave days inside the window: on leave, never absent.
    const from = q.from ? String(q.from) : '0000-01-01';
    const to = q.to ? String(q.to) : '9999-12-31';
    const leaveEmployeeIds = new Set<string>([
      ...byEmployee.keys(),
      ...[...this.store.leaveRequests.values()]
        .filter(l => this.scope.sameCompany(u, l.companyId) && l.status === 'APPROVED')
        .filter(l => u.role !== 'MR' || l.employeeId === u.id)
        .filter(l => !q.employeeId || l.employeeId === String(q.employeeId))
        .map(l => l.employeeId),
    ]);
    let totalLeaveDays = 0;
    for (const employeeId of leaveEmployeeIds) {
      const leaveDays = approvedLeaveDaysIn(this.store, employeeId, from, to);
      totalLeaveDays += leaveDays;
      const r = byEmployee.get(employeeId) ?? { employeeId, days: 0, late: 0, earlyDeparture: 0, autoClosed: 0, leaveDays: 0 };
      r.leaveDays = leaveDays;
      byEmployee.set(employeeId, r);
    }
    // FULL-CHECK fix: employees whose approved leave falls outside the
    // window produced all-zero rows, so every date range looked the same.
    const rows = [...byEmployee.values()].filter(r => r.days > 0 || r.leaveDays > 0);
    return { totalDays: all.length, totalLeaveDays, late: all.filter(a => a.late).length, earlyDeparture: all.filter(a => a.earlyDeparture).length, autoClosed: all.filter(a => a.autoClosed).length, byEmployee: rows };
  }
  @Get('plan-compliance') planCompliance(@CurrentUser() u: User, @Query() q: Record<string, unknown>) {
    const month = String(q.month ?? new Date().toISOString().slice(0, 7));
    let plans = [...this.store.tourPlans.values()].filter(p => this.scope.sameCompany(u, p.companyId) && p.month === month);
    if (u.role === 'MR') plans = plans.filter(p => p.employeeId === u.id);
    if (q.employeeId) plans = plans.filter(p => p.employeeId === String(q.employeeId));
    const rows = plans.map(p => {
      const entries = [...this.store.tourPlanEntries.values()].filter(e => e.planId === p.id);
      const visits = this.scopedVisits(u, { from: `${month}-01`, to: `${month}-31` }).filter(v => v.employeeId === p.employeeId);
      const planned = entries.length;
      const completed = entries.filter(e => e.status === 'COMPLETED').length;
      // Planned visits on approved leave days are not missed and do
      // not drag compliance down.
      const leaveEntries = entries.filter(e => isOnApprovedLeave(this.store, p.employeeId, e.date));
      const missed = entries.filter(e => e.status === 'MISSED' && !isOnApprovedLeave(this.store, p.employeeId, e.date)).length;
      const unplanned = visits.filter(v => !v.planEntryId).length;
      const effectivePlanned = planned - leaveEntries.length;
      const leaveDays = approvedLeaveDaysIn(this.store, p.employeeId, `${month}-01`, `${month}-31`);
      return { employeeId: p.employeeId, month, planned, plannedOnLeave: leaveEntries.length, leaveDays, completed, missed, unplanned, onTime: visits.filter(v => v.verdict === 'VERIFIED').length, compliancePct: effectivePlanned > 0 ? Math.round((completed / effectivePlanned) * 100) : 100 };
    });
    return { month, rows };
  }
  @Get('visits') visits(@CurrentUser() u: User, @Query() q: Record<string, unknown>) {
    const all = this.scopedVisits(u, q);
    const byStatus = new Map<string, number>();
    for (const v of all) byStatus.set(v.status, (byStatus.get(v.status) ?? 0) + 1);
    const byDoctor = new Map<string, number>();
    for (const v of all) byDoctor.set(v.doctorId, (byDoctor.get(v.doctorId) ?? 0) + 1);
    return { total: all.length, byStatus: Object.fromEntries(byStatus), byDoctor: Object.fromEntries(byDoctor), verified: all.filter(v => v.verdict === 'VERIFIED').length, flagged: all.filter(v => v.verdict === 'FLAGGED').length, rejected: all.filter(v => v.verdict === 'REJECTED').length };
  }
  @Get('flagged') flagged(@CurrentUser() u: User, @Query() q: Record<string, unknown>) {
    const all = this.scopedVisits(u, q).filter(v => v.verdict === 'FLAGGED' || v.verdict === 'REJECTED');
    return all.map(v => ({ id: v.id, employeeId: v.employeeId, doctorId: v.doctorId, clinicId: v.clinicId, startTime: v.startTime, verdict: v.verdict, reasons: v.reasons, distanceM: v.distanceM, accuracyM: v.accuracyM, reviewRequested: v.reviewRequested }));
  }
}
