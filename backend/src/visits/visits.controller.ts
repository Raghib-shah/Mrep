import { Body, Controller, Get, Headers, Param, Post, Query, UseGuards } from '@nestjs/common';
import { Store } from '../store/store';
import { JwtAuthGuard, Roles, RolesGuard } from '../common/guards';
import { CurrentUser } from '../common/auth-context';
import { badRequest, conflict, notFound, paginate, parsePage, requireFields } from '../common/errors';
import { PolicyService } from '../policy/policy.service';
import { VerificationService } from '../verification/verification.service';
import { ScopeService } from '../common/scope';
import { NotificationsService } from '../notifications/notifications.service';
import { assertSignedFieldAction } from '../common/device-signature';
import { previousFieldPoint } from '../common/anomaly';
import type { GpsReading, User, Visit } from '../store/types';

@Controller('visits')
@UseGuards(JwtAuthGuard, RolesGuard)
export class VisitsController {
  constructor(private store: Store, private policy: PolicyService, private verify: VerificationService, private scope: ScopeService, private notifications: NotificationsService) {}

  private clinicOr404(id: string) { const c = this.store.clinics.get(id); if (!c) throw notFound('Clinic not found'); return c; }
  private deviceState(u: User) { const d = this.store.activeDeviceFor(u.id); return { approved: !!d, attested: !!(d?.attestation?.passed), device: d }; }

  /** Shared judge: used by live start/end, sync, and seed. */
  judgeVisit(v: Visit, readings: GpsReading[], endReadings: GpsReading[], serverTime: string): ReturnType<VerificationService['verify']> {
    const clinic = this.clinicOr404(v.clinicId);
    const { settings, version } = this.policy.effective(v.companyId);
    v.policyVersion = version;
    const user = this.store.users.get(v.employeeId);
    const dev = user ? this.deviceState(user) : { approved: false, attested: false };
    const isDuplicate = [...this.store.visits.values()].some(o => o.id !== v.id && o.employeeId === v.employeeId && o.doctorId === v.doctorId && o.startTime <= (v.endTime ?? v.startTime) && (o.endTime ?? o.startTime) >= v.startTime);
    // HARDENING: previous point = latest consecutive field event
    // (visit start/end or attendance start/end) strictly before this
    // visit — not only the last VERIFIED visit's first reading.
    const prevPoint = previousFieldPoint(this.store, v.employeeId, v.startTime, v.id);
    const outsideDuty = !this.policy.isWithinDutyWindow(settings, v.startTime);
    return this.verify.verify({
      readings, endReadings, clinicLat: clinic.lat, clinicLng: clinic.lng, clinicRadiusM: clinic.radiusM,
      startTime: v.startTime, endTime: v.endTime ?? v.startTime, deviceTime: v.deviceEndTime ?? v.deviceStartTime ?? v.startTime, serverTime,
      policy: settings, policyVersion: version, deviceApproved: dev.approved, deviceAttested: dev.attested,
      isDuplicate, previousPoint: prevPoint, outsideDuty, outsideDutyReason: v.outsideDutyReason,
      isOffline: v.status === 'PROVISIONAL', fromReplacedDevice: false,
    });
  }

