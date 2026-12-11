import * as fs from 'fs';
import * as https from 'https';
import * as jwt from 'jsonwebtoken';

/**
 * Google service-account auth (Step 5) — no new dependencies.
 *
 * Used by the real FCM (push) and Play Integrity clients. It turns a
 * service-account JSON file into a short-lived OAuth2 access token via a
 * signed JWT (RS256), exactly as Google's own libraries do. Nothing here
 * runs without a configured service account, and no token is ever logged.
 *
 * The HTTP transport is injectable so tests can prove the request shape
 * without touching the network.
 */
export interface GoogleServiceAccount {
  client_email: string;
  private_key: string;
  project_id?: string;
}

export type HttpTransport = (
  url: string,
  headers: Record<string, string>,
  body: string,
) => Promise<{ status: number; body: string }>;

export function httpsTransport(
  url: string,
  headers: Record<string, string>,
  body: string,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = https.request(
      { hostname: u.hostname, path: `${u.pathname}${u.search}`, method: 'POST', headers },
      (res) => {
        let data = '';
        res.on('data', (chunk: Buffer | string) => { data += chunk.toString(); });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: data }));
      },
    );
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

/**
 * Load a service account from a file path, or from a JSON string.
 * Returns null when nothing is configured (caller falls back to the stub).
 * Throws only when a configured path exists but cannot be read/parsed —
 * a broken credential must fail loudly at startup, never silently stub.
 */
export function loadServiceAccount(
  pathOrJson: string | undefined,
): GoogleServiceAccount | null {
  if (!pathOrJson) return null;
  const trimmed = pathOrJson.trim();
  let parsed: unknown;
  if (trimmed.startsWith('{')) {
    parsed = JSON.parse(trimmed);
  } else {
    parsed = JSON.parse(fs.readFileSync(trimmed, 'utf8'));
  }
  const sa = parsed as Partial<GoogleServiceAccount>;
  if (!sa.client_email || !sa.private_key) {
    throw new Error('Service account JSON is missing client_email or private_key');
  }
  return { client_email: sa.client_email, private_key: sa.private_key, project_id: sa.project_id };
}

/** Resolve a service account from the usual env vars (specific path wins). */
export function serviceAccountFromEnv(
  env: NodeJS.ProcessEnv,
  specificVar: string,
): GoogleServiceAccount | null {
  return loadServiceAccount(env[specificVar] || env.GOOGLE_APPLICATION_CREDENTIALS);
}

const TOKEN_URL = 'https://oauth2.googleapis.com/token';

/**
 * Exchange a service-account JWT for an OAuth2 access token.
 * The result is cached until 60s before expiry. `now` is injectable for tests.
 */
export function createGoogleAccessTokenProvider(opts: {
  credentials: GoogleServiceAccount;
  scopes: string[];
  transport?: HttpTransport;
  now?: () => number;
}): () => Promise<string> {
  const transport = opts.transport ?? httpsTransport;
  const now = opts.now ?? Date.now;
  let cached: { token: string; expiresAtMs: number } | null = null;
  return async (): Promise<string> => {
    if (cached && now() < cached.expiresAtMs) return cached.token;
    const iat = Math.floor(now() / 1000);
    const assertion = jwt.sign(
      {
        iss: opts.credentials.client_email,
        scope: opts.scopes.join(' '),
        aud: TOKEN_URL,
        exp: iat + 3600,
        iat,
      },
      opts.credentials.private_key,
      { algorithm: 'RS256' },
    );
    const body = new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }).toString();
    const res = await transport(TOKEN_URL, { 'Content-Type': 'application/x-www-form-urlencoded' }, body);
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`Google token exchange failed (HTTP ${res.status})`);
    }
    const parsed = JSON.parse(res.body) as { access_token?: string; expires_in?: number };
    if (!parsed.access_token) throw new Error('Google token exchange returned no access_token');
    cached = { token: parsed.access_token, expiresAtMs: now() + (parsed.expires_in ?? 3600) * 1000 - 60000 };
    return cached.token;
  };
}
