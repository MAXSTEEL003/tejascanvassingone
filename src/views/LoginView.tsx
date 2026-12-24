import React, { useState, useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { 
  ArrowLeft,
  ArrowRight, 
  Lock, 
  Mail, 
  Phone, 
  ShieldCheck, 
  Building2, 
  Warehouse, 
  Eye, 
  EyeOff, 
  Check, 
  AlertCircle,
  Briefcase,
  Info,
  X,
  Sun,
  Moon,
  ShoppingBag,
  ExternalLink,
  ChevronRight
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { cn, resolveBuyerProfile, syncCurrentMerchantProfile, getRegisteredSuppliers } from '../lib/utils';
import { 
  signInWithEmailAndPassword, 
  createUserWithEmailAndPassword,
  signInWithPopup,
  sendPasswordResetEmail,
  GoogleAuthProvider,
  RecaptchaVerifier,
  ConfirmationResult
} from 'firebase/auth';
import { auth, setCollectionDoc } from '../lib/firebase';
import {
  ENABLE_MILLER_PORTAL,
  loginWithServer,
  establishFirebaseSession,
  clearAuthSession,
  getVerifiedUserRole,
  isAuthorizedAdminGoogleAccount,
  setAuthSession,
} from '../lib/auth';
import { perfMark } from '../utils/perfMonitor';

declare global {
  interface Window {
    recaptchaVerifier?: RecaptchaVerifier;
    confirmationResult?: ConfirmationResult;
  }
}

// Crisp Google G Logo
function GoogleGIcon({ className = "w-4 h-4" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24">
      <path
        fill="#4285F4"
        d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.1-6.72-4.93H1.25v3.15C3.26 21.36 7.33 24 12 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.27c-.25-.72-.38-1.49-.38-2.27s.13-1.55.38-2.27V6.58H1.25C.45 8.18 0 9.98 0 12s.45 3.82 1.25 5.42l4.03-3.15z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.33 0 3.26 2.64 1.25 6.58l4.03 3.15c.95-2.83 3.6-4.98 6.72-4.98z"
      />
    </svg>
  );
}

// Company Symbol Emblem
export function TejasLogoEmblem({ className = "w-10 h-10" }: { className?: string }) {
  return (
    <div className={cn("rounded-2xl bg-white dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 flex items-center justify-center p-1.5 shadow-md", className)}>
      <img src="/logo.png" alt="Tejas Canvassing" className="w-full h-full object-contain" />
    </div>
  );
}

export const TejasBotanicalLogo = TejasLogoEmblem;


interface LoginViewProps {
  defaultStep?: string;
  defaultTab?: 'signin' | 'signup';
  secretRole?: 'admin' | 'employee' | 'miller';
  defaultPortal?: 'merchant' | 'employee' | 'admin' | 'miller';
}

function MerchantPasswordRecovery({ identifier, onBack }: { identifier: string; onBack: () => void }) {
  const [email, setEmail] = useState(identifier.includes('@') ? identifier.trim() : '');
  const [status, setStatus] = useState<'idle' | 'sending' | 'requested' | 'error' | 'broker'>('idle');
  const canRequestEmail = import.meta.env.FORCE_PREVIEW_ISOLATION !== 'true' || Boolean(auth.emulatorConfig);

  const requestReset = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const address = email.trim();
    if (address.toLowerCase().endsWith('@tejasc.in')) {
      setStatus('broker');
      return;
    }
    setStatus('sending');
    try {
      await sendPasswordResetEmail(auth, address);
      setStatus('requested');
    } catch (error) {
      // Keep the same response for an unknown email and an accepted request.
      setStatus((error as { code?: string })?.code === 'auth/user-not-found' ? 'requested' : 'error');
    }
  };

  return (
    <div className="space-y-4">
      {canRequestEmail && (
        <form onSubmit={requestReset} className="space-y-3">
          <div className="space-y-1.5">
            <label htmlFor="merchant-reset-email" className="block text-xs font-semibold text-sand">Registered email</label>
            <input
              id="merchant-reset-email"
              type="email"
              autoComplete="email"
              autoFocus
              required
              value={email}
              onChange={event => { setEmail(event.target.value); setStatus('idle'); }}
              disabled={status === 'sending'}
              className="w-full rounded-xl border border-white/20 bg-[#16120d] px-3.5 py-2.5 text-base text-ivory focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold"
            />
          </div>
          <button
            type="submit"
            disabled={status === 'sending'}
            className="w-full rounded-full bg-gold px-4 py-3 text-sm font-semibold text-ink hover:bg-gold-light focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold disabled:opacity-60"
          >
            {status === 'sending' ? 'Requesting link…' : 'Request reset link'}
          </button>
          <div role="status" className="text-sm leading-relaxed text-sand empty:hidden">
            {status === 'requested' && 'If this email is eligible for a reset, look for a link in your inbox or spam folder.'}
            {status === 'broker' && 'Call the Broker Desk to reset a password for this account.'}
          </div>
          {status === 'error' && (
            <p role="alert" className="text-sm text-rose-300">We couldn’t request a reset link. Try again or call the Broker Desk.</p>
          )}
        </form>
      )}
      <p className="text-sm leading-relaxed text-sand">
        {canRequestEmail ? 'If you sign in by phone or firm name and have no registered email, or the Broker Desk issued your password, call for help.' : 'Email reset is unavailable in this preview. The Broker Desk handles account recovery.'}
        {' '}<a href="tel:+919916416995" className="font-semibold text-gold underline underline-offset-4">Call the Broker Desk</a>
      </p>
      <button type="button" onClick={onBack} className="inline-flex min-h-11 items-center gap-2 rounded-lg text-sm font-semibold text-ivory underline underline-offset-4">
        <ArrowLeft className="size-4" aria-hidden="true" />
        Back to sign in
      </button>
    </div>
  );
}

export default function LoginView({ defaultTab = 'signin', secretRole, defaultPortal }: LoginViewProps) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const rawRedirect = searchParams.get('redirect');
  const redirectTarget = rawRedirect && rawRedirect.startsWith('/') ? rawRedirect : null;

  // Mount luxury dark theme for Login UI
  useEffect(() => {
    document.documentElement.classList.add('login-luxury-active');
    document.body.classList.add('login-luxury-active');
    return () => {
      document.documentElement.classList.remove('login-luxury-active');
      document.body.classList.remove('login-luxury-active');
    };
  }, []);

  // Theme state
  const [isDark, setIsDark] = useState(() => {
    const saved = localStorage.getItem('theme');
    return saved ? saved === 'dark' : true;
  });

  useEffect(() => {
    if (isDark) {
      document.documentElement.classList.add('dark');
      localStorage.setItem('theme', 'dark');
    } else {
      document.documentElement.classList.remove('dark');
      localStorage.setItem('theme', 'light');
    }
  }, [isDark]);

  const toggleTheme = () => {
    const nextDark = !isDark;
    setIsDark(nextDark);
    if (nextDark) {
      document.documentElement.classList.add('dark');
      localStorage.setItem('theme', 'dark');
    } else {
      document.documentElement.classList.remove('dark');
      localStorage.setItem('theme', 'light');
    }
    window.dispatchEvent(new Event('theme-changed'));
  };

  // Auto-redirect if already authenticated as requested role
  useEffect(() => {
    try {
      const activeRole = getVerifiedUserRole();
      if ((secretRole === 'admin' || defaultPortal === 'admin') && activeRole === 'admin') {
        const target = redirectTarget || (location.pathname.startsWith('/admin') ? location.pathname : '/admin');
        navigate(target, { replace: true });
      } else if ((secretRole === 'employee' || defaultPortal === 'employee') && activeRole === 'employee') {
        const target = redirectTarget || '/employee/dashboard';
        navigate(target, { replace: true });
      } else if (ENABLE_MILLER_PORTAL && (secretRole === 'miller' || defaultPortal === 'miller') && activeRole === 'miller') {
        const target = redirectTarget || '/miller';
        navigate(target, { replace: true });
      }
    } catch {}
  }, [secretRole, defaultPortal, redirectTarget, navigate]);

  // Active Portal Selection: 'merchant' | 'employee' | 'admin' | 'miller'
  const [activePortal, setActivePortal] = useState<'merchant' | 'employee' | 'admin' | 'miller'>(() => {
    if (secretRole === 'admin' || defaultPortal === 'admin') return 'admin';
    if (secretRole === 'employee' || defaultPortal === 'employee') return 'employee';
    if (ENABLE_MILLER_PORTAL && (secretRole === 'miller' || defaultPortal === 'miller')) return 'miller';
    const urlPortal = searchParams.get('portal');
    if (ENABLE_MILLER_PORTAL && urlPortal === 'miller') return 'miller';
    if (urlPortal === 'admin') return 'admin';
    if (urlPortal === 'employee') return 'employee';
    return 'merchant';
  });

  const staffRole = activePortal === 'admin' ? 'admin' : 'employee';

  // Input states
  const [merchantAuthTab, setMerchantAuthTab] = useState<'signin' | 'signup' | 'reset'>(() => {
    const tabParam = searchParams.get('tab');
    if (tabParam === 'signup' || tabParam === 'signin') return tabParam;
    return defaultTab;
  });
  const [identifier, setIdentifier] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Miller Portal States
  const [millerInput, setMillerInput] = useState('');
  const [millerPassword, setMillerPassword] = useState('');
  const [showMillerPassword, setShowMillerPassword] = useState(false);
  const [registeredSuppliersList] = useState(() => {
    try {
      return getRegisteredSuppliers();
    } catch {
      return [];
    }
  });

  // Merchant Signup states
  const [signupName, setSignupName] = useState('');
  const [signupPhone, setSignupPhone] = useState('');
  const [signupEmail, setSignupEmail] = useState('');
  const [signupGstin, setSignupGstin] = useState('');

  // Staff Authentication States
  const [staffUsername, setStaffUsername] = useState('');
  const [staffPassword, setStaffPassword] = useState('');
  const [showStaffPassword, setShowStaffPassword] = useState(false);

  // Employee Credential Request Modal State
  const [showEmployeeRequestModal, setShowEmployeeRequestModal] = useState(false);
  const [empRequestName, setEmpRequestName] = useState('');
  const [empRequestPhone, setEmpRequestPhone] = useState('');
  const [empRequestSuccess, setEmpRequestSuccess] = useState(false);

  // UI States
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(() => {
    if (!ENABLE_MILLER_PORTAL && (searchParams.get('miller') === 'disabled' || searchParams.get('portal') === 'miller')) {
      return 'Miller Portal is temporarily unavailable during security maintenance. Main portal operations remain active.';
    }
    return null;
  });
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Perform Merchant Sign-In (Supports Email, Phone, or Username)
  const handleMerchantSignIn = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setLoading(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      const rawInput = (identifier || email).trim();
      const cleanPass = password.trim();

      if (!rawInput) {
        setErrorMsg('Please enter your mobile number or business email.');
        setLoading(false);
        return;
      }

      if (!cleanPass) {
        setErrorMsg('Please enter your account password.');
        setLoading(false);
        return;
      }

      // Resolve official buyer profile from Users database FIRST
      const matchedBuyer = resolveBuyerProfile(rawInput);

      let resolvedEmail = rawInput;
      let resolvedName = matchedBuyer?.name || (rawInput.includes('@') ? rawInput.split('@')[0].toUpperCase() : rawInput.toUpperCase()) || 'Merchant';
      let resolvedPhone = matchedBuyer?.phone || '';

      // Check if input is a phone number
      const isPhone = /^[0-9+\s-]{8,15}$/.test(rawInput);
      if (isPhone) {
        const digitsOnly = rawInput.replace(/\D/g, '');
        resolvedEmail = matchedBuyer?.email || `${digitsOnly}@tejasc.in`;
        resolvedPhone = digitsOnly;
        if (!matchedBuyer?.name) {
          resolvedName = `Merchant (+91 ${digitsOnly})`;
        }
      } else if (!rawInput.includes('@')) {
        // Input is a username / firm name
        const cleanUser = rawInput.toLowerCase().replace(/[^a-z0-9]/g, '');
        resolvedEmail = matchedBuyer?.email || `${cleanUser || 'merchant'}@tejasc.in`;
      } else {
        resolvedEmail = rawInput;
      }

      // Authenticate securely with Express backend first for Admin-assigned Buyer accounts
      let serverAuth = await loginWithServer(resolvedEmail, cleanPass, 'merchant', undefined, { deferSessionCommit: true });
      let fbSession: { success: boolean; uid?: string; idToken?: string; code?: string; error?: string };

      if (serverAuth.success) {
        if (!serverAuth.firebaseCustomToken) {
          clearAuthSession();
          setErrorMsg(
            serverAuth.firebaseAuthMessage ||
              'Server verified buyer credentials, but Firebase Admin SDK custom tokens are not configured on this backend.'
          );
          setLoading(false);
          return;
        }
        fbSession = await establishFirebaseSession({
          customToken: serverAuth.firebaseCustomToken,
          allowCreateAccount: false,
          requireCustomToken: true,
        });
      } else if (serverAuth.code === 'INVALID_CREDENTIALS') {
        // Fallback ONLY for buyers whose password resides in Firebase Auth (Sign-Up users);
        // never auto-create accounts during Sign-In, then exchange verified Firebase ID token with server.
        fbSession = await establishFirebaseSession({
          email: resolvedEmail,
          password: cleanPass,
          allowCreateAccount: false,
        });
        if (!fbSession.success || !fbSession.uid || !fbSession.idToken) {
          clearAuthSession();
          setErrorMsg(fbSession.error || 'Invalid credentials or unregistered account. Please Sign Up if new.');
          setLoading(false);
          return;
        }
        serverAuth = await loginWithServer(resolvedEmail, cleanPass, 'merchant', fbSession.idToken, { deferSessionCommit: true });
        if (!serverAuth.success) {
          clearAuthSession();
          setErrorMsg(serverAuth.error || 'Unable to verify merchant session. Access Denied.');
          setLoading(false);
          return;
        }
      } else {
        clearAuthSession();
        setErrorMsg(serverAuth.error || 'Invalid credentials.');
        setLoading(false);
        return;
      }

      if (!fbSession.success || !fbSession.uid || !fbSession.idToken) {
        clearAuthSession();
        setErrorMsg(fbSession.error || 'Unable to verify Firebase account credentials. Access Denied.');
        setLoading(false);
        return;
      }

      if (serverAuth.token && serverAuth.user) {
        setAuthSession(serverAuth.token, serverAuth.user);
      }

      localStorage.setItem('userId', fbSession.uid);
      localStorage.setItem('userEmail', resolvedEmail);
      localStorage.setItem('tejas_intro_viewed', 'true');
      
      // Synchronize Merchant Trade Name strictly with the Buyer Name saved in Users
      if (matchedBuyer) {
        syncCurrentMerchantProfile(matchedBuyer);
        resolvedName = matchedBuyer.name;
      } else {
        const afterMatch = resolveBuyerProfile(resolvedEmail) || resolveBuyerProfile(rawInput);
        if (afterMatch) {
          syncCurrentMerchantProfile(afterMatch);
          resolvedName = afterMatch.name;
        } else {
          localStorage.setItem('userName', resolvedName);
          if (resolvedPhone) localStorage.setItem('userPhone', resolvedPhone);
        }
      }

      localStorage.setItem('userRole', 'merchant');
      window.dispatchEvent(new Event('role-changed'));
      window.dispatchEvent(new Event('storage'));
      window.dispatchEvent(new Event('profile-updated'));

      setSuccessMsg(`Welcome back, ${resolvedName}!`);
      const target = redirectTarget || '/store';
      navigate(target, { replace: true });
    } catch (err: any) {
      setErrorMsg(err.message || 'Unable to sign in. Please check credentials.');
    } finally {
      setLoading(false);
    }
  };

  // Perform Merchant Sign-Up (New Business Account)
  const handleMerchantSignUp = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setLoading(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      const name = signupName.trim();
      const phone = signupPhone.trim();
      const emailVal = signupEmail.trim() || (phone ? `${phone.replace(/\D/g, '')}@tejasc.in` : '');
      const passVal = password.trim();
      const gstinVal = signupGstin.trim().toUpperCase() || '29AAGCV7712M1ZP';

      if (!name) {
        setErrorMsg('Please enter your business or merchant name.');
        setLoading(false);
        return;
      }
      if (!phone) {
        setErrorMsg('Please enter your 10-digit mobile number.');
        setLoading(false);
        return;
      }
      if (!passVal) {
        setErrorMsg('Please enter a password for your account.');
        setLoading(false);
        return;
      }

      // Create / sign into real Firebase Auth user before storing buyer profile & registration
      let userUid = '';
      let fbIdToken = '';
      try {
        const res = await createUserWithEmailAndPassword(auth, emailVal, passVal);
        userUid = res.user.uid;
        fbIdToken = await res.user.getIdToken(true);
      } catch (authErr: any) {
        if (authErr?.code === 'auth/email-already-in-use') {
          try {
            const signedIn = await signInWithEmailAndPassword(auth, emailVal, passVal);
            userUid = signedIn.user.uid;
            fbIdToken = await signedIn.user.getIdToken(true);
          } catch {
            setErrorMsg('An account with this phone/email already exists. Please use Sign In or enter the matching password.');
            setLoading(false);
            return;
          }
        } else {
          setErrorMsg(authErr?.message || 'Unable to register Firebase account. Please verify your email/phone and password.');
          setLoading(false);
          return;
        }
      }

      const serverAuth = await loginWithServer(emailVal, passVal, 'merchant', fbIdToken);
      if (fbIdToken || serverAuth.token) {
        setAuthSession(serverAuth.token || fbIdToken, {
          sub: userUid,
          username: serverAuth.user?.username || emailVal.split('@')[0],
          role: 'merchant',
          name,
          email: emailVal,
        });
      }

      const cleanPhoneDigits = phone.replace(/\D/g, '');
      const defaultUsername = cleanPhoneDigits || name.toLowerCase().replace(/\s+/g, '_');
      const newStakeholder = {
        id: userUid,
        name: name,
        type: 'buyers',
        phone: phone,
        username: defaultUsername,
        email: emailVal,
        gstin: gstinVal,
        address: 'APMC Yard, Yeshwanthpur, Bangalore, Karnataka - 560022',
        status: 'Pending Approval',
        credit: '₹ 50.0 Lakh',
        profileLocked: false,
        createdAt: new Date().toISOString()
      };

      let targetStakeholder = newStakeholder;

      // Ensure new buyer registration is immediately visible in Users Management for Admin approval
      try {
        const existingStakeholdersStr = localStorage.getItem('stakeholders_v2');
        let parsedStakeholders = existingStakeholdersStr 
          ? JSON.parse(existingStakeholdersStr) 
          : { buyers: [], suppliers: [], employees: [] };
        if (!Array.isArray(parsedStakeholders.buyers)) parsedStakeholders.buyers = [];

        // Only update an entry if it belongs to this exact Firebase UID (never merge by phone number to prevent impersonation)
        const existingBuyerIndex = parsedStakeholders.buyers.findIndex((b: any) => {
          if (!b) return false;
          return b.id === userUid;
        });

        if (existingBuyerIndex >= 0) {
          const existing = parsedStakeholders.buyers[existingBuyerIndex];
          targetStakeholder = {
            ...existing,
            id: userUid,
            name: existing.name || name,
            phone: existing.phone || phone,
            username: existing.username || defaultUsername,
            email: existing.email || emailVal,
            gstin: existing.gstin || gstinVal,
            lastLoginAt: new Date().toISOString()
          };
          parsedStakeholders.buyers[existingBuyerIndex] = targetStakeholder;
        } else {
          parsedStakeholders.buyers = [
            newStakeholder, 
            ...parsedStakeholders.buyers.filter((b: any) => b.id !== userUid)
          ];
        }
        localStorage.setItem('stakeholders_v2', JSON.stringify(parsedStakeholders));

        const existingReqs = JSON.parse(localStorage.getItem('buyer_registration_requests') || '[]');
        const updatedReqs = [targetStakeholder, ...existingReqs.filter((r: any) => r.id !== targetStakeholder.id && (r.phone || '').replace(/\D/g, '') !== cleanPhoneDigits)];
        localStorage.setItem('buyer_registration_requests', JSON.stringify(updatedReqs));

        window.dispatchEvent(new Event('storage'));
        window.dispatchEvent(new CustomEvent('stakeholders-updated', { detail: { category: 'buyers', user: targetStakeholder } }));
      } catch (saveErr) {
        console.warn('Error storing buyer registration in local storage:', saveErr);
      }

      await setCollectionDoc('stakeholders', targetStakeholder.id, targetStakeholder).catch(() => {});
      await setCollectionDoc('buyer_registration_requests', targetStakeholder.id, targetStakeholder).catch(() => {});

      localStorage.setItem('userRole', 'merchant');
      localStorage.setItem('userEmail', emailVal);
      localStorage.setItem('userName', name);
      localStorage.setItem('userPhone', phone);
      localStorage.setItem('userGstin', gstinVal);
      localStorage.setItem('userId', userUid);
      localStorage.setItem('buyerStatus', 'Pending Approval');
      localStorage.setItem('tejas_intro_viewed', 'true');

      window.dispatchEvent(new Event('role-changed'));

      setSuccessMsg(`Merchant registration received for ${name}! Account is awaiting verification.`);
      const target = redirectTarget || '/store';
      navigate(target, { replace: true });
    } catch (err: any) {
      setErrorMsg(err.message || 'Registration failed. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  // Dedicated Google Sign-In for Admin
  const handleAdminGoogleSignIn = async () => {
    setLoading(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      const googleProvider = new GoogleAuthProvider();
      googleProvider.addScope('https://www.googleapis.com/auth/gmail.send');
      googleProvider.addScope('https://www.googleapis.com/auth/gmail.readonly');
      googleProvider.setCustomParameters({ prompt: 'select_account' });
      const result = await signInWithPopup(auth, googleProvider);
      try {
        const credential = GoogleAuthProvider.credentialFromResult(result);
        if (credential?.accessToken) {
          localStorage.setItem('google_access_token', credential.accessToken);
          sessionStorage.setItem('google_access_token', credential.accessToken);
        }
      } catch (e) {
        console.warn('Could not extract Google OAuth credential:', e);
      }
      const user = result.user;
      const userEmail = (user.email || '').toLowerCase().trim();

      if (!isAuthorizedAdminGoogleAccount(userEmail) || user.emailVerified !== true) {
        await auth.signOut().catch(() => {});
        clearAuthSession();
        setErrorMsg(
          user.emailVerified !== true
            ? 'Google account email must be verified for Admin access.'
            : `Access Denied. Google account (${userEmail || 'Unknown'}) is not authorized for Admin access.`
        );
        setLoading(false);
        return;
      }

      const userUid = user.uid || 'admin-tejas-01';
      const userName = user.displayName || 'Tejas Adinarayan (Admin)';

      let token: string;
      try {
        token = await user.getIdToken(true);
      } catch (tokenErr: any) {
        await auth.signOut().catch(() => {});
        clearAuthSession();
        setErrorMsg(tokenErr?.message || 'Failed to acquire verified Firebase Admin ID token. Please retry Google Sign-In.');
        setLoading(false);
        return;
      }

      localStorage.setItem('userRole', 'admin');
      localStorage.setItem('userEmail', userEmail);
      localStorage.setItem('userName', userName);
      localStorage.setItem('userId', userUid);
      localStorage.setItem('tejas_intro_viewed', 'true');
      setAuthSession(token, {
        sub: userUid,
        username: userEmail.split('@')[0] || 'tejasadinarayan',
        role: 'admin',
        name: userName,
        email: userEmail,
      });

      window.dispatchEvent(new Event('role-changed'));
      window.dispatchEvent(new Event('storage'));

      setSuccessMsg(`Welcome, ${userName}! Launching Executive Console...`);
      const target = (redirectTarget && !redirectTarget.includes('admintejas1679') && redirectTarget.startsWith('/')) 
        ? redirectTarget 
        : '/admin';
      setLoading(false);
      navigate(target, { replace: true });
    } catch (err: any) {
      console.error("Admin Google Sign-in error:", err);
      if (err?.code === 'auth/popup-closed-by-user') {
        setErrorMsg('Sign-in popup was closed. Please try again.');
      } else {
        setErrorMsg(err?.message || 'Google Sign-In failed. Please try again.');
      }
      setLoading(false);
    }
  };

  // Google Sign-In for Merchants
  const handleGoogleSignIn = async () => {
    setLoading(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      const googleProvider = new GoogleAuthProvider();
      googleProvider.addScope('https://www.googleapis.com/auth/gmail.send');
      const result = await signInWithPopup(auth, googleProvider);
      try {
        const credential = GoogleAuthProvider.credentialFromResult(result);
        if (credential?.accessToken) {
          localStorage.setItem('google_access_token', credential.accessToken);
          sessionStorage.setItem('google_access_token', credential.accessToken);
        }
      } catch (e) {}
      const user = result.user;

      const userUid = user.uid || `usr-${Date.now()}`;
      const userEmail = (user.email || '').toLowerCase().trim();
      const userName = user.displayName || 'TEJAS CANVASSING';

      if (!userEmail || user.emailVerified !== true) {
        await auth.signOut().catch(() => {});
        clearAuthSession();
        setErrorMsg('Verified Google account email is required to sign in.');
        setLoading(false);
        return;
      }

      if (isAuthorizedAdminGoogleAccount(userEmail)) {
        const token = await user.getIdToken(true);
        localStorage.setItem('userRole', 'admin');
        localStorage.setItem('userEmail', userEmail);
        localStorage.setItem('userName', userName || 'Tejas Adinarayan (Admin)');
        localStorage.setItem('userId', userUid);
        localStorage.setItem('tejas_intro_viewed', 'true');

        setAuthSession(token, {
          sub: userUid,
          username: userEmail.split('@')[0] || 'tejasadinarayan',
          role: 'admin',
          name: userName || 'Tejas Adinarayan (Admin)',
          email: userEmail,
        });

        window.dispatchEvent(new Event('role-changed'));
        window.dispatchEvent(new Event('storage'));

        setSuccessMsg(`Authorized Admin detected! Welcome, ${userName}.`);
        setTimeout(() => {
          navigate('/admin', { replace: true });
        }, 400);
        return;
      }

      const idToken = await user.getIdToken(true);
      const finalName = userName || userEmail.split('@')[0].toUpperCase();

      localStorage.setItem('userRole', 'merchant');
      localStorage.setItem('userEmail', userEmail);
      localStorage.setItem('userName', finalName);
      localStorage.setItem('userId', userUid);
      localStorage.setItem('tejas_intro_viewed', 'true');

      setAuthSession(idToken, {
        sub: userUid,
        username: userEmail.split('@')[0] || 'merchant',
        role: 'merchant',
        name: finalName,
        email: userEmail,
      });

      try {
        await setCollectionDoc('stakeholders', userUid, {
          id: userUid,
          name: finalName,
          type: 'buyers',
          email: userEmail,
          phone: user.phoneNumber || '',
          gstin: '29AAGCV7712M1ZP',
          address: 'No. 15, APMC Yard, Yeshwanthpur, Bangalore, Karnataka - 560022',
          status: 'Active',
          credit: '₹ 80.0 Lakh',
          authProvider: 'google.com'
        });
      } catch (dbErr) {}

      window.dispatchEvent(new Event('role-changed'));
      window.dispatchEvent(new Event('storage'));
      window.dispatchEvent(new Event('profile-updated'));

      setSuccessMsg(`Welcome, ${finalName}`);
      const target = redirectTarget || '/store';
      navigate(target, { replace: true });
    } catch (err: any) {
      clearAuthSession();
      if (err?.code === 'auth/popup-closed-by-user') {
        setErrorMsg('Sign-in popup was closed. Please try again.');
      } else {
        setErrorMsg(err?.message || 'Google Sign-In failed. Please retry and ensure popups are allowed.');
      }
      setLoading(false);
    } finally {
      setLoading(false);
    }
  };

  // Staff / Admin / Employee Sign-In
  const handleStaffSignIn = async (e: React.FormEvent, roleToSign: 'admin' | 'employee') => {
    e.preventDefault();
    perfMark('login:submit');
    setLoading(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    const inputUser = staffUsername.trim();
    const inputPass = staffPassword.trim();

    if (!inputUser || !inputPass) {
      setErrorMsg('Please enter both Username and Password.');
      setLoading(false);
      return;
    }

    try {
      // Defer persisting app session until BOTH backend verification AND Firebase Auth session succeed
      const result = await loginWithServer(inputUser, inputPass, roleToSign, undefined, { deferSessionCommit: true });

      if (result.success && result.user && result.token) {
        if (!result.firebaseCustomToken) {
          clearAuthSession();
          setLoading(false);
          setErrorMsg(
            result.firebaseAuthMessage ||
              'Server verified your username/password, but Firebase Admin SDK credentials are not configured on this backend, so Firestore cannot authenticate this session. On localhost, use "Sign in with Google" or configure FIREBASE_SERVICE_ACCOUNT_KEY / Firebase Auth Emulator.'
          );
          return;
        }

        const fbSession = await establishFirebaseSession({
          customToken: result.firebaseCustomToken,
          requireCustomToken: true,
        });
        if (!fbSession.success || !fbSession.uid) {
          clearAuthSession();
          setLoading(false);
          setErrorMsg(
            fbSession.error ||
              'Server login succeeded, but Firebase session authentication failed. Ensure Firebase Auth / Admin SDK Custom Tokens are configured.'
          );
          return;
        }

        setAuthSession(result.token, result.user);
        localStorage.setItem('tejas_intro_viewed', 'true');

        if (roleToSign === 'admin') {
          localStorage.setItem('userRole', 'admin');
          localStorage.setItem('userName', 'Tejas Adinarayan (Admin)');
          localStorage.setItem('userEmail', 'nani@tejasc.in');
          localStorage.setItem('userId', fbSession.uid || 'admin-tejas-01');
          window.dispatchEvent(new Event('role-changed'));
          window.dispatchEvent(new Event('storage'));

          setSuccessMsg('Admin authentication successful! Launching Executive Console...');
          const target = (redirectTarget && !redirectTarget.includes('admintejas1679') && redirectTarget.startsWith('/')) 
            ? redirectTarget 
            : '/admin';
          setLoading(false);
          navigate(target, { replace: true });
        } else {
          localStorage.setItem('userRole', 'employee');
          localStorage.setItem('userName', result.user.name || 'Operations Staff');
          localStorage.setItem('userEmail', result.user.email || 'employee@tejasc.in');
          localStorage.setItem('userId', fbSession.uid || result.user.sub || 'emp-01');
          window.dispatchEvent(new Event('role-changed'));
          window.dispatchEvent(new Event('storage'));

          const empName = result.user.name || 'Operations Staff';
          setSuccessMsg(`Welcome, ${empName}! Launching Operations Terminal...`);
          const target = (redirectTarget && !redirectTarget.includes('employee1977') && redirectTarget.startsWith('/'))
            ? redirectTarget
            : '/employee/dashboard';
          setLoading(false);
          navigate(target, { replace: true });
        }
      } else {
        setLoading(false);
        setErrorMsg(result.error || (roleToSign === 'admin' ? 'Invalid Admin Username or Password. Access Denied.' : 'Invalid Employee credentials. Please request your assigned Username & Password from Admin Tejas Adinarayan.'));
      }
    } catch (err: any) {
      setLoading(false);
      setErrorMsg(err.message || 'Authentication error occurred.');
    }
  };

  // Dedicated Miller / Supplier Sign-In (deferred when ENABLE_MILLER_PORTAL is false)
  const handleMillerSignIn = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!ENABLE_MILLER_PORTAL) {
      setErrorMsg('Miller Portal is temporarily disabled for security maintenance.');
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    const rawInput = millerInput.trim();
    if (!rawInput) {
      setErrorMsg('Please select or enter your Mill / Supplier Name, Code, or Phone.');
      setLoading(false);
      return;
    }

    try {
      const result = await loginWithServer(rawInput, millerPassword.trim(), 'miller');
      if (result.success && result.user) {
        setSuccessMsg(`Welcome, ${result.user.name || rawInput}! Launching Miller Portal...`);
        const target = redirectTarget && redirectTarget.startsWith('/') ? redirectTarget : '/miller';
        setLoading(false);
        navigate(target, { replace: true });
      } else {
        setLoading(false);
        setErrorMsg(result.error || 'Failed to authenticate miller credentials. Please check mill name or code.');
      }
    } catch (err: any) {
      setLoading(false);
      setErrorMsg(err.message || 'Miller portal authentication error occurred.');
    }
  };

  return (
    <div className="min-h-dvh bg-ink flex flex-col items-center justify-center p-3 sm:p-5 relative font-sans antialiased text-ivory select-none overflow-x-hidden selection:bg-gold selection:text-ink">
      
      {/* Ambient luxury radial glow */}
      <div className="fixed inset-0 pointer-events-none bg-[radial-gradient(ellipse_at_50%_0%,rgba(217,164,65,0.15),transparent_65%)] z-0" />
      <div className="fixed inset-0 pointer-events-none bg-[radial-gradient(ellipse_at_80%_100%,rgba(236,138,42,0.08),transparent_60%)] z-0" />

      {/* Invisible Recaptcha */}
      <div id="recaptcha-container"></div>

      {/* Main Authentication Card */}
      <div className="relative z-10 w-full max-w-[440px] bg-[#12100c]/95 border border-gold/30 rounded-3xl shadow-[0_24px_64px_rgba(0,0,0,0.85),inset_0_1px_0_rgba(255,255,255,0.12)] overflow-hidden flex flex-col pt-[max(env(safe-area-inset-top,0px),12px)] pb-[max(env(safe-area-inset-bottom,0px),16px)] backdrop-blur-2xl">
        
        {/* Top Header Bar */}
        <div className="px-5 pt-1.5 pb-3 flex items-center justify-between border-b border-white/10">
          <button
            type="button"
            id="btn-login-back-to-about"
            onClick={() => navigate('/about')}
            className="inline-flex items-center gap-1.5 text-[11px] font-mono tracking-widest text-sand hover:text-gold uppercase transition-colors py-1 px-3 rounded-full border border-white/10 bg-white/5 hover:bg-white/10 active:scale-95 group cursor-pointer"
            title="Go to Public About Page"
          >
            <ArrowLeft className="w-3.5 h-3.5 text-gold transition-transform group-hover:-translate-x-0.5" />
            <span>About</span>
          </button>

          <div className="flex items-center gap-2">
            {secretRole ? (
              <span className="text-[10px] font-mono tracking-widest uppercase text-gold bg-gold/10 px-2.5 py-0.5 rounded-full border border-gold/40 flex items-center gap-1.5 shadow-2xs">
                <Lock className="w-3 h-3 text-gold" />
                {secretRole === 'admin' ? 'Admin Portal' : 'Employee Portal'}
              </span>
            ) : (
              <span className="text-[10px] font-mono tracking-widest uppercase text-sand/80 bg-white/5 px-2.5 py-0.5 rounded-full border border-white/10">
                APMC Hub
              </span>
            )}
          </div>
        </div>

        {/* Content Area */}
        <div className="px-5 sm:px-6 py-4 flex-1 flex flex-col justify-between overflow-y-auto no-scrollbar">
          
          {/* Brand Identity */}
          <div className="flex flex-col items-center text-center pb-3 pt-1">
            <div className="w-14 h-14 rounded-2xl border border-gold/40 bg-white/10 p-1.5 shadow-[0_0_24px_rgba(217,164,65,0.25)] mb-2.5 flex items-center justify-center backdrop-blur-md">
              <img src="/logo.png" alt="Tejas Canvassing" className="w-full h-full object-contain" />
            </div>
            <span className="font-mono text-[10px] sm:text-xs tracking-[0.28em] text-gold uppercase">
              TEJAS CANVASSING
            </span>
            <h1 className="font-display text-2xl sm:text-3xl italic text-white tracking-tight mt-1 font-normal">
              Commercial Portal
            </h1>
            <p className="font-sans text-xs text-sand/80 mt-1 max-w-xs leading-relaxed">
              Direct access for Mandi wholesalers, millers & operational terminals.
            </p>
          </div>

          {/* 3-Role (or 4-Role when Miller enabled) Segmented Selector */}
          {!secretRole && (
            <div className={cn(
              "grid p-1 bg-[#1a160f] rounded-2xl border border-white/10 text-xs font-semibold mb-3.5 gap-1",
              ENABLE_MILLER_PORTAL ? "grid-cols-4" : "grid-cols-3"
            )}>
              <button
                type="button"
                onClick={() => { setActivePortal('merchant'); setErrorMsg(null); setSuccessMsg(null); }}
                className={cn(
                  "py-2 px-1 rounded-xl flex items-center justify-center gap-1 transition-all cursor-pointer text-[10.5px]",
                  activePortal === 'merchant'
                    ? "bg-gold text-ink font-bold shadow-xs"
                    : "text-sand hover:text-ivory hover:bg-white/5"
                )}
              >
                <ShoppingBag className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">Merchant</span>
              </button>
              <button
                type="button"
                onClick={() => { setActivePortal('employee'); setErrorMsg(null); setSuccessMsg(null); }}
                className={cn(
                  "py-2 px-1 rounded-xl flex items-center justify-center gap-1 transition-all cursor-pointer text-[10.5px]",
                  activePortal === 'employee'
                    ? "bg-gold text-ink font-bold shadow-xs"
                    : "text-sand hover:text-ivory hover:bg-white/5"
                )}
              >
                <Warehouse className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">Staff</span>
              </button>
              <button
                type="button"
                onClick={() => { setActivePortal('admin'); setErrorMsg(null); setSuccessMsg(null); }}
                className={cn(
                  "py-2 px-1 rounded-xl flex items-center justify-center gap-1 transition-all cursor-pointer text-[10.5px]",
                  activePortal === 'admin'
                    ? "bg-gold text-ink font-bold shadow-xs"
                    : "text-sand hover:text-ivory hover:bg-white/5"
                )}
              >
                <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">Admin</span>
              </button>
              {ENABLE_MILLER_PORTAL && (
                <button
                  type="button"
                  onClick={() => { setActivePortal('miller'); setErrorMsg(null); setSuccessMsg(null); }}
                  className={cn(
                    "py-2 px-1 rounded-xl flex items-center justify-center gap-1 transition-all cursor-pointer text-[10.5px]",
                    activePortal === 'miller'
                      ? "bg-gold text-ink font-bold shadow-xs"
                      : "text-sand hover:text-ivory hover:bg-white/5"
                  )}
                >
                  <Building2 className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">Miller</span>
                </button>
              )}
            </div>
          )}

          {/* Feedback alerts */}
          <AnimatePresence>
            {errorMsg && (
              <motion.div 
                initial={{ opacity: 0, y: -6 }} 
                animate={{ opacity: 1, y: 0 }} 
                exit={{ opacity: 0 }}
                className="p-3 mb-3 bg-rose-950/40 border border-rose-500/40 text-rose-300 text-xs rounded-xl flex items-center gap-2"
              >
                <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" />
                <span className="leading-snug">{errorMsg}</span>
              </motion.div>
            )}
            {successMsg && (
              <motion.div 
                initial={{ opacity: 0, y: -6 }} 
                animate={{ opacity: 1, y: 0 }} 
                exit={{ opacity: 0 }}
                className="p-3 mb-3 bg-emerald-950/40 border border-emerald-500/40 text-emerald-300 text-xs rounded-xl flex items-center gap-2"
              >
                <Check className="w-4 h-4 shrink-0 text-emerald-400" />
                <span className="leading-snug">{successMsg}</span>
              </motion.div>
            )}
          </AnimatePresence>

          {/* ============================================================== */}
          {/* TAB 1: MERCHANT PORTAL                                         */}
          {/* ============================================================== */}
          {activePortal === 'merchant' && (
            <div className="space-y-3.5 text-left">
              {/* Sign In vs Register Tabs */}
              <div className="grid grid-cols-2 p-1 bg-[#1a160f] rounded-xl border border-white/10 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => { setMerchantAuthTab('signin'); setErrorMsg(null); setSuccessMsg(null); }}
                  className={cn(
                    "py-1.5 px-3 rounded-lg flex items-center justify-center gap-1.5 transition-all cursor-pointer",
                    merchantAuthTab !== 'signup'
                      ? "bg-gold/20 text-gold border border-gold/40 shadow-2xs font-bold"
                      : "text-sand hover:text-ivory"
                  )}
                >
                  <span>Sign In</span>
                </button>
                <button
                  type="button"
                  onClick={() => { setMerchantAuthTab('signup'); setErrorMsg(null); setSuccessMsg(null); }}
                  className={cn(
                    "py-1.5 px-3 rounded-lg flex items-center justify-center gap-1.5 transition-all cursor-pointer",
                    merchantAuthTab === 'signup'
                      ? "bg-gold/20 text-gold border border-gold/40 shadow-2xs font-bold"
                      : "text-sand hover:text-ivory"
                  )}
                >
                  <span>Create Account</span>
                </button>
              </div>

              {/* Headline */}
              <div>
                <h2 className="text-base font-bold text-white tracking-tight">
                  {merchantAuthTab === 'reset' ? 'Reset your password' : merchantAuthTab === 'signin' ? 'Merchant Sign In' : 'Register Account'}
                </h2>
                <p className="text-xs text-sand/80 mt-0.5">
                  {merchantAuthTab === 'reset'
                    ? 'Use your registered email or contact the Broker Desk.'
                    : merchantAuthTab === 'signin'
                    ? 'Enter your registered phone, email, or firm name.'
                    : 'Create a wholesale account to order rice and view live rates.'}
                </p>
              </div>

              {/* MERCHANT SIGN IN FORM */}
              {merchantAuthTab === 'signin' && (
                <form onSubmit={handleMerchantSignIn} className="space-y-3">
                  <div className="space-y-1">
                    <div className="flex items-center justify-between font-mono uppercase tracking-wider">
                      <label htmlFor="merchant-identifier" className="text-[10.5px] text-sand">Phone, Email, or Firm Name</label>
                      <span aria-hidden="true" className="text-[10px] text-gold font-mono">
                        {/^[0-9+\s-]{8,15}$/.test(identifier) ? '📱 Mobile' : identifier.includes('@') ? '✉️ Email' : '🏢 Firm'}
                      </span>
                    </div>
                    <div className="relative flex items-center">
                      <input
                        id="merchant-identifier"
                        type="text"
                        autoComplete="username"
                        required
                        value={identifier}
                        onChange={(e) => setIdentifier(e.target.value)}
                        placeholder="e.g. 9945351166 or Firm Name"
                        className="w-full pl-9 pr-3.5 py-2.5 rounded-xl bg-[#16120d] border border-white/15 text-xs text-ivory outline-none focus:border-gold focus:ring-1 focus:ring-gold/30 transition-all placeholder:text-sand/40 font-medium"
                      />
                      <div className="absolute left-3 text-gold/70 pointer-events-none">
                        {/^[0-9+\s-]{8,15}$/.test(identifier) ? (
                          <Phone className="w-3.5 h-3.5 text-gold" />
                        ) : identifier.includes('@') ? (
                          <Mail className="w-3.5 h-3.5 text-gold" />
                        ) : (
                          <Building2 className="w-3.5 h-3.5 text-gold" />
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between">
                      <label htmlFor="merchant-password" className="text-[10.5px] font-mono tracking-wider uppercase text-sand">
                        Password
                      </label>
                      <button
                        type="button"
                        onClick={() => { setErrorMsg(null); setSuccessMsg(null); setMerchantAuthTab('reset'); }}
                        className="rounded text-xs text-sand underline underline-offset-4 hover:text-gold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold"
                      >
                        Forgot password?
                      </button>
                    </div>
                    <div className="relative flex items-center">
                      <input
                        id="merchant-password"
                        type={showPassword ? "text" : "password"}
                        autoComplete="current-password"
                        required
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="••••••••"
                        className="w-full pl-3.5 pr-9 py-2.5 rounded-xl bg-[#16120d] border border-white/15 text-xs text-ivory outline-none focus:border-gold focus:ring-1 focus:ring-gold/30 transition-all placeholder:text-sand/40 font-medium"
                      />
                      <button
                        type="button"
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        onClick={() => setShowPassword(!showPassword)}
                        className="absolute right-0 grid size-10 place-items-center rounded-lg text-sand hover:text-gold focus-visible:outline-2 focus-visible:outline-gold"
                      >
                        {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                  </div>

                  {/* Sign In CTA */}
                  <button
                    type="submit"
                    disabled={loading}
                    className="eyebrow w-full py-3.5 rounded-full border border-gold bg-gold hover:bg-gold-light text-ink font-semibold shadow-[0_4px_20px_rgba(217,164,65,0.28)] transition-all active:scale-[0.98] cursor-pointer flex items-center justify-center gap-2 mt-2 text-xs"
                  >
                    {loading ? (
                      <div className="w-4 h-4 rounded-full border-2 border-ink border-t-transparent animate-spin" />
                    ) : (
                      <span>Sign In & Enter</span>
                    )}
                  </button>
                </form>
              )}

              {merchantAuthTab === 'reset' && (
                <MerchantPasswordRecovery identifier={identifier} onBack={() => setMerchantAuthTab('signin')} />
              )}

              {/* MERCHANT SIGN UP FORM */}
              {merchantAuthTab === 'signup' && (
                <form onSubmit={handleMerchantSignUp} className="space-y-2.5">
                  <div className="space-y-1">
                    <label className="text-[10.5px] font-mono tracking-wider uppercase text-sand">
                      Firm / Trader Name *
                    </label>
                    <div className="relative flex items-center">
                      <Building2 className="w-3.5 h-3.5 text-gold/70 absolute left-3" />
                      <input
                        type="text"
                        required
                        value={signupName}
                        onChange={(e) => setSignupName(e.target.value)}
                        placeholder="e.g. BALAJI RICE TRADERS"
                        className="w-full pl-9 pr-3.5 py-2 rounded-xl bg-[#16120d] border border-white/15 text-xs text-ivory outline-none focus:border-gold focus:ring-1 focus:ring-gold/30 font-medium placeholder:text-sand/40"
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10.5px] font-mono tracking-wider uppercase text-sand">
                      Mobile Number *
                    </label>
                    <div className="relative flex items-center">
                      <Phone className="w-3.5 h-3.5 text-gold/70 absolute left-3" />
                      <input
                        type="tel"
                        required
                        value={signupPhone}
                        onChange={(e) => setSignupPhone(e.target.value)}
                        placeholder="10-digit mobile number"
                        className="w-full pl-9 pr-3.5 py-2 rounded-xl bg-[#16120d] border border-white/15 text-xs text-ivory outline-none focus:border-gold focus:ring-1 focus:ring-gold/30 font-medium placeholder:text-sand/40"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <label className="text-[10.5px] font-mono tracking-wider uppercase text-sand">
                        Email (Optional)
                      </label>
                      <input
                        type="email"
                        value={signupEmail}
                        onChange={(e) => setSignupEmail(e.target.value)}
                        placeholder="firm@trade.com"
                        className="w-full px-3 py-2 rounded-xl bg-[#16120d] border border-white/15 text-xs text-ivory outline-none focus:border-gold focus:ring-1 focus:ring-gold/30 placeholder:text-sand/40"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10.5px] font-mono tracking-wider uppercase text-sand">
                        GSTIN (Optional)
                      </label>
                      <input
                        type="text"
                        value={signupGstin}
                        onChange={(e) => setSignupGstin(e.target.value.toUpperCase())}
                        placeholder="29AAAAA0000A1Z5"
                        className="w-full px-3 py-2 rounded-xl bg-[#16120d] border border-white/15 text-xs text-ivory outline-none focus:border-gold focus:ring-1 focus:ring-gold/30 uppercase placeholder:text-sand/40"
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10.5px] font-mono tracking-wider uppercase text-sand">
                      Set Password *
                    </label>
                    <div className="relative flex items-center">
                      <input
                        type={showPassword ? "text" : "password"}
                        required
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="••••••••"
                        className="w-full pl-3.5 pr-9 py-2 rounded-xl bg-[#16120d] border border-white/15 text-xs text-ivory outline-none focus:border-gold focus:ring-1 focus:ring-gold/30 placeholder:text-sand/40"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword(!showPassword)}
                        className="absolute right-3 text-sand/60 hover:text-gold cursor-pointer"
                      >
                        {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={loading}
                    className="eyebrow w-full py-3.5 rounded-full border border-gold bg-gold hover:bg-gold-light text-ink font-semibold shadow-[0_4px_20px_rgba(217,164,65,0.28)] transition-all active:scale-[0.98] cursor-pointer flex items-center justify-center gap-2 mt-2 text-xs"
                  >
                    {loading ? (
                      <div className="w-4 h-4 rounded-full border-2 border-ink border-t-transparent animate-spin" />
                    ) : (
                      <span>Register Account</span>
                    )}
                  </button>
                </form>
              )}

              {/* Divider */}
              <div className="relative py-1 text-center">
                <div className="absolute inset-0 flex items-center">
                  <div className="w-full border-t border-white/10" />
                </div>
                <span className="relative px-3 bg-[#12100c] text-[10px] font-mono tracking-widest text-sand/60 uppercase">
                  or
                </span>
              </div>

              {/* Google Sign In for Merchants */}
              <button
                type="button"
                onClick={handleGoogleSignIn}
                disabled={loading}
                className="w-full py-2.5 px-4 rounded-full bg-white/5 hover:bg-white/10 border border-white/15 text-ivory font-medium text-xs transition-all cursor-pointer flex items-center justify-center gap-2.5 active:scale-[0.98]"
              >
                <GoogleGIcon className="w-4 h-4" />
                <span>Continue with Google</span>
              </button>
            </div>
          )}

          {/* ============================================================== */}
          {/* TAB 2: EMPLOYEE PORTAL                                         */}
          {/* ============================================================== */}
          {activePortal === 'employee' && (
            <div className="space-y-3.5 text-left">
              <div>
                <h2 className="text-base font-bold text-white tracking-tight">
                  Employee Login
                </h2>
                <p className="text-xs text-sand/80 mt-0.5">
                  Sign in to view your schedule and benchmark rates.
                </p>
              </div>

              <form onSubmit={(e) => handleStaffSignIn(e, 'employee')} className="space-y-3">
                <div className="space-y-1">
                  <label className="text-[10.5px] font-mono tracking-wider uppercase text-sand">
                    Username
                  </label>
                  <div className="relative flex items-center">
                    <Warehouse className="absolute left-3 w-3.5 h-3.5 text-gold" />
                    <input
                      type="text"
                      required
                      value={staffUsername}
                      onChange={(e) => setStaffUsername(e.target.value)}
                      placeholder="e.g. employee"
                      className="w-full pl-9 pr-3.5 py-2.5 rounded-xl bg-[#16120d] border border-white/15 text-xs text-ivory outline-none focus:border-gold focus:ring-1 focus:ring-gold/30 transition-all placeholder:text-sand/40 font-medium"
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="text-[10.5px] font-mono tracking-wider uppercase text-sand">
                    Password
                  </label>
                  <div className="relative flex items-center">
                    <Lock className="absolute left-3 w-3.5 h-3.5 text-gold" />
                    <input
                      type={showStaffPassword ? "text" : "password"}
                      required
                      value={staffPassword}
                      onChange={(e) => setStaffPassword(e.target.value)}
                      placeholder="••••••••"
                      className="w-full pl-9 pr-9 py-2.5 rounded-xl bg-[#16120d] border border-white/15 text-xs text-ivory outline-none focus:border-gold focus:ring-1 focus:ring-gold/30 transition-all placeholder:text-sand/40 font-medium"
                    />
                    <button
                      type="button"
                      onClick={() => setShowStaffPassword(!showStaffPassword)}
                      className="absolute right-3 text-sand/60 hover:text-gold cursor-pointer"
                    >
                      {showStaffPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="eyebrow w-full py-3.5 rounded-full border border-gold bg-gold hover:bg-gold-light text-ink font-semibold shadow-[0_4px_20px_rgba(217,164,65,0.28)] transition-all active:scale-[0.98] cursor-pointer flex items-center justify-center gap-2 mt-2 text-xs"
                >
                  {loading ? (
                    <div className="w-4 h-4 rounded-full border-2 border-ink border-t-transparent animate-spin" />
                  ) : (
                    <span>Sign In</span>
                  )}
                </button>
              </form>

              <div className="text-center pt-1">
                <button
                  type="button"
                  onClick={() => setShowEmployeeRequestModal(true)}
                  className="text-xs font-mono text-sand/80 hover:text-gold hover:underline cursor-pointer inline-flex items-center gap-1"
                >
                  <span>Need an employee account? Request Admin</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

          {/* ============================================================== */}
          {/* TAB 3: ADMIN PORTAL                                            */}
          {/* ============================================================== */}
          {activePortal === 'admin' && (
            <div className="space-y-3.5 text-left">
              <div>
                <h2 className="text-base font-bold text-white tracking-tight">
                  Admin Sign In
                </h2>
                <p className="text-xs text-sand/80 mt-0.5">
                  Sign in with authorized administrator credentials or Google Workspace.
                </p>
              </div>

              {/* Primary Google Sign In for Admin */}
              <button
                type="button"
                id="btn-admin-google-signin"
                onClick={handleAdminGoogleSignIn}
                disabled={loading}
                className="eyebrow w-full py-3 px-4 rounded-full border border-gold/50 bg-gold/15 hover:bg-gold/25 text-gold font-semibold text-xs shadow-xs transition-all cursor-pointer flex items-center justify-center gap-2.5 active:scale-[0.98]"
              >
                <GoogleGIcon className="w-4 h-4" />
                <span>{loading ? 'Verifying...' : 'Sign In with Google'}</span>
              </button>

              {/* Divider */}
              <div className="relative py-1 text-center">
                <div className="absolute inset-0 flex items-center">
                  <div className="w-full border-t border-white/10" />
                </div>
                <span className="relative px-3 bg-[#12100c] text-[10px] font-mono tracking-widest text-sand/60 uppercase">
                  or with password
                </span>
              </div>

              {/* Direct Username / Password Form for Admin */}
              <form onSubmit={(e) => handleStaffSignIn(e, 'admin')} className="space-y-3">
                <div className="space-y-1">
                  <label className="text-[10.5px] font-mono tracking-wider uppercase text-sand">
                    Admin Username
                  </label>
                  <div className="relative flex items-center">
                    <ShieldCheck className="absolute left-3 w-3.5 h-3.5 text-gold" />
                    <input
                      type="text"
                      required
                      value={staffUsername}
                      onChange={(e) => setStaffUsername(e.target.value)}
                      placeholder="Username"
                      className="w-full pl-9 pr-3.5 py-2.5 rounded-xl bg-[#16120d] border border-white/15 text-xs text-ivory outline-none focus:border-gold focus:ring-1 focus:ring-gold/30 transition-all placeholder:text-sand/40 font-medium"
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="text-[10.5px] font-mono tracking-wider uppercase text-sand">
                    Password
                  </label>
                  <div className="relative flex items-center">
                    <Lock className="absolute left-3 w-3.5 h-3.5 text-gold" />
                    <input
                      type={showStaffPassword ? "text" : "password"}
                      required
                      value={staffPassword}
                      onChange={(e) => setStaffPassword(e.target.value)}
                      placeholder="••••••••"
                      className="w-full pl-9 pr-9 py-2.5 rounded-xl bg-[#16120d] border border-white/15 text-xs text-ivory outline-none focus:border-gold focus:ring-1 focus:ring-gold/30 transition-all placeholder:text-sand/40 font-medium"
                    />
                    <button
                      type="button"
                      onClick={() => setShowStaffPassword(!showStaffPassword)}
                      className="absolute right-3 text-sand/60 hover:text-gold cursor-pointer"
                    >
                      {showStaffPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="eyebrow w-full py-3.5 rounded-full border border-gold bg-gold hover:bg-gold-light text-ink font-semibold shadow-[0_4px_20px_rgba(217,164,65,0.28)] transition-all active:scale-[0.98] cursor-pointer flex items-center justify-center gap-2 mt-2 text-xs"
                >
                  {loading ? (
                    <div className="w-4 h-4 rounded-full border-2 border-ink border-t-transparent animate-spin" />
                  ) : (
                    <span>Sign In as Admin</span>
                  )}
                </button>
              </form>
            </div>
          )}

          {/* ============================================================== */}
          {/* TAB 4: MILLER PORTAL (Preserved, hidden while disabled)        */}
          {/* ============================================================== */}
          {ENABLE_MILLER_PORTAL && activePortal === 'miller' && (
            <div className="space-y-3.5 text-left">
              <div>
                <h2 className="text-base font-bold text-white tracking-tight flex items-center gap-2">
                  <Building2 className="w-4 h-4 text-gold" />
                  <span>Miller & Supplier Portal</span>
                </h2>
                <p className="text-xs text-sand/80 mt-0.5">
                  Acknowledge POs, dispatch lorries, attach bills, and track payments.
                </p>
              </div>

              <form onSubmit={handleMillerSignIn} className="space-y-3">
                {/* Miller Assigned Username / ID */}
                <div className="space-y-1">
                  <label className="text-[10.5px] font-mono tracking-wider uppercase text-sand">
                    Miller Username
                  </label>
                  <div className="relative flex items-center">
                    <Building2 className="absolute left-3 w-3.5 h-3.5 text-gold" />
                    <input
                      type="text"
                      required
                      value={millerInput}
                      onChange={(e) => setMillerInput(e.target.value)}
                      placeholder="Username assigned by Admin"
                      className="w-full pl-9 pr-3.5 py-2.5 rounded-xl bg-[#16120d] border border-white/15 text-xs text-ivory outline-none focus:border-gold focus:ring-1 focus:ring-gold/30 transition-all placeholder:text-sand/40 font-semibold"
                    />
                  </div>
                </div>

                {/* Miller Assigned Password */}
                <div className="space-y-1">
                  <label className="text-[10.5px] font-mono tracking-wider uppercase text-sand">
                    Password
                  </label>
                  <div className="relative flex items-center">
                    <Lock className="absolute left-3 w-3.5 h-3.5 text-gold" />
                    <input
                      type={showMillerPassword ? "text" : "password"}
                      required
                      value={millerPassword}
                      onChange={(e) => setMillerPassword(e.target.value)}
                      placeholder="••••••••"
                      className="w-full pl-9 pr-9 py-2.5 rounded-xl bg-[#16120d] border border-white/15 text-xs text-ivory outline-none focus:border-gold focus:ring-1 focus:ring-gold/30 transition-all placeholder:text-sand/40 font-medium"
                    />
                    <button
                      type="button"
                      onClick={() => setShowMillerPassword(!showMillerPassword)}
                      className="absolute right-3 text-sand/60 hover:text-gold cursor-pointer"
                    >
                      {showMillerPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="eyebrow w-full py-3.5 rounded-full border border-gold bg-gold hover:bg-gold-light text-ink font-semibold shadow-[0_4px_20px_rgba(217,164,65,0.28)] transition-all active:scale-[0.98] cursor-pointer flex items-center justify-center gap-2 mt-2 text-xs"
                >
                  {loading ? (
                    <div className="w-4 h-4 rounded-full border-2 border-ink border-t-transparent animate-spin" />
                  ) : (
                    <>
                      <span>Sign In to Miller Portal</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </>
                  )}
                </button>
              </form>

              <div className="p-3 bg-gold/10 border border-gold/30 rounded-xl text-[11px] text-ivory space-y-1">
                <p className="font-bold flex items-center gap-1.5 text-gold">
                  <Info className="w-3.5 h-3.5 shrink-0 text-gold" />
                  <span>Direct Mill Operations Console</span>
                </p>
                <p className="text-[10.5px] text-sand/90 leading-relaxed font-sans">
                  Millers can instantly view contracts, submit driver phone & lorry number upon dispatch, upload consignment invoices, and track outstanding ledger balances.
                </p>
              </div>
            </div>
          )}

          {/* Footer Note */}
          <div className="text-center pt-4 pb-0.5 border-t border-white/10 mt-3">
            <p className="text-[10.5px] font-mono tracking-widest text-sand/60 uppercase">
              Tejas Canvassing • APMC Yard Bangalore
            </p>
          </div>

        </div>
      </div>

      {/* Employee Credential Request Modal */}
      {showEmployeeRequestModal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4">
          <div className="bg-[#14100b] border border-gold/30 rounded-3xl p-6 max-w-sm w-full shadow-[0_24px_64px_rgba(0,0,0,0.85)] space-y-4 text-left relative text-ivory">
            <button
              type="button"
              onClick={() => { setShowEmployeeRequestModal(false); setEmpRequestSuccess(false); }}
              className="absolute top-4 right-4 p-1.5 rounded-full bg-white/5 border border-white/10 text-sand hover:text-gold cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>

            <div className="space-y-1">
              <span className="text-[10px] font-mono tracking-widest uppercase text-gold bg-gold/10 px-2 py-0.5 rounded-full border border-gold/40">
                Staff Request
              </span>
              <h3 className="text-lg font-display italic text-white pt-1">
                Request Employee Login
              </h3>
              <p className="text-xs text-sand/80 font-sans">
                Submit your details to request login credentials.
              </p>
            </div>

            {empRequestSuccess ? (
              <div className="p-4 bg-emerald-950/40 border border-emerald-500/30 rounded-2xl text-center space-y-2">
                <Check className="w-7 h-7 text-emerald-400 mx-auto" />
                <p className="text-xs font-bold text-emerald-300">
                  Request Submitted Successfully
                </p>
                <p className="text-[11px] text-sand/80">
                  Your request has been submitted to Admin.
                </p>
                <button
                  type="button"
                  onClick={() => { setShowEmployeeRequestModal(false); setEmpRequestSuccess(false); }}
                  className="eyebrow w-full py-2.5 bg-gold text-ink font-semibold rounded-full mt-2 cursor-pointer"
                >
                  Close Window
                </button>
              </div>
            ) : (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const reqList = JSON.parse(localStorage.getItem('employee_credential_requests') || '[]');
                  reqList.push({
                    name: empRequestName || 'Field Employee',
                    phone: empRequestPhone || 'Not provided',
                    requestedAt: new Date().toISOString()
                  });
                  localStorage.setItem('employee_credential_requests', JSON.stringify(reqList));
                  setEmpRequestSuccess(true);
                }}
                className="space-y-3"
              >
                <div className="space-y-1">
                  <label className="text-[10.5px] font-mono tracking-wider uppercase text-sand block">
                    Full Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={empRequestName}
                    onChange={(e) => setEmpRequestName(e.target.value)}
                    placeholder="e.g. Ramesh Kumar"
                    className="w-full px-3.5 py-2.5 bg-[#16120d] border border-white/15 rounded-xl text-xs text-ivory outline-none focus:border-gold focus:ring-1 focus:ring-gold/30 placeholder:text-sand/40 font-medium"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-[10.5px] font-mono tracking-wider uppercase text-sand block">
                    Mobile Phone Number *
                  </label>
                  <input
                    type="tel"
                    required
                    value={empRequestPhone}
                    onChange={(e) => setEmpRequestPhone(e.target.value)}
                    placeholder="e.g. 9945351166"
                    className="w-full px-3.5 py-2.5 bg-[#16120d] border border-white/15 rounded-xl text-xs text-ivory outline-none focus:border-gold focus:ring-1 focus:ring-gold/30 placeholder:text-sand/40 font-medium"
                  />
                </div>

                <button
                  type="submit"
                  className="eyebrow w-full py-3 bg-gold hover:bg-gold-light text-ink font-semibold text-xs rounded-full shadow-xs transition-all cursor-pointer"
                >
                  Send Request
                </button>
              </form>
            )}
          </div>
        </div>
      )}

    </div>
  );
}
