/**
 * Auth cookies (SECURITY-AUDIT fix for web token storage).
 *
 * The web app stored the access + refresh tokens in localStorage, where
 * any XSS (including via a compromised third-party script) could read
 * them and take over the account persistently. Tokens now also travel
 * as HttpOnly cookies: JavaScript cannot read them at all.
 *
 * - `mrep_access`: 15 minutes, `mrep_refresh`: 180 days (matching the
 *   JWTs; persistent login until explicit logout — see common/session.ts).
 * - HttpOnly, SameSite=Lax, Path=/api/v1. Secure is set in production;
 *   local dev runs over plain http://localhost, where the Secure flag
 *   would stop the browser storing the cookie.
 * - The JSON body still carries the tokens too: the mobile app and API
 *   tests use Bearer headers, and the guard accepts either.
 */
import { REFRESH_TOKEN_TTL_SECONDS } from './session';

export const ACCESS_COOKIE = 'mrep_access';
export const REFRESH_COOKIE = 'mrep_refresh';

export function parseCookies(req: { headers?: { cookie?: string } }): Record<string, string> {
  const out: Record<string, string> = {};
  const header = req.headers?.cookie;
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function cookieValue(name: string, value: string, maxAgeSeconds: number): string {
  const secure = process.env.NODE_ENV === 'production' || process.env.COOKIE_SECURE === 'true';
  return `${name}=${encodeURIComponent(value)}; HttpOnly; Path=/api/v1; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure ? '; Secure' : ''}`;
}

export function authCookieHeaders(accessToken: string, refreshToken: string): string[] {
  return [cookieValue(ACCESS_COOKIE, accessToken, 900), cookieValue(REFRESH_COOKIE, refreshToken, REFRESH_TOKEN_TTL_SECONDS)];
}

export function clearAuthCookieHeaders(): string[] {
  return [cookieValue(ACCESS_COOKIE, '', 0), cookieValue(REFRESH_COOKIE, '', 0)];
}
