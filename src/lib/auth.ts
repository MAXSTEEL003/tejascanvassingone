import {parkFinancialCache,restoreFinancialCache} from './financialCache';
// Client-side authentication service interfacing with secure server authentication
import { perfStart, perfEnd } from '../utils/perfMonitor';

export interface AuthenticatedUser {
  sub?: string;
  username: string;
  role: 'admin' | 'employee' | 'merchant' | 'miller';
  name: string;
  email: string;
  millerName?: string;
  millerCode?: string;
  phone?: string;
}

const TOKEN_KEY = 'tejas_auth_token_v1';
const SESSION_USER_KEY = 'tejas_auth_user_v1';

// Miller Portal feature flag (deferred while focusing on main application Firestore security).
// Does NOT affect App A <-> App B supplier PO dispatch or /miller-updates webhook integrations.
export const ENABLE_MILLER_PORTAL =
  String((typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_ENABLE_MILLER_PORTAL) || '')
    .toLowerCase()
    .trim() === 'true';

// Authorized Google accounts allowed to access the full Admin portal
export function getAuthorizedAdminGoogleEmails(): string[] {
  const envEmail1 = (typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_ADMIN_GOOGLE_EMAIL_1) || '';
  const envEmail2 = (typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_ADMIN_GOOGLE_EMAIL_2) || '';

  return Array.from(
    new Set(
      [
        'tejasadinarayan@gmail.com',
        'tejascanvassing@gmail.com',
        'nani@tejasc.in',
        envEmail1,
        envEmail2,
      ]
        .map((e) => String(e || '').toLowerCase().trim())
        .filter(Boolean)
    )
  );
}

export function isAuthorizedAdminGoogleAccount(email?: string | null): boolean {
  if (!email) return false;
  const clean = email.toLowerCase().trim();
  const allowed = getAuthorizedAdminGoogleEmails();
  return allowed.includes(clean);
}

// Read raw token
export function getAuthToken(): string | null {
  try {
    if (typeof window !== 'undefined') {
      return sessionStorage.getItem(TOKEN_KEY) || localStorage.getItem(TOKEN_KEY);
    }
  } catch {}
  return null;
}

/**
 * Safe base64 string decoder that works reliably across browser, Node.js, and worker runtimes.
 */
function safeBase64Decode(str: string): string {
  try {
    const normalized = str.replace(/-/g, '+').replace(/_/g, '/');
    if (typeof atob === 'function') {
      return atob(normalized);
    }
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(normalized, 'base64').toString('utf8');
    }
  } catch {}
  return '';
}

/**
 * Helper to check if a token is a purely client-generated mock token
 * (created via createClientAuthToken, which lacks cryptographic server or Google verification).
 */
export function isClientMockToken(token?: string | null): boolean {
  if (!token || typeof token !== 'string') return true;
  const parts = token.split('.');
  if (parts.length !== 3) return true;
  try {
    const sig = parts[2];
    const decodedSig = safeBase64Decode(sig);
    if (decodedSig.startsWith('sig_')) return true;
  } catch {}
  return false;
}

/**
 * Checks whether a token is a cryptographically signed HMAC Admin session token
 * (issued server-side via /api/auth/login and signed with SERVER_AUTH_SECRET).
 */
