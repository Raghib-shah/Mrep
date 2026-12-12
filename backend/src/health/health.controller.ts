import { Controller, Get } from '@nestjs/common';
import { Public } from '../common/guards';
import { Store } from '../store/store';
import { PgStore } from '../store/pg-store';

@Controller('health')
export class HealthController {
  constructor(private store: Store) {}
  @Public() @Get() health() {
    const store = this.store;
    const pg = store instanceof PgStore;
    // SECURITY-AUDIT fix: the health endpoint was public and leaked
    // internal counts and the last flush error text. Keep it minimal —
    // status only. Detailed provider state is available to operators
    // via logs, not to anonymous callers.
    return {
      status: 'ok', service: 'm-rep-backend', version: '1.0.0', time: new Date().toISOString(),
      store: pg ? 'postgresql (live)' : 'in-memory (dev/test, no DATABASE_URL)',
    };
  }
}
