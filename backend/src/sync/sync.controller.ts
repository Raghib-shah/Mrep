import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { Store } from '../store/store';
import { JwtAuthGuard } from '../common/guards';
import { CurrentUser } from '../common/auth-context';
import { badRequest } from '../common/errors';
import { PolicyService } from '../policy/policy.service';
import { VerificationService } from '../verification/verification.service';
import type { GpsReading, User, Visit } from '../store/types';
import { VisitsController } from '../visits/visits.controller';

/** Offline sync (OFF-2/3/6): batch with per-record verdicts, clientId
 *  idempotency — a retry never creates a duplicate. Offline visits start
 *  Provisional and are judged by the SAME engine as live visits. */
@Controller('sync')
@UseGuards(JwtAuthGuard)
export class SyncController {
  constructor(private store: Store, private policy: PolicyService, private verify: VerificationService, private visitsCtrl: VisitsController) {}

  @Post() sync(@CurrentUser() u: User, @Body() b: Record<string, unknown>) {
    if (!u.companyId) throw badRequest('No company');
    const out: { attendance: unknown[]; visits: unknown[]; dcrs: unknown[]; tracking: unknown[] } = { attendance: [], visits: [], dcrs: [], tracking: [] };
    const attendance = (b.attendance ?? []) as Record<string, unknown>[];
    const visits = (b.visits ?? []) as Record<string, unknown>[];
    const dcrs = (b.dcrs ?? []) as Record<string, unknown>[];
    const tracking = (b.tracking ?? []) as Record<string, unknown>[];

    for (const a of attendance) {
      const clientId = String(a.clientId ?? '');
      const key = clientId ? `${u.id}:attendance:${clientId}` : '';
      if (key && this.store.idempotency.has(key)) { out.attendance.push({ clientId, status: 'DUPLICATE_IGNORED', record: this.store.idempotency.get(key) }); continue; }
      const date = String(a.date ?? this.policy.karachiParts(this.store.now()).date);
      const rec = { id: this.store.id(), companyId: u.companyId, employeeId: u.id, date, clientId: clientId || null, startTime: a.startTime ? String(a.startTime) : null, endTime: a.endTime ? String(a.endTime) : null, startLat: null, startLng: null, endLat: null, endLng: null, late: false, earlyDeparture: false, autoClosed: false, status: a.endTime ? 'CLOSED' as const : 'OPEN' as const, policyVersion: this.policy.effective(u.companyId).version, deviceTime: a.deviceTime ? String(a.deviceTime) : null, serverTime: this.store.now(), createdAt: this.store.now() };
      this.store.attendance.set(rec.id, rec);
      if (key) this.store.idempotency.set(key, rec);
      out.attendance.push({ clientId, status: 'ACCEPTED', record: rec });
    }
    for (const v of visits) {
      const clientId = String(v.clientId ?? '');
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
      out.visits.push({ clientId, status: rec.status, verdict: rec.verdict, reasons: rec.reasons, record: rec });
    }
    for (const d of dcrs) {
      const visit = this.store.visits.get(String(d.visitId ?? ''));
      if (!visit) { out.dcrs.push({ visitId: d.visitId, status: 'REJECTED', reason: 'Visit not found' }); continue; }
      visit.dcr = { summary: String(d.summary ?? ''), productsDiscussed: Array.isArray(d.productsDiscussed) ? (d.productsDiscussed as string[]) : undefined, samplesGiven: Array.isArray(d.samplesGiven) ? (d.samplesGiven as string[]) : undefined, doctorFeedback: d.doctorFeedback ? String(d.doctorFeedback) : undefined, nextFollowUpDate: d.nextFollowUpDate ? String(d.nextFollowUpDate) : null, outcome: d.outcome ? String(d.outcome) : undefined, submittedAt: this.store.now() };
      out.dcrs.push({ visitId: d.visitId, status: 'ACCEPTED', record: visit.dcr });
    }
    for (const tp of tracking) {
      const clientId = String(tp.clientId ?? '');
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
