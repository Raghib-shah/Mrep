import { Controller, Get } from '@nestjs/common';
import { Public } from '../common/guards';
import { Store } from '../store/store';

@Controller('health')
export class HealthController {
  constructor(private store: Store) {}
  @Public() @Get() health() {
    return { status: 'ok', service: 'm-rep-backend', version: '1.0.0', time: new Date().toISOString(), store: 'in-memory (dev/test); PostgreSQL via migrations/ in production', counts: { companies: this.store.companies.size, users: this.store.users.size, visits: this.store.visits.size } };
  }
}
