import { Body, Controller, Get, Headers, Post, Query, UseGuards } from '@nestjs/common';
import { Store } from '../store/store';
import { JwtAuthGuard } from '../common/guards';
import { CurrentUser } from '../common/auth-context';
import { badRequest, paginate, parsePage } from '../common/errors';
import { PolicyService } from '../policy/policy.service';
import { ScopeService } from '../common/scope';
import type { User } from '../store/types';
import { assertDeviceBinding } from '../common/device-binding';
import { assertSignedFieldAction, verifyDeviceSignature } from '../common/device-signature';

@Controller('tracking')
@UseGuards(JwtAuthGuard)
export class TrackingController {
  constructor(private store: Store, private policy: PolicyService, private scope: ScopeService) {}
  @Post('batch') batch(@CurrentUser() u: User, @Body() b: Record<string, unknown>, @Headers('x-device-id') deviceId: string | undefined) {
    if (!u.companyId) throw badRequest('No company');
    assertDeviceBinding(this.store, u, deviceId, { requireApprovedDevice: true });
    const device = this.store.activeDeviceFor(u.id)!;
    const points = ((b.points ?? []) as Record<string, unknown>[]).slice(0, 500);
    const { settings } = this.policy.effective(u.companyId);
    let accepted = 0, ignoredOutsideDuty = 0, duplicates = 0, rejected = 0;
    const rejectedReasons: string[] = [];
    for (const p of points) {
      // Verify before duplicate/outside-duty shortcuts: unsigned or
      // tampered points must never hide behind those verdicts.
      const verdict = verifyDeviceSignature(device, 'tracking.batch', p);
      if (!verdict.ok) { rejected++; if (verdict.reason) rejectedReasons.push(verdict.reason); continue; }
      const clientId = String(p.clientId ?? '');
      const key = clientId ? `${u.id}:tracking:${clientId}` : '';
      if (key && this.store.idempotency.has(key)) { duplicates++; continue; }
      const ts = String(p.timestamp ?? this.store.now());
      if (!this.policy.isWithinDutyWindow(settings, ts)) { ignoredOutsideDuty++; continue; } // TRK-1
      const point = { id: this.store.id(), companyId: u.companyId, employeeId: u.id, clientId: clientId || null, lat: Number(p.lat), lng: Number(p.lng), accuracy: Number(p.accuracy ?? 0), mock: Boolean(p.mock), batteryPct: p.batteryPct ? Number(p.batteryPct) : undefined, timestamp: ts, serverTime: this.store.now() };
      this.store.tracking.set(point.id, point);
      if (key) this.store.idempotency.set(key, point);
      accepted++;
    }
    // Gaps: > 2x tracking interval between consecutive points in one day = a Gap (TRK-8, phone-caused, not cheating)
    const gaps = this.computeGaps(u);
    return { accepted, ignoredOutsideDuty, duplicates, rejected, rejectedReasons, gaps };
  }
  private computeGaps(u: User) {
    const pts = [...this.store.tracking.values()].filter(t => t.employeeId === u.id).sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    const { settings } = this.policy.effective(u.companyId ?? '');
    const thresholdMin = settings.trackingIntervalMinutes * 2;
    const gaps: { gapStart: string; gapEnd: string; minutes: number }[] = [];
    for (let i = 1; i < pts.length; i++) {
      const mins = (new Date(pts[i].timestamp).getTime() - new Date(pts[i - 1].timestamp).getTime()) / 60000;
      if (mins > thresholdMin) gaps.push({ gapStart: pts[i - 1].timestamp, gapEnd: pts[i].timestamp, minutes: Math.round(mins) });
    }
    return gaps;
  }
  @Get('gaps') gaps(@CurrentUser() u: User, @Query() q: Record<string, unknown>) {
    const employeeId = String(q.employeeId ?? u.id);
    if (u.role === 'MR' && employeeId !== u.id) throw badRequest('MRs can only view their own gaps');
    const emp = this.store.users.get(employeeId);
    if (emp) this.scope.requireCanSeeEmployee(u, emp);
    const pts = [...this.store.tracking.values()].filter(t => t.employeeId === employeeId).sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    const companyId = emp?.companyId ?? u.companyId ?? '';
    const { settings } = this.policy.effective(companyId);
    const thresholdMin = settings.trackingIntervalMinutes * 2;
    const gaps = [];
    for (let i = 1; i < pts.length; i++) {
      const mins = (new Date(pts[i].timestamp).getTime() - new Date(pts[i - 1].timestamp).getTime()) / 60000;
      if (mins > thresholdMin) gaps.push({ employeeId, gapStart: pts[i - 1].timestamp, gapEnd: pts[i].timestamp, minutes: Math.round(mins), reason: 'No tracking points received — recorded as a Gap, not cheating (TRK-8)' });
    }
    return paginate(gaps, parsePage(q).page, parsePage(q).limit);
  }
  @Post('location-off') locationOff(@CurrentUser() u: User, @Body() b: Record<string, unknown>, @Headers('x-device-id') deviceId: string | undefined) {
    assertSignedFieldAction(this.store, u, deviceId, 'tracking.location-off', b);
    // TRK-9: location switched off during duty — log + notify manager.
    this.store.audit(u.companyId, u.id, u.role, 'LOCATION_OFF', 'Tracking', u.id, null, String(b.at ?? this.store.now()));
    return { ok: true, message: 'Location-off event logged; your manager will be notified if it persists.' };
  }
}
