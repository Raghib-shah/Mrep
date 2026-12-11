import { Injectable } from '@nestjs/common';
import { Store } from '../store/store';
import type { PolicySettings, PolicyVersion } from '../store/types';
import { badRequest, notFound } from '../common/errors';

/** Versioned policy engine (POL-1..POL-4). Defaults are config, not code
 *  in the sense that they live in one place and are overridable per
 *  company by a new versioned record; past records keep their version. */
export const DEFAULT_POLICY: PolicySettings = {
  dutyWindows: {
    Mon: [{ start: '09:00', end: '18:00' }], Tue: [{ start: '09:00', end: '18:00' }],
    Wed: [{ start: '09:00', end: '18:00' }], Thu: [{ start: '09:00', end: '18:00' }],
    Fri: [{ start: '09:00', end: '18:00' }], Sat: [{ start: '09:00', end: '18:00' }], Sun: [],
  },
  graceMinutes: 30, geofenceRadiusM: 40, maxGpsAccuracyM: 30, minVisitMinutes: 5,
  trackingMode: 'PERIODIC_DURING_DUTY', trackingIntervalMinutes: 10,
  planTimeToleranceMinutes: 30, outsideDutyVisit: 'ALLOWED_WITH_REASON',
  extendedDuty: true, autoRecovery: true, autoRecoveryMaxPer30Days: 3,
  visitSuggestion: { A: 4, B: 2, C: 1 }, mockLocationAction: 'BLOCK', deviceApprovalBy: 'DIRECT_SUPERIOR',
};
/** Platform min/max clamps for company-editable settings (SRS 4.3). */
const CLAMPS: Record<string, [number, number]> = {
  graceMinutes: [0, 120], geofenceRadiusM: [10, 500], maxGpsAccuracyM: [10, 100],
  minVisitMinutes: [1, 30], trackingIntervalMinutes: [5, 60], planTimeToleranceMinutes: [0, 120],
  autoRecoveryMaxPer30Days: [0, 10],
};
const DAY_KEYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

@Injectable()
export class PolicyService {
  constructor(private store: Store) {}
  defaults(): PolicySettings { return JSON.parse(JSON.stringify(DEFAULT_POLICY)); }
  latest(companyId: string): PolicyVersion | undefined {
    const list = this.store.policies.get(companyId) ?? [];
    return list[list.length - 1];
  }
  effective(companyId: string): { version: number; settings: PolicySettings } {
    const latest = this.latest(companyId);
    if (!latest) return { version: 1, settings: this.defaults() };
    return { version: latest.version, settings: latest.settings };
  }
  create(companyId: string, settingsPatch: Partial<PolicySettings>, createdBy: string): PolicyVersion {
    const base = this.effective(companyId).settings;
    const merged: PolicySettings = { ...JSON.parse(JSON.stringify(base)), ...settingsPatch };
    if (settingsPatch.visitSuggestion) merged.visitSuggestion = { ...base.visitSuggestion, ...settingsPatch.visitSuggestion };
    if (settingsPatch.dutyWindows) merged.dutyWindows = { ...base.dutyWindows, ...settingsPatch.dutyWindows };
    for (const [k, [min, max]] of Object.entries(CLAMPS)) {
      const v = (merged as unknown as Record<string, number>)[k];
      if (typeof v === 'number' && (v < min || v > max)) throw badRequest(`Policy '${k}' must be between ${min} and ${max}`);
    }
    const list = this.store.policies.get(companyId) ?? [];
    const version = list.length ? list[list.length - 1].version + 1 : 1;
    const rec: PolicyVersion = { id: this.store.id(), companyId, version, effectiveFrom: this.store.now(), settings: merged, createdBy, createdAt: this.store.now() };
    list.push(rec); this.store.policies.set(companyId, list);
    this.store.audit(companyId, createdBy, undefined, 'POLICY_CREATED', 'PolicyVersion', rec.id, String(version - 1), String(version));
    return rec;
  }
  getVersions(companyId: string): PolicyVersion[] {
    const list = this.store.policies.get(companyId);
    if (!list) throw notFound('No policy found for this company');
    return list;
  }
  /** Karachi wall-clock (UTC+5, no DST) for a UTC instant. */
  karachiParts(iso: string): { dayKey: string; minutes: number; date: string } {
    const d = new Date(iso); const k = new Date(d.getTime() + 5 * 60 * 60 * 1000);
    return { dayKey: DAY_KEYS[k.getUTCDay()], minutes: k.getUTCHours() * 60 + k.getUTCMinutes(), date: k.toISOString().slice(0, 10) };
  }
  /** True when `iso` falls inside a duty window, allowing grace minutes either side. */
  isWithinDutyWindow(settings: PolicySettings, iso: string, graceMinutes?: number): boolean {
    const grace = graceMinutes ?? settings.graceMinutes;
    const { dayKey, minutes } = this.karachiParts(iso);
    const windows = settings.dutyWindows[dayKey] ?? [];
    for (const w of windows) {
      const s = toMin(w.start) - grace, e = toMin(w.end) + grace;
      if (minutes >= s && minutes <= e) return true;
    }
    return false;
  }
  isWorkingDay(settings: PolicySettings, iso: string): boolean {
    return (settings.dutyWindows[this.karachiParts(iso).dayKey] ?? []).length > 0;
  }
  /** Late = start after window start + grace; early = end before window end - grace. */
  lateMinutes(settings: PolicySettings, iso: string): number {
    const { dayKey, minutes } = this.karachiParts(iso);
    const windows = settings.dutyWindows[dayKey] ?? [];
    if (!windows.length) return 0;
    return Math.max(0, minutes - (toMin(windows[0].start) + settings.graceMinutes));
  }
}
function toMin(hhmm: string): number { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; }
