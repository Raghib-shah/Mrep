import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { Store } from '../store/store';
import { JwtAuthGuard, Roles, RolesGuard } from '../common/guards';
import { CurrentUser } from '../common/auth-context';
import { badRequest, forbidden, notFound, paginate, parsePage, requireFields } from '../common/errors';
import { PolicyService } from '../policy/policy.service';
import { ScopeService } from '../common/scope';
import type { Company, User } from '../store/types';
import { NotificationsService } from '../notifications/notifications.service';

@Controller('companies')
@UseGuards(JwtAuthGuard, RolesGuard)
export class CompaniesController {
  constructor(private store: Store, private policy: PolicyService, private scope: ScopeService, private notifications: NotificationsService) {}
  private getCompany(id: string): Company { const c = this.store.companies.get(id); if (!c) throw notFound('Company not found'); return c; }

  @Post() @Roles('SUPER_ADMIN') create(@CurrentUser() u: User, @Body() b: Record<string, unknown>) {
    requireFields(b, ['name', 'country', 'industry']);
    const c: Company = { id: this.store.id(), name: String(b.name), legalName: b.legalName ? String(b.legalName) : undefined, country: String(b.country), timezone: String(b.timezone ?? 'Asia/Karachi'), address: b.address ? String(b.address) : undefined, industry: String(b.industry), plan: String(b.plan ?? 'GROWTH'), userLimit: Number(b.userLimit ?? 50), status: 'ACTIVE', createdAt: this.store.now(), updatedAt: this.store.now() };
    this.store.companies.set(c.id, c);
    this.policy.create(c.id, {}, u.id); // v1 policy from defaults
    this.store.audit(null, u.id, u.role, 'COMPANY_CREATED', 'Company', c.id, null, c.name);
    return c;
  }
  @Get() list(@CurrentUser() u: User, @Query() q: Record<string, unknown>) {
    const all = [...this.store.companies.values()].filter(c => u.role === 'SUPER_ADMIN' || c.id === u.companyId);
    return paginate(all, parsePage(q).page, parsePage(q).limit);
  }
  @Get(':id') get(@CurrentUser() u: User, @Param('id') id: string) {
    this.scope.requireSameCompany(u, id); return this.getCompany(id);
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
