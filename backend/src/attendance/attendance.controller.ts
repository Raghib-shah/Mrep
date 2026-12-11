import { Body, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { Store } from '../store/store';
import { JwtAuthGuard } from '../common/guards';
import { CurrentUser } from '../common/auth-context';
import { badRequest, conflict, notFound, paginate, parsePage, requireFields } from '../common/errors';
import { PolicyService } from '../policy/policy.service';
import { VerificationService } from '../verification/verification.service';
import { ScopeService } from '../common/scope';
import type { Attendance, GpsReading, User } from '../store/types';

@Controller('attendance')
@UseGuards(JwtAuthGuard)
export class AttendanceController {
  constructor(private store: Store, private policy: PolicyService, private verify: VerificationService, private scope: ScopeService) {}
  private deviceOk(u: User): { approved: boolean; attested: boolean } {
    const d = this.store.activeDeviceFor(u.id);
    return { approved: !!d, attested: !!(d?.attestation?.passed) };
  }
  private todayKey(): string { return this.policy.karachiParts(new Date().toISOString()).date; }

  @Post('start-day') startDay(@CurrentUser() u: User, @Body() b: Record<string, unknown>) {
    requireFields(b, ['readings']);
    if (!u.companyId) throw badRequest('No company');
    const readings = b.readings as GpsReading[];
    const date = String(b.date ?? this.todayKey());
    const key = `${u.id}:${date}`;
    const existing = [...this.store.attendance.values()].find(a => a.employeeId === u.id && a.date === date);
    if (existing?.startTime) throw conflict('Day already started');
    if (b.clientId) { const idem = this.store.idempotency.get(`${u.id}:attendance:${String(b.clientId)}`); if (idem) return idem; }
    const { settings, version } = this.policy.effective(u.companyId);
    const serverTime = this.store.now();
    const dev = this.deviceOk(u);
    const v = this.verify.verifyAttendance({ readings, deviceTime: String(b.deviceTime ?? serverTime), serverTime, policy: settings, deviceApproved: dev.approved, deviceAttested: dev.attested });
    if (v.verdict === 'REJECTED') throw badRequest(`Start Day rejected: ${v.reasons.join('; ')}`);
    const lateMin = this.policy.lateMinutes(settings, serverTime);
    const best = this.verify.bestReading(readings);
    const rec: Attendance = { id: this.store.id(), companyId: u.companyId, employeeId: u.id, date, clientId: b.clientId ? String(b.clientId) : null, startTime: serverTime, startLat: best?.lat ?? null, startLng: best?.lng ?? null, late: lateMin > 0, earlyDeparture: false, autoClosed: false, status: 'OPEN', policyVersion: version, deviceTime: String(b.deviceTime ?? serverTime), serverTime, createdAt: serverTime };
    this.store.attendance.set(rec.id, rec);
    this.store.audit(u.companyId, u.id, u.role, 'ATTENDANCE_START', 'Attendance', rec.id, null, `late=${rec.late}`);
    if (b.clientId) this.store.idempotency.set(`${u.id}:attendance:${String(b.clientId)}`, rec);
    void key;
    return { ...rec, verification: v, lateMinutes: lateMin };
  }
  @Post('end-day') endDay(@CurrentUser() u: User, @Body() b: Record<string, unknown>) {
    if (!u.companyId) throw badRequest('No company');
    const date = String(b.date ?? this.todayKey());
    const rec = [...this.store.attendance.values()].find(a => a.employeeId === u.id && a.date === date);
    if (!rec) throw notFound('No attendance record for today — start the day first');
    if (rec.status !== 'OPEN') throw conflict('Day already ended');
    const readings = (b.readings ?? []) as GpsReading[];
    const { settings } = this.policy.effective(u.companyId);
    const serverTime = this.store.now();
    const { dayKey } = this.policy.karachiParts(serverTime);
    const windows = settings.dutyWindows[dayKey] ?? [];
    const endMin = windows.length ? Math.max(...windows.map(w => { const [h, m] = w.end.split(':').map(Number); return h * 60 + m; })) : 18 * 60;
    const nowMin = this.policy.karachiParts(serverTime).minutes;
    rec.earlyDeparture = nowMin < endMin - settings.graceMinutes;
    rec.endTime = serverTime; rec.status = 'CLOSED';
    if (readings.length) { const best = this.verify.bestReading(readings); rec.endLat = best?.lat ?? null; rec.endLng = best?.lng ?? null; }
    this.store.audit(u.companyId, u.id, u.role, 'ATTENDANCE_END', 'Attendance', rec.id, null, `earlyDeparture=${rec.earlyDeparture}`);
    return rec;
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
    return rec ?? { employeeId: u.id, date, status: 'NOT_STARTED' };
  }
}
