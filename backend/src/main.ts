import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { Store } from './store/store';
import { AuthService } from './auth/auth.service';
import { PolicyService } from './policy/policy.service';
import { VerificationService } from './verification/verification.service';
import { seedStore } from './seed';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix('api/v1');
  app.enableCors();
  // Dev convenience: seed the demo company into THIS server's store on
  // startup (in-memory store is per-process, so a separate `npm run seed`
  // process cannot seed a running server). Disable with SEED_ON_START=false.
  // Production (Postgres) must seed via migrations/seed scripts instead.
  if (process.env.SEED_ON_START !== 'false') {
    await seedStore(app.get(Store), app.get(AuthService), app.get(PolicyService), app.get(VerificationService));
  }
  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port);
  // eslint-disable-next-line no-console
  console.log(`M-REP backend listening on http://localhost:${port}/api/v1 (health: /api/v1/health)`);
}
void bootstrap();
