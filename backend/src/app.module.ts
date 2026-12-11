import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { Store } from './store/store';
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
import { UploadsController } from './uploads/uploads.controller';
import { HealthController } from './health/health.controller';

@Module({
  controllers: [AuthController, CompaniesController, EmployeesController, DevicesController, DoctorsController, TourPlansController, AttendanceController, VisitsController, SyncController, TrackingController, ReportsController, DashboardController, AuditController, NotificationsController, UploadsController, HealthController],
  providers: [Store, PolicyService, VerificationService, ScopeService, AuthService, NotificationsService, StubNotificationService, StubOtpService, StubAttestationService, VisitsController,
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
    { provide: APP_FILTER, useClass: HttpExceptionFilter }],
})
export class AppModule {}
