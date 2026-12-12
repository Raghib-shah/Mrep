import { Injectable } from '@nestjs/common';
import type { GpsReading, PolicySettings } from '../store/types';

export interface VerificationInput {
  readings: GpsReading[]; endReadings?: GpsReading[];
  clinicLat: number; clinicLng: number; clinicRadiusM?: number | null;
  startTime: string; endTime: string; deviceTime: string; serverTime: string;
  policy: PolicySettings; policyVersion: number;
  deviceApproved: boolean; deviceAttested: boolean; deviceMockDetected?: boolean;
  isDuplicate: boolean; previousPoint?: { lat: number; lng: number; timestamp: string } | null;
  outsideDuty: boolean; outsideDutyReason?: string | null;
  isOffline?: boolean; fromReplacedDevice?: boolean;
}
export interface VerificationResult {
  verdict: 'VERIFIED' | 'FLAGGED' | 'REJECTED';
  reasons: string[]; distanceM: number | null; accuracyM: number | null; durationMinutes: number;
}

export interface ReadingValidationOptions {
  /** Reference time the readings must be near (server time for live calls,
   *  event end time for synced/offline records). */
  referenceTime: string;
  /** How old a reading may be relative to the reference time. Live: 15 min.
   *  Synced: visit duration + 10 min. */
  maxAgeMinutes: number;
}

/** THE verification engine — the single server-side judge (CONTRACT.md).
 *  Never trust client-computed distance/duration/late status: everything
 *  is recomputed here from raw readings and server time. */
