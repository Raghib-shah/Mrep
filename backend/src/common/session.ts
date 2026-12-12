/**
 * Persistent-login session lifetime.
 *
 * The refresh token is rotating (every refresh revokes the presented
 * token and issues a new one, with reuse detection), and each rotated
 * token lives 180 days — so a user stays logged in across days and
 * reboots until they explicitly log out, their account/company is
 * disabled, their device is blocked/replaced, or they change password.
 * Access tokens stay short-lived (15 minutes).
 */
export const REFRESH_TOKEN_TTL_DAYS = 180;
export const REFRESH_TOKEN_TTL_SECONDS = REFRESH_TOKEN_TTL_DAYS * 86400;
export const REFRESH_TOKEN_TTL_MS = REFRESH_TOKEN_TTL_DAYS * 86400000;
