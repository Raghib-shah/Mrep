import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { User } from '../types';
import { login as apiLogin, logout as apiLogout, changePassword as apiChangePassword, probeApi, isDemoMode, getMe, resetSessionCache } from '../api/service';
import { AUTH_EXPIRED_EVENT } from '../api/client';

interface AuthState {
  user: User | null;
  mustChangePassword: boolean;
  demo: boolean;
  loading: boolean;
  login: (loginId: string, password: string) => Promise<User>;
  logout: () => Promise<void>;
  changePassword: (current: string, next: string) => Promise<void>;
  clearMustChange: () => void;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }): JSX.Element {
  // SECURITY-AUDIT fix (web F4/F6): the user/role used to come from
  // localStorage with no server check — anyone could set
  // mrep.user = {role:'SUPER_ADMIN'} in DevTools and the UI obeyed.
  // The session is now validated against GET /me on boot, and the user
  // state only ever comes from the server (or the flag-gated demo login).
  const [user, setUser] = useState<User | null>(null);
  const [mustChangePassword, setMustChangePassword] = useState(false);
  const [demo, setDemo] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const live = await probeApi();
      if (cancelled) return;
      setDemo(!live);
      if (live) {
        try {
          const me = await getMe();
          if (!cancelled) { setUser(me); setMustChangePassword(me.mustChangePassword ?? false); }
        } catch {
          if (!cancelled) setUser(null); // cookie expired/invalid: stay logged out
        }
      }
      if (!cancelled) setLoading(false);
    })();
    return () => { cancelled = true; };
  }, []);

  // A failed refresh anywhere in the app means the session is dead:
  // drop the user and send them to /login (RequireAuth handles it).
  useEffect(() => {
    const onExpired = () => { resetSessionCache(); setUser(null); setMustChangePassword(false); };
    window.addEventListener(AUTH_EXPIRED_EVENT, onExpired);
    return () => window.removeEventListener(AUTH_EXPIRED_EVENT, onExpired);
  }, []);

  const login = useCallback(async (loginId: string, password: string): Promise<User> => {
    resetSessionCache(); // FULL-CHECK: never carry a previous user's cached company id
    const r = await apiLogin(loginId.trim(), password);
    setUser(r.user);
    setMustChangePassword(r.mustChangePassword);
    setDemo(isDemoMode());
    return r.user;
  }, []);

  const logout = useCallback(async () => {
    await apiLogout();
    setUser(null);
    setMustChangePassword(false);
  }, []);

  const changePassword = useCallback(async (current: string, next: string) => {
    await apiChangePassword(current, next);
    setMustChangePassword(false);
    setUser((u) => (u ? { ...u, mustChangePassword: false } : u));
  }, []);

  const clearMustChange = useCallback(() => setMustChangePassword(false), []);

  const value = useMemo<AuthState>(() => ({
    user, mustChangePassword, demo, loading, login, logout, changePassword, clearMustChange,
  }), [user, mustChangePassword, demo, loading, login, logout, changePassword, clearMustChange]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
