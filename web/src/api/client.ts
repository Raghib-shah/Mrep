// Typed API client matching CONTRACT.md: /api/v1, error shape
// { error: { code, message } }. Throws ApiError; network failures throw with
// code 'NETWORK_ERROR'.
//
// SECURITY-AUDIT fix (web F3/F6/F12): tokens are NO LONGER stored in
// localStorage — the backend sets them as HttpOnly cookies on login, and
// every request sends them via `credentials: 'include'`. JavaScript can
// never read the tokens, so an XSS flaw cannot steal a session. There is
// no Authorization header and no token in JS memory at all.
//
// Refresh is also cookie-based and de-duplicated: concurrent 401s share
// one in-flight refresh instead of racing token rotation. When refresh
// fails, an 'mrep:auth-expired' event is dispatched so AuthContext can
// send the user back to /login (previously the stale user stayed logged
// in and pages just showed API errors).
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

export const AUTH_EXPIRED_EVENT = 'mrep:auth-expired';
function notifyAuthExpired(): void {
  window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));
}

let refreshPromise: Promise<boolean> | null = null;
async function tryRefresh(): Promise<boolean> {
  if (!refreshPromise) {
    refreshPromise = (async () => {
      try {
        const r = await fetch(`${BASE}/auth/refresh`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
          credentials: 'include',
          signal: AbortSignal.timeout(8000),
        });
        return r.ok;
      } catch {
        return false;
      } finally {
        refreshPromise = null;
      }
    })();
  }
  return refreshPromise;
}

async function request<T>(path: string, init: RequestInit = {}, retry = true): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, { ...init, headers, credentials: 'include', signal: AbortSignal.timeout(8000) });
  } catch {
    throw new ApiError('NETWORK_ERROR', 'Could not reach the API server.');
  }
  if (res.status === 401 && retry && !path.startsWith('/auth/login')) {
    // Try one (shared) refresh, then retry the original call.
    if (await tryRefresh()) return request<T>(path, init, false);
    notifyAuthExpired();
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