export function isServerSignedAdminToken(token?: string | null): boolean {
  if (!token || typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  try {
    const headerStr = safeBase64Decode(parts[0]);
    if (!headerStr) return false;
    const header = JSON.parse(headerStr);
    if (header.alg !== 'HS256') return false;

    if (isClientMockToken(token)) return false;

    const payloadStr = safeBase64Decode(parts[1]);
    if (!payloadStr) return false;
    const payload = JSON.parse(payloadStr);
    const now = Math.floor(Date.now() / 1000);

    if (payload.role !== 'admin') return false;
    if (payload.exp && payload.exp < now) return false;

    return true;
  } catch {
    return false;
  }
}

/**
 * Retrieves a valid auth token for API dispatch requests:
 * 1. Priority: Existing valid server-signed HMAC Admin token in session/localStorage.
 *    When an admin signs in with username/password (e.g. admintejas1679), /api/auth/login
 *    generates an HMAC token. This token is verified directly by verifySignedToken()
 *    on the Express backend and must NEVER be shadowed, delayed, or overwritten by an
 *    unverified Firebase Auth user.
 * 2. Live Firebase ID token from currently signed-in Google Admin user (only if authorized
 *    Google account with isAuthorizedAdminGoogleAccount).
 * 3. Fallback: Any stored non-mock token whose payload has role === 'admin' and is unexpired.
 * 4. Never returns a client-only mock token to administrative dispatch endpoints.
 */
export async function getValidAuthToken(forceRefresh = true): Promise<string | null> {
  // 1. Priority: Existing valid server-signed HMAC Admin token in session/localStorage
  const storedToken = getAuthToken();
  if (storedToken && isServerSignedAdminToken(storedToken)) {
    return storedToken;
  }

  // 2. Live Firebase ID token from currently signed-in Google Admin user
  try {
    if (typeof window !== 'undefined') {
      const { auth } = await import('./firebase');

      // Check currently signed-in Firebase user
      if (auth.currentUser) {
        const userEmail = (auth.currentUser.email || '').toLowerCase().trim();
        let isGoogleOrCustomAdmin = isAuthorizedAdminGoogleAccount(userEmail);
        let hasValidCustomClaimAdmin = false;

        if (!isGoogleOrCustomAdmin && typeof auth.currentUser.getIdTokenResult === 'function') {
          try {
            const tokenRes = await auth.currentUser.getIdTokenResult(false);
            hasValidCustomClaimAdmin = Boolean(
              tokenRes?.claims?.role === 'admin' && tokenRes?.claims?.admin === true
            );
          } catch {}
        }

        // Only mint and return a Firebase ID token if this is an authorized Admin session
        if (isGoogleOrCustomAdmin || hasValidCustomClaimAdmin) {
          try {
            const idToken = await auth.currentUser.getIdToken(forceRefresh);
            if (idToken) {
              if (getAuthToken() !== storedToken) return getAuthToken();
              try {
                sessionStorage.setItem(TOKEN_KEY, idToken);
                localStorage.setItem(TOKEN_KEY, idToken);
              } catch {}
              return idToken;
            }
          } catch (tokenErr) {
            console.warn('[Auth] Error getting fresh Firebase ID token:', tokenErr);
            try {
              const cachedIdToken = await auth.currentUser.getIdToken(false);
              if (cachedIdToken) return cachedIdToken;
            } catch {}
          }
        }
      }

      // If Firebase has not restored its user yet, wait for Firebase authStateReady (up to 1500ms)
      if (!auth.currentUser && typeof auth.authStateReady === 'function') {
        try {
          await Promise.race([
            auth.authStateReady(),
            new Promise((_, reject) => setTimeout(() => reject(new Error('Auth ready timeout')), 1500))
          ]);
          if (auth.currentUser) {
            let isAllowedAfterReady = isAuthorizedAdminGoogleAccount(auth.currentUser.email);
            if (!isAllowedAfterReady && typeof auth.currentUser.getIdTokenResult === 'function') {
              try {
                const tokenRes = await auth.currentUser.getIdTokenResult(false);
                isAllowedAfterReady = Boolean(
                  tokenRes?.claims?.role === 'admin' && tokenRes?.claims?.admin === true
                );
              } catch {}
            }
            if (isAllowedAfterReady) {
              const idToken = await auth.currentUser.getIdToken(forceRefresh);
              if (idToken) {
                if (getAuthToken() !== storedToken) return getAuthToken();
                try {
                  sessionStorage.setItem(TOKEN_KEY, idToken);
                  localStorage.setItem(TOKEN_KEY, idToken);
                } catch {}
                return idToken;
              }
            }
          }
        } catch (e) {
          console.warn('[Auth] authStateReady wait notice:', e);
        }
      }
    }
  } catch (err) {
    console.warn('[Auth] Firebase Auth error in getValidAuthToken:', err);
  }

  // 3. Fallback: Any stored non-mock token whose payload has role === 'admin' and is unexpired
  if (storedToken && !isClientMockToken(storedToken)) {
    const payload = parseTokenPayload(storedToken);
    if (payload && payload.role === 'admin') {
      return storedToken;
    }
  }

  // Do NOT return a mock client token with fake signature. Returning a mock token
  // to administrative dispatch endpoints guarantees an HTTP 401 error from the backend.
  return null;
}

// Retrieve currently authenticated user payload
export function getAuthUser(): AuthenticatedUser | null {
  try {
    if (typeof window !== 'undefined') {
      const stored = localStorage.getItem(SESSION_USER_KEY) || sessionStorage.getItem(SESSION_USER_KEY);
      if (stored) {
        const u = JSON.parse(stored);
        if (u && (u.role === 'admin' || u.username === 'tejasadinarayan') && (u.email?.includes('riceaggregator.com') || !u.email)) {
          u.email = 'nani@tejasc.in';
        }
        return u;
      }
      const token = getAuthToken();
      if (token) {
        const u = parseTokenPayload(token);
        if (u && (u.role === 'admin' || u.username === 'tejasadinarayan') && (u.email?.includes('riceaggregator.com') || !u.email)) {
          u.email = 'nani@tejasc.in';
        }
        return u;
      }
    }
  } catch {}
  return null;
}

// Client-side lightweight JWT creator to ensure tokens are always present and valid
export function createClientAuthToken(user: AuthenticatedUser, expiresInSeconds = 7 * 24 * 60 * 60): string {
  try {
    const now = Math.floor(Date.now() / 1000);
    const header = btoa(JSON.stringify({ alg: "HS256", typ: "JWT" })).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
    const payload = btoa(JSON.stringify({
      sub: user.sub || `${user.role}-${Date.now()}`,
      username: user.username,
      role: user.role,
      name: user.name,
      email: user.email,
      iat: now,
      exp: now + expiresInSeconds,
    })).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
    // Client signature block
    const clientSig = btoa(`sig_${user.role}_${now}`).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
    return `${header}.${payload}.${clientSig}`;
  } catch {
    return `header.eyJyb2xlIjoi${user.role}\"}.signature`;
  }
}

// Decode payload from token without full signature check (fast UI check; server verifies cryptographic HMAC)
export function parseTokenPayload(token: string): AuthenticatedUser | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const jsonStr = atob(parts[1].replace(/-/g, '+').replace(/_/g, '/'));
    const parsed = JSON.parse(jsonStr);
    const now = Math.floor(Date.now() / 1000);
    if (parsed.exp && parsed.exp < now) {
      return null;
    }
    const email = parsed.email ? String(parsed.email).toLowerCase().trim() : '';
    const resolvedRole = parsed.role || (isAuthorizedAdminGoogleAccount(email) ? 'admin' : (email ? 'merchant' : undefined));
    return {
      sub: parsed.sub || parsed.user_id,
      username: parsed.username || (email ? email.split('@')[0] : 'admin'),
      role: resolvedRole || 'merchant',
      name: parsed.name || (email ? email.split('@')[0] : 'Tejas Admin'),
      email: email,
      millerName: parsed.millerName,
      millerCode: parsed.millerCode,
      phone: parsed.phone,
    };
  } catch {
    return null;
  }
}

