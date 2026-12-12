import { CanActivate, ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import * as jwt from 'jsonwebtoken';
import { Store } from '../store/store';
import { unauthorized, forbidden } from './errors';
import { JWT_ACCESS_SECRET, JWT_ALGORITHM } from './secrets';
import { ACCESS_COOKIE, parseCookies } from './cookies';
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
    // SECURITY-AUDIT fix: the web app now sends the access token as an
    // HttpOnly cookie (see common/cookies.ts) instead of localStorage.
    // Accept either the Bearer header (mobile app, API tests) or the
    // cookie (web app). A missing/invalid token is still a 401.
    const token = header?.startsWith('Bearer ')
      ? header.slice(7)
      : parseCookies(req)[ACCESS_COOKIE];
    if (!token) throw unauthorized('Missing or invalid Authorization header');
    let payload: { sub: string; loginId: string; role: Role; companyId: string | null };
    // SECURITY-AUDIT fix: pin the algorithm (HS256) — jwt.verify without
    // an algorithm allow-list accepts any alg the token declares, and the
    // secret no longer has a hardcoded fallback (see common/secrets.ts).
    try { payload = jwt.verify(token, JWT_ACCESS_SECRET, { algorithms: [JWT_ALGORITHM] }) as typeof payload; }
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
