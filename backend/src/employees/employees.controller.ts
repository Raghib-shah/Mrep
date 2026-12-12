import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { Store } from '../store/store';
import { JwtAuthGuard, Roles, RolesGuard } from '../common/guards';
import { CurrentUser } from '../common/auth-context';
import { badRequest, conflict, forbidden, notFound, paginate, parsePage, requireFields } from '../common/errors';
import { ScopeService } from '../common/scope';
import { AuthService } from '../auth/auth.service';
import { NotificationsService } from '../notifications/notifications.service';
import type { EmployeeRequest, User } from '../store/types';

@Controller('employees')
@UseGuards(JwtAuthGuard, RolesGuard)
export class EmployeesController {
  constructor(private store: Store, private scope: ScopeService, private auth: AuthService, private notifications: NotificationsService) {}

  @Post('requests') @Roles('COMPANY_ADMIN', 'MD', 'GM', 'RSM', 'ASM') request(@CurrentUser() u: User, @Body() b: Record<string, unknown>) {
    requireFields(b, ['name', 'phone', 'role', 'joiningDate']);
    if (!u.companyId) throw badRequest('Requester has no company');
    const role = String(b.role);
    if (!['MD', 'GM', 'RSM', 'ASM', 'MR', 'COMPANY_ADMIN'].includes(role)) throw badRequest(`Invalid role '${role}'`);
    const r: EmployeeRequest = { id: this.store.id(), companyId: u.companyId, name: String(b.name), phone: String(b.phone), role: role as EmployeeRequest['role'], territory: b.territory ? String(b.territory) : undefined, region: b.region ? String(b.region) : undefined, managerId: b.managerId ? String(b.managerId) : u.id, joiningDate: String(b.joiningDate), dutySchedule: b.dutySchedule ? String(b.dutySchedule) : undefined, status: 'PENDING', requestedBy: u.id, createdAt: this.store.now(), updatedAt: this.store.now() };
    this.store.employeeRequests.set(r.id, r);
    this.store.audit(u.companyId, u.id, u.role, 'JOINER_REQUESTED', 'EmployeeRequest', r.id, null, r.name);
    this.notifications.notifyManagers(u.companyId, u.id, 'New joiner request', `${r.name} (${r.role}) requested by ${u.name}.`, 'JOINER');
    return r;
  }
  @Get('requests') listRequests(@CurrentUser() u: User, @Query() q: Record<string, unknown>) {
    const all = [...this.store.employeeRequests.values()].filter(r => this.scope.sameCompany(u, r.companyId) && (u.role === 'MR' ? r.requestedBy === u.id : true));
    return paginate(all, parsePage(q).page, parsePage(q).limit);
  }
  private getRequest(id: string): EmployeeRequest { const r = this.store.employeeRequests.get(id); if (!r) throw notFound('Employee request not found'); return r; }

