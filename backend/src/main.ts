import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { Store } from './store/store';
import { PgStore, PgFlushInterceptor } from './store/pg-store';
import { loadEnvFiles } from './store/pg-env';
import { AuthService } from './auth/auth.service';
import { PolicyService } from './policy/policy.service';
import { VerificationService } from './verification/verification.service';
import { seedStore } from './seed';

// .env.local (repo root) holds the local-only Postgres passwords; backend/.env
// holds the rest. Must run before NestFactory.create so the Store factory
// in AppModule sees DATABASE_URL.
loadEnvFiles();

async function flushIfPg(store: Store): Promise<void> {
  if (store instanceof PgStore) await store.flush();
}

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix('api/v1');
  // SECURITY-AUDIT fix: CORS was wide open (app.enableCors() = allow any
  // origin). The API is Bearer-token based, so a wildcard origin does not
  // by itself leak tokens — but an allow-list is the correct posture and
  // blocks malicious sites from making credentialed-feeling calls and
  // reading responses. Origins come from CORS_ALLOWED_ORIGINS
  // (comma-separated); the default covers local dev only. Production must
  // set the real web origin(s) explicitly.
  const allowedOrigins = (process.env.CORS_ALLOWED_ORIGINS ?? 'http://localhost:5173,http://localhost:4173,http://localhost:3000')
    .split(',').map(s => s.trim()).filter(Boolean);
  app.enableCors({ origin: allowedOrigins, credentials: true });
  // SECURITY-AUDIT fix: security headers (the API previously sent none).
  // The API returns JSON only, so a strict policy is safe.
  app.use((req: { method: string; url: string }, res: { setHeader: (k: string, v: string) => void; status: (n: number) => { json: (b: unknown) => void } }, next: () => void) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=()');
    next();
  });
  // SECURITY-AUDIT fix: login rate limiting. Previously there was NO
  // rate limit at all — the 5-attempt account lockout only slowed
  // guessing against ONE account, and an attacker could spray passwords
  // across all accounts and lock arbitrary accounts (lockout DoS).
  // Limit: 30 login/refresh attempts per IP per minute (429 + Retry-After).
  // Disabled in tests (NODE_ENV=test) and when RATE_LIMIT_ENABLED=false.
  if (process.env.NODE_ENV !== 'test' && process.env.RATE_LIMIT_ENABLED !== 'false') {
    const attempts = new Map<string, number[]>();
    const WINDOW_MS = 60_000;
    const MAX_ATTEMPTS = 30;
    app.use((req: { ip?: string; method: string; url: string }, res: { setHeader: (k: string, v: string) => void; status: (n: number) => { json: (b: unknown) => void } }, next: () => void) => {
      if (req.method === 'POST' && (req.url === '/api/v1/auth/login' || req.url === '/api/v1/auth/refresh')) {
        const ip = req.ip ?? 'unknown';
        const now = Date.now();
        const list = (attempts.get(ip) ?? []).filter(t => now - t < WINDOW_MS);
        if (list.length >= MAX_ATTEMPTS) {
          res.setHeader('Retry-After', '60');
          res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Too many login attempts. Try again in a minute.' } });
          return;
        }
        list.push(now);
        attempts.set(ip, list);
      }
      next();
    });
  }
  const store = app.get(Store);
  app.useGlobalInterceptors(new PgFlushInterceptor(store));
  // Dev convenience: seed the demo company into THIS server's store on
  // startup (in-memory store is per-process, so a separate `npm run seed`
  // process cannot seed a running server). Disable with SEED_ON_START=false.
  // With Postgres the seed is persisted by flush() below (idempotent:
  // seedStore refuses to run twice when Nova Pharma already exists).
  // SECURITY-AUDIT fix: seeding was unconditional by default — any
  // deployment that forgot SEED_ON_START=false shipped the publicly-known
  // demo accounts (super.admin / Super@123, …) from a public repo.
  // Seeding is now REFUSED in production, whatever the flag says.
  if (process.env.NODE_ENV === 'production' && process.env.SEED_ON_START !== 'false') {
    throw new Error('[security] Refusing to start in production with demo seeding enabled — set SEED_ON_START=false');
  }
  if (process.env.SEED_ON_START !== 'false') {
    // eslint-disable-next-line no-console
    console.warn('[security] WARNING: demo seed is enabled — publicly-known demo accounts (super.admin, admin.nova, mr.ali, …) exist in this database. Never enable this in production.');
    await seedStore(store, app.get(AuthService), app.get(PolicyService), app.get(VerificationService));
    await flushIfPg(store);
  }
  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port);
  // eslint-disable-next-line no-console
  console.log(`M-REP backend listening on http://localhost:${port}/api/v1 (health: /api/v1/health)`);
  const shutdown = async (): Promise<void> => {
    try {
      await flushIfPg(store);
      if (store instanceof PgStore) await store.close();
    } catch {
      // Best effort on shutdown; the process is exiting anyway.
    }
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}
void bootstrap();
