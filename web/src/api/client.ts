// Typed API client matching CONTRACT.md: /api/v1, Bearer auth, error shape
// { error: { code, message } }. Throws ApiError; network failures throw with
// code 'NETWORK_ERROR' so callers can fall back to demo mode.
import type { ApiErrorShape } from '../types';

export class ApiError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status = 0) {
    super(message);
    this.code = code;
    this.status = status;
  }
  get isNetwork(): boolean { return this.code === 'NETWORK_ERROR'; }
}

const BASE = (import.meta.env.VITE_API_URL as string | undefined) || 'http://localhost:3000/api/v1';
const TOKEN_KEY = 'mrep.accessToken';
const REFRESH_KEY = 'mrep.refreshToken';

export function getToken(): string | null { return localStorage.getItem(TOKEN_KEY); }
export function setTokens(access: string, refresh: string): void {
  localStorage.setItem(TOKEN_KEY, access);
  localStorage.setItem(REFRESH_KEY, refresh);
}
export function clearTokens(): void {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(REFRESH_KEY);
}

async function request<T>(path: string, init: RequestInit = {}, retry = true): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, { ...init, headers, signal: AbortSignal.timeout(8000) });
  } catch {
    throw new ApiError('NETWORK_ERROR', 'Could not reach the API server.');
  }
  if (res.status === 401 && retry && getToken()) {
    // Try one refresh, then retry the original call.
    const refresh = localStorage.getItem(REFRESH_KEY);
    if (refresh) {
      try {
        const r = await fetch(`${BASE}/auth/refresh`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken: refresh }),
          signal: AbortSignal.timeout(8000),
        });
        if (r.ok) {
          const body = (await r.json()) as { accessToken: string; refreshToken: string };
          setTokens(body.accessToken, body.refreshToken);
          return request<T>(path, init, false);
        }
      } catch { /* fall through to 401 below */ }
    }
    clearTokens();
    throw new ApiError('UNAUTHORIZED', 'Your session has expired. Please log in again.', 401);
  }
  if (!res.ok) {
    let shape: ApiErrorShape | null = null;
    try { shape = ((await res.json()) as { error: ApiErrorShape }).error ?? null; } catch { /* ignore */ }
    throw new ApiError(shape?.code ?? 'UNKNOWN', shape?.message ?? `Request failed (${res.status}).`, res.status);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export const api = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) }),
  patch: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: 'PATCH', body: JSON.stringify(body ?? {}) }),
  delete: <T>(path: string) => request<T>(path, { method: 'DELETE' }),
  baseUrl: BASE,
};

export async function checkHealth(): Promise<boolean> {
  try {
    await api.get<{ status?: string }>('/health');
    return true;
  } catch (e) {
    return e instanceof ApiError ? !e.isNetwork : false;
  }
}
