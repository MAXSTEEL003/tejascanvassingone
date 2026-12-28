import React, { useEffect, useState, lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { getVerifiedUserRole } from './lib/auth';
import { VerifiedPortal, AdminRoute, StaffRoute, MerchantRoute, MillerRoute } from './components/RouteGuards';
import { CartProvider } from './context/CartContext';
import { ErrorBoundary } from './components/ErrorBoundary';
import PageFallback from './components/PageFallback';
import MainLayout from './layout/MainLayout';

// High-performance Lazy Loaded Views
const LoginView = lazy(() => import('./views/LoginView'));
const AboutView = lazy(() => import('./views/AboutView'));
const StoreManagement = lazy(() => import('./views/StoreManagement'));
const OrdersDashboard = lazy(() => import('./views/OrdersDashboard'));
const ProductInventory = lazy(() => import('./views/ProductInventory'));
const PlacedOrders = lazy(() => import('./views/PlacedOrders'));
const OfflineOrdersView = lazy(() => import('./views/OfflineOrdersView'));
const OrderDetails = lazy(() => import('./views/OrderDetails'));
const UsersManagement = lazy(() => import('./views/UsersManagement'));
const AnalyticsDashboard = lazy(() => import('./views/AnalyticsDashboard'));
const TasksManagement = lazy(() => import('./views/TasksManagement'));
const CheckoutView = lazy(() => import('./views/CheckoutView'));
const PaymentTracking = lazy(() => import('./views/PaymentTracking'));
const NotificationSettings = lazy(() => import('./views/NotificationSettings'));
const PattiView = lazy(() => import('./views/PattiView'));
const PattiBookView = lazy(() => import('./views/PattiBookView'));
const ArrivalEntry = lazy(() => import('./views/ArrivalEntry'));
const LedgerManagement = lazy(() => import('./views/LedgerManagement'));
const PendingLoadings = lazy(() => import('./views/PendingLoadings'));
const BrokerageView = lazy(() => import('./views/BrokerageView'));
const BagView = lazy(() => import('./views/BagView'));
const ProfileView = lazy(() => import('./views/ProfileView'));
const EmployeePortalView = lazy(() => import('./views/EmployeePortalView'));
const AcknowledgeReceiptView = lazy(() => import('./views/AcknowledgeReceiptView'));
const MillerPortalView = lazy(() => import('./views/MillerPortalView'));
const MillerUpdatesView = lazy(() => import('./views/MillerUpdatesView'));



// Dedicated route component for Admin Portal:
// If unauthenticated as admin, renders the clean bookmark-friendly Admin LoginView.
// If authenticated as admin, renders MainLayout with OrdersDashboard.
// If authenticated as employee or merchant, immediately redirects to their respective portals.
function AdminPortalRoute() {
  const [role, setRole] = useState<'admin' | 'employee' | 'merchant' | 'miller' | null>(() => getVerifiedUserRole());

  useEffect(() => {
    const handleSync = () => setRole(getVerifiedUserRole());
    window.addEventListener('storage', handleSync);
    window.addEventListener('role-changed', handleSync);
    return () => {
      window.removeEventListener('storage', handleSync);
      window.removeEventListener('role-changed', handleSync);
    };
  }, []);

  if (role === 'admin') {
    return <VerifiedPortal role="admin"><MainLayout /></VerifiedPortal>;
  }

  if (role === 'employee') {
    return <Navigate to="/employee/dashboard" replace />;
  }

  if (role === 'merchant') {
    return <Navigate to="/store" replace />;
  }

  if (role === 'miller') {
    return <Navigate to="/miller" replace />;
  }

  return <LoginView secretRole="admin" />;
}

export default function App() {
  // Auto-migrate legacy placeholder email in localStorage once per session to official nani@tejasc.in
  useEffect(() => {
    try {
      if (typeof window !== 'undefined' && !sessionStorage.getItem('tejas_legacy_email_checked_v1')) {
        sessionStorage.setItem('tejas_legacy_email_checked_v1', '1');
        const uEmail = localStorage.getItem('userEmail');
        if (uEmail && uEmail.includes('riceaggregator.com')) {
          localStorage.setItem('userEmail', 'nani@tejasc.in');
        }
        const cEmail = localStorage.getItem('companyEmail');
        if (cEmail && cEmail.includes('riceaggregator.com')) {
          localStorage.setItem('companyEmail', 'nani@tejasc.in');
        }
        const authUserRaw = localStorage.getItem('tejas_auth_user_v1');
        if (authUserRaw && authUserRaw.includes('riceaggregator.com')) {
          try {
            const parsed = JSON.parse(authUserRaw);
            if (parsed && (parsed.role === 'admin' || parsed.username === 'tejasadinarayan')) {
              parsed.email = 'nani@tejasc.in';
              localStorage.setItem('tejas_auth_user_v1', JSON.stringify(parsed));
            }
          } catch {}
        }

        // Deep-clean all localStorage & sessionStorage keys containing legacy email domain
        for (let i = 0; i < localStorage.length; i++) {
          const key = localStorage.key(i);
          if (key) {
            const val = localStorage.getItem(key);
            if (val && val.includes('riceaggregator.com')) {
              const cleaned = val.replace(/tejasadinarayan@riceaggregator\.com/gi, 'nani@tejasc.in').replace(/riceaggregator\.com/gi, 'tejasc.in');
              localStorage.setItem(key, cleaned);
            }
          }
        }
        for (let i = 0; i < sessionStorage.length; i++) {
          const key = sessionStorage.key(i);
          if (key) {
            const val = sessionStorage.getItem(key);
            if (val && val.includes('riceaggregator.com')) {
              const cleaned = val.replace(/tejasadinarayan@riceaggregator\.com/gi, 'nani@tejasc.in').replace(/riceaggregator\.com/gi, 'tejasc.in');
              sessionStorage.setItem(key, cleaned);
            }
          }
        }
      }
    } catch (e) {}
  }, []);

  // Support custom admin subdomain (admin.tejascanvassing.com)
  useEffect(() => {
    try {
      if (typeof window !== 'undefined' && window.location.hostname === 'admin.tejascanvassing.com') {
        if (window.location.pathname === '/' || window.location.pathname === '/about') {
          window.location.replace('/admin');
        }
      }
    } catch {}
  }, []);

  return (
    <ErrorBoundary>
      <BrowserRouter>
        <CartProvider>
          <Suspense fallback={<PageFallback />}>
            <Routes>
              <Route path="/" element={<AboutView />} />
            <Route path="/about" element={<AboutView />} />
            <Route path="/intro" element={<AboutView />} />
            <Route path="/onboarding" element={<AboutView />} />
            <Route path="/journey" element={<Navigate to="/about" replace />} />
            <Route path="/experience" element={<Navigate to="/about" replace />} />
            <Route path="/acknowledge-po" element={<AcknowledgeReceiptView />} />
            <Route path="/login" element={<LoginView defaultTab="signin" />} />
            <Route path="/admintejas1679" element={<Navigate to="/admin" replace />} />
            <Route path="/employee1977" element={<LoginView secretRole="employee" />} />
            <Route path="/employee-login" element={<LoginView secretRole="employee" />} />
            <Route path="/employee" element={<LoginView secretRole="employee" />} />
            
            {/* Dedicated Admin Portal Route (Clean Google Sign-In when logged out, Executive Console when logged in) */}
            <Route element={<AdminPortalRoute />}>
              <Route path="/admin" element={<OrdersDashboard />} />
              <Route path="/dashboard" element={<OrdersDashboard />} />
            </Route>

            {/* Admin-Only Secure Routes */}
            <Route element={<AdminRoute />}>
              <Route path="/inventory/store-preview" element={<StoreManagement preview />} />
              <Route element={<MainLayout />}>
                <Route path="/placed-orders" element={<PlacedOrders />} />
                <Route path="/offline-orders" element={<OfflineOrdersView />} />
                <Route path="/order/:id" element={<OrderDetails />} />
                <Route path="/users" element={<UsersManagement />} />
                <Route path="/analytics" element={<AnalyticsDashboard />} />
                <Route path="/payments" element={<PaymentTracking />} />
                <Route path="/settings" element={<NotificationSettings />} />
                <Route path="/patti" element={<PattiView />} />
                <Route path="/patti-book" element={<PattiBookView />} />
                <Route path="/ledger" element={<LedgerManagement />} />
                <Route path="/pending-loadings" element={<PendingLoadings />} />
                <Route path="/arrival-entry" element={<ArrivalEntry />} />
                <Route path="/miller-updates" element={<MillerUpdatesView />} />
              </Route>
            </Route>

            {/* Operations Staff Routes (Staff + Admin supervisor) */}
            <Route element={<StaffRoute />}>
              <Route element={<MainLayout />}>
                <Route path="/employee" element={<EmployeePortalView defaultTab="schedule" />} />
                <Route path="/employee/dashboard" element={<EmployeePortalView defaultTab="schedule" />} />
                <Route path="/employee/schedule" element={<EmployeePortalView defaultTab="schedule" />} />
                <Route path="/employee/rates" element={<EmployeePortalView defaultTab="rates" />} />
                <Route path="/employee/profile" element={<Navigate to="/employee/schedule" replace />} />
                <Route path="/employee/orders" element={<Navigate to="/employee/schedule" replace />} />
                <Route path="/employee/dispatch" element={<Navigate to="/employee/schedule" replace />} />
                <Route path="/inventory" element={<ProductInventory />} />
                <Route path="/tasks" element={<TasksManagement />} />
                <Route path="/schedule" element={<TasksManagement />} />
              </Route>
            </Route>

            {/* Merchant Public Catalog (Merchant + Unauthenticated Public, Admin/Staff redirected) */}
            <Route element={<MerchantRoute allowPublic={true} />}>
              <Route element={<MainLayout />}>
                <Route path="/store" element={<StoreManagement />} />
                <Route path="/shop" element={<StoreManagement />} />
              </Route>
            </Route>

            {/* Merchant-Only Authenticated Routes (Requires Merchant Login) */}
            <Route element={<MerchantRoute allowPublic={false} />}>
              <Route element={<MainLayout />}>
                <Route path="/bag" element={<BagView />} />
                <Route path="/cart" element={<Navigate to="/bag" replace />} />
                <Route path="/profile" element={<ProfileView />} />
                <Route path="/my-orders" element={<PlacedOrders forceMerchantView={true} />} />
                <Route path="/brokerage" element={<BrokerageView />} />
                <Route path="/checkout" element={<CheckoutView />} />
              </Route>
            </Route>

            {/* Miller / Supplier Dedicated Portal Routes (Deferred until Firebase Auth migration completes) */}
            <Route element={<MillerRoute allowPublic={false} />}>
              <Route path="/miller" element={<MillerPortalView />} />
              <Route path="/miller-portal" element={<Navigate to="/miller" replace />} />
              <Route path="/supplier-portal" element={<Navigate to="/miller" replace />} />
              <Route path="/supplier" element={<Navigate to="/miller" replace />} />
            </Route>

            {/* Global Fallback */}
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
        </CartProvider>
      </BrowserRouter>
    </ErrorBoundary>
  );
}
