import React, { Suspense, lazy } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ToastProvider } from './context/ToastContext';
import { AppShell } from './components/layout/AppShell';
import { LoadingState } from './components/ui/Primitives';

const SetupPage = lazy(() => import('./pages/SetupPage').then(m => ({ default: m.SetupPage })));
const LoginPage = lazy(() => import('./pages/LoginPage').then(m => ({ default: m.LoginPage })));
const ForgotPasswordPage = lazy(() =>
  import('./pages/ForgotPasswordPage').then(m => ({ default: m.ForgotPasswordPage }))
);
const DashboardPage = lazy(() => import('./pages/DashboardPage').then(m => ({ default: m.DashboardPage })));
const OrdersPage = lazy(() => import('./pages/OrdersPage').then(m => ({ default: m.OrdersPage })));
const OrderFormPage = lazy(() => import('./pages/OrderFormPage').then(m => ({ default: m.OrderFormPage })));
const OrderDetailPage = lazy(() => import('./pages/OrderDetailPage').then(m => ({ default: m.OrderDetailPage })));
const OrderImportPage = lazy(() => import('./pages/OrderImportPage').then(m => ({ default: m.OrderImportPage })));
const CalendarPage = lazy(() => import('./pages/CalendarPage').then(m => ({ default: m.CalendarPage })));
const CustomersPage = lazy(() => import('./pages/CustomersPage').then(m => ({ default: m.CustomersPage })));
const CustomerDetailPage = lazy(() =>
  import('./pages/CustomerDetailPage').then(m => ({ default: m.CustomerDetailPage }))
);
const KarigarsPage = lazy(() => import('./pages/KarigarsPage').then(m => ({ default: m.KarigarsPage })));
const KarigarDetailPage = lazy(() =>
  import('./pages/KarigarDetailPage').then(m => ({ default: m.KarigarDetailPage }))
);
const AttendancePage = lazy(() => import('./pages/AttendancePage').then(m => ({ default: m.AttendancePage })));
const WorkProgressPage = lazy(() =>
  import('./pages/WorkProgressPage').then(m => ({ default: m.WorkProgressPage }))
);
const MaterialsPage = lazy(() => import('./pages/MaterialsPage').then(m => ({ default: m.MaterialsPage })));
const EquipmentPage = lazy(() => import('./pages/EquipmentPage').then(m => ({ default: m.EquipmentPage })));
const ExpensesPage = lazy(() => import('./pages/ExpensesPage').then(m => ({ default: m.ExpensesPage })));
const SalariesPage = lazy(() => import('./pages/SalariesPage').then(m => ({ default: m.SalariesPage })));
const CustomerPaymentsPage = lazy(() =>
  import('./pages/CustomerPaymentsPage').then(m => ({ default: m.CustomerPaymentsPage }))
);
const NotificationsPage = lazy(() =>
  import('./pages/NotificationsPage').then(m => ({ default: m.NotificationsPage }))
);
const ReportsPage = lazy(() => import('./pages/ReportsPage').then(m => ({ default: m.ReportsPage })));
const SettingsPage = lazy(() => import('./pages/SettingsPage').then(m => ({ default: m.SettingsPage })));

function FullScreenRouteFallback() {
  return (
    <div className="min-h-screen bg-[#171717] flex items-center justify-center">
      <LoadingState label="Loading Prisha Production..." />
    </div>
  );
}

function AppRoutes() {
  const { loading, setupRequired, authenticated } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen bg-[#171717] flex items-center justify-center">
        <LoadingState label="Initializing Prisha Production..." />
      </div>
    );
  }

  return (
    <Suspense fallback={<FullScreenRouteFallback />}>
      <Routes>
        <Route
          path="/setup"
          element={setupRequired ? <SetupPage /> : <Navigate to={authenticated ? '/' : '/login'} replace />}
        />
        <Route
          path="/login"
          element={
            setupRequired ? (
              <Navigate to="/setup" replace />
            ) : authenticated ? (
              <Navigate to="/" replace />
            ) : (
              <LoginPage />
            )
          }
        />
        <Route
          path="/forgot-password"
          element={setupRequired ? <Navigate to="/setup" replace /> : <ForgotPasswordPage />}
        />

        <Route
          element={
            setupRequired ? (
              <Navigate to="/setup" replace />
            ) : !authenticated ? (
              <Navigate to="/login" replace />
            ) : (
              <AppShell />
            )
          }
        >
          <Route path="/" element={<DashboardPage />} />
          <Route path="/orders" element={<OrdersPage />} />
          <Route path="/orders/new" element={<OrderFormPage />} />
          <Route path="/orders/import" element={<OrderImportPage />} />
          <Route path="/orders/:id" element={<OrderDetailPage />} />
          <Route path="/orders/:id/edit" element={<OrderFormPage />} />
          <Route path="/calendar" element={<CalendarPage />} />
          <Route path="/customers" element={<CustomersPage />} />
          <Route path="/customers/:id" element={<CustomerDetailPage />} />
          <Route path="/karigars" element={<KarigarsPage />} />
          <Route path="/karigars/:id" element={<KarigarDetailPage />} />
          <Route path="/attendance" element={<AttendancePage />} />
          <Route path="/tasks" element={<WorkProgressPage />} />
          <Route path="/work-progress" element={<Navigate to="/tasks" replace />} />
          <Route path="/materials" element={<MaterialsPage />} />
          <Route path="/equipment" element={<EquipmentPage />} />
          <Route path="/expenses" element={<ExpensesPage />} />
          <Route path="/salaries" element={<SalariesPage />} />
          <Route path="/customer-payments" element={<CustomerPaymentsPage />} />
          <Route path="/notifications" element={<NotificationsPage />} />
          <Route path="/reports" element={<ReportsPage />} />
          <Route path="/settings" element={<SettingsPage />} />
        </Route>

        <Route path="*" element={<Navigate to={setupRequired ? '/setup' : authenticated ? '/' : '/login'} replace />} />
      </Routes>
    </Suspense>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <ToastProvider>
        <AuthProvider>
          <AppRoutes />
        </AuthProvider>
      </ToastProvider>
    </BrowserRouter>
  );
}
