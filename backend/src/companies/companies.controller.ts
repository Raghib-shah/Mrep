import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { Store } from '../store/store';
import { JwtAuthGuard, Roles, RolesGuard } from '../common/guards';
import { CurrentUser } from '../common/auth-context';
import { badRequest, conflict, forbidden, notFound, paginate, parsePage, requireFields } from '../common/errors';
import { PolicyService } from '../policy/policy.service';
import { ScopeService } from '../common/scope';
import type { Company, User } from '../store/types';
import { NotificationsService } from '../notifications/notifications.service';
import { AuthService } from '../auth/auth.service';

@Controller('companies')
@UseGuards(JwtAuthGuard, RolesGuard)
export class CompaniesController {
  constructor(private store: Store, private policy: PolicyService, private scope: ScopeService, private notifications: NotificationsService, private auth: AuthService) {}
  private getCompany(id: string): Company { const c = this.store.companies.get(id); if (!c) throw notFound('Company not found'); return c; }
  // FULL-CHECK fix: the web Companies table showed "0 / 50 users" and a
  // blank admin for every tenant because the API never returned them.
  private enrich(c: Company) {
    const users = this.store.usersInCompany(c.id).filter(x => x.state !== 'ARCHIVED');
    const admin = users.find(x => x.role === 'COMPANY_ADMIN');
    return { ...c, users: users.length, adminName: admin?.name ?? '', adminLoginId: admin?.loginId ?? '' };
  }

  @Post() @Roles('SUPER_ADMIN') async create(@CurrentUser() u: User, @Body() b: Record<string, unknown>) {
    requireFields(b, ['name', 'country', 'industry']);
    // FULL-CHECK fix: creating a company used to create an empty tenant
    // nobody could ever log into — the joiner flow needs a manager who
    // already belongs to the company, and Super Admin has no company.
    // The first Company Admin is now created with the company (admin
    // name/phone required) and handed a one-time temporary password,
    // returned once to the Super Admin (ACC-4 pattern, never logged).
    const admin = (b.admin && typeof b.admin === 'object' ? b.admin : {}) as Record<string, unknown>;
    if (!admin.name || !admin.phone) throw badRequest("admin.name and admin.phone are required — a new company needs its first Company Admin");
    const base = String(admin.name).toLowerCase().replace(/[^a-z]+/g, '.').replace(/^\.|\.$/g, '');
    let loginId = admin.loginId ? String(admin.loginId) : `admin.${base.split('.').pop()}`;
    if (this.store.userByLogin(loginId)) {
      if (admin.loginId) throw conflict(`loginId '${loginId}' already exists`);
      loginId = `${loginId}.${Math.random().toString(36).slice(2, 6)}`;
    }
    const c: Company = { id: this.store.id(), name: String(b.name), legalName: b.legalName ? String(b.legalName) : undefined, country: String(b.country), timezone: String(b.timezone ?? 'Asia/Karachi'), address: b.address ? String(b.address) : undefined, industry: String(b.industry), plan: String(b.plan ?? 'GROWTH'), userLimit: Number(b.userLimit ?? 50), status: 'ACTIVE', createdAt: this.store.now(), updatedAt: this.store.now() };
    this.store.companies.set(c.id, c);
    this.policy.create(c.id, {}, u.id); // v1 policy from defaults
    const temp = this.auth.generateTempPassword();
    const adminUser = await this.auth.createUser({ companyId: c.id, loginId, name: String(admin.name), role: 'COMPANY_ADMIN', phone: String(admin.phone), state: 'ACCOUNT_CREATED' }, temp);
    adminUser.tempPasswordHash = await this.auth.hash(temp);
    adminUser.tempPasswordExpiresAt = new Date(Date.now() + 48 * 3600000).toISOString();
    adminUser.tempPasswordUsed = false; adminUser.mustChangePassword = true;
    this.store.audit(null, u.id, u.role, 'COMPANY_CREATED', 'Company', c.id, null, c.name);
    this.store.audit(c.id, u.id, u.role, 'COMPANY_ADMIN_CREATED', 'User', adminUser.id, null, loginId);
    return { ...this.enrich(c), admin: { id: adminUser.id, name: adminUser.name, loginId, tempPassword: temp, tempPasswordExpiresInHours: 48 } };
  }
  @Get() list(@CurrentUser() u: User, @Query() q: Record<string, unknown>) {
    const all = [...this.store.companies.values()].filter(c => u.role === 'SUPER_ADMIN' || c.id === u.companyId).map(c => this.enrich(c));
    return paginate(all, parsePage(q).page, parsePage(q).limit);
  }
  @Get(':id') get(@CurrentUser() u: User, @Param('id') id: string) {
    this.scope.requireSameCompany(u, id); return this.enrich(this.getCompany(id));
  }
  @Patch(':id') @Roles('SUPER_ADMIN', 'COMPANY_ADMIN') patch(@CurrentUser() u: User, @Param('id') id: string, @Body() b: Record<string, unknown>) {
    this.scope.requireSameCompany(u, id);
    const c = this.getCompany(id);
    if (u.role === 'COMPANY_ADMIN' && (b.plan !== undefined || b.userLimit !== undefined)) throw forbidden('Only Super Admin can change plan or user limit');
    const old = JSON.stringify(c);
    for (const k of ['name', 'legalName', 'country', 'timezone', 'address', 'industry'] as const) if (b[k] !== undefined) (c as unknown as Record<string, unknown>)[k] = b[k];
    c.updatedAt = this.store.now();
    this.store.audit(c.id, u.id, u.role, 'COMPANY_UPDATED', 'Company', c.id, old, JSON.stringify(c));
    return c;
  }
  @Post(':id/suspend') @Roles('SUPER_ADMIN') suspend(@CurrentUser() u: User, @Param('id') id: string) {
    const c = this.getCompany(id); c.status = 'SUSPENDED'; c.updatedAt = this.store.now();
    this.store.audit(c.id, u.id, u.role, 'COMPANY_SUSPENDED', 'Company', c.id);
    this.notifications.notifyManagers(c.id, undefined, 'Company suspended', `${c.name} has been suspended by Super Admin.`, 'COMPANY');
    return c;
  }
  @Post(':id/reactivate') @Roles('SUPER_ADMIN') reactivate(@CurrentUser() u: User, @Param('id') id: string) {
    const c = this.getCompany(id); c.status = 'ACTIVE'; c.updatedAt = this.store.now();
    this.store.audit(c.id, u.id, u.role, 'COMPANY_REACTIVATED', 'Company', c.id);
    return c;
  }
  @Get(':id/policies') policies(@CurrentUser() u: User, @Param('id') id: string) {
    this.scope.requireSameCompany(u, id); return this.policy.getVersions(id);
  }
  @Post(':id/policies') @Roles('SUPER_ADMIN', 'COMPANY_ADMIN') createPolicy(@CurrentUser() u: User, @Param('id') id: string, @Body() b: Record<string, unknown>) {
    this.scope.requireSameCompany(u, id);
    if (!b.settings || typeof b.settings !== 'object') throw badRequest('settings object is required');
    const rec = this.policy.create(id, b.settings as never, u.id);
    this.notifications.notifyManagers(id, u.id, 'Policy updated', `Policy v${rec.version} is now in effect.`, 'POLICY');
    return rec;
  }
}