@Injectable()
export class VerificationService {
  haversineM(lat1: number, lng1: number, lat2: number, lng2: number): number {
    const R = 6371000, toRad = (d: number) => (d * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1), dLng = toRad(lng2 - lng1);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
  }
  bestReading(readings: GpsReading[]): GpsReading | null {
    if (!readings?.length) return null;
    return [...readings].sort((a, b) => a.accuracy - b.accuracy)[0];
  }
  /**
   * HARDENING: GPS-vs-network (cell/Wi-Fi) disagreement, recomputed
   * server-side from raw coordinates — the client's
   * networkCrossCheckDistanceM / networkMismatch claims are ignored.
   * Flags only a POSITIVE large disagreement: distance beyond
   * 1 km + both accuracy radii. Missing network position never flags
   * (indoors it is often legitimately absent). Returns a reason code
   * or null. This is a spoofing tripwire for manager review, not proof:
   * a good SDR spoofer plus a phone with no network fix still passes.
   */
  networkMismatchReason(readings: GpsReading[]): string | null {
    for (const r of readings ?? []) {
      if (typeof r.networkLat !== 'number' || typeof r.networkLng !== 'number') continue;
      const distM = this.haversineM(r.lat, r.lng, r.networkLat, r.networkLng);
      const allowanceM = 1000 + (r.accuracy || 0) + (r.networkAccuracy || 0);
      if (distM > allowanceM) {
        return `NETWORK_LOCATION_MISMATCH: GPS and network positions are ${distM.toFixed(0)}m apart (> ${(allowanceM).toFixed(0)}m allowed)`;
      }
      if (r.networkMock) return 'NETWORK_LOCATION_MISMATCH: network position itself is mocked';
    }
    return null;
  }
  /**
   * HARDENING: impossible travel between consecutive field points.
   * Sustained speed above 150 km/h between the previous point and this
   * event is FLAGGED for manager review (never silently verified).
   * Same-timestamp points at different places also flag (infinite
   * speed); a future previous point never counts.
   */
  impossibleTravelReason(
    previous: { lat: number; lng: number; timestamp: string } | null | undefined,
    current: { lat: number; lng: number } | null | undefined,
    currentTimeIso: string,
  ): string | null {
    if (!previous || !current) return null;
    const dtMs = new Date(currentTimeIso).getTime() - new Date(previous.timestamp).getTime();
    if (Number.isNaN(dtMs) || dtMs < 0) return null;
    const distKm = this.haversineM(previous.lat, previous.lng, current.lat, current.lng) / 1000;
    if (dtMs === 0) {
      return distKm > 0.5 ? `IMPOSSIBLE_TRAVEL: ${distKm.toFixed(1)} km from previous point at the same time` : null;
    }
    const speed = distKm / (dtMs / 3600000);
    if (speed > 150) return `IMPOSSIBLE_TRAVEL: ${speed.toFixed(0)} km/h from previous point (> 150 km/h)`;
    return null;
  }
  /**
   * M13 fix — validate raw GPS readings server-side. A client can send any
   * lat/lng/accuracy/timestamp it likes, so malformed, impossible or stale
   * readings must be caught HERE, before any geofence/accuracy judgement.
   * Checks: non-empty array (<= 60 readings), lat/lng in range, accuracy a
   * finite number in (0, 1000] m, mock flag boolean when present, timestamp
   * parseable, not from the future (> 2 min ahead of the reference time)
   * and not older than maxAgeMinutes. Returns a list of reason codes
   * (empty = valid).
   * NOTE: this cannot prove the coordinates are genuine — a rooted device
   * with a good mock app can still fabricate plausible readings. That needs
   * Play Integrity / App Attest (real accounts), which are still outstanding.
   * Deliberately NOT checked: identical timestamps inside a burst. A real
   * burst can repeat a cached fix timestamp, and a fabricator can vary
   * timestamps by 1 s for free — the check would only produce false
   * rejects, so it stays out.
   */
  validateReadings(readings: unknown, opts: ReadingValidationOptions): string[] {
    const errors: string[] = [];
    if (!Array.isArray(readings) || readings.length === 0) return ['NO_GPS_READINGS'];
    if (readings.length > 60) errors.push('TOO_MANY_GPS_READINGS');
    const refMs = new Date(opts.referenceTime).getTime();
    if (Number.isNaN(refMs)) return ['INVALID_REFERENCE_TIME'];
    const maxAgeMs = opts.maxAgeMinutes * 60000;
    for (const r of readings as unknown[]) {
      if (typeof r !== 'object' || r === null) { errors.push('INVALID_GPS_READING'); continue; }
      const rec = r as Record<string, unknown>;
      const lat = rec.lat, lng = rec.lng, acc = rec.accuracy, mock = rec.mock;
      if (typeof lat !== 'number' || !Number.isFinite(lat) || lat < -90 || lat > 90) errors.push('INVALID_GPS_READING: latitude out of range');
      if (typeof lng !== 'number' || !Number.isFinite(lng) || lng < -180 || lng > 180) errors.push('INVALID_GPS_READING: longitude out of range');
      if (typeof acc !== 'number' || !Number.isFinite(acc) || acc <= 0 || acc > 1000) errors.push('INVALID_GPS_READING: accuracy must be between 0 and 1000 m');
      if (mock !== undefined && typeof mock !== 'boolean') errors.push('INVALID_GPS_READING: mock flag must be boolean');
      // HARDENING: network cross-check fields, when present, must be
      // well-formed — a fabricated cross-check must not sail through.
      const nLat = rec.networkLat, nLng = rec.networkLng, nAcc = rec.networkAccuracy;
      if (nLat !== undefined && (typeof nLat !== 'number' || !Number.isFinite(nLat) || nLat < -90 || nLat > 90)) errors.push('INVALID_GPS_READING: network latitude out of range');
      if (nLng !== undefined && (typeof nLng !== 'number' || !Number.isFinite(nLng) || nLng < -180 || nLng > 180)) errors.push('INVALID_GPS_READING: network longitude out of range');
      if (nAcc !== undefined && (typeof nAcc !== 'number' || !Number.isFinite(nAcc) || nAcc <= 0 || nAcc > 10000)) errors.push('INVALID_GPS_READING: network accuracy out of range');
      if (rec.networkMock !== undefined && typeof rec.networkMock !== 'boolean') errors.push('INVALID_GPS_READING: network mock flag must be boolean');
      const ts = Date.parse(String(rec.timestamp ?? ''));
      if (Number.isNaN(ts)) { errors.push('INVALID_GPS_READING: bad timestamp'); continue; }
      if (ts > refMs + 2 * 60000) errors.push('GPS_READING_FROM_FUTURE');
      if (refMs - ts > maxAgeMs) errors.push('STALE_GPS_READING');
    }
    return [...new Set(errors)];
  }
  verify(input: VerificationInput): VerificationResult {
    const reasons: string[] = [];
    const hard: string[] = [];
    const p = input.policy;
    const radius = input.clinicRadiusM ?? p.geofenceRadiusM;
    const durationMinutes = Math.max(0, (new Date(input.endTime).getTime() - new Date(input.startTime).getTime()) / 60000);
    // M13 fix: malformed / stale / fabricated-shape readings are a hard
    // REJECT — they must never reach the geofence/accuracy judgement.
    // The window is the visit itself (start..end) plus 10 min slack, so
    // long offline visits synced hours later still validate: readings are
    // judged against the event time, never against "now".
    const maxAge = Math.max(15, durationMinutes + 10);
    const readingErrors = [
      ...this.validateReadings(input.readings, { referenceTime: input.endTime, maxAgeMinutes: maxAge }),
      ...((input.endReadings?.length ?? 0) > 0
        ? this.validateReadings(input.endReadings, { referenceTime: input.endTime, maxAgeMinutes: maxAge }).map(e => `END_${e}`)
        : []),
    ];
    if (readingErrors.length) hard.push(`INVALID_GPS_READINGS: ${[...new Set(readingErrors)].join('; ')}`);
    // Hard failures -> REJECTED (SEC-4: mock NEVER Verified; also never Flagged-only)
    if (input.readings.some(r => r.mock) || (input.endReadings ?? []).some(r => r.mock) || input.deviceMockDetected) hard.push('MOCK_LOCATION_DETECTED');
    if (!input.deviceApproved) hard.push('DEVICE_NOT_APPROVED');
    if (!input.deviceAttested) hard.push('DEVICE_NOT_ATTESTED');
    if (input.isDuplicate) hard.push('DUPLICATE_VISIT');
    if (!input.readings.length) hard.push('NO_GPS_READINGS');
    const best = this.bestReading(input.readings);
    let distanceM: number | null = null, accuracyM: number | null = null;
    if (best) {
      distanceM = this.haversineM(input.clinicLat, input.clinicLng, best.lat, best.lng);
      accuracyM = best.accuracy;
      if (distanceM > radius) reasons.push(`OUT_OF_GEOFENCE: ${distanceM.toFixed(1)}m from clinic, radius ${radius}m`);
      if (accuracyM > p.maxGpsAccuracyM) reasons.push(`POOR_GPS_ACCURACY: ${accuracyM}m exceeds ${p.maxGpsAccuracyM}m`);
    }
    if (durationMinutes < p.minVisitMinutes) reasons.push(`VISIT_TOO_SHORT: ${durationMinutes.toFixed(2)} min < ${p.minVisitMinutes} min`);
    // M13 fix: a real 10-15 s capture burst is taken standing still — its
    // fixes sit within metres of each other. A burst scattered across a
    // city is fabricated (or a broken GPS) and is flagged for review.
    // Needs >= 3 readings: a 1-2 reading burst cannot show spread.
    if (input.readings.length >= 3) {
      let maxSpread = 0;
      for (let i = 0; i < input.readings.length; i++) {
        for (let j = i + 1; j < input.readings.length; j++) {
          maxSpread = Math.max(maxSpread, this.haversineM(input.readings[i].lat, input.readings[i].lng, input.readings[j].lat, input.readings[j].lng));
        }
      }
      if (maxSpread > 500) reasons.push(`IMPLAUSIBLE_GPS_BURST: readings span ${maxSpread.toFixed(0)}m in one capture`);
    }
    if (input.outsideDuty) {
      reasons.push(input.outsideDutyReason ? `OUTSIDE_DUTY_WITH_REASON: ${input.outsideDutyReason}` : 'OUTSIDE_DUTY_NO_REASON');
    }
    const driftMin = Math.abs(new Date(input.deviceTime).getTime() - new Date(input.serverTime).getTime()) / 60000;
    if (driftMin > 5) reasons.push(`CLOCK_DRIFT: device clock differs by ${driftMin.toFixed(1)} min (> 5 min)`);
    const travel = this.impossibleTravelReason(input.previousPoint, best, input.startTime);
    if (travel) reasons.push(travel);
    const netMismatch = this.networkMismatchReason([...input.readings, ...(input.endReadings ?? [])]);
    if (netMismatch) reasons.push(netMismatch);
    if (input.fromReplacedDevice) reasons.push('LATE_RECORD_FROM_REPLACED_DEVICE');
    if (input.isOffline) reasons.push('OFFLINE_RECORD_JUDGED_ON_SYNC');
    if (hard.length) return { verdict: 'REJECTED', reasons: [...hard, ...reasons], distanceM, accuracyM, durationMinutes };
    if (reasons.length) {
      // Offline flag alone is evidence, not a suspicion: a clean offline record
      // is Provisional until judged — but verify() is the judgement, so a record
      // whose only reason is the offline marker and which passes every check
      // is Verified (the marker is kept in reasons for the audit trail only
      // when other reasons exist). Keep it simple and honest: strip the
      // offline-only marker before deciding.
      const substantive = reasons.filter(r => r !== 'OFFLINE_RECORD_JUDGED_ON_SYNC');
      if (!substantive.length) return { verdict: 'VERIFIED', reasons: [], distanceM, accuracyM, durationMinutes };
      return { verdict: 'FLAGGED', reasons: substantive, distanceM, accuracyM, durationMinutes };
    }
    return { verdict: 'VERIFIED', reasons: [], distanceM, accuracyM, durationMinutes };
  }
  /** Attendance check: GPS + duty window, server time final.
   *  M13 fix: malformed/stale readings are REJECTED, not judged.
   *  referenceTime/maxAgeMinutes let synced (offline) attendance validate
   *  against the EVENT time (deviceTime, 60 min window) instead of "now";
   *  live calls default to server time with a 15 min window. */
  verifyAttendance(input: { readings: GpsReading[]; deviceTime: string; serverTime: string; policy: PolicySettings; deviceApproved: boolean; deviceAttested: boolean; referenceTime?: string; maxAgeMinutes?: number; previousPoint?: { lat: number; lng: number; timestamp: string } | null; eventTime?: string }): { verdict: 'VERIFIED' | 'FLAGGED' | 'REJECTED'; reasons: string[] } {
    const reasons: string[] = [];
    const readingErrors = this.validateReadings(input.readings, { referenceTime: input.referenceTime ?? input.serverTime, maxAgeMinutes: input.maxAgeMinutes ?? 15 });
    if (readingErrors.length) return { verdict: 'REJECTED', reasons: [`INVALID_GPS_READINGS: ${readingErrors.join('; ')}`] };
    if (input.readings.some(r => r.mock)) return { verdict: 'REJECTED', reasons: ['MOCK_LOCATION_DETECTED'] };
    if (!input.deviceApproved) return { verdict: 'REJECTED', reasons: ['DEVICE_NOT_APPROVED'] };
    if (!input.deviceAttested) return { verdict: 'REJECTED', reasons: ['DEVICE_NOT_ATTESTED'] };
    const best = this.bestReading(input.readings);
    if (best && best.accuracy > input.policy.maxGpsAccuracyM) reasons.push(`POOR_GPS_ACCURACY: ${best.accuracy}m exceeds ${input.policy.maxGpsAccuracyM}m`);
    const drift = Math.abs(new Date(input.deviceTime).getTime() - new Date(input.serverTime).getTime()) / 60000;
    if (drift > 5) reasons.push(`CLOCK_DRIFT: ${drift.toFixed(1)} min`);
    // HARDENING: attendance is a field point too — impossible travel
    // into it and GPS-vs-network disagreement flag it for the manager.
    const travel = this.impossibleTravelReason(input.previousPoint, best, input.eventTime ?? input.serverTime);
    if (travel) reasons.push(travel);
    const netMismatch = this.networkMismatchReason(input.readings);
    if (netMismatch) reasons.push(netMismatch);
    return reasons.length ? { verdict: 'FLAGGED', reasons } : { verdict: 'VERIFIED', reasons: [] };
  }
}
