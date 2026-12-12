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

describe('M13 fix — GPS reading shape/freshness validation', () => {
  const ref = '2026-12-07T04:45:00.000Z';
  it('validates a well-formed burst', () => {
    expect(svc.validateReadings([readingAt(24.81305, 67.03505, 12, false, '2026-12-07T04:40:00.000Z')], { referenceTime: ref, maxAgeMinutes: 15 })).toEqual([]);
  });
  it('empty / missing readings are NO_GPS_READINGS', () => {
    expect(svc.validateReadings([], { referenceTime: ref, maxAgeMinutes: 15 })).toEqual(['NO_GPS_READINGS']);
    expect(svc.validateReadings(undefined, { referenceTime: ref, maxAgeMinutes: 15 })).toEqual(['NO_GPS_READINGS']);
    expect(svc.validateReadings('nope', { referenceTime: ref, maxAgeMinutes: 15 })).toEqual(['NO_GPS_READINGS']);
  });
  it('out-of-range coordinates are rejected', () => {
    const errs = svc.validateReadings([readingAt(91, 67.03505, 10)], { referenceTime: ref, maxAgeMinutes: 15 });
    expect(errs.join(' ')).toContain('latitude out of range');
    expect(svc.validateReadings([readingAt(24.8, 181, 10)], { referenceTime: ref, maxAgeMinutes: 15 }).join(' ')).toContain('longitude out of range');
  });
  it('accuracy 0 / negative / absurd is rejected', () => {
    for (const acc of [0, -5, 5000, Number.NaN]) {
      expect(svc.validateReadings([readingAt(24.81305, 67.03505, acc)], { referenceTime: ref, maxAgeMinutes: 15 }).length).toBeGreaterThan(0);
    }
  });
  it('future and stale timestamps are rejected', () => {
    expect(svc.validateReadings([readingAt(24.81305, 67.03505, 10, false, '2026-12-07T04:50:00.000Z')], { referenceTime: ref, maxAgeMinutes: 15 }).join(' ')).toContain('GPS_READING_FROM_FUTURE');
    expect(svc.validateReadings([readingAt(24.81305, 67.03505, 10, false, '2026-12-07T04:00:00.000Z')], { referenceTime: ref, maxAgeMinutes: 15 }).join(' ')).toContain('STALE_GPS_READING');
  });
  it('verify() hard-rejects invalid readings instead of judging them', () => {
    const r = svc.verify(base({ readings: [readingAt(24.81305, 67.03505, 0)] }) as never);
    expect(r.verdict).toBe('REJECTED'); expect(r.reasons.join(' ')).toContain('INVALID_GPS_READINGS');
    const stale = svc.verify(base({ readings: [readingAt(24.81305, 67.03505, 10, false, '2026-12-07T03:00:00.000Z')] }) as never);
    expect(stale.verdict).toBe('REJECTED'); expect(stale.reasons.join(' ')).toContain('STALE_GPS_READING');
  });
  it('verify() rejects mocked end readings', () => {
    const r = svc.verify(base({ endReadings: [readingAt(24.81305, 67.03505, 10, true, '2026-12-07T04:45:00.000Z')] }) as never);
    expect(r.verdict).toBe('REJECTED'); expect(r.reasons).toContain('MOCK_LOCATION_DETECTED');
  });
  it('a burst scattered across the city is flagged, not verified', () => {
    const burst = [
      readingAt(24.81305, 67.03505, 10, false, '2026-12-07T04:35:00.000Z'),
      readingAt(24.81306, 67.03506, 9, false, '2026-12-07T04:35:01.000Z'),
      readingAt(24.90000, 67.10000, 11, false, '2026-12-07T04:35:02.000Z'),
    ];
    const r = svc.verify(base({ readings: burst }) as never);
    expect(r.verdict).toBe('FLAGGED'); expect(r.reasons.join(' ')).toContain('IMPLAUSIBLE_GPS_BURST');
  });
  it('verifyAttendance rejects invalid readings and mocked readings', () => {
    const bad = svc.verifyAttendance({ readings: [], deviceTime: ref, serverTime: ref, policy: DEFAULT_POLICY, deviceApproved: true, deviceAttested: true });
    expect(bad.verdict).toBe('REJECTED'); expect(bad.reasons.join(' ')).toContain('NO_GPS_READINGS');
    const mocked = svc.verifyAttendance({ readings: [readingAt(24.81305, 67.03505, 10, true, ref)], deviceTime: ref, serverTime: ref, policy: DEFAULT_POLICY, deviceApproved: true, deviceAttested: true });
    expect(mocked.verdict).toBe('REJECTED'); expect(mocked.reasons).toContain('MOCK_LOCATION_DETECTED');
  });
});

