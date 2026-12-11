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
  app.enableCors();
  const store = app.get(Store);
  app.useGlobalInterceptors(new PgFlushInterceptor(store));
  // Dev convenience: seed the demo company into THIS server's store on
  // startup (in-memory store is per-process, so a separate `npm run seed`
  // process cannot seed a running server). Disable with SEED_ON_START=false.
  // With Postgres the seed is persisted by flush() below (idempotent:
  // seedStore refuses to run twice when Nova Pharma already exists).
  if (process.env.SEED_ON_START !== 'false') {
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
