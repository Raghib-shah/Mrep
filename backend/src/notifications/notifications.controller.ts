import { Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { Store } from '../store/store';
import { JwtAuthGuard } from '../common/guards';
import { CurrentUser } from '../common/auth-context';
import { notFound, paginate, parsePage } from '../common/errors';
import { NotificationsService } from './notifications.service';
import type { User } from '../store/types';

@Controller('notifications')
@UseGuards(JwtAuthGuard)
export class NotificationsController {
  constructor(private store: Store, private svc: NotificationsService) {}
  @Get() list(@CurrentUser() u: User, @Query() q: Record<string, unknown>) {
    return paginate(this.svc.forUser(u.id), parsePage(q).page, parsePage(q).limit);
  }
  @Post(':id/read') read(@CurrentUser() u: User, @Param('id') id: string) {
    const n = this.store.notifications.get(id); if (!n || n.userId !== u.id) throw notFound('Notification not found');
    n.read = true; return n;
  }
}
