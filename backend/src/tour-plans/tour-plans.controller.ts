import { Body, Controller, Delete, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { Store } from '../store/store';
import { JwtAuthGuard, Roles, RolesGuard } from '../common/guards';
import { CurrentUser } from '../common/auth-context';
import { badRequest, conflict, forbidden, notFound, paginate, parsePage, requireFields } from '../common/errors';
import { ScopeService } from '../common/scope';
import { PolicyService } from '../policy/policy.service';
import { NotificationsService } from '../notifications/notifications.service';
import type { TourPlan, TourPlanEntry, User } from '../store/types';
import { approvedLeaveOn } from '../common/leave';

@Controller('tour-plans')
@UseGuards(JwtAuthGuard, RolesGuard)
export class TourPlansController {
  constructor(private store: Store, private scope: ScopeService, private policy: PolicyService, private notifications: NotificationsService) {}
  private getPlan(id: string): TourPlan { const p = this.store.tourPlans.get(id); if (!p) throw notFound('Tour plan not found'); return p; }
  private canEdit(u: User, plan: TourPlan): void {
    this.scope.requireSameCompany(u, plan.companyId);
    if (u.role === 'MR' && plan.employeeId !== u.id) throw forbidden('MRs can only view their own plan');
    if (u.role === 'MR') throw forbidden('MRs cannot edit a tour plan directly; submit a change request to your manager');
  }
  @Get() list(@CurrentUser() u: User, @Query() q: Record<string, unknown>) {
    let all = [...this.store.tourPlans.values()].filter(p => this.scope.sameCompany(u, p.companyId));
    if (q.employeeId) all = all.filter(p => p.employeeId === String(q.employeeId));
    if (q.month) all = all.filter(p => p.month === String(q.month));
    if (u.role === 'MR') all = all.filter(p => p.employeeId === u.id);
    return paginate(all, parsePage(q).page, parsePage(q).limit);
  }
  @Post() @Roles('COMPANY_ADMIN', 'MD', 'GM', 'RSM', 'ASM', 'MR') create(@CurrentUser() u: User, @Body() b: Record<string, unknown>) {
    requireFields(b, ['employeeId', 'month']);
    if (!u.companyId) throw badRequest('No company');
    const emp = this.store.users.get(String(b.employeeId)); if (!emp) throw notFound('Employee not found');
    this.scope.requireSameCompany(u, emp.companyId);
    if (u.role === 'MR' && emp.id !== u.id) throw forbidden('MRs can only propose their own plan');
    const dup = [...this.store.tourPlans.values()].find(p => p.employeeId === emp.id && p.month === String(b.month));
    if (dup) throw conflict(`A tour plan already exists for ${emp.name} in ${String(b.month)}`);
    const p: TourPlan = { id: this.store.id(), companyId: u.companyId, employeeId: emp.id, month: String(b.month), status: u.role === 'MR' ? 'DRAFT' : 'DRAFT', createdBy: u.id, createdAt: this.store.now(), updatedAt: this.store.now() };
    this.store.tourPlans.set(p.id, p);
    this.store.audit(u.companyId, u.id, u.role, 'TOUR_PLAN_CREATED', 'TourPlan', p.id);
    return p;
  }
  @Patch(':id') patch(@CurrentUser() u: User, @Param('id') id: string, @Body() b: Record<string, unknown>) {
    const p = this.getPlan(id); this.canEdit(u, p);
    const old = JSON.stringify(p);
    if (b.status) p.status = String(b.status) as TourPlan['status'];
    p.updatedAt = this.store.now();
    this.store.planChanges.set(this.store.id(), { id: this.store.id(), companyId: p.companyId, planId: p.id, entryId: null, changedBy: u.id, oldValue: old, newValue: JSON.stringify(p), createdAt: this.store.now() });
    return p;
  }
  @Post(':id/submit') submit(@CurrentUser() u: User, @Param('id') id: string) {
    const p = this.getPlan(id);
    // SECURITY-AUDIT fix: submit had no tenant check — a user of another
    // company could submit someone else's plan.
    this.scope.requireSameCompany(u, p.companyId);
    if (u.role === 'MR' && p.employeeId !== u.id) throw forbidden('Not your plan');
    if (p.status !== 'DRAFT') throw conflict(`Plan is ${p.status}`);
    p.status = 'SUBMITTED'; p.updatedAt = this.store.now();
    this.store.audit(p.companyId, u.id, u.role, 'TOUR_PLAN_SUBMITTED', 'TourPlan', p.id);
    this.notifications.notifyManagers(p.companyId, u.id, 'Tour plan submitted', `Tour plan for ${p.month} awaits approval.`, 'TOUR_PLAN');
    return p;
  }
  @Post(':id/approve') @Roles('COMPANY_ADMIN', 'MD', 'GM', 'RSM', 'ASM') approve(@CurrentUser() u: User, @Param('id') id: string) {
    const p = this.getPlan(id); this.scope.requireSameCompany(u, p.companyId);
    if (p.status !== 'SUBMITTED' && p.status !== 'DRAFT') throw conflict(`Plan is ${p.status}`);
    p.status = 'APPROVED'; p.updatedAt = this.store.now();
    this.store.audit(p.companyId, u.id, u.role, 'TOUR_PLAN_APPROVED', 'TourPlan', p.id);
    this.notifications.create(p.companyId, p.employeeId, 'Tour plan approved', `Your ${p.month} tour plan is approved.`, 'TOUR_PLAN');
    return p;
  }
  @Post(':id/copy-previous') @Roles('COMPANY_ADMIN', 'MD', 'GM', 'RSM', 'ASM') copyPrevious(@CurrentUser() u: User, @Param('id') id: string, @Body() b: Record<string, unknown>) {
    // Copies entries from the previous month's plan into this plan (TPL-1).
    const target = this.getPlan(id); this.scope.requireSameCompany(u, target.companyId);
    const [y, m] = target.month.split('-').map(Number);
    const prev = new Date(Date.UTC(y, m - 2, 1)); const prevMonth = `${prev.getUTCFullYear()}-${String(prev.getUTCMonth() + 1).padStart(2, '0')}`;
    const prevPlan = [...this.store.tourPlans.values()].find(p => p.employeeId === target.employeeId && p.month === prevMonth);
    if (!prevPlan) throw notFound(`No tour plan found for previous month ${prevMonth}`);
    const entries = [...this.store.tourPlanEntries.values()].filter(e => e.planId === prevPlan.id);
    let copied = 0;
    for (const e of entries) {
      const day = e.date.slice(8, 10);
      const newDate = `${target.month}-${day}`;
      const ne: TourPlanEntry = { ...e, id: this.store.id(), planId: target.id, date: newDate, status: 'PLANNED', createdAt: this.store.now(), updatedAt: this.store.now() };
      this.store.tourPlanEntries.set(ne.id, ne); copied++;
    }
    this.store.audit(target.companyId, u.id, u.role, 'TOUR_PLAN_COPIED', 'TourPlan', target.id, prevPlan.id, `${copied} entries from ${prevMonth}`);
    return { plan: target, copiedFrom: prevMonth, copied };
  }
  @Get(':id/entries') entries(@CurrentUser() u: User, @Param('id') id: string) {
    const p = this.getPlan(id); this.scope.requireSameCompany(u, p.companyId);
    if (u.role === 'MR' && p.employeeId !== u.id) throw forbidden('Not your plan');
    return [...this.store.tourPlanEntries.values()]
      .filter(e => e.planId === id)
      .sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime))
      .map(e => {
        const leave = approvedLeaveOn(this.store, p.employeeId, e.date);
        return { ...e, onLeave: !!leave, leaveType: leave?.type ?? null };
      });
  }
  @Post(':id/entries') addEntry(@CurrentUser() u: User, @Param('id') id: string, @Body() b: Record<string, unknown>) {
    const p = this.getPlan(id); this.canEdit(u, p);
    requireFields(b, ['date', 'startTime', 'endTime', 'doctorId', 'clinicId']);
    const clinic = this.store.clinics.get(String(b.clinicId));
    if (!clinic || clinic.status !== 'APPROVED') throw badRequest('Only an approved clinic can appear in a tour plan'); // SRS 7.3(5)
    const warnings: string[] = [];
    const { settings } = this.policy.effective(p.companyId);
    if (!this.policy.isWorkingDay(settings, `${String(b.date)}T12:00:00Z`)) warnings.push('Date falls on a non-working day');
    const clash = [...this.store.tourPlanEntries.values()].find(e => e.planId === id && e.date === String(b.date) && e.startTime < String(b.endTime) && String(b.startTime) < e.endTime);
    if (clash) warnings.push('MR is in two places at once: overlapping entry exists');
    const e: TourPlanEntry = { id: this.store.id(), companyId: p.companyId, planId: id, date: String(b.date), startTime: String(b.startTime), endTime: String(b.endTime), doctorId: String(b.doctorId), clinicId: String(b.clinicId), purpose: b.purpose ? String(b.purpose) : undefined, priority: (b.priority ? String(b.priority) : 'B') as TourPlanEntry['priority'], status: 'PLANNED', createdAt: this.store.now(), updatedAt: this.store.now() };
    this.store.tourPlanEntries.set(e.id, e);
    this.store.audit(p.companyId, u.id, u.role, 'TOUR_PLAN_ENTRY_ADDED', 'TourPlanEntry', e.id);
    return { entry: e, warnings };
  }
  @Patch('entries/:entryId') patchEntry(@CurrentUser() u: User, @Param('entryId') entryId: string, @Body() b: Record<string, unknown>) {
    const e = this.store.tourPlanEntries.get(entryId); if (!e) throw notFound('Tour plan entry not found');
    const p = this.getPlan(e.planId); this.canEdit(u, p);
    const old = JSON.stringify(e);
    for (const k of ['date', 'startTime', 'endTime', 'doctorId', 'clinicId', 'purpose', 'priority', 'status'] as const) if (b[k] !== undefined) (e as unknown as Record<string, unknown>)[k] = b[k];
    e.updatedAt = this.store.now();
    this.store.planChanges.set(this.store.id(), { id: this.store.id(), companyId: p.companyId, planId: p.id, entryId: e.id, changedBy: u.id, oldValue: old, newValue: JSON.stringify(e), createdAt: this.store.now() }); // TPL-5 change history
    this.notifications.create(p.companyId, p.employeeId, 'Tour plan changed', `An entry on ${e.date} was changed by ${u.name}.`, 'TOUR_PLAN');
    return e;
  }
  @Delete('entries/:entryId') deleteEntry(@CurrentUser() u: User, @Param('entryId') entryId: string) {
    const e = this.store.tourPlanEntries.get(entryId); if (!e) throw notFound('Tour plan entry not found');
    const p = this.getPlan(e.planId); this.canEdit(u, p);
    this.store.tourPlanEntries.delete(entryId);
    this.store.audit(p.companyId, u.id, u.role, 'TOUR_PLAN_ENTRY_DELETED', 'TourPlanEntry', entryId);
    return { ok: true };
  }
  @Get(':id/changes') changes(@CurrentUser() u: User, @Param('id') id: string) {
    const p = this.getPlan(id); this.scope.requireSameCompany(u, p.companyId);
    return [...this.store.planChanges.values()].filter(c => c.planId === id).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
}
