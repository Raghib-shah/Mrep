import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import { AuthService } from './auth.service';
import { JwtAuthGuard, Public } from '../common/guards';
import { CurrentUser } from '../common/auth-context';
import { requireFields } from '../common/errors';
import type { User } from '../store/types';
import { PolicyService } from '../policy/policy.service';

@Controller()
@UseGuards(JwtAuthGuard)
export class AuthController {
  constructor(private auth: AuthService, private policy: PolicyService) {}
  @Public() @Post('auth/login') async login(@Body() b: Record<string, unknown>) {
    requireFields(b, ['loginId', 'password']);
    return this.auth.login(String(b.loginId), String(b.password));
  }
  @Public() @Post('auth/refresh') async refresh(@Body() b: Record<string, unknown>) {
    requireFields(b, ['refreshToken']);
    return this.auth.refresh(String(b.refreshToken));
  }
  @Post('auth/change-password') async change(@CurrentUser() u: User, @Body() b: Record<string, unknown>) {
    requireFields(b, ['oldPassword', 'newPassword']);
    await this.auth.changePassword(u, String(b.oldPassword), String(b.newPassword));
    return { ok: true, message: 'Password changed. Please log in again with your new password.' };
  }
  @Post('auth/logout') logout(@CurrentUser() u: User, @Body() b: Record<string, unknown>) {
    this.auth.logout(b.refreshToken ? String(b.refreshToken) : undefined, u);
    return { ok: true };
  }
  @Get('me') me(@CurrentUser() u: User) { return this.auth.publicUser(u); }
  @Get('me/policy') myPolicy(@CurrentUser() u: User, @Req() req: { user: User }) {
    void req;
    if (!u.companyId) return { version: 1, settings: this.policy.defaults() };
    return this.policy.effective(u.companyId);
  }
}