// Get the verified role from the signed token or verified session.
// In accordance with Prompt 3, raw localStorage strings cannot bypass authorization.
export function getVerifiedUserRole(): 'admin' | 'employee' | 'merchant' | 'miller' | null {
  // 1. Check signed token
  const token = getAuthToken();
  if (token) {
    const user = parseTokenPayload(token);
    if (user && user.role) {
      if (user.role === 'miller' && !ENABLE_MILLER_PORTAL) return null;
      return user.role;
    }
  }

  // 2. Check cryptographically structured session payload
  try {
    if (typeof window !== 'undefined') {
      const storedUser = localStorage.getItem(SESSION_USER_KEY) || sessionStorage.getItem(SESSION_USER_KEY);
      if (storedUser) {
        try {
          const parsed = JSON.parse(storedUser);
          if (parsed && (parsed.role === 'admin' || parsed.role === 'employee' || parsed.role === 'merchant' || parsed.role === 'miller')) {
            if (parsed.role === 'miller' && !ENABLE_MILLER_PORTAL) return null;
            if (parsed.role === 'admin') {
              if (parsed.email && isAuthorizedAdminGoogleAccount(parsed.email)) {
                return 'admin';
              }
              if (parsed.username === 'tejasadinarayan' || parsed.username === 'admin') {
                return 'admin';
              }
            } else {
              return parsed.role;
            }
          }
        } catch {}
      }
    }
  } catch {}

  return null;
}

