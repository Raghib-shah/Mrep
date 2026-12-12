import { Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './auth/AuthContext';
import Layout from './components/Layout';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import SuperAdminOverview from './pages/SuperAdminOverview';
import Employees from './pages/Employees';
import DoctorsClinics from './pages/DoctorsClinics';
import TourPlans from './pages/TourPlans';
import Attendance from './pages/Attendance';
import Visits from './pages/Visits';
import Reports from './pages/Reports';
import Approvals from './pages/Approvals';
import AuditLog from './pages/AuditLog';
import Settings from './pages/Settings';
import type { ReactNode } from 'react';

function RequireAuth({ children, roles }: { children: ReactNode; roles?: string[] }): JSX.Element {
  const { user, mustChangePassword, loading } = useAuth();
  if (loading) return <div style={{ padding: 40, color: 'var(--muted)' }}>Loading M-REP…</div>;
  if (!user) return <Navigate to="/login" replace />;
  if (mustChangePassword) return <Login />;
  if (roles && !roles.includes(user.role)) return <Navigate to={user.role === 'SUPER_ADMIN' ? '/super-admin' : '/dashboard'} replace />;
  return <>{children}</>;
}

function AppRoutes(): JSX.Element {
  const { user } = useAuth();
  return (
    <Routes>
      <Route path="/login" element={user ? <Navigate to={user.role === 'SUPER_ADMIN' ? '/super-admin' : '/dashboard'} replace /> : <Login />} />
      <Route element={<RequireAuth><Layout /></RequireAuth>}>
        <Route path="/" element={<Navigate to="/dashboard" replace />} />
        <Route path="/dashboard" element={<RequireAuth roles={['COMPANY_ADMIN', 'MD', 'GM', 'RSM', 'ASM', 'MR']}><Dashboard /></RequireAuth>} />
        <Route path="/super-admin" element={<RequireAuth roles={['SUPER_ADMIN']}><SuperAdminOverview /></RequireAuth>} />
        <Route path="/companies" element={<RequireAuth roles={['SUPER_ADMIN']}><SuperAdminOverview /></RequireAuth>} />
        <Route path="/employees" element={<RequireAuth roles={['COMPANY_ADMIN', 'GM', 'RSM', 'ASM']}><Employees /></RequireAuth>} />
        <Route path="/doctors" element={<RequireAuth roles={['COMPANY_ADMIN', 'GM', 'RSM', 'ASM']}><DoctorsClinics /></RequireAuth>} />
        <Route path="/tour-plans" element={<RequireAuth roles={['COMPANY_ADMIN', 'MD', 'GM', 'RSM', 'ASM', 'MR']}><TourPlans /></RequireAuth>} />
        <Route path="/attendance" element={<RequireAuth roles={['COMPANY_ADMIN', 'GM', 'RSM', 'ASM']}><Attendance /></RequireAuth>} />
        <Route path="/visits" element={<RequireAuth roles={['COMPANY_ADMIN', 'MD', 'GM', 'RSM', 'ASM', 'MR']}><Visits /></RequireAuth>} />
        <Route path="/reports" element={<RequireAuth roles={['COMPANY_ADMIN', 'MD', 'GM', 'RSM', 'ASM']}><Reports /></RequireAuth>} />
        <Route path="/approvals" element={<RequireAuth roles={['SUPER_ADMIN', 'COMPANY_ADMIN', 'GM', 'RSM', 'ASM']}><Approvals /></RequireAuth>} />
        <Route path="/audit-log" element={<RequireAuth roles={['SUPER_ADMIN', 'COMPANY_ADMIN', 'MD']}><AuditLog /></RequireAuth>} />
        <Route path="/settings" element={<RequireAuth roles={['SUPER_ADMIN', 'COMPANY_ADMIN']}><Settings /></RequireAuth>} />
        <Route path="*" element={<Navigate to="/dashboard" replace />} />
      </Route>
    </Routes>
  );
}

export default function App(): JSX.Element {
  return (
    <AuthProvider>
      <AppRoutes />
    </AuthProvider>
  );
}
