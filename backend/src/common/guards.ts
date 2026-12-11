import { CanActivate, ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import * as jwt from 'jsonwebtoken';
import { Store } from '../store/store';
import { unauthorized, forbidden } from './errors';
import type { Role } from '../store/types';

export const ROLES_KEY = 'roles';
export const Roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);
export const IS_PUBLIC_KEY = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private store: Store, private reflector: Reflector) {}
  canActivate(ctx: ExecutionContext): boolean {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [ctx.getHandler(), ctx.getClass()])) return true;
    const req = ctx.switchToHttp().getRequest();
    const header = req.headers?.authorization as string | undefined;
    if (!header?.startsWith('Bearer ')) throw unauthorized('Missing or invalid Authorization header');
    const token = header.slice(7);
    let payload: { sub: string; loginId: string; role: Role; companyId: string | null };
    try { payload = jwt.verify(token, process.env.JWT_ACCESS_SECRET || 'dev-access-secret-change-me-32-chars') as typeof payload; }
    catch { throw unauthorized('Invalid or expired access token'); }
    const user = this.store.users.get(payload.sub);
    if (!user) throw unauthorized('User not found');
    if (user.state === 'SUSPENDED' || user.state === 'ARCHIVED' || user.state === 'EXIT_APPROVED') throw unauthorized('Account is not active');
    const company = user.companyId ? this.store.companies.get(user.companyId) : undefined;
    if (company && company.status === 'SUSPENDED') throw unauthorized('Company is suspended');
    req.user = user;
    return true;
  }
}
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private reflector: Reflector) {}
  canActivate(ctx: ExecutionContext): boolean {
    const roles = this.reflector.getAllAndOverride<Role[]>(ROLES_KEY, [ctx.getHandler(), ctx.getClass()]);
    if (!roles?.length) return true;
    const req = ctx.switchToHttp().getRequest();
    if (!req.user || !roles.includes(req.user.role)) throw forbidden(`Requires role: ${roles.join(', ')}`);
    return true;
  }
}
