import { Body, Controller, Headers, Post, UseGuards } from '@nestjs/common';
import { Store } from '../store/store';
import { JwtAuthGuard } from '../common/guards';
import { CurrentUser } from '../common/auth-context';
import { badRequest } from '../common/errors';
import { PolicyService } from '../policy/policy.service';
import { VerificationService } from '../verification/verification.service';
import type { GpsReading, User, Visit } from '../store/types';
import { VisitsController } from '../visits/visits.controller';
import { assertDeviceBinding } from '../common/device-binding';
import { verifyDeviceSignature } from '../common/device-signature';
import { previousFieldPoint } from '../common/anomaly';
import { NotificationsService } from '../notifications/notifications.service';

/** Offline sync (OFF-2/3/6): batch with per-record verdicts, clientId
 *  idempotency — a retry never creates a duplicate. Offline visits start
 *  Provisional and are judged by the SAME engine as live visits. */
@Controller('sync')
@UseGuards(JwtAuthGuard)
export class SyncController {
  constructor(private store: Store, private policy: PolicyService, private verify: VerificationService, private visitsCtrl: VisitsController, private notifications: NotificationsService) {}

  /** SECURITY-AUDIT fix: unbounded arrays let one request queue thousands
   *  of records (memory/CPU DoS). Cap each category per request. */
  private static readonly MAX_BATCH = 200;

