import { Injectable } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import * as jwt from 'jsonwebtoken';
import { Store } from '../store/store';
import type { User } from '../store/types';
import { badRequest, conflict, locked, notFound, unauthorized } from '../common/errors';
import { NotificationsService } from '../notifications/notifications.service';

const ACCESS_SECRET = () => process.env.JWT_ACCESS_SECRET || 'dev-access-secret-change-me-32-chars';
const REFRESH_SECRET = () => process.env.JWT_REFRESH_SECRET || 'dev-refresh-secret-change-me-32-chars';
export const MAX_FAILED_ATTEMPTS = 5;
export const LOCK_MINUTES = 15;
export const TEMP_PASSWORD_TTL_HOURS = 48;

@Injectable()
export class AuthService {
  constructor(private store: Store, private notifications: NotificationsService) {}
  async hash(pw: string): Promise<string> { return bcrypt.hash(pw, 10); }
  async compare(pw: string, hash: string): Promise<boolean> { return bcrypt.compare(pw, hash); }
  generateTempPassword(): string {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789@#';
    let s = ''; for (let i = 0; i < 10; i++) s += chars[Math.floor(Math.random() * chars.length)];
    return s;
  }
  signTokens(user: User): { accessToken: string; refreshToken: string } {
    const payload = { sub: user.id, loginId: user.loginId, role: user.role, companyId: user.companyId };
    const accessToken = jwt.sign(payload, ACCESS_SECRET(), { expiresIn: '15m' });
    const refreshToken = jwt.sign({ ...payload, kind: 'refresh' }, REFRESH_SECRET(), { expiresIn: '7d' });
    this.store.refreshTokens.set(refreshToken, { token: refreshToken, userId: user.id, expiresAt: new Date(Date.now() + 7 * 86400000).toISOString(), revoked: false });
    return { accessToken, refreshToken };
  }
  publicUser(user: User): Record<string, unknown> {
    const { passwordHash, tempPasswordHash, ...rest } = user as User & Record<string, unknown>;
    void passwordHash; void tempPasswordHash; return rest;
  }
  async login(loginId: string, password: string): Promise<{ accessToken: string; refreshToken: string; user: Record<string, unknown>; mustChangePassword: boolean }> {
    const user = this.store.userByLogin(loginId);
    if (!user) throw unauthorized('Invalid login ID or password');
    if (user.lockedUntil && new Date(user.lockedUntil).getTime() > Date.now()) throw locked(`Account locked after ${MAX_FAILED_ATTEMPTS} failed attempts. Try again after ${user.lockedUntil}`);
    const company = user.companyId ? this.store.companies.get(user.companyId) : undefined;
    if (company && company.status === 'SUSPENDED') throw unauthorized('Company is suspended');
    if (user.state === 'SUSPENDED' || user.state === 'ARCHIVED' || user.state === 'EXIT_APPROVED') throw unauthorized('Account is not active');
    // Temporary password: 48h, single-use (ACC-3)
    let ok = await this.compare(password, user.passwordHash);
    let usedTemp = false;
    if (!ok && user.tempPasswordHash && !user.tempPasswordUsed && user.tempPasswordExpiresAt && new Date(user.tempPasswordExpiresAt).getTime() > Date.now()) {
      ok = await this.compare(password, user.tempPasswordHash);
      usedTemp = ok;
    }
    if (!ok) {
      user.failedAttempts += 1;
      if (user.failedAttempts >= MAX_FAILED_ATTEMPTS) {
        user.lockedUntil = new Date(Date.now() + LOCK_MINUTES * 60000).toISOString();
        user.failedAttempts = 0;
        this.store.audit(user.companyId, user.id, user.role, 'ACCOUNT_LOCKED', 'User', user.id);
        throw locked(`Account locked after ${MAX_FAILED_ATTEMPTS} failed attempts for ${LOCK_MINUTES} minutes`);
      }
      throw unauthorized('Invalid login ID or password');
    }
    user.failedAttempts = 0; user.lockedUntil = null;
    if (usedTemp) { user.tempPasswordUsed = true; user.mustChangePassword = true; }
    if (user.state === 'SCHEDULED' && user.joiningDate && user.joiningDate <= new Date().toISOString().slice(0, 10)) user.state = 'ACTIVATED';
    if (user.state === 'ACCOUNT_CREATED' || user.state === 'HEAD_OFFICE_APPROVED') user.state = 'ACTIVATED';
    const tokens = this.signTokens(user);
    this.store.audit(user.companyId, user.id, user.role, 'LOGIN', 'User', user.id);
    return { ...tokens, user: this.publicUser(user), mustChangePassword: user.mustChangePassword };
  }
  async refresh(refreshToken: string): Promise<{ accessToken: string; refreshToken: string }> {
    const stored = this.store.refreshTokens.get(refreshToken);
    if (!stored || stored.revoked || new Date(stored.expiresAt).getTime() < Date.now()) throw unauthorized('Invalid or expired refresh token');
    let payload: { sub: string };
    try { payload = jwt.verify(refreshToken, REFRESH_SECRET()) as { sub: string }; } catch { throw unauthorized('Invalid refresh token'); }
    const user = this.store.users.get(payload.sub);
    if (!user) throw unauthorized('User not found');
    stored.revoked = true; // rotating refresh (CONTRACT)
    return this.signTokens(user);
  }
  async changePassword(user: User, oldPassword: string, newPassword: string): Promise<void> {
    if (!newPassword || newPassword.length < 8) throw badRequest('New password must be at least 8 characters');
    const ok = (await this.compare(oldPassword, user.passwordHash)) || (user.tempPasswordHash && !user.tempPasswordUsed && user.tempPasswordExpiresAt && new Date(user.tempPasswordExpiresAt).getTime() > Date.now() && (await this.compare(oldPassword, user.tempPasswordHash)));
    if (!ok) throw unauthorized('Current password is incorrect');
    user.passwordHash = await this.hash(newPassword);
    user.tempPasswordHash = null; user.tempPasswordExpiresAt = null; user.tempPasswordUsed = true;
    user.mustChangePassword = false;
    if (user.state === 'ACTIVATED' || user.state === 'SCHEDULED' || user.state === 'ACCOUNT_CREATED') user.state = 'DEVICE_PENDING';
    this.store.audit(user.companyId, user.id, user.role, 'PASSWORD_CHANGED', 'User', user.id);
  }
  async issueTempPassword(user: User, issuedBy: User): Promise<string> {
    const temp = this.generateTempPassword();
    user.tempPasswordHash = await this.hash(temp);
    user.tempPasswordExpiresAt = new Date(Date.now() + TEMP_PASSWORD_TTL_HOURS * 3600000).toISOString();
    user.tempPasswordUsed = false; user.mustChangePassword = true;
    this.store.audit(user.companyId, issuedBy.id, issuedBy.role, 'TEMP_PASSWORD_ISSUED', 'User', user.id);
    return temp; // returned once to the issuer (manager hands it to the employee, ACC-4); never logged
  }
  logout(refreshToken: string | undefined, user: User): void {
    if (refreshToken) { const r = this.store.refreshTokens.get(refreshToken); if (r) r.revoked = true; }
    this.store.audit(user.companyId, user.id, user.role, 'LOGOUT', 'User', user.id);
  }
  async createUser(input: { companyId: string | null; loginId: string; name: string; role: User['role']; phone?: string; territory?: string; region?: string; managerId?: string | null; state?: User['state']; joiningDate?: string | null }, password: string): Promise<User> {
    if (this.store.userByLogin(input.loginId)) throw conflict(`loginId '${input.loginId}' already exists`);
    const u: User = { id: this.store.id(), companyId: input.companyId, loginId: input.loginId, passwordHash: await this.hash(password), name: input.name, role: input.role, phone: input.phone, territory: input.territory, region: input.region, managerId: input.managerId ?? null, state: input.state ?? 'ACCOUNT_CREATED', mustChangePassword: false, tempPasswordHash: null, tempPasswordExpiresAt: null, tempPasswordUsed: false, failedAttempts: 0, lockedUntil: null, joiningDate: input.joiningDate ?? null, createdAt: this.store.now(), updatedAt: this.store.now() };
    this.store.users.set(u.id, u); return u;
  }
  findById(id: string): User { const u = this.store.users.get(id); if (!u) throw notFound('User not found'); return u; }
}
