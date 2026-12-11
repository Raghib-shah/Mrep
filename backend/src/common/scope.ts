import { Injectable } from '@nestjs/common';
import { Store } from '../store/store';
import type { Role, User } from '../store/types';
import { forbidden } from './errors';

export const MANAGER_ROLES: Role[] = ['COMPANY_ADMIN', 'MD', 'GM', 'RSM', 'ASM'];
export const APPROVER_ROLES: Role[] = ['SUPER_ADMIN', 'COMPANY_ADMIN', 'MD', 'GM', 'RSM', 'ASM'];

/** Scope resolution (ROL-1..ROL-4): same company + self / downline / assigned
 *  territory. Super Admin is above tenants. MR sees only self. */
@Injectable()
export class ScopeService {
  constructor(private store: Store) {}
  sameCompany(viewer: User, companyId: string | null): boolean {
    return viewer.role === 'SUPER_ADMIN' || viewer.companyId === companyId;
  }
  requireSameCompany(viewer: User, companyId: string | null): void {
    if (!this.sameCompany(viewer, companyId)) throw forbidden('Outside your company scope');
  }
  canSeeEmployee(viewer: User, employee: User): boolean {
    if (viewer.role === 'SUPER_ADMIN') return true;
    if (viewer.companyId !== employee.companyId) return false;
    if (viewer.id === employee.id) return true;
    if (viewer.role === 'MR') return false;
    if (MANAGER_ROLES.includes(viewer.role)) {
      if (this.store.downlineIds(viewer.id).has(employee.id)) return true;
      if (viewer.territory && employee.territory === viewer.territory) return true;
      if (viewer.role === 'COMPANY_ADMIN' || viewer.role === 'MD') return true; // company-wide
      if (viewer.role === 'GM' && viewer.region && employee.region === viewer.region) return true;
    }
    return false;
  }
  requireCanSeeEmployee(viewer: User, employee: User): void {
    if (!this.canSeeEmployee(viewer, employee)) throw forbidden('Outside your organizational scope');
  }
  /** ROL-3: nobody approves their own request / device / exit. */
  requireNotSelf(approver: User, subjectUserId: string, what = 'request'): void {
    if (approver.id === subjectUserId) throw forbidden(`Self-approval is not allowed: you cannot approve your own ${what}`);
  }
  requireNotSelfByLogin(approver: User, subjectLoginId: string | undefined, what = 'request'): void {
    if (subjectLoginId && approver.loginId === subjectLoginId) throw forbidden(`Self-approval is not allowed: you cannot approve your own ${what}`);
  }
}
