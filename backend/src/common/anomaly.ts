import { Store } from '../store/store';
import type { GpsReading } from '../store/types';

/**
 * HARDENING (2026-12-12) — server-side anomaly tripwires.
 *
 * The previous point for impossible-travel judgement used to be only the
 * last VERIFIED visit's first reading. It now considers consecutive
 * field events for the same user — visits (start + end points) and
 * attendance (start + end points) — and picks the latest point strictly
 * before the event being judged. A point in the future relative to the
 * event never counts (out-of-order sync must not fabricate travel).
 */
export interface FieldPoint {
  lat: number;
  lng: number;
  timestamp: string;
  source: string;
}

function bestOf(readings: GpsReading[] | undefined): GpsReading | null {
  if (!readings?.length) return null;
  return [...readings].sort((a, b) => a.accuracy - b.accuracy)[0];
}

export function previousFieldPoint(
  store: Store,
  employeeId: string,
  beforeIso: string,
  excludeVisitId?: string,
): FieldPoint | null {
  const beforeMs = new Date(beforeIso).getTime();
  if (Number.isNaN(beforeMs)) return null;
  const points: FieldPoint[] = [];
  for (const v of store.visits.values()) {
    if (v.employeeId !== employeeId || v.id === excludeVisitId) continue;
    if (!['VERIFIED', 'FLAGGED', 'IN_PROGRESS', 'PROVISIONAL'].includes(v.status)) continue;
    const start = bestOf(v.readings);
    if (start) points.push({ lat: start.lat, lng: start.lng, timestamp: v.startTime, source: 'visit-start' });
    const end = bestOf(v.endReadings);
    if (end && v.endTime) points.push({ lat: end.lat, lng: end.lng, timestamp: v.endTime, source: 'visit-end' });
  }
  for (const a of store.attendance.values()) {
    if (a.employeeId !== employeeId) continue;
    if (a.startTime && a.startLat != null && a.startLng != null) {
      points.push({ lat: a.startLat, lng: a.startLng, timestamp: a.startTime, source: 'attendance-start' });
    }
    if (a.endTime && a.endLat != null && a.endLng != null) {
      points.push({ lat: a.endLat, lng: a.endLng, timestamp: a.endTime, source: 'attendance-end' });
    }
  }
  const eligible = points
    .filter(p => {
      const t = new Date(p.timestamp).getTime();
      return !Number.isNaN(t) && t < beforeMs && Number.isFinite(p.lat) && Number.isFinite(p.lng);
    })
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  return eligible[0] ?? null;
}
