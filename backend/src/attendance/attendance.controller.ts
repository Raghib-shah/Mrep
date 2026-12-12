import { Body, Controller, Get, Headers, Post, Query, UseGuards } from '@nestjs/common';
import { Store } from '../store/store';
import { JwtAuthGuard } from '../common/guards';
import { CurrentUser } from '../common/auth-context';
import { badRequest, conflict, notFound, paginate, parsePage, requireFields } from '../common/errors';
import { PolicyService } from '../policy/policy.service';
import { VerificationService } from '../verification/verification.service';
import { ScopeService } from '../common/scope';
import { assertSignedFieldAction } from '../common/device-signature';
import { previousFieldPoint } from '../common/anomaly';
import { NotificationsService } from '../notifications/notifications.service';
import type { Attendance, GpsReading, User } from '../store/types';
import { approvedLeaveOn } from '../common/leave';

@Controller('attendance')
@UseGuards(JwtAuthGuard)
export class AttendanceController {
  constructor(private store: Store, private policy: PolicyService, private verify: VerificationService, private scope: ScopeService, private notifications: NotificationsService) {}
  private deviceOk(u: User): { approved: boolean; attested: boolean } {
    const d = this.store.activeDeviceFor(u.id);
    return { approved: !!d, attested: !!(d?.attestation?.passed) };
  }
  private todayKey(): string { return this.policy.karachiParts(new Date().toISOString()).date; }

