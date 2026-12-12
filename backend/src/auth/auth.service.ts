import { Injectable } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import * as crypto from 'crypto';
import * as jwt from 'jsonwebtoken';
import { Store } from '../store/store';
import type { User } from '../store/types';
import { badRequest, conflict, locked, notFound, unauthorized } from '../common/errors';
import { NotificationsService } from '../notifications/notifications.service';
import { JWT_ACCESS_SECRET, JWT_REFRESH_SECRET, JWT_ALGORITHM } from '../common/secrets';
import { REFRESH_TOKEN_TTL_DAYS, REFRESH_TOKEN_TTL_MS } from '../common/session';

export const MAX_FAILED_ATTEMPTS = 5;
export const LOCK_MINUTES = 15;
export const TEMP_PASSWORD_TTL_HOURS = 48;
export { REFRESH_TOKEN_TTL_DAYS };

@Injectable()
export class AuthService {
  constructor(private store: Store, private notifications: NotificationsService) {}
  async hash(pw: string): Promise<string> { return bcrypt.hash(pw, 10); }
  async compare(pw: string, hash: string): Promise<boolean> { return bcrypt.compare(pw, hash); }
  generateTempPassword(): string {
    // SECURITY-AUDIT fix: Math.random() is NOT cryptographically secure —
    // a temp password drawn from it is predictable. Use crypto.randomInt.
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789@#';
    let s = '';
    for (let i = 0; i < 10; i++) s += chars[crypto.randomInt(chars.length)];
    return s;
  }
  signTokens(user: User): { accessToken: string; refreshToken: string } {
    // SECURITY-AUDIT fix: every token carries a unique jti. JWT `iat`
    // has 1-second resolution, so two tokens minted in the same second
    // were byte-identical — a "rotated" refresh token could equal the old
    // one, and the new Map entry silently un-revoked the old token.
    const payload = { sub: user.id, loginId: user.loginId, role: user.role, companyId: user.companyId, jti: crypto.randomUUID() };
    const accessToken = jwt.sign(payload, JWT_ACCESS_SECRET, { algorithm: JWT_ALGORITHM, expiresIn: '15m' });
    const refreshToken = jwt.sign({ ...payload, kind: 'refresh', jti: crypto.randomUUID() }, JWT_REFRESH_SECRET, { algorithm: JWT_ALGORITHM, expiresIn: `${REFRESH_TOKEN_TTL_DAYS}d` });
    this.store.refreshTokens.set(refreshToken, { token: refreshToken, userId: user.id, expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_MS).toISOString(), revoked: false });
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
    if (!stored) throw unauthorized('Invalid or expired refresh token');
    if (stored.revoked || new Date(stored.expiresAt).getTime() < Date.now()) {
      // SECURITY-AUDIT fix: refresh-token reuse detection. A revoked token
      // should never be presented again — if it is, the token was likely
      // stolen and replayed. Treat it as a compromise: revoke EVERY refresh
      // token for the user so the thief's session dies too, and audit it.
      if (stored.revoked) {
        for (const t of this.store.refreshTokens.values()) {
          if (t.userId === stored.userId) t.revoked = true;
        }
        this.store.audit(null, stored.userId, undefined, 'REFRESH_TOKEN_REUSE', 'User', stored.userId);
      }
      throw unauthorized('Invalid or expired refresh token');
    }
    let payload: { sub: string };
    try { payload = jwt.verify(refreshToken, JWT_REFRESH_SECRET, { algorithms: [JWT_ALGORITHM] }) as { sub: string }; } catch { throw unauthorized('Invalid refresh token'); }
    const user = this.store.users.get(payload.sub);
    if (!user || stored.userId !== payload.sub) { stored.revoked = true; throw unauthorized('User not found'); }
    // Persistent login (180d rotating refresh) must still end at once
    // when the account or company is disabled: a refresh presented for
    // a suspended/archived/exit-approved user or a suspended company is
    // rejected AND the presented token is revoked, so it cannot be
    // replayed if the account is later re-enabled.
    const company = user.companyId ? this.store.companies.get(user.companyId) : undefined;
    if (company && company.status === 'SUSPENDED') { stored.revoked = true; throw unauthorized('Company is suspended'); }
    if (user.state === 'SUSPENDED' || user.state === 'ARCHIVED' || user.state === 'EXIT_APPROVED') {
      stored.revoked = true;
      throw unauthorized('Account is not active');
    }
    stored.revoked = true; // rotating refresh (CONTRACT)
    return this.signTokens(user);
  }
  async changePassword(user: User, oldPassword: string, newPassword: string): Promise<void> {
    // SECURITY-AUDIT fix: password policy is now enforced server-side
    // (it was only a client-side length check). Minimum 8 chars with at
    // least one letter and one digit.
    if (!newPassword || newPassword.length < 8 || !/[A-Za-z]/.test(newPassword) || !/[0-9]/.test(newPassword)) throw badRequest('New password must be at least 8 characters and contain at least one letter and one digit');
    const ok = (await this.compare(oldPassword, user.passwordHash)) || (user.tempPasswordHash && !user.tempPasswordUsed && user.tempPasswordExpiresAt && new Date(user.tempPasswordExpiresAt).getTime() > Date.now() && (await this.compare(oldPassword, user.tempPasswordHash)));
    if (!ok) throw unauthorized('Current password is incorrect');
    user.passwordHash = await this.hash(newPassword);
    user.tempPasswordHash = null; user.tempPasswordExpiresAt = null; user.tempPasswordUsed = true;
    user.mustChangePassword = false;
    // SECURITY-AUDIT fix: a password change must kill every other session.
    // Previously all refresh tokens stayed valid, so a stolen session
    // survived a password change.
    for (const t of this.store.refreshTokens.values()) if (t.userId === user.id) t.revoked = true;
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
