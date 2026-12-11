import * as fs from 'fs';
import * as path from 'path';

/** Minimal KEY=VALUE env-file loader (no dotenv dependency).
 *  Reads backend/.env and the repo-root .env.local (where the local-only
 *  Postgres passwords live). Existing process.env values always win. */
export function loadEnvFiles(): void {
  const candidates = [
    path.join(process.cwd(), '.env'),
    path.join(process.cwd(), '..', '.env.local'),
    path.join(process.env.HOME ?? '', 'workspace', 'm-rep', '.env.local'),
  ];
  for (const file of candidates) {
    try {
      const text = fs.readFileSync(file, 'utf8');
      for (const line of text.split('\n')) {
        const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
        if (!m) continue;
        const key = m[1];
        let val = m[2].trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
        if (process.env[key] === undefined) process.env[key] = val;
      }
    } catch {
      // File missing/unreadable: ignore, env may already be set.
    }
  }
}

export interface PgUrls { databaseUrl?: string; platformDatabaseUrl?: string }

/** Resolve the two Postgres connection strings.
 *  DATABASE_URL / PLATFORM_DATABASE_URL win when set; otherwise they are
 *  built from MREP_APP_PASSWORD / MREP_PLATFORM_PASSWORD in .env.local
 *  (local dev database mrep_dev on localhost:5432). */
export function pgUrls(): PgUrls {
  const appPw = process.env.MREP_APP_PASSWORD;
  const platPw = process.env.MREP_PLATFORM_PASSWORD;
  const databaseUrl =
    process.env.DATABASE_URL ||
    (appPw ? `postgres://mrep_app:${encodeURIComponent(appPw)}@localhost:5432/mrep_dev` : undefined);
  const platformDatabaseUrl =
    process.env.PLATFORM_DATABASE_URL ||
    (platPw ? `postgres://mrep_platform:${encodeURIComponent(platPw)}@localhost:5432/mrep_dev` : undefined);
  return { databaseUrl, platformDatabaseUrl };
}
