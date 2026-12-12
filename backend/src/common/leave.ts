import { Store } from '../store/store';
import type { LeaveRequest } from '../store/types';

/** Leave helpers (Paid Leave + Weather Leave slice, 2026-12-12).
 *  Dates are yyyy-MM-dd strings (Asia/Karachi calendar days); string
 *  comparison is chronological for this format, which the rest of the
 *  codebase already relies on for attendance/plan dates. */

export const LEAVE_TYPES = ['PAID', 'WEATHER'] as const;

export function isValidDateOnly(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** Inclusive day count between two yyyy-MM-dd dates. */
export function leaveDayCount(startDate: string, endDate: string): number {
  const a = Date.parse(`${startDate}T12:00:00Z`);
  const b = Date.parse(`${endDate}T12:00:00Z`);
  return Math.round((b - a) / 86400000) + 1;
}

export function dateInRange(date: string, startDate: string, endDate: string): boolean {
  return date >= startDate && date <= endDate;
}

export function rangesOverlap(aStart: string, aEnd: string, bStart: string, bEnd: string): boolean {
  return aStart <= bEnd && bStart <= aEnd;
}

/** The employee's APPROVED leave covering `date`, if any. */
export function approvedLeaveOn(store: Store, employeeId: string, date: string): LeaveRequest | undefined {
  for (const l of store.leaveRequests.values()) {
    if (l.employeeId === employeeId && l.status === 'APPROVED' && dateInRange(date, l.startDate, l.endDate)) return l;
  }
  return undefined;
}

export function isOnApprovedLeave(store: Store, employeeId: string, date: string): boolean {
  return !!approvedLeaveOn(store, employeeId, date);
}

/** Approved leave days for an employee inside [from, to] (inclusive),
 *  clamped to the window. Used so reports never count a leave day as
 *  absent and plan-compliance never counts it as missed. */
export function approvedLeaveDaysIn(store: Store, employeeId: string, from: string, to: string): number {
  let days = 0;
  for (const l of store.leaveRequests.values()) {
    if (l.employeeId !== employeeId || l.status !== 'APPROVED') continue;
    const s = l.startDate < from ? from : l.startDate;
    const e = l.endDate > to ? to : l.endDate;
    if (s <= e) days += leaveDayCount(s, e);
  }
  return days;
}
