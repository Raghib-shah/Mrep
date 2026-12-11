import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { User } from '../types';
import { login as apiLogin, logout as apiLogout, changePassword as apiChangePassword, probeApi, isDemoMode } from '../api/service';

interface AuthState {
  user: User | null;
  mustChangePassword: boolean;
  demo: boolean;
  loading: boolean;
  login: (loginId: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  changePassword: (current: string, next: string) => Promise<void>;
  clearMustChange: () => void;
}

const AuthContext = createContext<AuthState | null>(null);
const USER_KEY = 'mrep.user';

export function AuthProvider({ children }: { children: ReactNode }): JSX.Element {
  const [user, setUser] = useState<User | null>(() => {
    try { const raw = localStorage.getItem(USER_KEY); return raw ? (JSON.parse(raw) as User) : null; } catch { return null; }
  });
  const [mustChangePassword, setMustChangePassword] = useState(false);
  const [demo, setDemo] = useState(true);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    void probeApi().then((live) => { setDemo(!live); setLoading(false); });
  }, []);

  const login = useCallback(async (loginId: string, password: string) => {
    const r = await apiLogin(loginId.trim(), password);
    setUser(r.user);
    setMustChangePassword(r.mustChangePassword);
    setDemo(isDemoMode());
    localStorage.setItem(USER_KEY, JSON.stringify(r.user));
  }, []);

  const logout = useCallback(async () => {
    await apiLogout();
    setUser(null);
    setMustChangePassword(false);
    localStorage.removeItem(USER_KEY);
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