describe('HARDENING — network cross-check + impossible travel', () => {
  const withNetwork = (nLat: number, nLng: number, nAcc = 100): GpsReading => ({
    ...readingAt(24.81305, 67.03505, 12),
    networkLat: nLat, networkLng: nLng, networkAccuracy: nAcc,
    networkTimestamp: start, networkMock: false,
    // Client claims are deliberately wrong — server must recompute.
    networkCrossCheckDistanceM: 0, networkMismatch: false,
  });
  it('GPS vs network disagreement >1km flags the visit (server recomputes)', () => {
    const r = svc.verify(base({ readings: [withNetwork(25.05, 67.30)] }) as never);
    expect(r.verdict).toBe('FLAGGED');
    expect(r.reasons.join(' ')).toContain('NETWORK_LOCATION_MISMATCH');
  });
  it('agreeing network position still verifies', () => {
    const r = svc.verify(base({ readings: [withNetwork(24.814, 67.036, 200)] }) as never);
    expect(r.verdict).toBe('VERIFIED');
  });
  it('missing network position never flags', () => {
    expect(svc.networkMismatchReason([readingAt(24.81305, 67.03505, 12)])).toBeNull();
    expect(svc.verify(base() as never).verdict).toBe('VERIFIED');
  });
  it('mocked network position flags', () => {
    const r = svc.verify(base({ readings: [{ ...withNetwork(24.814, 67.036), networkMock: true }] }) as never);
    expect(r.verdict).toBe('FLAGGED');
    expect(r.reasons.join(' ')).toContain('NETWORK_LOCATION_MISMATCH');
  });
  it('malformed network fields are rejected by validation', () => {
    const errs = svc.validateReadings(
      [{ ...readingAt(24.81305, 67.03505, 12), networkLat: 999 }],
      { referenceTime: '2026-12-07T04:45:00.000Z', maxAgeMinutes: 15 },
    );
    expect(errs.join(' ')).toContain('network latitude out of range');
  });
  it('impossible travel >150 km/h flags; plausible travel does not', () => {
    // ~180 km away, 30 min earlier => ~360 km/h.
    const fast = svc.verify(base({ previousPoint: { lat: 26.0, lng: 68.0, timestamp: '2026-12-07T04:05:00.000Z' } }) as never);
    expect(fast.verdict).toBe('FLAGGED');
    expect(fast.reasons.join(' ')).toContain('IMPOSSIBLE_TRAVEL');
    expect(fast.reasons.join(' ')).toContain('> 150 km/h');
    // ~1 km away, 30 min earlier => ~2 km/h.
    const slow = svc.verify(base({ previousPoint: { lat: 24.82, lng: 67.04, timestamp: '2026-12-07T04:05:00.000Z' } }) as never);
    expect(slow.reasons.join(' ')).not.toContain('IMPOSSIBLE_TRAVEL');
    // 160 km/h (between old 200 and new 150 thresholds) now flags:
    // 80 km in 30 min. 0.72 deg lat ~= 80 km.
    const mid = svc.impossibleTravelReason(
      { lat: 24.81305 + 0.72, lng: 67.03505, timestamp: '2026-12-07T04:05:00.000Z' },
      { lat: 24.81305, lng: 67.03505 },
      '2026-12-07T04:35:00.000Z',
    );
    expect(mid).toContain('IMPOSSIBLE_TRAVEL');
    // Future previous point never counts.
    expect(svc.impossibleTravelReason(
      { lat: 26.0, lng: 68.0, timestamp: '2026-12-07T05:05:00.000Z' },
      { lat: 24.81305, lng: 67.03505 },
      '2026-12-07T04:35:00.000Z',
    )).toBeNull();
  });
  it('attendance: impossible travel + network mismatch flag, not verify', () => {
    const ref = '2026-12-07T04:35:00.000Z';
    const travel = svc.verifyAttendance({
      readings: [readingAt(24.81305, 67.03505, 12, false, ref)],
      deviceTime: ref, serverTime: ref, policy: DEFAULT_POLICY,
      deviceApproved: true, deviceAttested: true,
      previousPoint: { lat: 26.0, lng: 68.0, timestamp: '2026-12-07T04:05:00.000Z' },
      eventTime: ref,
    });
    expect(travel.verdict).toBe('FLAGGED');
    expect(travel.reasons.join(' ')).toContain('IMPOSSIBLE_TRAVEL');
    const net = svc.verifyAttendance({
      readings: [withNetwork(25.05, 67.30)],
      deviceTime: ref, serverTime: ref, policy: DEFAULT_POLICY,
      deviceApproved: true, deviceAttested: true, eventTime: ref,
    });
    expect(net.verdict).toBe('FLAGGED');
    expect(net.reasons.join(' ')).toContain('NETWORK_LOCATION_MISMATCH');
  });
});

