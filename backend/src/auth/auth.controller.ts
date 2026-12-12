import { Body, Controller, Get, Post, Req, Res, UseGuards } from '@nestjs/common';
import { AuthService } from './auth.service';
import { JwtAuthGuard, Public } from '../common/guards';
import { CurrentUser } from '../common/auth-context';
import { requireFields, badRequest } from '../common/errors';
import { ACCESS_COOKIE, REFRESH_COOKIE, authCookieHeaders, clearAuthCookieHeaders, parseCookies } from '../common/cookies';
import type { User } from '../store/types';
import { PolicyService } from '../policy/policy.service';

@Controller()
@UseGuards(JwtAuthGuard)
export class AuthController {
  constructor(private auth: AuthService, private policy: PolicyService) {}
  @Public() @Post('auth/login') async login(@Body() b: Record<string, unknown>, @Res({ passthrough: true }) res: { setHeader: (k: string, v: string | string[]) => void }) {
    requireFields(b, ['loginId', 'password']);
    const out = await this.auth.login(String(b.loginId), String(b.password));
    // SECURITY-AUDIT fix: also set HttpOnly cookies so the web app no
    // longer needs to keep tokens in localStorage (XSS = takeover).
    res.setHeader('Set-Cookie', authCookieHeaders(out.accessToken, out.refreshToken));
    return out;
  }
  @Public() @Post('auth/refresh') async refresh(@Body() b: Record<string, unknown>, @Req() req: { headers?: { cookie?: string } }, @Res({ passthrough: true }) res: { setHeader: (k: string, v: string | string[]) => void }) {
    // SECURITY-AUDIT fix: the refresh token may come from the HttpOnly
    // cookie (web) or the JSON body (mobile/tests).
    const token = b.refreshToken ? String(b.refreshToken) : parseCookies(req)[REFRESH_COOKIE];
    if (!token) throw badRequest('refreshToken is required');
    const out = await this.auth.refresh(token);
    res.setHeader('Set-Cookie', authCookieHeaders(out.accessToken, out.refreshToken));
    return out;
  }
  @Post('auth/change-password') async change(@CurrentUser() u: User, @Body() b: Record<string, unknown>) {
    // FULL-CHECK fix: web + mobile send {currentPassword}, tests send
    // {oldPassword} — the mismatch made forced password change fail for
    // every real client. Accept both names.
    const oldPassword = b.oldPassword ?? b.currentPassword;
    if (!oldPassword || !b.newPassword) throw badRequest("Fields 'currentPassword' and 'newPassword' are required");
    await this.auth.changePassword(u, String(oldPassword), String(b.newPassword));
    return { ok: true, message: 'Password changed. Please log in again with your new password.' };
  }
  @Post('auth/logout') logout(@CurrentUser() u: User, @Body() b: Record<string, unknown>, @Req() req: { headers?: { cookie?: string } }, @Res({ passthrough: true }) res: { setHeader: (k: string, v: string | string[]) => void }) {
    // SECURITY-AUDIT fix: revoke the refresh token from the body OR the
    // cookie, and clear both cookies. Previously the web logout sent no
    // token at all, so the refresh token survived "logout".
    const token = b.refreshToken ? String(b.refreshToken) : parseCookies(req)[REFRESH_COOKIE];
    this.auth.logout(token || undefined, u);
    res.setHeader('Set-Cookie', clearAuthCookieHeaders());
    return { ok: true };
  }
  @Get('me') me(@CurrentUser() u: User) { return this.auth.publicUser(u); }
  @Get('me/policy') myPolicy(@CurrentUser() u: User, @Req() req: { user: User }) {
    void req;
    if (!u.companyId) return { version: 1, settings: this.policy.defaults() };
    return this.policy.effective(u.companyId);
  }
}