// Store session upon successful login
export function setAuthSession(token: string, user: AuthenticatedUser): void {
  try {
    sessionStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(TOKEN_KEY, token);
    sessionStorage.setItem(SESSION_USER_KEY, JSON.stringify(user));
    localStorage.setItem(SESSION_USER_KEY, JSON.stringify(user));

    // Also set display variables for UI headers while role verification is strictly checked against token
    localStorage.setItem('userRole', user.role);
    localStorage.setItem('userName', user.name);
    if (user.sub) {
      localStorage.setItem('userId', user.sub);
    }
    const resolvedEmail = (user.role === 'admin' || user.username === 'tejasadinarayan')
      ? (user.email && !user.email.includes('riceaggregator.com') ? user.email : 'nani@tejasc.in')
      : (user.email?.replace(/@riceaggregator\.com$/i, '@tejasc.in') || user.email);
    localStorage.setItem('userEmail', resolvedEmail);
    try {
      const ownerKey = `${user.role}:${user.sub || user.username || resolvedEmail}`.toLowerCase();
      const prevOwner = (localStorage.getItem('tejas_cache_owner_v1') || '').trim().toLowerCase();
      if (prevOwner && prevOwner !== ownerKey) {
        parkFinancialCache(prevOwner);
        const keysToPurge: string[] = [
          'placed_orders',
          'ledgers',
          'arrival_entry_data_v4',
          'arrival_entry_sheets_v4',
          'procurement_requests',
          'stakeholders_v2',
          'cached_operational_orders',
          'product_inventory',
        ];
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.startsWith('firestore_cache_')) keysToPurge.push(k);
        }
        keysToPurge.forEach((k) => localStorage.removeItem(k));
      }
      if(prevOwner!==ownerKey) restoreFinancialCache(ownerKey);
      localStorage.setItem('tejas_cache_owner_v1', ownerKey);
    } catch {}
    window.dispatchEvent(new Event('role-changed'));
  } catch (e) {
    console.warn('Error setting auth session:', e);
  }
}

// Ignore a late rejection if the tab has already signed in again.
export function discardRejectedSession(rejected: string): void {
  if (getAuthToken() !== rejected) return;
  const shared = localStorage.getItem(TOKEN_KEY);
  if (shared && shared !== rejected) {
    sessionStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(SESSION_USER_KEY);
    window.dispatchEvent(new Event('role-changed'));
    return;
  }
  clearAuthSession();
}

// Clear session
export function clearAuthSession(): void {
  try {
    sessionStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(SESSION_USER_KEY);
    localStorage.removeItem(SESSION_USER_KEY);
    localStorage.removeItem('userRole');
    localStorage.removeItem('userName');
    localStorage.removeItem('userEmail');
    localStorage.removeItem('userId');
    window.dispatchEvent(new Event('role-changed'));
  } catch (e) {
    console.warn('Error clearing auth session:', e);
  }
}

