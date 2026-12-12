import { useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import type { Role } from '../types';

interface NavItem { to: string; label: string; icon: string; badge?: number }

const NAV: Record<Role, NavItem[]> = {
  SUPER_ADMIN: [
    { to: '/super-admin', label: 'Overview', icon: '▦' },
    { to: '/companies', label: 'Companies', icon: '▤' },
    { to: '/approvals', label: 'Approvals', icon: '✓' },
    { to: '/audit-log', label: 'Audit Log', icon: '≡' },
    { to: '/settings', label: 'Settings', icon: '⚙' },
  ],
  COMPANY_ADMIN: [
    { to: '/dashboard', label: 'Dashboard', icon: '▦' },
    { to: '/employees', label: 'Employees', icon: '◉' },
    { to: '/doctors', label: 'Doctors & Clinics', icon: '✚' },
    { to: '/tour-plans', label: 'Tour Plans', icon: '▦' },
    { to: '/attendance', label: 'Attendance', icon: '◷' },
    { to: '/visits', label: 'Visits', icon: '✓' },
    { to: '/reports', label: 'Reports', icon: '▭' },
    { to: '/approvals', label: 'Approvals', icon: '✓' },
    { to: '/audit-log', label: 'Audit Log', icon: '≡' },
    { to: '/settings', label: 'Settings', icon: '⚙' },
  ],
  MD: [
    { to: '/dashboard', label: 'Dashboard', icon: '▦' },
    { to: '/employees', label: 'Employees', icon: '◉' },
    { to: '/doctors', label: 'Doctors & Clinics', icon: '✚' },
    { to: '/tour-plans', label: 'Tour Plans', icon: '▦' },
    { to: '/attendance', label: 'Attendance', icon: '◷' },
    { to: '/visits', label: 'Visits', icon: '✓' },
    { to: '/reports', label: 'Reports', icon: '▭' },
    { to: '/approvals', label: 'Approvals', icon: '✓' },
    { to: '/audit-log', label: 'Audit Log', icon: '≡' },
  ],
  GM: [
    { to: '/dashboard', label: 'Dashboard', icon: '▦' },
    { to: '/employees', label: 'Employees', icon: '◉' },
    { to: '/doctors', label: 'Doctors & Clinics', icon: '✚' },
    { to: '/tour-plans', label: 'Tour Plans', icon: '▦' },
    { to: '/attendance', label: 'Attendance', icon: '◷' },
    { to: '/visits', label: 'Visits', icon: '✓' },
    { to: '/reports', label: 'Reports', icon: '▭' },
    { to: '/approvals', label: 'Approvals', icon: '✓' },
  ],
  RSM: [
    { to: '/dashboard', label: 'Dashboard', icon: '▦' },
    { to: '/employees', label: 'Employees', icon: '◉' },
    { to: '/doctors', label: 'Doctors & Clinics', icon: '✚' },
    { to: '/tour-plans', label: 'Tour Plans', icon: '▦' },
    { to: '/attendance', label: 'Attendance', icon: '◷' },
    { to: '/visits', label: 'Visits', icon: '✓' },
    { to: '/reports', label: 'Reports', icon: '▭' },
    { to: '/approvals', label: 'Approvals', icon: '✓' },
  ],
  ASM: [
    { to: '/dashboard', label: 'Today', icon: '▦' },
    { to: '/employees', label: 'Employees', icon: '◉' },
    { to: '/doctors', label: 'Doctors & Clinics', icon: '✚' },
    { to: '/tour-plans', label: 'Tour Plans', icon: '▦' },
    { to: '/attendance', label: 'Attendance', icon: '◷' },
    { to: '/visits', label: 'Visits', icon: '✓' },
    { to: '/approvals', label: 'Approvals', icon: '✓' },
    { to: '/reports', label: 'Reports', icon: '▭' },
  ],
  MR: [
    { to: '/dashboard', label: 'Today', icon: '▦' },
    { to: '/tour-plans', label: 'My Tour Plan', icon: '▦' },
    { to: '/visits', label: 'My Visits', icon: '✓' },
  ],
};

const ROLE_LABEL: Record<Role, string> = {
  SUPER_ADMIN: 'Super Admin', COMPANY_ADMIN: 'Company Admin', MD: 'MD / CEO',
  GM: 'GM', RSM: 'RSM', ASM: 'ASM', MR: 'MR',
};

export default function Layout(): JSX.Element {
  const { user, demo, logout } = useAuth();
  const navigate = useNavigate();
  const [navOpen, setNavOpen] = useState(false);
  if (!user) return <Outlet />;
  const items = NAV[user.role] ?? NAV.MR;
  const home = user.role === 'SUPER_ADMIN' ? '/super-admin' : '/dashboard';

  return (
    <div className="app-shell">
      <aside className={`sidebar${navOpen ? ' open' : ''}`} aria-label="Main navigation">
        <div className="sidebar-brand"><span className="dot" aria-hidden="true" />M-REP</div>
        <div className="sidebar-sub">{user.companyName ?? 'Platform administration'}</div>
        <nav>
          <div className="nav-section">Menu</div>
          {items.map((item) => (
            <NavLink key={item.to} to={item.to} end={item.to === home} className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`} onClick={() => setNavOpen(false)}>
              <span className="nav-ico" aria-hidden="true">{item.icon}</span>{item.label}
              {item.badge ? <span className="nav-badge">{item.badge}</span> : null}
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-foot">
          {demo ? 'Demo data — API not connected' : 'Connected to live API'}
          <br />M-REP v1.0 · Asia/Karachi
        </div>
      </aside>
      <div className="main">
        <header className="topbar">
          <button type="button" className="menu-btn" aria-label="Open navigation" onClick={() => setNavOpen((v) => !v)}>☰</button>
          <span className="topbar-title">M-REP</span>
          <div className="topbar-right">
            <span className="role-chip">{ROLE_LABEL[user.role]}</span>
            <span className="avatar" aria-label={user.name}>{user.avatarInitials}</span>
            <span style={{ fontWeight: 600, fontSize: 13 }}>{user.name}</span>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => { void logout().then(() => navigate('/login')); }}>Log out</button>
          </div>
        </header>
        {demo ? (
          <div className="demo-banner" role="status">
            <strong>Demo data — API not connected.</strong> Showing seed data for Nova Pharma (Pvt) Ltd. Start the backend at the configured API URL and refresh to see live data.
          </div>
        ) : null}
        <main className="page"><Outlet /></main>
      </div>
    </div>
  );
}

export function MrNotice(): JSX.Element {
  return (
    <div className="notice" role="status">
      <strong>You are signed in as a Medical Representative.</strong> Field work — Start Day, visits,
      DCR and offline sync — lives in the M-REP mobile app. This web view is read-only: your
      today plan, attendance and visit history below.
    </div>
  );
}
