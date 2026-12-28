import React, { useState, useEffect } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { discardRejectedSession, verifyServerSession, getAuthToken, getValidAuthToken, getVerifiedUserRole, ENABLE_MILLER_PORTAL, clearAuthSession } from '../lib/auth';

// Local storage is a routing hint only. Never mount privileged views on it alone.
export function VerifiedPortal({role, children}: {role:'admin'|'employee'; children:React.ReactNode}) {
  const [state,setState] = useState<'checking'|'allowed'|'denied'>('checking');
  useEffect(() => {
    let active = true;
    let generation = 0;
    const verify = async () => {
      const attempt = ++generation;
      const current = () => active && generation === attempt;
      try {
        if (!getAuthToken() && !getVerifiedUserRole()) {
          setState('denied');
          return;
        }
        const token = role === 'admin' ? await getValidAuthToken(false) : getAuthToken();
        if (!current()) return;
        const user = await verifyServerSession(token, rejected => {
          if (current()) discardRejectedSession(rejected);
        });
        if (current()) setState(user?.role === role ? 'allowed' : 'denied');
      } catch { if (current()) setState('denied'); }
    };
    void verify();
    const timer = window.setInterval(verify, 60000);
    window.addEventListener('focus',verify);
    window.addEventListener('role-changed',verify);
    window.addEventListener('storage',verify);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener('focus',verify);
      window.removeEventListener('role-changed',verify);
      window.removeEventListener('storage',verify);
    };
  }, [role]);
  if (state === 'checking') return <p>Checking access…</p>;
  if (state === 'denied') return <p>Access could not be verified. <a href={role === 'admin' ? '/login?portal=admin' : '/employee-login'}>Sign in again</a></p>;
  return <>{children}</>;
}

/**
 * AdminRoute: Strictly guards routes meant exclusively for Administrator.
 * - If role === 'admin': grants access.
 * - If role === 'employee': redirects to /inventory (staff portal).
 * - If role === 'merchant': redirects to /store (merchant portal).
 * - If unauthenticated: redirects to /login?portal=admin.
 */
export function AdminRoute() {
  const [role, setRole] = useState<'admin' | 'employee' | 'merchant' | 'miller' | null>(() => getVerifiedUserRole());
  const location = useLocation();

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
    return <VerifiedPortal key={role} role={role}><Outlet /></VerifiedPortal>;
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

  return <Navigate to="/login?portal=admin" state={{ from: location }} replace />;
}

/**
 * StaffRoute: Strictly guards routes meant for Operations Staff (and Admin supervisors).
 * - If role === 'employee' || role === 'admin': grants access.
 * - If role === 'merchant': redirects to /store.
 * - If role === 'miller': redirects to /miller.
 * - If unauthenticated: redirects to /login?portal=employee.
 */
export function StaffRoute() {
  const [role, setRole] = useState<'admin' | 'employee' | 'merchant' | 'miller' | null>(() => getVerifiedUserRole());
  const location = useLocation();

  useEffect(() => {
    const handleSync = () => setRole(getVerifiedUserRole());
    window.addEventListener('storage', handleSync);
    window.addEventListener('role-changed', handleSync);
    return () => {
      window.removeEventListener('storage', handleSync);
      window.removeEventListener('role-changed', handleSync);
    };
  }, []);

  if (role === 'employee' && !location.pathname.startsWith('/employee/')) {
    return <Navigate to={location.pathname === '/inventory' ? '/employee/rates' : '/employee/schedule'} replace />;
  }
  if (role === 'employee' || role === 'admin') {
    return <VerifiedPortal key={role} role={role}><Outlet /></VerifiedPortal>;
  }

  if (role === 'merchant') {
    return <Navigate to="/store" replace />;
  }

  if (role === 'miller') {
    return <Navigate to="/miller" replace />;
  }

  return <Navigate to="/login?portal=employee" state={{ from: location }} replace />;
}

/**
 * MerchantRoute: Strictly guards routes meant for Buyers/Merchants.
 * - If role === 'merchant': grants access.
 * - If role === 'admin': redirects to /admin (admin must not enter merchant state).
 * - If role === 'employee': redirects to /inventory (staff must not enter merchant state).
 * - If role === 'miller': redirects to /miller.
 * - If unauthenticated: allows public catalog when allowPublic is true, otherwise redirects to /login?portal=merchant.
 */
export function MerchantRoute({ allowPublic = false }: { allowPublic?: boolean }) {
  const [role, setRole] = useState<'admin' | 'employee' | 'merchant' | 'miller' | null>(() => getVerifiedUserRole());
  const location = useLocation();

  useEffect(() => {
    const handleSync = () => setRole(getVerifiedUserRole());
    window.addEventListener('storage', handleSync);
    window.addEventListener('role-changed', handleSync);
    return () => {
      window.removeEventListener('storage', handleSync);
      window.removeEventListener('role-changed', handleSync);
    };
  }, []);

  // Admin cannot accidentally enter merchant application state
  if (role === 'admin') {
    return <Navigate to="/admin" replace />;
  }

  // Staff cannot accidentally enter merchant application state
  if (role === 'employee') {
    return <Navigate to="/employee/dashboard" replace />;
  }

  if (role === 'miller') {
    return <Navigate to="/miller" replace />;
  }

  if (role === 'merchant' || allowPublic) {
    return <Outlet />;
  }

  return <Navigate to="/login?portal=merchant" state={{ from: location }} replace />;
}

/**
 * MillerRoute: Guards routes meant for Millers (Suppliers).
 * - If role === 'miller' || role === 'admin': grants access (Admin can inspect Miller Portal anytime).
 * - If allowPublic is true: allows direct access.
 * - Otherwise: redirects to /login?portal=miller.
 */
export function MillerRoute({ allowPublic = false }: { allowPublic?: boolean }) {
  const [role, setRole] = useState<'admin' | 'employee' | 'merchant' | 'miller' | null>(() => getVerifiedUserRole());
  const location = useLocation();

  useEffect(() => {
    const handleSync = () => setRole(getVerifiedUserRole());
    window.addEventListener('storage', handleSync);
    window.addEventListener('role-changed', handleSync);
    return () => {
      window.removeEventListener('storage', handleSync);
      window.removeEventListener('role-changed', handleSync);
    };
  }, []);

  if (!ENABLE_MILLER_PORTAL) {
    if (role === 'miller') {
      clearAuthSession();
    }
    return <Navigate to="/login?portal=merchant&miller=disabled" state={{ from: location }} replace />;
  }

  if (role === 'miller' || role === 'admin' || allowPublic) {
    return <Outlet />;
  }

  return <Navigate to="/login?portal=miller" state={{ from: location }} replace />;
}