  @Post() sync(@CurrentUser() u: User, @Body() b: Record<string, unknown>, @Headers('x-device-id') deviceId: string | undefined) {
    if (!u.companyId) throw badRequest('No company');
    // SECURITY-AUDIT fix: field sync must come from the user's approved
    // device (lenient by default, strict when DEVICE_BINDING_STRICT=true).
    assertDeviceBinding(this.store, u, deviceId, { requireApprovedDevice: true });
    // Every synced record must carry a valid device signature (M15:
    // the offline outbox is editable plaintext — the signature is what
    // proves the payload was not altered after capture). Verification
    // runs BEFORE any duplicate/idempotency or outside-duty shortcut,
    // so an unsigned/tampered replay is REJECTED, never
    // DUPLICATE_IGNORED or IGNORED_OUTSIDE_DUTY.
    const device = this.store.activeDeviceFor(u.id)!;
    const out: { attendance: unknown[]; visits: unknown[]; dcrs: unknown[]; tracking: unknown[] } = { attendance: [], visits: [], dcrs: [], tracking: [] };
    const attendance = ((b.attendance ?? []) as Record<string, unknown>[]).slice(0, SyncController.MAX_BATCH);
    const visits = ((b.visits ?? []) as Record<string, unknown>[]).slice(0, SyncController.MAX_BATCH);
    const dcrs = ((b.dcrs ?? []) as Record<string, unknown>[]).slice(0, SyncController.MAX_BATCH);
    const tracking = ((b.tracking ?? []) as Record<string, unknown>[]).slice(0, SyncController.MAX_BATCH);

    for (const a of attendance) {
      const clientId = String(a.clientId ?? '');
      const sig = verifyDeviceSignature(device, `sync.attendance.${a.type ? String(a.type) : 'attendance'}`, a);
      if (!sig.ok) { out.attendance.push({ clientId, status: 'REJECTED', reason: sig.reason }); continue; }
      const key = clientId ? `${u.id}:attendance:${clientId}` : '';
      if (key && this.store.idempotency.has(key)) { out.attendance.push({ clientId, status: 'DUPLICATE_IGNORED', record: this.store.idempotency.get(key) }); continue; }
      // SECURITY-AUDIT fix: synced attendance previously accepted ANY
      // date/start/end with no GPS at all — an MR could invent whole
      // working days offline. Now: the date must be real (not future,
      // not older than 7 days), a GPS reading is required, and the record
      // is judged by the same attendance verifier as live start-day.
      const date = String(a.date ?? this.policy.karachiParts(this.store.now()).date);
      const serverDate = this.policy.karachiParts(this.store.now()).date;
      const ageDays = (new Date(`${serverDate}T00:00:00Z`).getTime() - new Date(`${date}T00:00:00Z`).getTime()) / 86400000;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || ageDays < 0 || ageDays > 7) {
        out.attendance.push({ clientId, status: 'REJECTED', reason: 'Invalid attendance date (must be today or within the last 7 days)' });
        continue;
      }
      const readings: GpsReading[] = Array.isArray(a.readings) && a.readings.length
        ? (a.readings as GpsReading[])
        : (a.latitude !== undefined && a.longitude !== undefined
          ? [{ lat: Number(a.latitude), lng: Number(a.longitude), accuracy: Number(a.accuracyM ?? a.accuracy ?? 0), mock: Boolean((a as Record<string, unknown>).mock), timestamp: String(a.deviceTime ?? a.startTime ?? this.store.now()) }]
          : []);
      if (!readings.length || readings.some(r => !Number.isFinite(r.lat) || !Number.isFinite(r.lng))) {
        out.attendance.push({ clientId, status: 'REJECTED', reason: 'NO_GPS_READINGS: attendance requires a GPS reading' });
        continue;
      }
      const { settings, version } = this.policy.effective(u.companyId);
      const serverTime = this.store.now();
      const dev = this.store.activeDeviceFor(u.id);
      // M13 fix: synced attendance is judged against the EVENT time
      // (deviceTime), not "now" — an offline day synced hours later is
      // legitimate, but its readings must still be well-formed and near
      // the time the day was started.
      const syncReadingErrors = this.verify.validateReadings(readings, { referenceTime: String(a.deviceTime ?? serverTime), maxAgeMinutes: 60 });
      if (syncReadingErrors.length) {
        out.attendance.push({ clientId, status: 'REJECTED', reason: `INVALID_GPS_READINGS: ${syncReadingErrors.join('; ')}` });
        continue;
      }
      const verdict = this.verify.verifyAttendance({
        readings,
        deviceTime: String(a.deviceTime ?? serverTime),
        serverTime,
        policy: settings,
        deviceApproved: !!dev,
        deviceAttested: !!(dev?.attestation?.passed),
        referenceTime: String(a.deviceTime ?? serverTime),
        maxAgeMinutes: 60,
        previousPoint: previousFieldPoint(this.store, u.id, String(a.startTime ?? a.deviceTime ?? serverTime)),
        eventTime: String(a.startTime ?? a.deviceTime ?? serverTime),
      });
      if (verdict.verdict === 'REJECTED') {
        out.attendance.push({ clientId, status: 'REJECTED', reason: verdict.reasons.join('; ') });
        continue;
      }
      const best = this.verify.bestReading(readings);
      const rec = { id: this.store.id(), companyId: u.companyId, employeeId: u.id, date, clientId: clientId || null, startTime: a.startTime ? String(a.startTime) : null, endTime: a.endTime ? String(a.endTime) : null, startLat: best?.lat ?? null, startLng: best?.lng ?? null, endLat: best?.lat ?? null, endLng: best?.lng ?? null, late: false, earlyDeparture: false, autoClosed: false, status: a.endTime ? 'CLOSED' as const : 'OPEN' as const, anomalyReasons: verdict.verdict === 'FLAGGED' ? verdict.reasons : [], policyVersion: version, deviceTime: a.deviceTime ? String(a.deviceTime) : null, serverTime, createdAt: this.store.now() };
      this.store.attendance.set(rec.id, rec);
      if (key) this.store.idempotency.set(key, rec);
      if (verdict.verdict === 'FLAGGED') {
        this.store.audit(u.companyId, u.id, u.role, 'ATTENDANCE_SYNC_FLAGGED', 'Attendance', rec.id, null, verdict.reasons.join('; '));
        this.notifications.notifyManagers(u.companyId, u.id, 'Flagged attendance', `${u.name} synced attendance flagged: ${verdict.reasons.join('; ')}`, 'FLAGGED_ATTENDANCE');
      }
      out.attendance.push({ clientId, status: 'ACCEPTED', verification: verdict.verdict, reasons: verdict.reasons, record: rec });
    }
    for (const v of visits) {
      const clientId = String(v.clientId ?? '');
      const sig = verifyDeviceSignature(device, `sync.visit.${v.type ? String(v.type) : 'visit'}`, v);
      if (!sig.ok) { out.visits.push({ clientId, status: 'REJECTED', reason: sig.reason }); continue; }
      // Step 6: a planned-visit Request Review is not a visit record — it
      // has no clinicId/times/readings, so the normal sync path would reject
      // it as 'Clinic not found' forever. Route it to the planned-review
      // record instead (FLAGGED, never Verified, idempotent by clientId).
      if (String(v.type ?? '') === 'request-review') {
        try {
          const rec = this.visitsCtrl.createPlannedReview(u, v);
          out.visits.push({ clientId, status: 'FLAGGED', verdict: 'FLAGGED', record: rec });
        } catch (e) {
          const r = (e as { response?: { error?: { message?: string } }; message?: string }).response?.error?.message ?? (e instanceof Error ? e.message : 'Request review failed');
          out.visits.push({ clientId, status: 'REJECTED', reason: r });
        }
        continue;
      }
      const key = clientId ? `${u.id}:visit:${clientId}` : '';
      if (key && this.store.idempotency.has(key)) { out.visits.push({ clientId, status: 'DUPLICATE_IGNORED', record: this.store.idempotency.get(key) }); continue; }
      // A visit already started live (POST /visits/start) is stored under the
      // visit-start: key — the same clientId must not create a second record
      // when the phone later syncs its outbox copy (Step 4 E2E finding).
      const liveKey = clientId ? `${u.id}:visit-start:${clientId}` : '';
      if (liveKey && this.store.idempotency.has(liveKey)) { out.visits.push({ clientId, status: 'DUPLICATE_IGNORED', record: this.store.idempotency.get(liveKey) }); continue; }
      const clinicId = String(v.clinicId ?? '');
      const clinic = this.store.clinics.get(clinicId);
      if (!clinic) { out.visits.push({ clientId, status: 'REJECTED', reason: 'Clinic not found' }); continue; }
      // SECURITY-AUDIT fix: a visit could reference a clinic (or doctor)
      // of ANOTHER company — the lookup had no tenant check, so an MR
      // could get a visit "verified" at a clinic that is not theirs.
      if (clinic.companyId !== u.companyId) { out.visits.push({ clientId, status: 'REJECTED', reason: 'Clinic not found' }); continue; }
      const doctorId = String(v.doctorId ?? '');
      const doctor = doctorId ? this.store.doctors.get(doctorId) : undefined;
      if (doctorId && (!doctor || doctor.companyId !== u.companyId)) { out.visits.push({ clientId, status: 'REJECTED', reason: 'Doctor not found' }); continue; }
      const readings = (v.readings ?? []) as GpsReading[];
      const endReadings = (v.endReadings ?? readings) as GpsReading[];
      const rec: Visit = { id: this.store.id(), companyId: u.companyId, employeeId: u.id, doctorId: String(v.doctorId ?? ''), clinicId, planEntryId: v.planEntryId ? String(v.planEntryId) : null, clientId: clientId || null, status: 'PROVISIONAL', verdict: 'PROVISIONAL', reasons: [], startTime: String(v.startTime ?? this.store.now()), endTime: v.endTime ? String(v.endTime) : null, deviceStartTime: v.deviceStartTime ? String(v.deviceStartTime) : null, deviceEndTime: v.deviceEndTime ? String(v.deviceEndTime) : null, readings, endReadings, policyVersion: this.policy.effective(u.companyId).version, serverTime: this.store.now(), outsideDutyReason: v.outsideDutyReason ? String(v.outsideDutyReason) : null, unplannedReason: v.unplannedReason ? String(v.unplannedReason) : null, reviewRequested: false, createdAt: this.store.now(), updatedAt: this.store.now() };
      this.store.visits.set(rec.id, rec);
      const result = this.visitsCtrl.judgeVisit(rec, readings, endReadings, this.store.now());
      rec.verdict = result.verdict === 'VERIFIED' ? 'VERIFIED' : result.verdict === 'REJECTED' ? 'REJECTED' : 'FLAGGED';
      rec.status = rec.verdict === 'VERIFIED' ? 'VERIFIED' : rec.verdict === 'REJECTED' ? 'REJECTED' : 'FLAGGED';
      rec.reasons = result.reasons; rec.distanceM = result.distanceM; rec.accuracyM = result.accuracyM; rec.durationMinutes = result.durationMinutes; rec.updatedAt = this.store.now();
      if (key) this.store.idempotency.set(key, rec);
      this.store.audit(u.companyId, u.id, u.role, 'VISIT_SYNCED', 'Visit', rec.id, 'PROVISIONAL', rec.status);
      if (rec.status === 'FLAGGED') this.notifications.notifyManagers(u.companyId, u.id, 'Flagged visit', `Synced visit flagged: ${rec.reasons.join('; ')}`, 'FLAGGED_VISIT');
      out.visits.push({ clientId, status: rec.status, verdict: rec.verdict, reasons: rec.reasons, record: rec });
    }
    for (const d of dcrs) {
      const sig = verifyDeviceSignature(device, 'sync.dcr', d);
      if (!sig.ok) { out.dcrs.push({ visitId: d.visitId, status: 'REJECTED', reason: sig.reason }); continue; }
      const visit = this.store.visits.get(String(d.visitId ?? ''));
      if (!visit) { out.dcrs.push({ visitId: d.visitId, status: 'REJECTED', reason: 'Visit not found' }); continue; }
      // SECURITY-AUDIT fix: the DCR loop never checked ownership — ANY
      // authenticated user could overwrite the DCR of ANY visit in ANY
      // company by visit id (live PoC: mr.ali overwrote another MR's DCR).
      // Only the visit's own MR, in the same company, may file its DCR.
      if (visit.companyId !== u.companyId || visit.employeeId !== u.id) { out.dcrs.push({ visitId: d.visitId, status: 'REJECTED', reason: 'Not your visit' }); continue; }
      visit.dcr = { summary: String(d.summary ?? ''), productsDiscussed: Array.isArray(d.productsDiscussed) ? (d.productsDiscussed as string[]) : undefined, samplesGiven: Array.isArray(d.samplesGiven) ? (d.samplesGiven as string[]) : undefined, doctorFeedback: d.doctorFeedback ? String(d.doctorFeedback) : undefined, nextFollowUpDate: d.nextFollowUpDate ? String(d.nextFollowUpDate) : null, outcome: d.outcome ? String(d.outcome) : undefined, submittedAt: this.store.now() };
      out.dcrs.push({ visitId: d.visitId, status: 'ACCEPTED', record: visit.dcr });
    }
    for (const tp of tracking) {
      const clientId = String(tp.clientId ?? '');
      const sig = verifyDeviceSignature(device, 'sync.tracking', tp);
      if (!sig.ok) { out.tracking.push({ clientId, status: 'REJECTED', reason: sig.reason }); continue; }
      const key = clientId ? `${u.id}:tracking:${clientId}` : '';
      if (key && this.store.idempotency.has(key)) { out.tracking.push({ clientId, status: 'DUPLICATE_IGNORED' }); continue; }
      const point = { id: this.store.id(), companyId: u.companyId, employeeId: u.id, clientId: clientId || null, lat: Number(tp.lat), lng: Number(tp.lng), accuracy: Number(tp.accuracy ?? 0), mock: Boolean(tp.mock), batteryPct: tp.batteryPct ? Number(tp.batteryPct) : undefined, timestamp: String(tp.timestamp ?? this.store.now()), serverTime: this.store.now() };
      // TRK-1: server ignores location data received outside the duty window.
      const { settings } = this.policy.effective(u.companyId);
      if (!this.policy.isWithinDutyWindow(settings, point.timestamp)) { out.tracking.push({ clientId, status: 'IGNORED_OUTSIDE_DUTY' }); continue; }
      this.store.tracking.set(point.id, point);
      if (key) this.store.idempotency.set(key, point);
      out.tracking.push({ clientId, status: 'ACCEPTED', record: point });
    }
    return { syncedAt: this.store.now(), results: out };
  }
}
