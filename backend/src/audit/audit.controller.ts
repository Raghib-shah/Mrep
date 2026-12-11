import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { Store } from '../store/store';
import { JwtAuthGuard, Roles, RolesGuard } from '../common/guards';
import { CurrentUser } from '../common/auth-context';
import { paginate, parsePage } from '../common/errors';
import type { User } from '../store/types';

@Controller('audit-logs')
@UseGuards(JwtAuthGuard, RolesGuard)
export class AuditController {
  constructor(private store: Store) {}
  @Get() @Roles('SUPER_ADMIN', 'COMPANY_ADMIN', 'MD', 'GM', 'RSM') list(@CurrentUser() u: User, @Query() q: Record<string, unknown>) {
    let all = [...this.store.auditLogs];
    if (u.role !== 'SUPER_ADMIN') all = all.filter(a => a.companyId === u.companyId);
    if (q.companyId) all = all.filter(a => a.companyId === String(q.companyId));
    if (q.from) all = all.filter(a => a.createdAt.slice(0, 10) >= String(q.from));
    if (q.to) all = all.filter(a => a.createdAt.slice(0, 10) <= String(q.to));
    if (q.actorId) all = all.filter(a => a.actorId === String(q.actorId));
    if (q.action) all = all.filter(a => a.action === String(q.action));
    all.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return paginate(all, parsePage(q).page, parsePage(q).limit);
  }
}
