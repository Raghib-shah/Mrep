import { Injectable } from '@nestjs/common';
import { Store } from '../store/store';
import type { Notification } from '../store/types';
import { StubNotificationService } from './providers';

@Injectable()
export class NotificationsService {
  constructor(private store: Store, private push: StubNotificationService) {}
  create(companyId: string, userId: string, title: string, body: string, type: string): Notification {
    const n: Notification = { id: this.store.id(), companyId, userId, title, body, type, read: false, createdAt: this.store.now() };
    this.store.notifications.set(n.id, n);
    void this.push.send(userId, title, body);
    return n;
  }
  forUser(userId: string): Notification[] {
    return [...this.store.notifications.values()].filter(n => n.userId === userId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  notifyManagers(companyId: string, excludeUserId: string | undefined, title: string, body: string, type: string): void {
    for (const u of this.store.usersInCompany(companyId)) {
      if (['COMPANY_ADMIN', 'MD', 'GM', 'RSM', 'ASM'].includes(u.role) && u.id !== excludeUserId) this.create(companyId, u.id, title, body, type);
    }
  }
}