  @Post('start') start(@CurrentUser() u: User, @Body() b: Record<string, unknown>, @Headers('x-device-id') deviceId: string | undefined) {
    requireFields(b, ['doctorId', 'clinicId', 'readings']);
    if (!u.companyId) throw badRequest('No company');
    // Signature before the idempotency shortcut (tampered replay must
    // not claim DUPLICATE_IGNORED / the stored record).
    assertSignedFieldAction(this.store, u, deviceId, 'visit.start', b);
    const readings = b.readings as GpsReading[];
    if (b.clientId) { const idem = this.store.idempotency.get(`${u.id}:visit-start:${String(b.clientId)}`); if (idem) return idem; }
    const clinic = this.clinicOr404(String(b.clinicId));
    // SECURITY-AUDIT fix: the clinic lookup had no tenant check — an MR
    // could start a visit at another company's clinic.
    if (clinic.companyId !== u.companyId) throw notFound('Clinic not found');
    const doctor = this.store.doctors.get(String(b.doctorId));
    if (!doctor || doctor.companyId !== u.companyId) throw notFound('Doctor not found');
    if (clinic.status !== 'APPROVED') throw badRequest('Clinic is not approved');
    const { settings, version } = this.policy.effective(u.companyId);
    const serverTime = this.store.now();
    // M13 fix: an empty readings array used to slip past every check below
    // (best == null skips geofence/accuracy, [].some(mock) is false) and
    // start a visit with NO GPS at all. Validate shape/freshness first.
    const readingErrors = this.verify.validateReadings(readings, { referenceTime: serverTime, maxAgeMinutes: 15 });
    if (readingErrors.length) throw badRequest(`Invalid GPS readings: ${readingErrors.join('; ')}`);
    // OPS-7/8: visit does not start beyond geofence / poor accuracy — surface distance honestly.
    const best = this.verify.bestReading(readings);
    if (best) {
      const dist = this.verify.haversineM(clinic.lat, clinic.lng, best.lat, best.lng);
      const radius = clinic.radiusM ?? settings.geofenceRadiusM;
      if (dist > radius) throw badRequest(`You are ${dist.toFixed(0)}m from ${clinic.name} (allowed ${radius}m). Move closer and try again, or send a Request Review with a photo and reason.`);
      if (best.accuracy > settings.maxGpsAccuracyM) throw badRequest(`GPS accuracy is ${best.accuracy}m (max ${settings.maxGpsAccuracyM}m). Move to open sky and try again.`);
    }
    if (readings.some(r => r.mock)) throw badRequest('Mock location detected. Visit cannot start (SEC-4).');
    const v: Visit = { id: this.store.id(), companyId: u.companyId, employeeId: u.id, doctorId: String(b.doctorId), clinicId: clinic.id, planEntryId: b.planEntryId ? String(b.planEntryId) : null, clientId: b.clientId ? String(b.clientId) : null, status: 'IN_PROGRESS', verdict: 'PROVISIONAL', reasons: [], startTime: serverTime, deviceStartTime: String(b.deviceTime ?? serverTime), readings, endReadings: [], policyVersion: version, serverTime, outsideDutyReason: b.outsideDutyReason ? String(b.outsideDutyReason) : null, unplannedReason: b.unplannedReason ? String(b.unplannedReason) : null, reviewRequested: false, createdAt: serverTime, updatedAt: serverTime };
    this.store.visits.set(v.id, v);
    this.store.audit(u.companyId, u.id, u.role, 'VISIT_STARTED', 'Visit', v.id);
    if (b.clientId) this.store.idempotency.set(`${u.id}:visit-start:${String(b.clientId)}`, v);
    return v;
  }
  /** Step 6: planned-visit Request Review (OPS-9) as a first-class record.
   *  A planned visit that could never start has no visit id and no readings,
   *  so POST /visits/:id/request-review (404 on a local UUID) and POST /sync
   *  (REJECTED: Clinic not found) could never record it. This creates the
   *  FLAGGED review record directly — never Verified — idempotent by clientId.
   *  Shared by the live endpoint below and POST /sync. */
  createPlannedReview(u: User, b: Record<string, unknown>) {
    requireFields(b, ['doctorId', 'reason']);
    if (!u.companyId) throw badRequest('No company');
    const clientId = String(b.clientId ?? '');
    if (clientId) {
      const existing = this.store.idempotency.get(`${u.id}:planned-review:${clientId}`);
      if (existing) return existing;
    }
    const doctor = this.store.doctors.get(String(b.doctorId));
    if (!doctor || doctor.companyId !== u.companyId) throw badRequest('Doctor not found');
    let clinic = b.clinicId ? this.store.clinics.get(String(b.clinicId)) : undefined;
    if (clinic && clinic.companyId !== u.companyId) throw badRequest('Clinic not found');
    if (!clinic) {
      clinic = [...this.store.clinics.values()].find(c => c.doctorId === doctor.id && c.companyId === u.companyId && c.status === 'APPROVED');
    }
    if (!clinic) throw badRequest('Clinic not found');
    const serverTime = this.store.now();
    const { version } = this.policy.effective(u.companyId);
    const v: Visit = { id: this.store.id(), companyId: u.companyId, employeeId: u.id, doctorId: doctor.id, clinicId: clinic.id, planEntryId: b.planEntryId ? String(b.planEntryId) : null, clientId: clientId || null, status: 'FLAGGED', verdict: 'FLAGGED', reasons: [`REVIEW_REQUESTED: ${String(b.reason)}`], startTime: serverTime, deviceStartTime: serverTime, readings: [], endReadings: [], policyVersion: version, serverTime, reviewRequested: true, reviewNote: String(b.reason), createdAt: serverTime, updatedAt: serverTime };
    this.store.visits.set(v.id, v);
    this.store.audit(u.companyId, u.id, u.role, 'VISIT_REVIEW_REQUESTED', 'Visit', v.id);
    this.notifications.notifyManagers(u.companyId, u.id, 'Visit review requested', `${u.name} requested review for ${doctor.name}: ${String(b.reason)}`, 'VISIT_REVIEW');
    if (clientId) this.store.idempotency.set(`${u.id}:planned-review:${clientId}`, v);
    return v;
  }
  @Post('planned-review') plannedReview(@CurrentUser() u: User, @Body() b: Record<string, unknown>, @Headers('x-device-id') deviceId: string | undefined) {
    // Verified here (kind visit.planned-review); the /sync path verifies
    // with its sync kind before calling createPlannedReview.
    assertSignedFieldAction(this.store, u, deviceId, 'visit.planned-review', b);
    return this.createPlannedReview(u, b);
  }
  @Post(':id/end') end(@CurrentUser() u: User, @Param('id') id: string, @Body() b: Record<string, unknown>, @Headers('x-device-id') deviceId: string | undefined) {
    const v = this.store.visits.get(id); if (!v) throw notFound('Visit not found');
    // SECURITY-AUDIT fix: a manager of ANOTHER company could end any
    // visit — the manager branch never checked the tenant.
    this.scope.requireSameCompany(u, v.companyId);
    if (v.employeeId !== u.id && !['COMPANY_ADMIN', 'MD', 'GM', 'RSM', 'ASM'].includes(u.role)) throw badRequest('Not your visit');
    // Device binding + signature apply to the field flow (the employee
    // ending their OWN visit from their phone); a manager closing
    // another user's visit from the web dashboard has no field device
    // and is exempt, covered by role + tenant rules above.
    if (v.employeeId === u.id) assertSignedFieldAction(this.store, u, deviceId, 'visit.end', b);
    if (v.status !== 'IN_PROGRESS') throw conflict(`Visit is ${v.status}`);
    const endReadings = (b.readings ?? v.readings) as GpsReading[];
    const serverTime = this.store.now();
    v.endTime = serverTime; v.deviceEndTime = String(b.deviceTime ?? serverTime); v.endReadings = endReadings;
    const result = this.judgeVisit(v, v.readings, endReadings, serverTime);
    v.verdict = result.verdict === 'VERIFIED' ? 'VERIFIED' : result.verdict === 'REJECTED' ? 'REJECTED' : 'FLAGGED';
    v.status = v.verdict === 'VERIFIED' ? 'VERIFIED' : v.verdict === 'REJECTED' ? 'REJECTED' : 'FLAGGED';
    v.reasons = result.reasons; v.distanceM = result.distanceM; v.accuracyM = result.accuracyM; v.durationMinutes = result.durationMinutes; v.updatedAt = serverTime;
    this.store.audit(v.companyId, u.id, u.role, 'VISIT_ENDED', 'Visit', v.id, 'IN_PROGRESS', v.status);
    if (v.status === 'FLAGGED') this.notifications.notifyManagers(v.companyId, u.id, 'Flagged visit', `Visit to ${this.store.doctors.get(v.doctorId)?.name ?? 'doctor'} flagged: ${v.reasons.join('; ')}`, 'FLAGGED_VISIT');
    return v;
  }
  @Post(':id/dcr') dcr(@CurrentUser() u: User, @Param('id') id: string, @Body() b: Record<string, unknown>, @Headers('x-device-id') deviceId: string | undefined) {
    const v = this.store.visits.get(id); if (!v) throw notFound('Visit not found');
    if (v.employeeId !== u.id) throw badRequest('Not your visit');
    requireFields(b, ['summary']);
    assertSignedFieldAction(this.store, u, deviceId, 'visit.dcr', b);
    const serverTime = this.store.now();
    v.dcr = { summary: String(b.summary), productsDiscussed: Array.isArray(b.productsDiscussed) ? (b.productsDiscussed as string[]) : undefined, samplesGiven: Array.isArray(b.samplesGiven) ? (b.samplesGiven as string[]) : undefined, doctorFeedback: b.doctorFeedback ? String(b.doctorFeedback) : undefined, nextFollowUpDate: b.nextFollowUpDate ? String(b.nextFollowUpDate) : null, outcome: b.outcome ? String(b.outcome) : undefined, submittedAt: serverTime };
    v.updatedAt = serverTime;
    this.store.audit(v.companyId, u.id, u.role, 'DCR_SUBMITTED', 'Visit', v.id);
    return v;
  }
  @Get() list(@CurrentUser() u: User, @Query() q: Record<string, unknown>) {
    let all = [...this.store.visits.values()].filter(v => this.scope.sameCompany(u, v.companyId));
    if (q.employeeId) all = all.filter(v => v.employeeId === String(q.employeeId));
    if (u.role === 'MR') all = all.filter(v => v.employeeId === u.id);
    if (q.from) all = all.filter(v => v.startTime.slice(0, 10) >= String(q.from));
    if (q.to) all = all.filter(v => v.startTime.slice(0, 10) <= String(q.to));
    if (q.status) all = all.filter(v => v.status === String(q.status) || v.verdict === String(q.status));
    all.sort((a, b) => b.startTime.localeCompare(a.startTime));
    return paginate(all, parsePage(q).page, parsePage(q).limit);
  }
  @Get(':id') get(@CurrentUser() u: User, @Param('id') id: string) {
    const v = this.store.visits.get(id); if (!v) throw notFound('Visit not found');
    this.scope.requireSameCompany(u, v.companyId);
    if (u.role === 'MR' && v.employeeId !== u.id) throw badRequest('Not your visit');
    return v;
  }
  @Post(':id/request-review') requestReview(@CurrentUser() u: User, @Param('id') id: string, @Body() b: Record<string, unknown>, @Headers('x-device-id') deviceId: string | undefined) {
    const v = this.store.visits.get(id); if (!v) throw notFound('Visit not found');
    if (v.employeeId !== u.id) throw badRequest('Not your visit');
    requireFields(b, ['reason']);
    assertSignedFieldAction(this.store, u, deviceId, 'visit.request-review', b);
    v.reviewRequested = true; v.reviewNote = String(b.reason);
    if (v.status === 'IN_PROGRESS' || v.status === 'PROVISIONAL') { v.status = 'FLAGGED'; v.verdict = 'FLAGGED'; v.reasons = [...v.reasons, `REVIEW_REQUESTED: ${String(b.reason)}`]; }
    this.store.audit(v.companyId, u.id, u.role, 'VISIT_REVIEW_REQUESTED', 'Visit', v.id);
    this.notifications.notifyManagers(v.companyId, u.id, 'Visit review requested', `${u.name} requested review: ${String(b.reason)}`, 'VISIT_REVIEW');
    return v;
  }
  @Post(':id/review') @Roles('COMPANY_ADMIN', 'MD', 'GM', 'RSM', 'ASM') review(@CurrentUser() u: User, @Param('id') id: string, @Body() b: Record<string, unknown>) {
    const v = this.store.visits.get(id); if (!v) throw notFound('Visit not found');
    this.scope.requireSameCompany(u, v.companyId);
    this.scope.requireNotSelf(u, v.employeeId, 'visit review');
    requireFields(b, ['decision']);
    const decision = String(b.decision).toLowerCase();
    if (!['approve', 'flag', 'reject'].includes(decision)) throw badRequest("decision must be approve, flag or reject");
    const old = v.status;
    v.status = decision === 'approve' ? 'VERIFIED' : decision === 'reject' ? 'REJECTED' : 'FLAGGED';
    v.verdict = v.status === 'VERIFIED' ? 'VERIFIED' : v.status === 'REJECTED' ? 'REJECTED' : 'FLAGGED';
    v.reviewedBy = u.id; v.reviewDecision = decision; v.updatedAt = this.store.now();
    if (b.note) v.reasons = [...v.reasons, `MANAGER_REVIEW: ${String(b.note)}`];
    this.store.audit(v.companyId, u.id, u.role, 'VISIT_REVIEWED', 'Visit', v.id, old, v.status);
    return v;
  }
}
