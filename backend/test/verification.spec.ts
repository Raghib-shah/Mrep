import { VerificationService } from '../src/verification/verification.service';
import { DEFAULT_POLICY } from '../src/policy/policy.service';
import type { GpsReading } from '../src/store/types';

const svc = new VerificationService();
const clinic = { lat: 24.8130, lng: 67.0350 };
// 2026-12-07 is a Monday; 04:35Z = 09:35 PKT (inside duty window).
const start = '2026-12-07T04:35:00.000Z';
const readingAt = (lat: number, lng: number, accuracy: number, mock = false, ts = start): GpsReading => ({ lat, lng, accuracy, mock, timestamp: ts });
const base = (over: Record<string, unknown> = {}) => ({
  readings: [readingAt(24.81305, 67.03505, 12)],
  clinicLat: clinic.lat, clinicLng: clinic.lng, clinicRadiusM: 40,
  startTime: start, endTime: '2026-12-07T04:45:00.000Z', deviceTime: '2026-12-07T04:45:00.000Z', serverTime: '2026-12-07T04:45:00.000Z',
  policy: DEFAULT_POLICY, policyVersion: 1, deviceApproved: true, deviceAttested: true,
  isDuplicate: false, previousPoint: null, outsideDuty: false, ...over,
});
const distFor = (lat: number, lng: number) => svc.haversineM(clinic.lat, clinic.lng, lat, lng);

describe('VerificationService boundaries', () => {
  it('verifies a clean in-geofence, accurate, 10-minute visit', () => {
    const r = svc.verify(base() as never);
    expect(r.verdict).toBe('VERIFIED'); expect(r.reasons).toEqual([]);
    expect(r.distanceM).not.toBeNull(); expect(r.distanceM!).toBeLessThan(40);
  });
  it('39m vs 41m: ~39m inside geofence verifies, ~41m flags', () => {
    // 1 degree lat ~ 111320 m; 39m ~= 0.000350 deg, 41m ~= 0.000368 deg
    const inside = svc.verify(base({ readings: [readingAt(24.8130 + 0.000350, 67.0350, 10)] }) as never);
    expect(distFor(24.8130 + 0.000350, 67.0350)).toBeLessThan(40);
    expect(inside.verdict).toBe('VERIFIED');
    const outside = svc.verify(base({ readings: [readingAt(24.8130 + 0.000368, 67.0350, 10)] }) as never);
    expect(distFor(24.8130 + 0.000368, 67.0350)).toBeGreaterThan(40);
    expect(outside.verdict).toBe('FLAGGED');
    expect(outside.reasons.join(' ')).toContain('OUT_OF_GEOFENCE');
  });
  it('29m vs 31m accuracy: 29m verifies, 31m flags', () => {
    expect(svc.verify(base({ readings: [readingAt(24.81305, 67.03505, 29)] }) as never).verdict).toBe('VERIFIED');
    const r = svc.verify(base({ readings: [readingAt(24.81305, 67.03505, 31)] }) as never);
    expect(r.verdict).toBe('FLAGGED'); expect(r.reasons.join(' ')).toContain('POOR_GPS_ACCURACY');
  });
  it('4:59 vs 5:00 duration: 4:59 flags, exactly 5:00 verifies', () => {
    const short = svc.verify(base({ endTime: '2026-12-07T04:39:59.000Z', serverTime: '2026-12-07T04:39:59.000Z' }) as never);
    expect(short.verdict).toBe('FLAGGED'); expect(short.reasons.join(' ')).toContain('VISIT_TOO_SHORT');
    const exact = svc.verify(base({ endTime: '2026-12-07T04:40:00.000Z', serverTime: '2026-12-07T04:40:00.000Z' }) as never);
    expect(exact.verdict).toBe('VERIFIED');
  });
  it('mock location is NEVER Verified — it is Rejected', () => {
    const r = svc.verify(base({ readings: [readingAt(24.81305, 67.03505, 5, true)] }) as never);
    expect(r.verdict).toBe('REJECTED'); expect(r.reasons).toContain('MOCK_LOCATION_DETECTED');
  });
  it('duplicate visit is Rejected', () => {
    const r = svc.verify(base({ isDuplicate: true }) as never);
    expect(r.verdict).toBe('REJECTED'); expect(r.reasons).toContain('DUPLICATE_VISIT');
  });
  it('unapproved / unattested device is Rejected', () => {
    expect(svc.verify(base({ deviceApproved: false }) as never).verdict).toBe('REJECTED');
    expect(svc.verify(base({ deviceAttested: false }) as never).verdict).toBe('REJECTED');
  });
  it('outside duty without reason flags; with reason still flags (never Verified)', () => {
    const r = svc.verify(base({ outsideDuty: true }) as never);
    expect(r.verdict).toBe('FLAGGED'); expect(r.reasons.join(' ')).toContain('OUTSIDE_DUTY_NO_REASON');
    const r2 = svc.verify(base({ outsideDuty: true, outsideDutyReason: 'Doctor only free after hours' }) as never);
    expect(r2.verdict).toBe('FLAGGED');
  });
  it('clock drift > 5 min flags; exactly 5 min does not', () => {
    const drift = svc.verify(base({ deviceTime: '2026-12-07T04:29:00.000Z' }) as never); // 16 min drift vs 04:45 server
    expect(drift.verdict).toBe('FLAGGED'); expect(drift.reasons.join(' ')).toContain('CLOCK_DRIFT');
    const ok = svc.verify(base({ deviceTime: '2026-12-07T04:40:00.000Z', serverTime: '2026-12-07T04:45:00.000Z' }) as never);
    expect(ok.verdict).toBe('VERIFIED');
  });
  it('impossible travel > 200 km/h flags', () => {
    // ~164 km in 30 min = ~328 km/h, well over the 200 km/h limit
    const r = svc.verify(base({ previousPoint: { lat: 26.0, lng: 68.0, timestamp: '2026-12-07T04:05:00.000Z' } }) as never);
    expect(r.verdict).toBe('FLAGGED'); expect(r.reasons.join(' ')).toContain('IMPOSSIBLE_TRAVEL');
  });
  it('plausible travel does not flag', () => {
    const r = svc.verify(base({ previousPoint: { lat: 24.82, lng: 67.04, timestamp: '2026-12-07T04:05:00.000Z' } }) as never);
    expect(r.verdict).toBe('VERIFIED');
  });
  it('clinic radius override is honoured (80m hospital)', () => {
    const r = svc.verify(base({ clinicRadiusM: 80, readings: [readingAt(24.8130 + 0.0005, 67.0350, 10)] }) as never);
    expect(r.verdict).toBe('VERIFIED');
  });
  it('no readings is Rejected', () => {
    expect(svc.verify(base({ readings: [] }) as never).verdict).toBe('REJECTED');
  });
  it('best reading is the most accurate one', () => {
    const r = svc.verify(base({ readings: [readingAt(24.82, 67.04, 50), readingAt(24.81305, 67.03505, 8)] }) as never);
    expect(r.verdict).toBe('VERIFIED'); expect(r.accuracyM).toBe(8);
  });
});
