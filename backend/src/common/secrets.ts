import * as crypto from 'crypto';

/**
 * JWT secrets (SECURITY-AUDIT fix).
 *
 * Previously the access/refresh secrets fell back to hardcoded strings
 * that are published in this repository ('dev-access-secret-change-me-32-chars'
 * / 'dev-refresh-secret-change-me-32-chars'). Anyone who reads the repo
 * could forge a token for ANY user, including Super Admin — the secret is
 * the only thing standing between an attacker and a valid JWT.
 *
 * Rules now:
 * - Production (NODE_ENV=production): the secrets MUST come from the
 *   environment (JWT_ACCESS_SECRET / JWT_REFRESH_SECRET). The process
 *   refuses to start without them — fail closed, never silently fall back.
 * - Non-production without env secrets: a random 64-byte secret is
 *   generated per process start and a loud warning is logged. Tokens
 *   still work within the process (dev/tests), but the secret is
 *   unpredictable and does not survive a restart.
 */
export const JWT_ALGORITHM = 'HS256' as const;

function resolveSecret(envName: string, label: string): string {
  const fromEnv = process.env[envName];
  if (fromEnv && fromEnv.length >= 32) return fromEnv;
  if (fromEnv && fromEnv.length > 0 && fromEnv.length < 32) {
    throw new Error(`[security] ${envName} is set but shorter than 32 characters — refusing to start`);
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error(`[security] ${envName} is not set — refusing to start in production without a JWT secret`);
  }
  const generated = crypto.randomBytes(64).toString('hex');
  // eslint-disable-next-line no-console
  console.warn(`[security] WARNING: ${envName} is not set — using a random ephemeral ${label} secret for this process only. Set ${envName} (min 32 chars) for stable tokens.`);
  return generated;
}

export const JWT_ACCESS_SECRET = resolveSecret('JWT_ACCESS_SECRET', 'access');
export const JWT_REFRESH_SECRET = resolveSecret('JWT_REFRESH_SECRET', 'refresh');