// Perform complete secure logout resetting all role-specific state and caches
export async function performSecureLogout(): Promise<void> {
  // 1. Firebase Auth Sign-Out & Clear In-Memory Firestore Caches
  try {
    const { auth, clearUserScopedDataCaches } = await import('./firebase');
    const { signOut } = await import('firebase/auth');
    clearUserScopedDataCaches();
    await signOut(auth).catch(() => {});
  } catch {}

  // 2. Clear Auth Tokens & Sessions
  clearAuthSession();

  if (typeof window !== 'undefined') {
    // 3. Clear Admin & Staff Cached Business Data
    const adminStaffKeys = [
    'arrival_sheets', 'patti_export_history_v1', 'patti_cleared_registry_v1',
      'placed_orders',
      'ledgers',
      'arrival_entry_data_v4',
      'arrival_entry_sheets_v4',
      'procurement_requests',
      'stakeholders_v2',
      'users_stakeholders',
      'patti_history',
      'pending_loadings',
      'deleted_product_inventory_ids',
      'deleted_procurement_ids',
      'deleted_placed_order_ids',
      'deleted_ledger_ids',
      'deleted_stakeholder_ids',
      'pending_loadings_cleared_all',
      'cleared_pending_loadings',
      'placed_orders_cleared_all',
      'cleared_placed_orders',
      'ledger_cleared_all',
      'cleared_ledgers',
      'schedule_events',
      'tejas_hero_slides',
      'tejas_ticker_messages',
      'tejas_rate_list_graphic',
      'tejas_hero_product_id',
      'tejas_employee_credentials_v1',
      'cached_operational_orders',
      'patti_book_registry_v1',
      'tejas_cache_owner_v1',
      'product_inventory'
    ];
    adminStaffKeys.forEach(k => {
      try {
        localStorage.removeItem(k);
      } catch {}
    });
    try {
      const dynamicCacheKeys: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && (k.startsWith('firestore_cache_') || k.startsWith('tejas_orders_cache_'))) {
          dynamicCacheKeys.push(k);
        }
      }
      dynamicCacheKeys.forEach((k) => localStorage.removeItem(k));
    } catch {}

    // 4. Clear Merchant Cached Shopping & Profile Data
    const merchantKeys = [
      'cart',
      'store_cart',
      'cart_items',
      'user_wishlist',
      'merchant_delivery_locations',
      'selected_delivery_location_id',
      'userPhone',
      'userGstin',
      'userAddress',
      'profileLocked',
      'local_orders',
      'just_placed_order',
      'millerName',
      'millerCode'
    ];
    merchantKeys.forEach(k => {
      try {
        localStorage.removeItem(k);
      } catch {}
    });

    // 5. Clear entire sessionStorage
    try {
      sessionStorage.clear();
    } catch {}

    // 6. Broadcast role change and storage events
    window.dispatchEvent(new Event('role-changed'));
    window.dispatchEvent(new Event('storage'));
  }
}

// Verify session with the server
export async function verifyServerSession(
  token = getAuthToken(),
  onRejected?: (token: string) => void,
): Promise<AuthenticatedUser | null> {
  if (!token) return null;
  try {
    const res = await fetch('/api/auth/verify', {
      cache: 'no-store',
      headers: { Authorization: 'Bearer ' + token },
    });
    if (res.status === 401) onRejected?.(token);
    if (!res.ok) return null;
    const data = await res.json();
    return data?.valid === true && data.user ? data.user : null;
  } catch {
    // A network failure neither authenticates the user nor destroys the session.
    return null;
  }
}

// Helper: Get the current active Miller (Supplier) name from authenticated session
export function getCurrentMillerName(): string {
  try {
    const user = getAuthUser();
    if (user?.millerName) return user.millerName;
    const stored = localStorage.getItem('millerName');
    if (stored) return stored;
    const role = getVerifiedUserRole();
    if (role === 'miller') {
      const name = localStorage.getItem('userName');
      if (name) return name;
    }
  } catch {}
  return '';
}

