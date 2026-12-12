import { Body, Controller, Get, Headers, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { Store } from '../store/store';
import { JwtAuthGuard, Roles, RolesGuard } from '../common/guards';
import { CurrentUser } from '../common/auth-context';
import { badRequest, conflict, notFound, paginate, parsePage, requireFields } from '../common/errors';
import { ScopeService } from '../common/scope';
import { NotificationsService } from '../notifications/notifications.service';
import { VerificationService } from '../verification/verification.service';
import type { Clinic, ClinicRequest, Doctor, GpsReading, User } from '../store/types';
import { assertSignedFieldAction } from '../common/device-signature';

@Controller()
@UseGuards(JwtAuthGuard, RolesGuard)
export class DoctorsController {
  constructor(private store: Store, private scope: ScopeService, private notifications: NotificationsService, private verify: VerificationService) {}

  // ---- Doctors ----
  @Get('doctors') listDoctors(@CurrentUser() u: User, @Query() q: Record<string, unknown>) {
    let all = [...this.store.doctors.values()].filter(d => this.scope.sameCompany(u, d.companyId));
    if (u.role === 'MR') all = all.filter(d => d.assignedMrId === u.id);
    if (q.class) all = all.filter(d => d.doctorClass === String(q.class));
    if (q.status) all = all.filter(d => d.status === String(q.status));
    return paginate(all, parsePage(q).page, parsePage(q).limit);
  }
  @Post('doctors') @Roles('COMPANY_ADMIN', 'MD', 'GM', 'RSM', 'ASM') createDoctor(@CurrentUser() u: User, @Body() b: Record<string, unknown>) {
    requireFields(b, ['name', 'specialization', 'doctorClass']);
    if (!u.companyId) throw badRequest('No company');
    if (!['A', 'B', 'C'].includes(String(b.doctorClass))) throw badRequest("doctorClass must be A, B or C");
    const d: Doctor = { id: this.store.id(), companyId: u.companyId, name: String(b.name), specialization: String(b.specialization), qualification: b.qualification ? String(b.qualification) : undefined, contact: b.contact ? String(b.contact) : undefined, doctorClass: String(b.doctorClass) as Doctor['doctorClass'], territory: b.territory ? String(b.territory) : undefined, assignedMrId: b.assignedMrId ? String(b.assignedMrId) : null, status: 'ACTIVE', createdAt: this.store.now(), updatedAt: this.store.now() };
    this.store.doctors.set(d.id, d);
    this.store.audit(u.companyId, u.id, u.role, 'DOCTOR_CREATED', 'Doctor', d.id);
    return d;
  }
  @Get('doctors/:id') getDoctor(@CurrentUser() u: User, @Param('id') id: string) {
    const d = this.store.doctors.get(id); if (!d) throw notFound('Doctor not found');
    this.scope.requireSameCompany(u, d.companyId); return d;
  }
  @Patch('doctors/:id') @Roles('COMPANY_ADMIN', 'MD', 'GM', 'RSM', 'ASM') patchDoctor(@CurrentUser() u: User, @Param('id') id: string, @Body() b: Record<string, unknown>) {
    const d = this.store.doctors.get(id); if (!d) throw notFound('Doctor not found');
    this.scope.requireSameCompany(u, d.companyId);
    const old = JSON.stringify(d);
    for (const k of ['name', 'specialization', 'qualification', 'contact', 'doctorClass', 'territory', 'assignedMrId'] as const) if (b[k] !== undefined) (d as unknown as Record<string, unknown>)[k] = b[k];
    d.updatedAt = this.store.now();
    this.store.audit(d.companyId, u.id, u.role, 'DOCTOR_UPDATED', 'Doctor', d.id, old, JSON.stringify(d));
    return d;
  }
  @Post('doctors/:id/deactivate') @Roles('COMPANY_ADMIN', 'MD', 'GM', 'RSM', 'ASM') deactivateDoctor(@CurrentUser() u: User, @Param('id') id: string) {
    const d = this.store.doctors.get(id); if (!d) throw notFound('Doctor not found');
    this.scope.requireSameCompany(u, d.companyId);
    d.status = 'INACTIVE'; d.updatedAt = this.store.now(); // history preserved (ARC-5)
    this.store.audit(d.companyId, u.id, u.role, 'DOCTOR_DEACTIVATED', 'Doctor', d.id);
    return d;
  }

  // ---- Clinics ----
  @Get('clinics') listClinics(@CurrentUser() u: User, @Query() q: Record<string, unknown>) {
    let all = [...this.store.clinics.values()].filter(c => this.scope.sameCompany(u, c.companyId));
    if (q.doctorId) all = all.filter(c => c.doctorId === String(q.doctorId));
    if (q.status) all = all.filter(c => c.status === String(q.status));
    return paginate(all, parsePage(q).page, parsePage(q).limit);
  }
  @Post('clinics') @Roles('COMPANY_ADMIN', 'MD', 'GM', 'RSM', 'ASM') createClinic(@CurrentUser() u: User, @Body() b: Record<string, unknown>) {
    requireFields(b, ['doctorId', 'name', 'address', 'lat', 'lng']);
    if (!u.companyId) throw badRequest('No company');
    const doc = this.store.doctors.get(String(b.doctorId)); if (!doc) throw notFound('Doctor not found');
    // SECURITY-AUDIT fix: the doctor lookup had no tenant check — a
    // manager could attach a clinic to another company's doctor.
    if (doc.companyId !== u.companyId) throw notFound('Doctor not found');
    const c: Clinic = { id: this.store.id(), companyId: u.companyId, doctorId: doc.id, name: String(b.name), address: String(b.address), lat: Number(b.lat), lng: Number(b.lng), radiusM: b.radiusM ? Number(b.radiusM) : null, workingDays: Array.isArray(b.workingDays) ? (b.workingDays as string[]) : undefined, visitingHours: b.visitingHours ? String(b.visitingHours) : undefined, territory: b.territory ? String(b.territory) : undefined, status: 'APPROVED', createdAt: this.store.now(), updatedAt: this.store.now() };
    this.store.clinics.set(c.id, c);
    this.store.audit(u.companyId, u.id, u.role, 'CLINIC_CREATED', 'Clinic', c.id);
    return c;
  }
  // NOTE (Step 4 fix): this static route MUST be declared before
  // @Get('clinics/:id') — otherwise 'requests' matches :id and the list
  // 404s with 'Clinic not found'.
  @Get('clinics/requests') listPinRequests(@CurrentUser() u: User, @Query() q: Record<string, unknown>) {
    const all = [...this.store.clinicRequests.values()].filter(r => this.scope.sameCompany(u, r.companyId) && (u.role === 'MR' ? r.requestedBy === u.id : true));
    const f = q.status ? all.filter(r => r.status === String(q.status)) : all;
    return paginate(f, parsePage(q).page, parsePage(q).limit);
  }
  @Get('clinics/:id') getClinic(@CurrentUser() u: User, @Param('id') id: string) {
    const c = this.store.clinics.get(id); if (!c) throw notFound('Clinic not found');
    this.scope.requireSameCompany(u, c.companyId); return c;
  }
  @Patch('clinics/:id') @Roles('COMPANY_ADMIN', 'MD', 'GM', 'RSM', 'ASM') patchClinic(@CurrentUser() u: User, @Param('id') id: string, @Body() b: Record<string, unknown>) {
    const c = this.store.clinics.get(id); if (!c) throw notFound('Clinic not found');
    this.scope.requireSameCompany(u, c.companyId);
    const old = JSON.stringify(c);
    for (const k of ['name', 'address', 'lat', 'lng', 'radiusM', 'workingDays', 'visitingHours', 'territory', 'status'] as const) if (b[k] !== undefined) (c as unknown as Record<string, unknown>)[k] = b[k];
    c.updatedAt = this.store.now();
    this.store.audit(c.companyId, u.id, u.role, 'CLINIC_UPDATED', 'Clinic', c.id, old, JSON.stringify(c));
    return c;
  }

  // ---- Clinic pinning requests (LOC-1..LOC-4) ----
  @Post('clinics/requests') requestPin(@CurrentUser() u: User, @Body() b: Record<string, unknown>, @Headers('x-device-id') deviceId: string | undefined) {
    requireFields(b, ['doctorName', 'specialization', 'doctorClass', 'clinicName', 'address', 'readings']);
    if (!u.companyId) throw badRequest('No company');
    // Clinic pinning anchors every later geofence check, so the request
    // must be signed by the employee's approved device (clinic.request).
    assertSignedFieldAction(this.store, u, deviceId, 'clinic.request', b);
    // SECURITY-AUDIT fix: a supplied doctorId was never tenant-checked —
    // a pin request could reference another company's doctor.
    if (b.doctorId) {
      const doc = this.store.doctors.get(String(b.doctorId));
      if (!doc || doc.companyId !== u.companyId) throw notFound('Doctor not found');
    }
    const readings = b.readings as GpsReading[];
    if (!Array.isArray(readings) || !readings.length) throw badRequest('readings (GPS readings over ~15s) are required');
    if (readings.some(r => r.mock)) throw badRequest('Mock location detected in pinning readings. Pinning is blocked.');
    // M13 fix: a pinning request used to accept any lat/lng/accuracy the
    // client invented — the pinned clinic location is the anchor every
    // later geofence check trusts, so validate shape/freshness here too.
    const pinErrors = this.verify.validateReadings(readings, { referenceTime: this.store.now(), maxAgeMinutes: 15 });
    if (pinErrors.length) throw badRequest(`Invalid GPS readings: ${pinErrors.join('; ')}`);
    const best = [...readings].sort((a, b2) => a.accuracy - b2.accuracy)[0]; // LOC-1: keep most accurate
    const r: ClinicRequest = { id: this.store.id(), companyId: u.companyId, doctorId: b.doctorId ? String(b.doctorId) : null, doctorName: String(b.doctorName), specialization: String(b.specialization), doctorClass: String(b.doctorClass) as ClinicRequest['doctorClass'], clinicName: String(b.clinicName), address: String(b.address), readings, lat: best.lat, lng: best.lng, signboardPhotoKey: b.signboardPhotoKey ? String(b.signboardPhotoKey) : null, radiusRequested: b.radiusM ? Number(b.radiusM) : null, status: 'PENDING', requestedBy: u.id, createdAt: this.store.now(), updatedAt: this.store.now() };
    this.store.clinicRequests.set(r.id, r);
    this.store.audit(u.companyId, u.id, u.role, 'CLINIC_PIN_REQUESTED', 'ClinicRequest', r.id);
    this.notifications.notifyManagers(u.companyId, u.id, 'Clinic pinning request', `${u.name} pinned ${r.clinicName} for ${r.doctorName}.`, 'CLINIC_PIN');
    return r;
  }
  @Post('clinics/requests/:id/approve') @Roles('COMPANY_ADMIN', 'MD', 'GM', 'RSM', 'ASM') approvePin(@CurrentUser() u: User, @Param('id') id: string, @Body() b: Record<string, unknown>) {
    const r = this.store.clinicRequests.get(id); if (!r) throw notFound('Clinic request not found');
    this.scope.requireSameCompany(u, r.companyId);
    this.scope.requireNotSelf(u, r.requestedBy, 'clinic pinning request');
    if (r.status !== 'PENDING') throw conflict(`Request is ${r.status}`);
    let doctorId = r.doctorId;
    if (!doctorId) {
      const d: Doctor = { id: this.store.id(), companyId: r.companyId, name: r.doctorName, specialization: r.specialization, doctorClass: r.doctorClass, assignedMrId: r.requestedBy, status: 'ACTIVE', createdAt: this.store.now(), updatedAt: this.store.now() };
      this.store.doctors.set(d.id, d); doctorId = d.id;
    }
    const c: Clinic = { id: this.store.id(), companyId: r.companyId, doctorId: doctorId!, name: r.clinicName, address: r.address, lat: r.lat, lng: r.lng, radiusM: r.radiusRequested, status: 'APPROVED', createdAt: this.store.now(), updatedAt: this.store.now() };
    this.store.clinics.set(c.id, c);
    r.status = 'APPROVED'; r.decidedBy = u.id; r.clinicId = c.id; r.updatedAt = this.store.now();
    if (b.radiusM) c.radiusM = Number(b.radiusM); // manager radius override (LOC-4)
    this.store.audit(r.companyId, u.id, u.role, 'CLINIC_PIN_APPROVED', 'ClinicRequest', r.id, 'PENDING', 'APPROVED');
    return { request: r, clinic: c };
  }
  @Post('clinics/requests/:id/reject') @Roles('COMPANY_ADMIN', 'MD', 'GM', 'RSM', 'ASM') rejectPin(@CurrentUser() u: User, @Param('id') id: string, @Body() b: Record<string, unknown>) {
    const r = this.store.clinicRequests.get(id); if (!r) throw notFound('Clinic request not found');
    this.scope.requireSameCompany(u, r.companyId);
    this.scope.requireNotSelf(u, r.requestedBy, 'clinic pinning request');
    if (r.status !== 'PENDING') throw conflict(`Request is ${r.status}`);
    requireFields(b, ['reason']);
    r.status = 'REJECTED'; r.decidedBy = u.id; r.decisionReason = String(b.reason); r.updatedAt = this.store.now();
    this.store.audit(r.companyId, u.id, u.role, 'CLINIC_PIN_REJECTED', 'ClinicRequest', r.id, 'PENDING', 'REJECTED');
    return r;
  }
}
