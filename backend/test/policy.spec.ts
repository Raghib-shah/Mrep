import { Store } from '../src/store/store';
import { PolicyService, DEFAULT_POLICY } from '../src/policy/policy.service';

describe('PolicyService', () => {
  const store = new Store();
  const svc = new PolicyService(store);
  const companyId = 'c1';
  it('defaults match CONTRACT.md', () => {
    const d = svc.defaults();
    expect(d.geofenceRadiusM).toBe(40); expect(d.maxGpsAccuracyM).toBe(30); expect(d.minVisitMinutes).toBe(5);
    expect(d.graceMinutes).toBe(30); expect(d.trackingMode).toBe('PERIODIC_DURING_DUTY');
    expect(d.visitSuggestion).toEqual({ A: 4, B: 2, C: 1 }); expect(d.outsideDutyVisit).toBe('ALLOWED_WITH_REASON');
    expect(d.mockLocationAction).toBe('BLOCK'); expect(d.deviceApprovalBy).toBe('DIRECT_SUPERIOR');
  });
  it('effective() returns defaults at version 1 with no company policy', () => {
    expect(svc.effective(companyId).version).toBe(1);
    expect(svc.effective(companyId).settings.geofenceRadiusM).toBe(40);
  });
  it('create() versions incrementally and does not alter past versions', () => {
    const v1 = svc.create(companyId, { geofenceRadiusM: 60 }, 'admin');
    expect(v1.version).toBe(1);
    const v2 = svc.create(companyId, { geofenceRadiusM: 80 }, 'admin');
    expect(v2.version).toBe(2);
    expect(svc.getVersions(companyId)[0].settings.geofenceRadiusM).toBe(60);
    expect(svc.effective(companyId).settings.geofenceRadiusM).toBe(80);
  });
  it('clamps company-editable settings to platform min/max', () => {
    const msg = (fn: () => unknown): string => {
      try { fn(); return ''; } catch (e) { const r = (e as { getResponse?: () => { error?: { message?: string } } }).getResponse?.(); return r?.error?.message ?? ''; }
    };
    expect(msg(() => svc.create(companyId, { geofenceRadiusM: 5 }, 'admin'))).toContain('between 10 and 500');
    expect(msg(() => svc.create(companyId, { minVisitMinutes: 99 }, 'admin'))).toContain('between 1 and 30');
    expect(msg(() => svc.create(companyId, { maxGpsAccuracyM: 500 }, 'admin'))).toContain('between 10 and 100');
  });
  it('duty window: Mon-Sat 09:00-18:00 PKT, Sun off; grace 30 min', () => {
    const s = DEFAULT_POLICY;
    // Monday 2026-12-07 09:00 PKT = 04:00Z
    expect(svc.isWithinDutyWindow(s, '2026-12-07T04:00:00.000Z')).toBe(true);
    expect(svc.isWithinDutyWindow(s, '2026-12-07T03:29:00.000Z')).toBe(false); // 08:29 PKT, before grace
    expect(svc.isWithinDutyWindow(s, '2026-12-07T03:30:00.000Z')).toBe(true);  // 08:30 PKT, grace
    expect(svc.isWithinDutyWindow(s, '2026-12-07T13:30:00.000Z')).toBe(true);  // 18:30 PKT, grace
    expect(svc.isWithinDutyWindow(s, '2026-12-07T13:31:00.000Z')).toBe(false);
    expect(svc.isWithinDutyWindow(s, '2026-12-13T04:00:00.000Z')).toBe(false); // Sunday
    expect(svc.isWorkingDay(s, '2026-12-13T04:00:00.000Z')).toBe(false);
  });
  it('lateMinutes: 0 inside grace, positive after', () => {
    const s = DEFAULT_POLICY;
    expect(svc.lateMinutes(s, '2026-12-07T04:15:00.000Z')).toBe(0); // 09:15 PKT
    expect(svc.lateMinutes(s, '2026-12-07T05:00:00.000Z')).toBe(30); // 10:00 PKT = 30 min after 09:30
  });
});