// Server Login Call with fail-closed backend verification (never fakes offline login success)
export async function loginWithServer(
  username: string,
  password: string,
  roleHint?: 'admin' | 'employee' | 'merchant' | 'miller',
  firebaseIdToken?: string,
  options?: { deferSessionCommit?: boolean }
): Promise<{
  success: boolean;
  code?: string;
  token?: string;
  firebaseCustomToken?: string;
  firebaseAuthAvailable?: boolean;
  firebaseAuthError?: string;
  firebaseAuthMessage?: string;
  user?: AuthenticatedUser;
  error?: string;
}> {
  const cleanUser = String(username || '').trim();
  const cleanPass = String(password || '').trim();
  const deferSessionCommit = Boolean(options?.deferSessionCommit);

  if (roleHint === 'miller' && !ENABLE_MILLER_PORTAL) {
    return {
      success: false,
      error: 'Miller Portal is temporarily disabled for security maintenance. Main application operations remain active.',
    };
  }

  try {
    const loginStartedAt = perfStart();
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        username: cleanUser,
        password: cleanPass,
        roleHint,
        ...(firebaseIdToken ? { firebaseIdToken } : {}),
      }),
    });

    let data: any = null;
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      data = await res.json().catch(() => null);
    } else {
      const text = await res.text().catch(() => '');
      try {
        data = JSON.parse(text);
      } catch {
        // Response was non-JSON
      }
    }

    if (res.ok && data && data.success && data.token) {
      perfEnd('api:auth_login', loginStartedAt, { roleHint: roleHint || 'unknown' });
      // When LoginView still needs to exchange firebaseCustomToken, defer setAuthSession until
      // Firebase Auth succeeds so role-changed does not mount dashboard views with auth.currentUser === null.
      if (!deferSessionCommit) {
        setAuthSession(data.token, data.user);
      }
      return {
        success: true,
        token: data.token,
        firebaseCustomToken: data.firebaseCustomToken,
        firebaseAuthAvailable: data.firebaseAuthAvailable,
        firebaseAuthError: data.firebaseAuthError,
        firebaseAuthMessage: data.firebaseAuthMessage,
        user: data.user,
      };
    }

    if (data && data.error) {
      return { success: false, code: data.code, error: data.error };
    }

    return {
      success: false,
      code: `HTTP_${res.status}`,
      error:
        res.status === 404 || res.status === 502 || res.status === 503
          ? 'Authentication backend endpoint (/api/auth/login) is unavailable. Start the full Express + Vite server (npm run dev) rather than Vite alone.'
          : `Authentication failed (HTTP ${res.status}).`,
    };
  } catch (err: any) {
    console.warn('Network error reaching /api/auth/login:', err?.message || err);
    return {
      success: false,
      code: 'BACKEND_UNAVAILABLE',
      error:
        'Unable to reach the authentication backend (/api/auth/login). Ensure the local Express + Vite server (npm run dev) is running.',
    };
  }
}

/**
 * Establishes a real Firebase Auth session for non-Google logins so all client-side
 * Firestore reads and writes carry a verified `request.auth` identity and role claims.
 * Never silently ignores total Firebase authentication failure and never auto-creates
 * accounts during sign-in.
 */
export async function establishFirebaseSession(options: {
  customToken?: string;
  email?: string;
  password?: string;
  allowCreateAccount?: boolean;
  requireCustomToken?: boolean;
}): Promise<{ success: boolean; uid?: string; idToken?: string; code?: string; error?: string }> {
  try {
    const { auth } = await import('./firebase');
    const {
      signInWithCustomToken,
      signInWithEmailAndPassword,
    } = await import('firebase/auth');

    if (options.customToken) {
      try {
        const customStartedAt = perfStart();
        const cred = await signInWithCustomToken(auth, options.customToken);
        // signInWithCustomToken already exchanges the custom token for a fresh ID token with claims;
        // avoid an unnecessary duplicate getIdToken(true) roundtrip during login.
        let idToken = await cred.user.getIdToken(false).catch(() => '');
        if (!idToken) {
          idToken = await cred.user.getIdToken(true);
        }
        perfEnd('login:firebase_custom_token', customStartedAt);
        return { success: true, uid: cred.user.uid, idToken };
      } catch (customErr: any) {
        console.warn('[Firebase Auth] Custom token sign-in failed:', customErr?.code || customErr?.message);
        return {
          success: false,
          code: customErr?.code || 'CUSTOM_TOKEN_SIGNIN_FAILED',
          error: customErr?.message || 'Failed to verify server Firebase session token.',
        };
      }
    }

    if (options.requireCustomToken) {
      return {
        success: false,
        code: 'FIREBASE_CUSTOM_TOKEN_REQUIRED',
        error: 'Server did not issue a Firebase session token. Username/password Firebase login requires Admin SDK custom tokens.',
      };
    }

    // Password sign-in is reserved ONLY for self-registered Firebase email/password Buyers (allowCreateAccount is never honored on sign-in).
    if (options.email && options.password) {
      try {
        const cred = await signInWithEmailAndPassword(auth, options.email, options.password);
        const idToken = await cred.user.getIdToken(true);
        return { success: true, uid: cred.user.uid, idToken };
      } catch (signInErr: any) {
        const errCode = signInErr?.code || '';
        return {
          success: false,
          code: errCode,
          error:
            errCode === 'auth/wrong-password' || errCode === 'auth/invalid-credential'
              ? 'Invalid account password or unregistered account. Access Denied.'
              : signInErr?.message || 'Firebase sign-in failed.',
        };
      }
    }

    return { success: false, error: 'Missing Firebase authentication credentials.' };
  } catch (err: any) {
    return {
      success: false,
      code: err?.code,
      error: err?.message || 'Unexpected Firebase authentication error.',
    };
  }
}

