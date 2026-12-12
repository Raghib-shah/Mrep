import { HttpException, HttpStatus } from '@nestjs/common';
export type ErrorCode = 'VALIDATION_ERROR'|'UNAUTHORIZED'|'FORBIDDEN'|'NOT_FOUND'|'CONFLICT'|'ACCOUNT_LOCKED'|'DEVICE_NOT_APPROVED'|'DEVICE_SIGNATURE_INVALID'|'DEVICE_SIGNATURE_MISSING'|'DEVICE_KEY_INVALID'|'POLICY_VIOLATION';
export function apiError(code: ErrorCode, message: string, status: HttpStatus): HttpException {
  // Uniform error shape (CONTRACT.md): { error: { code, message } }
  return new HttpException({ error: { code, message } }, status);
}
export const badRequest = (m: string) => apiError('VALIDATION_ERROR', m, HttpStatus.BAD_REQUEST);
export const unauthorized = (m = 'Unauthorized') => apiError('UNAUTHORIZED', m, HttpStatus.UNAUTHORIZED);
export const forbidden = (m = 'Forbidden: outside your role or scope') => apiError('FORBIDDEN', m, HttpStatus.FORBIDDEN);
export const notFound = (m = 'Not found') => apiError('NOT_FOUND', m, HttpStatus.NOT_FOUND);
export const conflict = (m: string) => apiError('CONFLICT', m, HttpStatus.CONFLICT);
export const locked = (m: string) => apiError('ACCOUNT_LOCKED', m, 423 as HttpStatus);
export const deviceNotApproved = (m = 'Device is not approved') => apiError('DEVICE_NOT_APPROVED', m, HttpStatus.FORBIDDEN);
export const policyViolation = (m: string) => apiError('POLICY_VIOLATION', m, HttpStatus.UNPROCESSABLE_ENTITY);
export function paginate<T>(items: T[], page = 1, limit = 20): { data: T[]; meta: { page: number; limit: number; total: number; totalPages: number } } {
  const p = Math.max(1, page || 1), l = Math.min(100, Math.max(1, limit || 20));
  const total = items.length;
  return { data: items.slice((p - 1) * l, p * l), meta: { page: p, limit: l, total, totalPages: Math.max(1, Math.ceil(total / l)) } };
}
export function requireFields(body: Record<string, unknown>, fields: string[]): void {
  for (const f of fields) if (body[f] === undefined || body[f] === null || body[f] === '') throw badRequest(`Field '${f}' is required`);
}
export function parsePage(query: Record<string, unknown>): { page: number; limit: number } {
  return { page: Number(query.page) || 1, limit: Number(query.limit) || 20 };
}
