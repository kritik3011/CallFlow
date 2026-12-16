import React from 'react';
import { BrowserRouter, HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import {
  AuthProvider,
  getRoleDashboardPath,
  isEmployeeUserRole,
  useAuth,
  type UserRoleType,
} from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import { PhoneProvider } from './context/PhoneContext';
import { Layout } from './components/Layout';
import { PairPhoneModal } from './components/PairPhoneModal';
import { CallDispositionModal } from './components/CallDispositionModal';
import { LoginPage } from './pages/LoginPage';
import { CeoDashboardPage } from './pages/CeoDashboardPage';
import { AdminDashboardPage } from './pages/AdminDashboardPage';
import { ManagerDashboardPage } from './pages/ManagerDashboardPage';
import { EmployeeDashboardPage } from './pages/EmployeeDashboardPage';
import { SalespersonWorkspacePage } from './pages/SalespersonWorkspacePage';
import { LeadsPage } from './pages/LeadsPage';
import { ImportExcelPage } from './pages/ImportExcelPage';
import { ImportHistoryPage } from './pages/ImportHistoryPage';
import { CallingPage } from './pages/CallingPage';
import { ProgressiveAutoDialerPage } from './pages/ProgressiveAutoDialerPage';
import { CallHistoryPage } from './pages/CallHistoryPage';
import { CallRecordingsPage } from './pages/CallRecordingsPage';
import { FollowUpsPage } from './pages/FollowUpsPage';
import { AnalyticsPage } from './pages/AnalyticsPage';
import { TeamPage } from './pages/TeamPage';
import { SettingsPage } from './pages/SettingsPage';

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center text-sm text-slate-500">
        Restoring session...
      </div>
    );
  }
  if (!user) {
    return <Navigate to="/login" replace />;
  }
  return <>{children}</>;
}

function RoleRoute({
  allowedRoles,
  children,
}: {
  allowedRoles: UserRoleType[];
  children: React.ReactNode;
}) {
  const { user } = useAuth();
  if (!user) return <Navigate to="/login" replace />;
  if (user.isSuperAdmin || allowedRoles.includes(user.role)) {
    return <>{children}</>;
  }
  return <Navigate to={getRoleDashboardPath(user)} replace />;
}

function RoleHomeRedirect() {
  const { user } = useAuth();
  return <Navigate to={getRoleDashboardPath(user)} replace />;
}

function AppRoutes() {
  const { user } = useAuth();
  return (
    <Routes>
      <Route path="/login" element={user ? <Navigate to={getRoleDashboardPath(user)} replace /> : <LoginPage />} />
      <Route
        path="/"
        element={
          <ProtectedRoute>
            <Layout />
          </ProtectedRoute>
        }
      >
        <Route index element={<RoleHomeRedirect />} />
        <Route
          path="ceo/dashboard"
          element={
            <RoleRoute allowedRoles={['CEO']}>
              <CeoDashboardPage />
            </RoleRoute>
          }
        />
        <Route
          path="admin/dashboard"
          element={
            <RoleRoute allowedRoles={['ADMIN']}>
              <AdminDashboardPage />
            </RoleRoute>
          }
        />
        <Route
          path="manager/dashboard"
          element={
            <RoleRoute allowedRoles={['MANAGER', 'ADMIN', 'CEO']}>
              <ManagerDashboardPage />
            </RoleRoute>
          }
        />
        <Route
          path="employee/dashboard"
          element={
            <RoleRoute allowedRoles={['EMPLOYEE', 'SALESPERSON', 'MANAGER', 'ADMIN', 'CEO']}>
              <EmployeeDashboardPage />
            </RoleRoute>
          }
        />
        <Route path="workspace" element={<SalespersonWorkspacePage />} />
        <Route path="leads" element={<LeadsPage />} />
        <Route path="import" element={<ImportExcelPage />} />
        <Route path="import-history" element={<ImportHistoryPage />} />
        <Route path="calling" element={<CallingPage />} />
        <Route path="auto-dialer" element={<ProgressiveAutoDialerPage />} />
        <Route path="call-history" element={<CallHistoryPage />} />
        <Route path="recordings" element={<CallRecordingsPage />} />
        <Route path="follow-ups" element={<FollowUpsPage />} />
        <Route path="analytics" element={<AnalyticsPage />} />
        <Route
          path="team"
          element={isEmployeeUserRole(user?.role) ? <Navigate to={getRoleDashboardPath(user)} replace /> : <TeamPage />}
        />
        <Route path="settings" element={<SettingsPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export function App() {
  const isElectronFile = typeof window !== 'undefined' && window.location.protocol === 'file:';
  const Router = isElectronFile ? HashRouter : BrowserRouter;

  return (
    <ThemeProvider>
      <AuthProvider>
        <PhoneProvider>
          <Router>
            <AppRoutes />
            <PairPhoneModal />
            <CallDispositionModal />
          </Router>
        </PhoneProvider>
      </AuthProvider>
    </ThemeProvider>
  );
}

export default App;