describe('HARDENING — previousFieldPoint across visits + attendance', () => {
  it('picks the latest attendance/visit point strictly before the event', async () => {
    const { Store } = await import('../src/store/store');
    const { previousFieldPoint } = await import('../src/common/anomaly');
    const store = new Store();
    store.attendance.set('a1', {
      id: 'a1', companyId: 'c1', employeeId: 'u1', date: '2026-12-07',
      startTime: '2026-12-07T04:00:00.000Z', startLat: 24.90, startLng: 67.10,
      late: false, earlyDeparture: false, autoClosed: false, status: 'OPEN',
      policyVersion: 1, serverTime: '2026-12-07T04:00:00.000Z', createdAt: '2026-12-07T04:00:00.000Z',
    } as never);
    store.visits.set('v1', {
      id: 'v1', companyId: 'c1', employeeId: 'u1', doctorId: 'd1', clinicId: 'cl1',
      status: 'VERIFIED', verdict: 'VERIFIED', reasons: [],
      startTime: '2026-12-07T04:10:00.000Z', endTime: '2026-12-07T04:20:00.000Z',
      readings: [readingAt(24.81305, 67.03505, 12)], endReadings: [readingAt(24.81306, 67.03506, 9)],
      policyVersion: 1, serverTime: '2026-12-07T04:20:00.000Z', reviewRequested: false,
      createdAt: '2026-12-07T04:10:00.000Z', updatedAt: '2026-12-07T04:20:00.000Z',
    } as never);
    const prev = previousFieldPoint(store, 'u1', '2026-12-07T04:35:00.000Z');
    expect(prev?.source).toBe('visit-end');
    expect(prev?.timestamp).toBe('2026-12-07T04:20:00.000Z');
    // Excluding that visit falls back to the attendance start point.
    const prev2 = previousFieldPoint(store, 'u1', '2026-12-07T04:05:00.000Z');
    expect(prev2?.source).toBe('attendance-start');
    // Nothing before the day starts.
    expect(previousFieldPoint(store, 'u1', '2026-12-07T03:00:00.000Z')).toBeNull();
    // Other users never count.
    expect(previousFieldPoint(store, 'someone-else', '2026-12-07T04:35:00.000Z')).toBeNull();
  });
});
