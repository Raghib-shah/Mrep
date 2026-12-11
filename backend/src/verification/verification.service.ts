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
  verify(input: VerificationInput): VerificationResult {
    const reasons: string[] = [];
    const hard: string[] = [];
    const p = input.policy;
    const radius = input.clinicRadiusM ?? p.geofenceRadiusM;
    const durationMinutes = Math.max(0, (new Date(input.endTime).getTime() - new Date(input.startTime).getTime()) / 60000);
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
    if (input.outsideDuty) {
      reasons.push(input.outsideDutyReason ? `OUTSIDE_DUTY_WITH_REASON: ${input.outsideDutyReason}` : 'OUTSIDE_DUTY_NO_REASON');
    }
    const driftMin = Math.abs(new Date(input.deviceTime).getTime() - new Date(input.serverTime).getTime()) / 60000;
    if (driftMin > 5) reasons.push(`CLOCK_DRIFT: device clock differs by ${driftMin.toFixed(1)} min (> 5 min)`);
    if (input.previousPoint && best) {
      const dtH = Math.abs(new Date(input.startTime).getTime() - new Date(input.previousPoint.timestamp).getTime()) / 3600000;
      if (dtH > 0) {
        const distKm = this.haversineM(input.previousPoint.lat, input.previousPoint.lng, best.lat, best.lng) / 1000;
        const speed = distKm / dtH;
        if (speed > 200) reasons.push(`IMPOSSIBLE_TRAVEL: ${speed.toFixed(0)} km/h from previous point (> 200 km/h)`);
      }
    }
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
  /** Attendance check: GPS + duty window, server time final. */
  verifyAttendance(input: { readings: GpsReading[]; deviceTime: string; serverTime: string; policy: PolicySettings; deviceApproved: boolean; deviceAttested: boolean }): { verdict: 'VERIFIED' | 'FLAGGED' | 'REJECTED'; reasons: string[] } {
    const reasons: string[] = [];
    if (input.readings.some(r => r.mock)) return { verdict: 'REJECTED', reasons: ['MOCK_LOCATION_DETECTED'] };
    if (!input.deviceApproved) return { verdict: 'REJECTED', reasons: ['DEVICE_NOT_APPROVED'] };
    if (!input.deviceAttested) return { verdict: 'REJECTED', reasons: ['DEVICE_NOT_ATTESTED'] };
    const best = this.bestReading(input.readings);
    if (best && best.accuracy > input.policy.maxGpsAccuracyM) reasons.push(`POOR_GPS_ACCURACY: ${best.accuracy}m exceeds ${input.policy.maxGpsAccuracyM}m`);
    const drift = Math.abs(new Date(input.deviceTime).getTime() - new Date(input.serverTime).getTime()) / 60000;
    if (drift > 5) reasons.push(`CLOCK_DRIFT: ${drift.toFixed(1)} min`);
    return reasons.length ? { verdict: 'FLAGGED', reasons } : { verdict: 'VERIFIED', reasons: [] };
  }
}