  @Post('requests/:id/approve') @Roles('COMPANY_ADMIN', 'MD', 'SUPER_ADMIN') async approve(@CurrentUser() u: User, @Param('id') id: string) {
    const r = this.getRequest(id);
    this.scope.requireSameCompany(u, r.companyId);
    if (r.status !== 'PENDING') throw conflict(`Request is already ${r.status}`);
    // ROL-3 self-approval ban
    this.scope.requireNotSelf(u, r.requestedBy, 'joiner request');
    if (u.companyId) {
      const company = this.store.companies.get(u.companyId);
      const count = this.store.usersInCompany(u.companyId).filter(x => x.state !== 'ARCHIVED').length;
      if (company && count >= company.userLimit) throw conflict(`Plan user limit reached (${company.userLimit} users). Upgrade the plan before approving.`);
    }
    const base = r.name.toLowerCase().replace(/[^a-z]+/g, '.').replace(/^\.|\.$/g, '');
    const prefix = r.role === 'MR' ? 'mr' : r.role === 'ASM' ? 'asm' : r.role.toLowerCase();
    let loginId = `${prefix}.${base.split('.').pop()}`;
    if (this.store.userByLogin(loginId)) loginId = `${loginId}.${r.id.slice(0, 4)}`;
    const temp = this.auth.generateTempPassword();
    const user = await this.auth.createUser({ companyId: r.companyId, loginId, name: r.name, role: r.role, phone: r.phone, territory: r.territory, region: r.region, managerId: r.managerId, state: 'SCHEDULED', joiningDate: r.joiningDate }, temp);
    // Temp password: 48h single-use, stored hashed (ACC-3)
    user.tempPasswordHash = await this.auth.hash(temp);
    user.tempPasswordExpiresAt = new Date(Date.now() + 48 * 3600000).toISOString();
    user.tempPasswordUsed = false; user.mustChangePassword = true;
    r.status = 'APPROVED'; r.decidedBy = u.id; r.loginId = loginId; r.updatedAt = this.store.now();
    this.store.audit(r.companyId, u.id, u.role, 'JOINER_APPROVED', 'EmployeeRequest', r.id, 'PENDING', 'APPROVED');
    this.notifications.create(r.companyId, user.id, 'Welcome to M-REP', `Your login ID is ${loginId}. Use the temporary password given by your manager and change it on first login.`, 'ACCOUNT');
    // The temp password is returned ONCE to the approver (manager hands it over, ACC-4). It is never logged or stored in audit.
    return { request: r, user: this.auth.publicUser(user), loginId, tempPassword: temp, tempPasswordExpiresInHours: 48 };
  }
  @Post('requests/:id/reject') @Roles('COMPANY_ADMIN', 'MD', 'SUPER_ADMIN') reject(@CurrentUser() u: User, @Param('id') id: string, @Body() b: Record<string, unknown>) {
    const r = this.getRequest(id);
    this.scope.requireSameCompany(u, r.companyId);
    if (r.status !== 'PENDING') throw conflict(`Request is already ${r.status}`);
    this.scope.requireNotSelf(u, r.requestedBy, 'joiner request');
    requireFields(b, ['reason']);
    r.status = 'REJECTED'; r.decidedBy = u.id; r.decisionReason = String(b.reason); r.updatedAt = this.store.now();
    this.store.audit(r.companyId, u.id, u.role, 'JOINER_REJECTED', 'EmployeeRequest', r.id, 'PENDING', 'REJECTED');
    return r;
  }
  @Get() list(@CurrentUser() u: User, @Query() q: Record<string, unknown>) {
    const all = this.store.usersInCompany(u.companyId ?? '').filter(e => u.role === 'SUPER_ADMIN' || this.scope.canSeeEmployee(u, e) || u.id === e.id);
    const filtered = q.role ? all.filter(e => e.role === String(q.role)) : all;
    // SECURITY-AUDIT fix: the list previously returned raw user records
    // including passwordHash (bcrypt) and tempPasswordHash for every
    // employee in scope — offline-crackable, and the demo passwords are
    // weak. Strip hashes exactly like GET /employees/:id does.
    return paginate(filtered.map(e => this.auth.publicUser(e)), parsePage(q).page, parsePage(q).limit);
  }
  @Get(':id') get(@CurrentUser() u: User, @Param('id') id: string) {
    const e = this.store.users.get(id); if (!e) throw notFound('Employee not found');
    this.scope.requireCanSeeEmployee(u, e);
    return this.auth.publicUser(e);
  }
  @Post(':id/suspend') @Roles('COMPANY_ADMIN', 'MD', 'GM', 'RSM', 'ASM') suspend(@CurrentUser() u: User, @Param('id') id: string, @Body() b: Record<string, unknown>) {
    const e = this.store.users.get(id); if (!e) throw notFound('Employee not found');
    this.scope.requireSameCompany(u, e.companyId);
    this.scope.requireNotSelf(u, e.id, 'suspension');
    requireFields(b, ['reason']);
    const old = e.state; e.state = 'SUSPENDED'; e.updatedAt = this.store.now();
    for (const t of this.store.refreshTokens.values()) if (t.userId === e.id) t.revoked = true; // sessions revoked at once (ACC-18)
    this.store.audit(e.companyId, u.id, u.role, 'EMPLOYEE_SUSPENDED', 'User', e.id, old, 'SUSPENDED');
    this.notifications.notifyManagers(e.companyId ?? '', u.id, 'Employee suspended', `${e.name} was suspended by ${u.name}: ${String(b.reason)}`, 'SUSPENSION');
    return this.auth.publicUser(e);
  }
  @Post(':id/exit-request') @Roles('COMPANY_ADMIN', 'MD', 'GM', 'RSM', 'ASM') exitRequest(@CurrentUser() u: User, @Param('id') id: string, @Body() b: Record<string, unknown>) {
    const e = this.store.users.get(id); if (!e) throw notFound('Employee not found');
    this.scope.requireSameCompany(u, e.companyId);
    this.scope.requireNotSelf(u, e.id, 'exit request');
    requireFields(b, ['reason', 'lastWorkingDay']);
    const old = e.state; e.state = 'EXIT_REQUESTED'; e.updatedAt = this.store.now();
    this.store.audit(e.companyId, u.id, u.role, 'EXIT_REQUESTED', 'User', e.id, old, 'EXIT_REQUESTED');
    return { employee: this.auth.publicUser(e), exitChecklist: ['Reassign doctors and territory', 'Reassign future tour-plan visits', 'Close or reassign pending DCRs and requests', 'Record return of company items'] };
  }
  @Post(':id/exit-approve') @Roles('COMPANY_ADMIN', 'SUPER_ADMIN') exitApprove(@CurrentUser() u: User, @Param('id') id: string) {
    const e = this.store.users.get(id); if (!e) throw notFound('Employee not found');
    // Company Admin exit is approved by Super Admin (ACC-13)
    if (e.role === 'COMPANY_ADMIN' && u.role !== 'SUPER_ADMIN') throw forbidden('A Company Admin exit must be approved by Super Admin');
    this.scope.requireSameCompany(u, e.companyId);
    this.scope.requireNotSelf(u, e.id, 'exit');
    if (e.state !== 'EXIT_REQUESTED') throw conflict(`Employee is not in EXIT_REQUESTED state (current: ${e.state})`);
    const old = e.state; e.state = 'EXIT_APPROVED'; e.updatedAt = this.store.now();
    for (const t of this.store.refreshTokens.values()) if (t.userId === e.id) t.revoked = true;
    for (const d of this.store.devices.values()) if (d.userId === e.id && d.status === 'APPROVED') d.status = 'BLOCKED';
    this.store.audit(e.companyId, u.id, u.role, 'EXIT_APPROVED', 'User', e.id, old, 'EXIT_APPROVED');
    return this.auth.publicUser(e);
  }
  // FULL-CHECK fix: there was no way to reject an exit request — the
  // employee stayed in EXIT_REQUESTED forever. Rejecting restores the
  // account to ACTIVE (history/audit kept).
  @Post(':id/exit-reject') @Roles('COMPANY_ADMIN', 'SUPER_ADMIN') exitReject(@CurrentUser() u: User, @Param('id') id: string, @Body() b: Record<string, unknown>) {
    const e = this.store.users.get(id); if (!e) throw notFound('Employee not found');
    if (e.role === 'COMPANY_ADMIN' && u.role !== 'SUPER_ADMIN') throw forbidden('A Company Admin exit must be decided by Super Admin');
    this.scope.requireSameCompany(u, e.companyId);
    this.scope.requireNotSelf(u, e.id, 'exit');
    if (e.state !== 'EXIT_REQUESTED') throw conflict(`Employee is not in EXIT_REQUESTED state (current: ${e.state})`);
    requireFields(b, ['reason']);
    const old = e.state; e.state = 'ACTIVE'; e.updatedAt = this.store.now();
    this.store.audit(e.companyId, u.id, u.role, 'EXIT_REJECTED', 'User', e.id, old, `ACTIVE: ${String(b.reason)}`);
    this.notifications.notifyManagers(e.companyId ?? '', u.id, 'Exit request rejected', `Exit request for ${e.name} was rejected: ${String(b.reason)}`, 'EXIT');
    return this.auth.publicUser(e);
  }
  @Post(':id/issue-temp-password') @Roles('COMPANY_ADMIN', 'MD', 'GM', 'RSM', 'ASM') async issueTemp(@CurrentUser() u: User, @Param('id') id: string) {
    const e = this.store.users.get(id); if (!e) throw notFound('Employee not found');
    this.scope.requireSameCompany(u, e.companyId);
    const temp = await this.auth.issueTempPassword(e, u);
    return { loginId: e.loginId, tempPassword: temp, expiresInHours: 48 };
  }
}
