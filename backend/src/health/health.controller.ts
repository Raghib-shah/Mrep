import { Controller, Get } from '@nestjs/common';
import { Public } from '../common/guards';
import { Store } from '../store/store';
import { PgStore } from '../store/pg-store';
import { providerStatus } from '../providers/factory';

@Controller('health')
export class HealthController {
  constructor(private store: Store) {}
  @Public() @Get() health() {
    const store = this.store;
    const pg = store instanceof PgStore;
    return {
      status: 'ok', service: 'm-rep-backend', version: '1.0.0', time: new Date().toISOString(),
      store: pg ? 'postgresql (live)' : 'in-memory (dev/test, no DATABASE_URL)',
      lastFlushAt: pg ? store.lastFlushAt : null,
      lastFlushError: pg ? store.lastFlushError : null,
      counts: { companies: store.companies.size, users: store.users.size, visits: store.visits.size },
      // Step 5: which provider is live for each integration ('stub' when
      // its env config is absent — no real call is made in that state).
      providers: providerStatus(),
    };
  }
}
