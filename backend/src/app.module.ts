import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { Store } from './store/store';
import { createStore } from './store/pg-store';
import { PolicyService } from './policy/policy.service';
import { VerificationService } from './verification/verification.service';
import { ScopeService } from './common/scope';
import { JwtAuthGuard, RolesGuard } from './common/guards';
import { HttpExceptionFilter } from './common/filter';
import { AuthService } from './auth/auth.service';
import { AuthController } from './auth/auth.controller';
import { CompaniesController } from './companies/companies.controller';
import { EmployeesController } from './employees/employees.controller';
import { DevicesController } from './devices/devices.controller';
import { DoctorsController } from './doctors/doctors.controller';
import { TourPlansController } from './tour-plans/tour-plans.controller';
import { AttendanceController } from './attendance/attendance.controller';
import { VisitsController } from './visits/visits.controller';
import { SyncController } from './sync/sync.controller';
import { TrackingController } from './tracking/tracking.controller';
import { ReportsController } from './reports/reports.controller';
import { DashboardController } from './dashboard/dashboard.controller';
import { AuditController } from './audit/audit.controller';
import { NotificationsController } from './notifications/notifications.controller';
import { NotificationsService } from './notifications/notifications.service';
import { StubAttestationService, StubNotificationService, StubOtpService } from './notifications/providers';
import { ATTESTATION_PROVIDER, NOTIFICATION_PROVIDER, OTP_PROVIDER_TOKEN, STORAGE_PROVIDER, createProviders } from './providers/factory';
import { StubStorageProvider } from './providers/storage.provider';
import { UploadsController } from './uploads/uploads.controller';
import { HealthController } from './health/health.controller';
import { LeaveController } from './leave/leave.controller';

@Module({
  controllers: [AuthController, CompaniesController, EmployeesController, DevicesController, DoctorsController, TourPlansController, AttendanceController, VisitsController, SyncController, TrackingController, ReportsController, DashboardController, AuditController, NotificationsController, UploadsController, HealthController, LeaveController],
  providers: [
    // Store is a factory: live Postgres (PgStore) when DATABASE_URL is set,
    // otherwise the in-memory Store (dev/tests without Postgres).
    // main.ts loads .env files before creating the app; tests run with no
    // DATABASE_URL in the environment and therefore stay in-memory.
    { provide: Store, useFactory: () => createStore() },
    // Providers (Step 5): the factory selects the real client only when
    // its env config is present; otherwise the stub stays the default.
    // Stub* classes are also registered for backwards compatibility.
    { provide: NOTIFICATION_PROVIDER, useFactory: () => createProviders().notification },
    { provide: OTP_PROVIDER_TOKEN, useFactory: () => createProviders().otp },
    { provide: ATTESTATION_PROVIDER, useFactory: () => createProviders().attestation },
    { provide: STORAGE_PROVIDER, useFactory: () => createProviders().storage },
    PolicyService, VerificationService, ScopeService, AuthService, NotificationsService, StubNotificationService, StubOtpService, StubAttestationService, StubStorageProvider, VisitsController,
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
    { provide: APP_FILTER, useClass: HttpExceptionFilter }],
})
export class AppModule {}
