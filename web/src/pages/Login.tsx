import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { ApiError } from '../api/client';
import { demoCredentialsHint } from '../api/demoData';

export default function Login(): JSX.Element {
  const { login, changePassword, mustChangePassword, user } = useAuth();
  const navigate = useNavigate();
  const [loginId, setLoginId] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [showHint, setShowHint] = useState(false);

  // Forced password change state (first login with a temporary password).
  const [currentPw, setCurrentPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [pwError, setPwError] = useState('');

  const goHome = (role: string) => navigate(role === 'SUPER_ADMIN' ? '/super-admin' : '/dashboard', { replace: true });

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (!loginId.trim() || !password) { setError('Enter your login ID and password.'); return; }
    setBusy(true);
    try {
      await login(loginId, password);
      // user state updates async; read role from the login result via storage is racy,
      // so navigate after a tick using the stored user.
      setTimeout(() => {
        try {
          const raw = localStorage.getItem('mrep.user');
          const u = raw ? (JSON.parse(raw) as { role: string }) : { role: 'COMPANY_ADMIN' };
          if (!mustChangePassword) goHome(u.role);
        } catch { goHome('COMPANY_ADMIN'); }
      }, 50);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Login failed. Please try again.');
    } finally { setBusy(false); }
  };

  const onChangePassword = async (e: FormEvent) => {
    e.preventDefault();
    setPwError('');
    if (newPw.length < 8) { setPwError('New password must be at least 8 characters.'); return; }
    if (newPw !== confirmPw) { setPwError('New passwords do not match.'); return; }
    if (newPw === currentPw) { setPwError('Choose a password different from the temporary one.'); return; }
    setBusy(true);
    try {
      await changePassword(currentPw, newPw);
      const raw = localStorage.getItem('mrep.user');
      const u = raw ? (JSON.parse(raw) as { role: string }) : { role: 'MR' };
      goHome(u.role);
    } catch (err) {
      setPwError(err instanceof ApiError ? err.message : 'Password change failed.');
    } finally { setBusy(false); }
  };

  if (mustChangePassword && user) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
        <div className="card" style={{ width: 'min(460px, 100%)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
            <span style={{ fontSize: 22, fontWeight: 800, color: 'var(--navy)' }}>M-REP<span style={{ color: 'var(--teal)' }}>.</span></span>
          </div>
          <h1 style={{ fontSize: 20, margin: '0 0 4px' }}>Set a new password</h1>
          <p style={{ color: 'var(--muted)', fontSize: 13, margin: '0 0 20px' }}>
            Hi {user.name} — this is your first login with a temporary password. For security, set a new
            password before continuing. The temporary password stops working once you do.
          </p>
          <form onSubmit={onChangePassword}>
            <div className="field">
              <label htmlFor="currentPw">Temporary password</label>
              <input id="currentPw" type="password" autoComplete="current-password" value={currentPw} onChange={(e) => setCurrentPw(e.target.value)} required />
            </div>
            <div className="field">
              <label htmlFor="newPw">New password</label>
              <input id="newPw" type="password" autoComplete="new-password" value={newPw} onChange={(e) => setNewPw(e.target.value)} required />
              <div className="hint">At least 8 characters. Use letters, numbers and a symbol.</div>
            </div>
            <div className="field">
              <label htmlFor="confirmPw">Confirm new password</label>
              <input id="confirmPw" type="password" autoComplete="new-password" value={confirmPw} onChange={(e) => setConfirmPw(e.target.value)} required />
              {pwError ? <div className="error" role="alert">{pwError}</div> : null}
            </div>
            <button type="submit" className="btn btn-primary" style={{ width: '100%' }} disabled={busy}>
              {busy ? 'Saving…' : 'Set password and continue'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div className="card" style={{ width: 'min(460px, 100%)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
          <span style={{ fontSize: 24, fontWeight: 800, color: 'var(--navy)' }}>M-REP<span style={{ color: 'var(--teal)' }}>.</span></span>
        </div>
        <h1 style={{ fontSize: 20, margin: '0 0 4px' }}>Sign in to your dashboard</h1>
        <p style={{ color: 'var(--muted)', fontSize: 13, margin: '0 0 20px' }}>
          Field-sales platform for pharma, healthcare and distribution teams. Managers and head office use this web dashboard; MRs use the mobile app.
        </p>
        <form onSubmit={onSubmit}>
          <div className="field">
            <label htmlFor="loginId">Login ID</label>
            <input id="loginId" autoComplete="username" placeholder="e.g. admin.nova" value={loginId} onChange={(e) => setLoginId(e.target.value)} required />
          </div>
          <div className="field">
            <label htmlFor="password">Password</label>
            <input id="password" type="password" autoComplete="current-password" placeholder="Your password" value={password} onChange={(e) => setPassword(e.target.value)} required />
            {error ? <div className="error" role="alert">{error}</div> : null}
            <div className="hint">Five wrong attempts lock the account briefly. Forgotten password? Ask your manager for a new temporary password.</div>
          </div>
          <button type="submit" className="btn btn-primary" style={{ width: '100%' }} disabled={busy}>
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
        <div style={{ marginTop: 20, borderTop: '1px solid var(--border)', paddingTop: 12 }}>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowHint((v) => !v)} aria-expanded={showHint}>
            {showHint ? 'Hide demo logins' : 'Show demo logins'}
          </button>
          {showHint ? (
            <table style={{ marginTop: 12 }}>
              <thead><tr><th>Login ID</th><th>Password</th><th>Role</th></tr></thead>
              <tbody>
                {demoCredentialsHint.map((c) => (
                  <tr key={c.loginId}>
                    <td><button type="button" style={{ background: 'none', border: 'none', color: 'var(--blue)', fontWeight: 600, padding: 0, fontSize: 14 }} onClick={() => { setLoginId(c.loginId); setPassword(c.password); }}>{c.loginId}</button></td>
                    <td>{c.password}</td><td>{c.role}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          <p style={{ fontSize: 12, color: 'var(--muted)', margin: '12px 0 0' }}>
            Demo logins work when the API is not connected. The <strong>mr.sara / Temp@123</strong> login
            demonstrates the forced-password-change flow for a first login.
          </p>
        </div>
      </div>
    </div>
  );
}