  @Post('start-day') startDay(@CurrentUser() u: User, @Body() b: Record<string, unknown>, @Headers('x-device-id') deviceId: string | undefined) {
    requireFields(b, ['readings']);
    if (!u.companyId) throw badRequest('No company');
    // Device signature first — before the already-started/idempotency
    // shortcuts, so an unsigned/tampered replay cannot claim them.
    assertSignedFieldAction(this.store, u, deviceId, 'attendance.start-day', b);
    const readings = b.readings as GpsReading[];
    // SECURITY-AUDIT fix: the date came from the client — an MR could
    // start a day for any past/future date (live PoC: 2026-01-05 accepted).
    // The server date is authoritative for live attendance.
    const date = this.todayKey();
    const key = `${u.id}:${date}`;
    const existing = [...this.store.attendance.values()].find(a => a.employeeId === u.id && a.date === date);
    if (existing?.startTime) throw conflict('Day already started');
    if (b.clientId) { const idem = this.store.idempotency.get(`${u.id}:attendance:${String(b.clientId)}`); if (idem) return idem; }
    const { settings, version } = this.policy.effective(u.companyId);
    const serverTime = this.store.now();
    const dev = this.deviceOk(u);
    const v = this.verify.verifyAttendance({ readings, deviceTime: String(b.deviceTime ?? serverTime), serverTime, policy: settings, deviceApproved: dev.approved, deviceAttested: dev.attested, previousPoint: previousFieldPoint(this.store, u.id, serverTime), eventTime: serverTime });
    if (v.verdict === 'REJECTED') throw badRequest(`Start Day rejected: ${v.reasons.join('; ')}`);
    const lateMin = this.policy.lateMinutes(settings, serverTime);
    const best = this.verify.bestReading(readings);
    const rec: Attendance = { id: this.store.id(), companyId: u.companyId, employeeId: u.id, date, clientId: b.clientId ? String(b.clientId) : null, startTime: serverTime, startLat: best?.lat ?? null, startLng: best?.lng ?? null, late: lateMin > 0, earlyDeparture: false, autoClosed: false, status: 'OPEN', anomalyReasons: v.verdict === 'FLAGGED' ? v.reasons : [], policyVersion: version, deviceTime: String(b.deviceTime ?? serverTime), serverTime, createdAt: serverTime };
    this.store.attendance.set(rec.id, rec);
    this.store.audit(u.companyId, u.id, u.role, 'ATTENDANCE_START', 'Attendance', rec.id, null, `late=${rec.late}`);
    if (v.verdict === 'FLAGGED') {
      this.store.audit(u.companyId, u.id, u.role, 'ATTENDANCE_FLAGGED', 'Attendance', rec.id, null, v.reasons.join('; '));
      this.notifications.notifyManagers(u.companyId, u.id, 'Flagged attendance', `${u.name} start-day flagged: ${v.reasons.join('; ')}`, 'FLAGGED_ATTENDANCE');
    }
    if (b.clientId) this.store.idempotency.set(`${u.id}:attendance:${String(b.clientId)}`, rec);
    void key;
    return { ...rec, verification: v, lateMinutes: lateMin };
  }
  @Post('end-day') endDay(@CurrentUser() u: User, @Body() b: Record<string, unknown>, @Headers('x-device-id') deviceId: string | undefined) {
    if (!u.companyId) throw badRequest('No company');
    assertSignedFieldAction(this.store, u, deviceId, 'attendance.end-day', b);
    const date = String(b.date ?? this.todayKey());
    const rec = [...this.store.attendance.values()].find(a => a.employeeId === u.id && a.date === date);
    if (!rec) throw notFound('No attendance record for today — start the day first');
    if (rec.status !== 'OPEN') throw conflict('Day already ended');
    // (Device binding + signature are asserted at the top of endDay;
    // end-day previously ran with no device check at all.)
    const readings = (b.readings ?? []) as GpsReading[];
    const { settings } = this.policy.effective(u.companyId);
    const serverTime = this.store.now();
    // M13 fix: end-day readings used to be stored with no checks at all —
    // a mocked or fabricated end position was accepted silently. Validate
    // shape/freshness and reject mocked readings when any are supplied.
    if (readings.length) {
      const errs = this.verify.validateReadings(readings, { referenceTime: serverTime, maxAgeMinutes: 15 });
      if (errs.length) throw badRequest(`Invalid GPS readings: ${errs.join('; ')}`);
      if (readings.some(r => r.mock)) throw badRequest('Mock location detected. End Day rejected (SEC-4).');
    }
    const { dayKey } = this.policy.karachiParts(serverTime);
    const windows = settings.dutyWindows[dayKey] ?? [];
    const endMin = windows.length ? Math.max(...windows.map(w => { const [h, m] = w.end.split(':').map(Number); return h * 60 + m; })) : 18 * 60;
    const nowMin = this.policy.karachiParts(serverTime).minutes;
    rec.earlyDeparture = nowMin < endMin - settings.graceMinutes;
    rec.endTime = serverTime; rec.status = 'CLOSED';
    const anomaly: string[] = [];
    if (readings.length) {
      const best = this.verify.bestReading(readings);
      rec.endLat = best?.lat ?? null; rec.endLng = best?.lng ?? null;
      // HARDENING: end-day is a field point — impossible travel from
      // the previous point (usually this morning's start) and
      // GPS-vs-network disagreement flag it for the manager.
      const travel = this.verify.impossibleTravelReason(previousFieldPoint(this.store, u.id, serverTime), best, serverTime);
      if (travel) anomaly.push(travel);
      const net = this.verify.networkMismatchReason(readings);
      if (net) anomaly.push(net);
    }
    if (anomaly.length) {
      rec.anomalyReasons = [...(rec.anomalyReasons ?? []), ...anomaly];
      this.store.audit(u.companyId, u.id, u.role, 'ATTENDANCE_FLAGGED', 'Attendance', rec.id, null, anomaly.join('; '));
      this.notifications.notifyManagers(u.companyId, u.id, 'Flagged attendance', `${u.name} end-day flagged: ${anomaly.join('; ')}`, 'FLAGGED_ATTENDANCE');
    }
    this.store.audit(u.companyId, u.id, u.role, 'ATTENDANCE_END', 'Attendance', rec.id, null, `earlyDeparture=${rec.earlyDeparture}`);
    return { ...rec, verification: { verdict: anomaly.length ? 'FLAGGED' : 'VERIFIED', reasons: anomaly } };
  }
  @Get() list(@CurrentUser() u: User, @Query() q: Record<string, unknown>) {
    let all = [...this.store.attendance.values()].filter(a => this.scope.sameCompany(u, a.companyId));
    if (q.employeeId) all = all.filter(a => a.employeeId === String(q.employeeId));
    if (u.role === 'MR') all = all.filter(a => a.employeeId === u.id);
    if (q.from) all = all.filter(a => a.date >= String(q.from));
    if (q.to) all = all.filter(a => a.date <= String(q.to));
    all.sort((a, b) => b.date.localeCompare(a.date));
    return paginate(all, parsePage(q).page, parsePage(q).limit);
  }
  @Get('today') today(@CurrentUser() u: User) {
    const date = this.todayKey();
    const rec = [...this.store.attendance.values()].find(a => a.employeeId === u.id && a.date === date);
    const leave = approvedLeaveOn(this.store, u.id, date);
    const leaveInfo = leave
      ? { onLeave: true, leaveType: leave.type, leaveStartDate: leave.startDate, leaveEndDate: leave.endDate }
      : { onLeave: false, leaveType: null, leaveStartDate: null, leaveEndDate: null };
    if (rec) return { ...rec, ...leaveInfo };
    return { employeeId: u.id, date, status: leave ? 'ON_LEAVE' : 'NOT_STARTED', ...leaveInfo };
  }
}