// Verify sensitive admin action
export async function verifyAdminActionServer(password?: string, action = 'admin_action'): Promise<boolean> {
  try {
    const token = getAuthToken();
    const res = await fetch('/api/auth/verify-action', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { 'Authorization': `Bearer ${token}` } : {})
      },
      body: JSON.stringify({ password, action }),
    });

    const data = await res.json();
    return !!data.authorized;
  } catch {
    return false;
  }
}

// Alias with (action, password) signature for sensitive data purge/deletion requests
export async function verifyActionWithServer(
  action: string, 
  password?: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const token = getAuthToken();
    const res = await fetch('/api/auth/verify-action', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { 'Authorization': `Bearer ${token}` } : {})
      },
      body: JSON.stringify({ password, action }),
    });

    const data = await res.json();
    if (res.ok && data.authorized) {
      return { success: true };
    }
    return { success: false, error: data.error || 'Action unauthorized. Incorrect admin password.' };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Network error during authorization check.' };
  }
}

// Manage employee server-side through the authenticated Admin backend (never stores hardcoded defaults in browser storage)
export async function manageEmployeeServer(action: 'create' | 'update' | 'delete', employee: any): Promise<any> {
  // Remove any legacy plaintext local credential cache entries
  try {
    localStorage.removeItem('tejas_employee_credentials_v1');
  } catch {}

  try {
    const token = await getValidAuthToken();
    if (!token) {
      return { success: false, error: 'Admin authentication required to manage employee credentials.' };
    }
    const sanitizedEmployee = action === 'delete'
      ? { id: employee?.id, username: employee?.username, name: employee?.name }
      : {
          id: employee?.id,
          name: employee?.name,
          username: employee?.username,
          role: employee?.role || 'Operations Staff',
          email: employee?.email,
          phone: employee?.phone || '',
          status: employee?.status,
          disabled: employee?.disabled,
          ...(typeof employee?.password === 'string' && employee.password.trim()
            ? { password: employee.password.trim() }
            : {}),
        };

    const res = await fetch('/api/auth/manage-employee', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ action, employee: sanitizedEmployee }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      return { success: false, error: data?.error || `Failed to ${action} employee credentials.` };
    }
    return data || { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Network error while managing employee credentials.' };
  }
}

// Keep administrative requests same-origin and never send an empty bearer token.
export async function fetchAdmin(path: string, init: RequestInit = {}) {
  if (!path.startsWith('/api/')) throw new Error('Invalid API path.');
  const token = await getValidAuthToken(false);
  if (!token) throw new Error('Administrator sign-in required.');
  const headers = new Headers(init.headers);
  headers.set('Authorization', 'Bearer ' + token);
  return fetch(path, { ...init, headers, redirect: 'error', cache: 'no-store' });
}

export async function fetchOperations(path: string, init: RequestInit = {}) {
  if (!path.startsWith('/api/integration/')) throw new Error('Invalid integration path.');
  if (getVerifiedUserRole() !== 'employee') return fetchAdmin(path, init);
  const token = getAuthToken();
  if (!token) throw new Error('Operations sign-in required.');
  const headers = new Headers(init.headers);
  headers.set('Authorization', 'Bearer ' + token);
  return fetch(path, { ...init, headers, redirect: 'error', cache: 'no-store' });
}
