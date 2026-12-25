import { publicProfile, clearLegacyProfileSecrets } from '../utils/profilePrivacy';
import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAuth, connectAuthEmulator } from 'firebase/auth';
import { getAnalytics, isSupported, Analytics } from 'firebase/analytics';
import { 
  getFirestore, 
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  connectFirestoreEmulator,
  collection,
  getDocs,
  getDocsFromServer,
  query,
  where,
  setDoc,
  addDoc,
  doc, 
  deleteDoc, 
  updateDoc,
  getDoc,
  getDocFromServer,
  writeBatch,
  runTransaction,
  Firestore,
  onSnapshot
} from 'firebase/firestore';
import firebaseConfig from './firebaseAppletConfig';
import { sanitizeSupplierName, getDeletedArrivalIds, removeDeletedArrivalId, removeDeletedSheetId } from './utils';
import { getMonthYearFromDate, normalizeDate } from '../utils/dateUtils';
import { getCurrentMonthYearSheetName } from '../utils/arrivalSheetsManager';
import { buildAutoLinkedLedgerEntriesForOrder } from '../utils/poLedgerLinkage';
import { perfStart, perfEnd, perfRecordFirestoreOp } from '../utils/perfMonitor';

const profileCollections = new Set(['stakeholders', 'buyer_registration_requests', 'suppliers']);
function safeDocument(collectionName: string, data: any) {
  return profileCollections.has(collectionName) ? publicProfile(data) : data;
}
if (typeof window !== 'undefined') {
  try {
    clearLegacyProfileSecrets(localStorage);
    clearLegacyProfileSecrets(sessionStorage);
  } catch { /* Storage can be unavailable in a private browsing session. */ }
}

// Initialize Firebase App safely (singleton)
const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);

// Initialize Firestore safely with singleton persistence across reloads/HMR
const globalScope = typeof window !== 'undefined' ? (window as any) : (globalThis as any);
let firestoreInstance: Firestore;

if (globalScope.__tejas_firestore_instance__) {
  firestoreInstance = globalScope.__tejas_firestore_instance__;
} else {
  try {
    let localCacheSetting: any = undefined;
    if (typeof window !== 'undefined') {
      try {
        localCacheSetting = persistentLocalCache({ tabManager: persistentMultipleTabManager() });
      } catch (cacheErr) {
        console.warn("Firestore persistent cache notice:", cacheErr);
      }
    }

    firestoreInstance = initializeFirestore(app, {
      ...(localCacheSetting ? { localCache: localCacheSetting } : {}),
      experimentalAutoDetectLongPolling: true,
    }, firebaseConfig.firestoreDatabaseId);
  } catch (err: any) {
    // If initializeFirestore() was already called with different options (e.g. HMR, multiple imports, or re-renders):
    // Gracefully return the existing instance via getFirestore() as instructed by Firebase
    console.info("Firestore already initialized, reusing existing instance:", err?.message || err);
    try {
      firestoreInstance = firebaseConfig.firestoreDatabaseId 
        ? getFirestore(app, firebaseConfig.firestoreDatabaseId)
        : getFirestore(app);
    } catch (fallbackErr) {
      try {
        firestoreInstance = getFirestore(app);
      } catch (finalErr) {
        console.error("Firestore emergency instance error:", finalErr);
      }
    }
  }

  if (!firestoreInstance) {
    try {
      firestoreInstance = getFirestore(app);
    } catch (e) {}
  }

  globalScope.__tejas_firestore_instance__ = firestoreInstance;
}

export const db = firestoreInstance;

export const auth = getAuth(app);

// Connect local Firebase Auth & Firestore Emulators ONLY when explicitly configured in non-production environments
let isViteProd = false;
let viteAuthEmulatorHost = '';
let viteFirestoreEmulatorHost = '';
try {
  // Keep literal import.meta.env.* member expressions so Vite statically replaces them in browser builds
  // @ts-ignore
  isViteProd = Boolean(import.meta.env.PROD);
  // @ts-ignore
  viteAuthEmulatorHost = String(import.meta.env.VITE_FIREBASE_AUTH_EMULATOR_HOST || '').trim();
  // @ts-ignore
  viteFirestoreEmulatorHost = String(import.meta.env.VITE_FIRESTORE_EMULATOR_HOST || '').trim();
} catch {}

const configuredAuthEmulatorHost = String(
  (!isViteProd && viteAuthEmulatorHost) ||
  (typeof process !== 'undefined' && process.env?.NODE_ENV !== 'production' && process.env?.VERCEL !== '1'
    ? (process.env?.VITE_FIREBASE_AUTH_EMULATOR_HOST || process.env?.FIREBASE_AUTH_EMULATOR_HOST || '')
    : '')
).trim();
if (configuredAuthEmulatorHost && !globalScope.__tejas_auth_emulator_connected__) {
  try {
    const authUrl = configuredAuthEmulatorHost.startsWith('http')
      ? configuredAuthEmulatorHost
      : `http://${configuredAuthEmulatorHost}`;
    connectAuthEmulator(auth, authUrl, { disableWarnings: true });
    globalScope.__tejas_auth_emulator_connected__ = true;
  } catch (e: any) {
    console.warn('Auth emulator connection notice:', e?.message || e);
  }
}

const configuredFirestoreEmulatorHost = String(
  (!isViteProd && viteFirestoreEmulatorHost) ||
  (typeof process !== 'undefined' && process.env?.NODE_ENV !== 'production' && process.env?.VERCEL !== '1'
    ? (process.env?.VITE_FIRESTORE_EMULATOR_HOST || process.env?.FIRESTORE_EMULATOR_HOST || '')
    : '')
).trim();
if (configuredFirestoreEmulatorHost && !globalScope.__tejas_firestore_emulator_connected__) {
  try {
    const stripped = configuredFirestoreEmulatorHost.replace(/^https?:\/\//i, '');
    const lastColon = stripped.lastIndexOf(':');
    const host = lastColon > 0 ? stripped.slice(0, lastColon) : stripped;
    const port = lastColon > 0 ? Number(stripped.slice(lastColon + 1)) : 8080;
    if (host && Number.isFinite(port) && port > 0) {
      connectFirestoreEmulator(db, host, port);
      globalScope.__tejas_firestore_emulator_connected__ = true;
    }
  } catch (e: any) {
    console.warn('Firestore emulator connection notice:', e?.message || e);
  }
}

export let analytics: Analytics | null = null;
if (typeof window !== 'undefined' && !configuredFirestoreEmulatorHost) {
  isSupported().then((supported) => {
    if (supported) {
      analytics = getAnalytics(app);
    }
  }).catch(() => {});
}

// Background connection test (only runs when signed in as Admin so unauthenticated loads never trigger permission errors)
async function testConnection() {
  if (typeof window !== 'undefined' && !navigator.onLine) {
    console.warn("Firebase connection status: Browser is currently offline. Will retry once connection is restored.");
    return;
  }
  try {
    const fbAuth = await waitForAuthenticatedFirebaseUser(1500);
    if (!fbAuth.authenticated || fbAuth.role !== 'admin') {
      return;
    }
    await getDoc(doc(db, 'test', 'connection'));
    console.log("Firebase connection established successfully.");
  } catch (error: any) {
    const errMsg = error?.message || String(error);
    const errCode = error?.code || '';
    if (errMsg.includes('the client is offline') || errCode === 'unavailable' || errMsg.includes('unavailable')) {
      console.warn("Firebase connection: Client is operating in offline/fallback mode until connection is restored.");
    } else if (errCode !== 'permission-denied') {
      console.log("Firebase connection check completed:", errMsg);
    }
  }

  // Auto-seed empty collections so all collections are immediately visible in Firebase Console
  ensureFirestoreSeeded().catch(err => console.warn("Firestore seed check notice:", err));
}

let hasAttemptedSeed = false;

// Auto-seed Firestore collections (No-op in production)
export async function ensureFirestoreSeeded(): Promise<void> {
  if (hasAttemptedSeed) return;
  hasAttemptedSeed = true;
}

if (typeof window !== 'undefined') {
  setTimeout(() => {
    testConnection().catch(err => console.warn('Background connection check notice:', err));
  }, 4000);
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  }
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo: auth.currentUser?.providerData?.map(provider => ({
        providerId: provider.providerId,
        email: provider.email,
      })) || []
    },
    operationType,
    path
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// Helper: Determine caller role from authenticated tokens/session without circular imports
export function getCurrentCallerRole(): 'admin' | 'employee' | 'merchant' | 'miller' | null {
  try {
    const user = auth.currentUser;
    if (user?.email) {
      const email = user.email.toLowerCase().trim();
      if (email === 'nani@tejasc.in' || email === 'tejasadinarayan@gmail.com' || email === 'tejascanvassing@gmail.com') {
        return 'admin';
      }
    }
    const token = typeof window !== 'undefined' ? (sessionStorage.getItem('tejas_auth_token_v1') || localStorage.getItem('tejas_auth_token_v1')) : null;
    if (token) {
      const parts = token.split('.');
      if (parts.length === 3) {
        try {
          const payload = JSON.parse(atob(parts[1]));
          if (payload.role) return payload.role;
        } catch {}
      }
    }
    const sessionUser = typeof window !== 'undefined' ? (sessionStorage.getItem('tejas_auth_user_v1') || localStorage.getItem('tejas_auth_user_v1')) : null;
    if (sessionUser) {
      try {
        const parsed = JSON.parse(sessionUser);
        if (parsed.role) return parsed.role;
      } catch {}
    }
    const rawRole = typeof window !== 'undefined' ? localStorage.getItem('userRole') : null;
    if (rawRole === 'merchant' || rawRole === 'employee' || rawRole === 'admin' || rawRole === 'miller') {
      return rawRole as any;
    }
  } catch {}
  return null;
}

// Helper: Get single document from a collection with strict role guard
export async function getSingleDoc(collectionName: string, docId: string): Promise<any | null> {
  if (!docId) return null;
  const callerRole = getCurrentCallerRole();

  // Strict role isolation: Merchants cannot query ledgers, patti, pending_loadings, or other stakeholders
  if (callerRole === 'merchant') {
    if (collectionName === 'ledgers' || collectionName === 'patti' || collectionName === 'pending_loadings') {
      console.warn(`[Security Guard] Merchant query blocked for single doc in ${collectionName}/${docId}`);
      return null;
    }
    if (collectionName === 'stakeholders') {
      const myUid = auth.currentUser?.uid || localStorage.getItem('userId');
      if (myUid && docId !== myUid) {
        console.warn(`[Security Guard] Merchant blocked from inspecting foreign stakeholder document: ${docId}`);
        return null;
      }
    }
  }

  // Staff cannot query corporate financial ledgers or patti
  if (callerRole === 'employee' && (collectionName === 'ledgers' || collectionName === 'patti')) {
    console.warn(`[Security Guard] Staff query blocked for single doc in ${collectionName}/${docId}`);
    return null;
  }

  try {
    const fbAuth = await waitForAuthenticatedFirebaseUser();
    if (!PUBLIC_READ_COLLECTIONS.has(collectionName) && !fbAuth.authenticated) {
      return null;
    }
    const rawId = String(docId).trim().replace(/^#/, '');
    const docRef = doc(db, collectionName, rawId);
    let snap = await getDoc(docRef);
    if (!snap.exists()) {
      snap = await getDoc(doc(db, collectionName, `#${rawId}`));
    }
    if (snap.exists()) {
      return { id: rawId, ...safeDocument(collectionName, snap.data()) };
    }
  } catch (e) {
    console.warn(`Firestore getSingleDoc notice for ${collectionName}/${docId}:`, e);
  }

  // Fallback to local storage if available
  if (typeof window !== 'undefined') {
    try {
      const localKey = collectionName === 'arrival_entries' ? 'arrival_entry_data_v4' : collectionName;
      const cached = localStorage.getItem(localKey);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed)) {
          const rawId = String(docId).trim().replace(/^#/, '');
          return parsed.find((item: any) => String(item.id || '').replace(/^#/, '') === rawId) || null;
        }
      }
    } catch {}
  }
  return null;
}

interface CollectionCacheEntry {
  data: any[];
  timestamp: number;
}

const collectionCache = new Map<string, CollectionCacheEntry>();
const inFlightQueries = new Map<string, Promise<any[]>>();
const CACHE_TTL_MS = 60000; // 60-second in-memory freshness window

const CACHE_OWNER_STORAGE_KEY = 'tejas_cache_owner_v1';
const USER_SCOPED_DATA_KEYS = [
  'placed_orders',
  'ledgers',
  'arrival_entry_data_v4',
  'arrival_entry_sheets_v4',
  'procurement_requests',
  'stakeholders_v2',
  'cached_operational_orders',
  'product_inventory',
];

function getActiveCacheOwnerKey(): string {
  if (typeof window === 'undefined') return '';
  try {
    const role = getCurrentCallerRole() || localStorage.getItem('userRole') || '';
    const uid = auth.currentUser?.uid || localStorage.getItem('userId') || localStorage.getItem('userEmail') || '';
    if (!role && !uid) return '';
    return `${role}:${uid}`.toLowerCase();
  } catch {
    return '';
  }
}

export function clearUserScopedDataCaches(): void {
  invalidateCollectionCache();
  if (typeof window === 'undefined') return;
  try {
    USER_SCOPED_DATA_KEYS.forEach((k) => {
      try { localStorage.removeItem(k); } catch {}
    });
    const toRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && (k.startsWith('firestore_cache_') || k.startsWith('tejas_orders_cache_'))) {
        toRemove.push(k);
      }
    }
    toRemove.forEach((k) => {
      try { localStorage.removeItem(k); } catch {}
    });
    localStorage.removeItem(CACHE_OWNER_STORAGE_KEY);
  } catch {}
}

export function ensureSessionCacheOwner(explicitOwner?: string): void {
  if (typeof window === 'undefined') return;
  try {
    const currentOwner = (explicitOwner || getActiveCacheOwnerKey()).trim().toLowerCase();
    if (!currentOwner) return;
    const prevOwner = (localStorage.getItem(CACHE_OWNER_STORAGE_KEY) || '').trim().toLowerCase();
    if (prevOwner && prevOwner !== currentOwner) {
      clearUserScopedDataCaches();
    }
    localStorage.setItem(CACHE_OWNER_STORAGE_KEY, currentOwner);
  } catch {}
}

export function seedCollectionCache(collectionName: string, items: any[]): void {
  if (!collectionName || !Array.isArray(items)) return;
  ensureSessionCacheOwner();
  collectionCache.set(collectionName, { data: items, timestamp: Date.now() });
}

export function invalidateCollectionCache(collectionName?: string) {
  if (collectionName) {
    collectionCache.delete(collectionName);
    inFlightQueries.delete(collectionName);
  } else {
    collectionCache.clear();
    inFlightQueries.clear();
  }
}

// Helper to retrieve local storage backup for instant hydration on boot & refresh (0ms delay)
function getLocalBackup(collectionName: string): any[] | null {
  if (typeof window === 'undefined') return null;
  try {
    ensureSessionCacheOwner();
    // 1. Honor explicit user wipes
    if (collectionName === 'placed_orders') {
      if (localStorage.getItem('cleared_placed_orders') === 'true' || localStorage.getItem('placed_orders_cleared_all') === 'true') {
        const raw = localStorage.getItem('placed_orders');
        if (!raw || raw === '[]') return [];
      }
    } else if (collectionName === 'procurement_requests') {
      if (localStorage.getItem('cleared_procurement_requests') === 'true') {
        const raw = localStorage.getItem('procurement_requests');
        if (!raw || raw === '[]') return [];
      }
    } else if (collectionName === 'ledgers') {
      if (localStorage.getItem('cleared_ledgers') === 'true') {
        const raw = localStorage.getItem('ledgers');
        if (!raw || raw === '[]') return [];
      }
    }

    // 2. Candidate storage keys (prefer canonical dataset keys first)
    const candidateKeys: string[] = [];
    if (collectionName === 'arrival_entries') {
      candidateKeys.push('arrival_entry_data_v4');
    } else if (collectionName === 'arrival_sheets') {
      candidateKeys.push('arrival_entry_sheets_v4');
    } else if (collectionName === 'stakeholders') {
      candidateKeys.push('stakeholders_v2');
    } else if (collectionName === 'product_inventory') {
      candidateKeys.push('product_inventory');
    } else if (collectionName === 'placed_orders') {
      candidateKeys.push('placed_orders');
    } else if (collectionName === 'procurement_requests') {
      candidateKeys.push('procurement_requests');
    } else if (collectionName === 'ledgers') {
      candidateKeys.push('ledgers');
    }
    candidateKeys.push(`firestore_cache_${collectionName}`);
    candidateKeys.push(collectionName);

    for (const key of candidateKeys) {
      const raw = localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          if (collectionName === 'placed_orders') {
            const isWiped = localStorage.getItem('cleared_placed_orders') === 'true' || localStorage.getItem('placed_orders_cleared_all') === 'true';
            if (isWiped && parsed.length === 0) return [];
            const delRaw = localStorage.getItem('deleted_placed_order_ids');
            if (delRaw) {
              const delSet = new Set(JSON.parse(delRaw).map((id: string) => String(id).trim().toLowerCase().replace(/^#/, '')));
              return parsed.filter((item: any) => item && item.id && !delSet.has(String(item.id).trim().toLowerCase().replace(/^#/, '')));
            }
          } else if (collectionName === 'arrival_sheets') {
            const delSheetRaw = localStorage.getItem('deleted_arrival_sheet_ids');
            if (delSheetRaw) {
              try {
                const delSet = new Set<string>();
                JSON.parse(delSheetRaw).forEach((id: string) => {
                  const s = String(id).trim().toLowerCase();
                  if (s) {
                    delSet.add(s);
                    const noPrefix = s.replace(/^sheet-/, '');
                    delSet.add(noPrefix);
                    delSet.add(`sheet-${noPrefix.replace(/[^a-z0-9]/g, '-')}`);
                    delSet.add(noPrefix.replace(/-/g, ' '));
                  }
                });
                return parsed.filter((item: any) => {
                  if (!item) return false;
                  const sId = String(item.id || '').trim().toLowerCase();
                  const sName = String(item.name || '').trim().toLowerCase();
                  const noPrefix = sId.replace(/^sheet-/, '');
                  const sSlug = `sheet-${sName.replace(/[^a-z0-9]/g, '-')}`;
                  const unslugged = noPrefix.replace(/-/g, ' ');
                  return !delSet.has(sId) && !delSet.has(sName) && !delSet.has(sSlug) && !delSet.has(noPrefix) && !delSet.has(unslugged);
                });
              } catch (e) {}
            }
          } else if (collectionName === 'arrival_entries') {
            const delRaw = localStorage.getItem('deleted_arrival_entry_ids');
            const delSheetRaw = localStorage.getItem('deleted_arrival_sheet_ids');
            const delSet = new Set<string>();
            const delSheetSet = new Set<string>();
            if (delRaw) {
              try {
                JSON.parse(delRaw).forEach((id: string) => {
                  const s = String(id).trim().toLowerCase().replace(/^#/, '');
                  if (s) delSet.add(s);
                });
              } catch (e) {}
            }
            if (delSheetRaw) {
              try {
                JSON.parse(delSheetRaw).forEach((id: string) => {
                  const s = String(id).trim().toLowerCase();
                  if (s) {
                    delSheetSet.add(s);
                    const noPrefix = s.replace(/^sheet-/, '');
                    delSheetSet.add(noPrefix);
                    delSheetSet.add(`sheet-${noPrefix.replace(/[^a-z0-9]/g, '-')}`);
                    delSheetSet.add(noPrefix.replace(/-/g, ' '));
                  }
                });
              } catch (e) {}
            }
            return parsed.filter((item: any) => {
              if (!item) return false;
              const rId = item.id ? String(item.id).trim().toLowerCase().replace(/^#/, '') : '';
              const rBill = item.billNo ? String(item.billNo).trim().toLowerCase().replace(/^(bill[-.\s]*|bil[-.\s]*|tc[-.\s]*)/i, '') : '';
              const rPo = String(item.purchaseOrderNo || item.mainPoNo || '').trim().toLowerCase().replace(/^#/, '');
              const rParty = String(item.partyName || item.buyer || '').trim().toLowerCase();
              const rSub = String(item.subOrderId || '').trim().toLowerCase();
              const sId = String(item.sheetId || '').trim().toLowerCase();
              const sName = String(item.sheetName || '').trim().toLowerCase();

              if (sId && delSheetSet.has(sId)) return false;
              if (sName && delSheetSet.has(sName)) return false;
              if (rId && delSet.has(rId)) return false;
              if (rBill && delSet.has(rBill)) return false;
              if (rSub && delSet.has(rSub)) return false;
              if (rPo && rBill && delSet.has(`${rPo}_${rBill}`)) return false;
              if (rPo && rParty && delSet.has(`${rPo}_${rParty}`)) return false;
              if (rPo && rSub && delSet.has(`${rPo}_${rSub}`)) return false;
              if (rBill && rSub && delSet.has(`${rBill}_${rSub}`)) return false;
              return true;
            });
          }
          return parsed;
        }
        if (collectionName === 'stakeholders' && parsed && typeof parsed === 'object') {
          const flat: any[] = [];
          if (Array.isArray(parsed.suppliers)) {
            flat.push(...parsed.suppliers.map((s: any) => ({ ...s, type: 'suppliers' })));
          }
          if (Array.isArray(parsed.buyers)) {
            flat.push(...parsed.buyers.map((b: any) => ({ ...b, type: 'buyers' })));
          }
          if (flat.length > 0) return flat;
        }
      }
    }
  } catch (e) {}
  return null;
}

export const PUBLIC_READ_COLLECTIONS = new Set([
  'store_catalog',
  'store_config',
  'broadcast_notifications',
]);

let missingFirebaseSessionNotifiedForRole: string | null = null;

export interface FirebaseAuthReadinessResult {
  authenticated: boolean;
  uid: string | null;
  role: ReturnType<typeof getCurrentCallerRole>;
  expiredOrMissingFirebaseAuth: boolean;
}

export function resetFirebaseSessionNoticeState(): void {
  missingFirebaseSessionNotifiedForRole = null;
}

/**
 * Awaits Firebase Auth persistence hydration and returns whether an authenticated
 * Firebase user is currently available before protected Firestore reads/listeners start.
 */
export async function waitForAuthenticatedFirebaseUser(maxWaitMs = 2500): Promise<FirebaseAuthReadinessResult> {
  try {
    if (!auth.currentUser && typeof auth.authStateReady === 'function') {
      await Promise.race([
        auth.authStateReady(),
        new Promise((resolve) => setTimeout(resolve, maxWaitMs)),
      ]).catch(() => {});
    }
  } catch {}

  const role = getCurrentCallerRole();
  const uid = auth.currentUser?.uid || null;
  const authenticated = Boolean(uid);
  const expiredOrMissingFirebaseAuth = Boolean(!authenticated && role);

  if (expiredOrMissingFirebaseAuth && typeof window !== 'undefined' && missingFirebaseSessionNotifiedForRole !== role) {
    missingFirebaseSessionNotifiedForRole = role || 'unknown';
    window.dispatchEvent(new CustomEvent('firebase-session-missing', { detail: { role } }));
  } else if (authenticated) {
    missingFirebaseSessionNotifiedForRole = null;
  }

  return {
    authenticated,
    uid,
    role,
    expiredOrMissingFirebaseAuth,
  };
}

export function classifyFirestoreError(err: any): {
  kind: 'permission_denied' | 'blocked_or_unavailable' | 'offline' | 'other';
  message: string;
} {
  const code = String(err?.code || '').toLowerCase();
  const msg = String(err?.message || err || '');
  const lower = msg.toLowerCase();

  if (code === 'permission-denied' || lower.includes('missing or insufficient permissions')) {
    return { kind: 'permission_denied', message: msg };
  }
  if (lower.includes('err_blocked_by_client') || lower.includes('failed to fetch')) {
    return {
      kind: 'blocked_or_unavailable',
      message: 'Firestore real-time channel was blocked by browser privacy shields/extensions (ERR_BLOCKED_BY_CLIENT). Disable Shields/ad-blocker for firestore.googleapis.com if live sync is impacted.',
    };
  }
  if (code === 'unavailable' || lower.includes('client is offline') || lower.includes('transport errored')) {
    return { kind: 'offline', message: msg };
  }
  return { kind: 'other', message: msg };
}

// Legacy alias kept for internal callers
async function waitForFirebaseAuthIfSessionPresent(): Promise<void> {
  await waitForAuthenticatedFirebaseUser(1500);
}

// Fetch collection docs scoped by caller ownership for Buyers/Merchants so Firestore Rules never reject unscoped scans
async function getScopedCollectionSnapshots(collectionName: string, fromServer = false): Promise<any[]> {
  const callerRole = getCurrentCallerRole();
  const uid = auth.currentUser?.uid || (typeof window !== 'undefined' ? localStorage.getItem('userId') : null);
  // Buyers must NEVER query placed_orders directly (grouped POs contain sibling buyer data);
  // Buyer My Orders reads exclusively through GET /api/buyer/my-orders.
  if (callerRole === 'merchant' && collectionName === 'placed_orders') {
    return [];
  }
  const merchantOwnerCollections = ['orders', 'procurement_requests', 'buyer_registration_requests'];

  if (callerRole === 'merchant' && merchantOwnerCollections.includes(collectionName)) {
    if (!auth.currentUser) return [];
    const queries = [
      getDocs(query(collection(db, collectionName), where('buyerId', '==', auth.currentUser.uid))).catch(() => null),
      getDocs(query(collection(db, collectionName), where('userId', '==', auth.currentUser.uid))).catch(() => null),
    ];
    if (auth.currentUser.emailVerified && auth.currentUser.email) {
      queries.push(
        getDocs(query(collection(db, collectionName), where('buyerEmail', '==', auth.currentUser.email))).catch(() => null),
        getDocs(query(collection(db, collectionName), where('email', '==', auth.currentUser.email))).catch(() => null)
      );
    }
    const snaps = await Promise.all(queries);
    const docs: any[] = [];
    snaps.forEach((s) => {
      if (s && Array.isArray(s.docs)) docs.push(...s.docs);
    });
    return docs;
  }

  if (callerRole === 'merchant' && collectionName === 'stakeholders') {
    if (!uid && !auth.currentUser?.uid) return [];
    const targetId = auth.currentUser?.uid || uid;
    const snap = await getDoc(doc(db, 'stakeholders', String(targetId))).catch(() => null);
    return snap && snap.exists() ? [snap] : [];
  }

  const read = fromServer ? getDocsFromServer : getDocs;
  const querySnapshot = await read(collection(db, collectionName));
  return querySnapshot.docs;
}

// Background fresh fetch & sync worker
async function fetchAndSyncFreshCollection(collectionName: string, fromServer = false): Promise<any[]> {
  const queryKey = fromServer ? `${collectionName}:server` : collectionName;
  const inFlight = inFlightQueries.get(queryKey);
  if (inFlight) {
    perfRecordFirestoreOp({
      collection: collectionName,
      op: 'getCollectionDocs',
      outcome: 'deduped_inflight',
      docCount: 0,
      durationMs: 0,
      forceFresh: false,
    });
    return inFlight;
  }

  const startedAt = perfStart();
  const queryPromise = (async () => {
    try {
      const fbAuth = await waitForAuthenticatedFirebaseUser();
      if (!PUBLIC_READ_COLLECTIONS.has(collectionName) && !fbAuth.authenticated) {
        perfRecordFirestoreOp({
          collection: collectionName,
          op: 'getCollectionDocs',
          outcome: 'skipped',
          docCount: 0,
          durationMs: perfEnd(`firestore:${collectionName}`, startedAt, { reason: 'unauthenticated' }),
          forceFresh: false,
        });
        return [];
      }
      const rawDocs = await getScopedCollectionSnapshots(collectionName, fromServer);
      const itemsMap = new Map<string, any>();

      rawDocs.forEach((docSnap) => {
        const docData = safeDocument(collectionName, docSnap.data());
        const rawId = docSnap.id.replace(/^#/, '');
        const canonicalKey = rawId.toLowerCase();

        const item = { id: rawId, ...docData };
        if (item.id && typeof item.id === 'string') {
          item.id = item.id.replace(/^#/, '');
        }

        // If already encountered, prefer un-prefixed canonical ID over '#'-prefixed
        if (!itemsMap.has(canonicalKey) || !docSnap.id.startsWith('#')) {
          itemsMap.set(canonicalKey, item);
        }
      });

      let items = Array.from(itemsMap.values());
      if (typeof window !== 'undefined') {
        if (collectionName === 'placed_orders') {
          if (items.length > 0) {
            try {
              localStorage.removeItem('cleared_placed_orders');
              localStorage.removeItem('placed_orders_cleared_all');
            } catch (e) {}
          }
          const delRaw = localStorage.getItem('deleted_placed_order_ids');
          if (delRaw) {
            try {
              const delSet = new Set(JSON.parse(delRaw).map((id: string) => String(id).trim().toLowerCase().replace(/^#/, '')));
              items = items.filter((item: any) => item && item.id && !delSet.has(String(item.id).trim().toLowerCase().replace(/^#/, '')));
            } catch {}
          }
        } else if (collectionName === 'procurement_requests') {
          const delProcRaw = localStorage.getItem('deleted_procurement_ids');
          const delPlacedRaw = localStorage.getItem('deleted_placed_order_ids');
          const delSet = new Set<string>();
          if (delProcRaw) {
            try { JSON.parse(delProcRaw).forEach((id: string) => delSet.add(String(id).trim().toLowerCase().replace(/^#/, ''))); } catch {}
          }
          if (delPlacedRaw) {
            try { JSON.parse(delPlacedRaw).forEach((id: string) => delSet.add(String(id).trim().toLowerCase().replace(/^#/, ''))); } catch {}
          }
          if (delSet.size > 0) {
            items = items.filter((item: any) => item && item.id && !delSet.has(String(item.id).trim().toLowerCase().replace(/^#/, '')));
          }
        } else if (collectionName === 'arrival_sheets') {
          const delSheetRaw = localStorage.getItem('deleted_arrival_sheet_ids');
          if (delSheetRaw) {
            try {
              const delSet = new Set(JSON.parse(delSheetRaw).map((id: string) => String(id).trim().toLowerCase()));
              items = items.filter((item: any) => {
                if (!item) return false;
                const sId = String(item.id || '').trim().toLowerCase();
                const sName = String(item.name || '').trim().toLowerCase();
                return !delSet.has(sId) && !delSet.has(sName);
              });
            } catch (e) {}
          }
        }
      }
      collectionCache.set(collectionName, { data: items, timestamp: Date.now() });
      perfRecordFirestoreOp({
        collection: collectionName,
        op: 'getCollectionDocs',
        outcome: 'network',
        docCount: items.length,
        durationMs: perfEnd(`firestore:${collectionName}`, startedAt, { docCount: items.length }),
        forceFresh: false,
      });

      // The catalog view persists its formatted snapshot after a server-confirmed read.
      if (typeof window !== 'undefined' && !fromServer) {
        ensureSessionCacheOwner();
        try {
          if (collectionName === 'placed_orders') {
            if (items.length > 0) {
              localStorage.setItem('placed_orders', JSON.stringify(items));
            }
          } else if (collectionName === 'ledgers') {
            localStorage.setItem('ledgers', JSON.stringify(items));
          } else if (collectionName === 'procurement_requests') {
            localStorage.setItem('procurement_requests', JSON.stringify(items));
          } else if (collectionName === 'product_inventory') {
            localStorage.setItem('product_inventory', JSON.stringify(items));
          } else {
            localStorage.setItem(`firestore_cache_${collectionName}`, JSON.stringify(items));
          }

          // When stakeholders are fetched from Firestore, seamlessly merge into stakeholders_v2 so all devices stay in sync
          if (collectionName === 'stakeholders' && items.length > 0) {
            try {
              const rawV2 = localStorage.getItem('stakeholders_v2');
              const v2 = rawV2 ? JSON.parse(rawV2) : { buyers: [], suppliers: [], employees: [] };
              const buyers = Array.isArray(v2.buyers) ? [...v2.buyers] : [];
              const suppliers = Array.isArray(v2.suppliers) ? [...v2.suppliers] : [];
              const employees = Array.isArray(v2.employees) ? [...v2.employees] : [];

              items.forEach((item: any) => {
                if (!item || !item.name) return;
                const type = String(item.type || item.category || '').toLowerCase();
                const idUpper = String(item.id || '').toUpperCase();
                if (type === 'suppliers' || idUpper.startsWith('SUP')) {
                  const idx = suppliers.findIndex((s: any) => (item.id && s.id === item.id) || (s.name && s.name.trim().toLowerCase() === item.name.trim().toLowerCase()));
                  if (idx !== -1) suppliers[idx] = { ...suppliers[idx], ...item };
                  else suppliers.push(item);
                } else if (type === 'employees' || idUpper.startsWith('EMP')) {
                  const idx = employees.findIndex((e: any) => (item.id && e.id === item.id) || (item.username && e.username && e.username.trim().toLowerCase() === item.username.trim().toLowerCase()));
                  if (idx !== -1) employees[idx] = { ...employees[idx], ...item };
                  else employees.push(item);
                } else {
                  // Buyer
                  const idx = buyers.findIndex((b: any) => (item.id && b.id === item.id) || (b.name && b.name.trim().toLowerCase() === item.name.trim().toLowerCase()));
                  if (idx !== -1) buyers[idx] = { ...buyers[idx], ...item };
                  else buyers.push(item);
                }
              });

              localStorage.setItem('stakeholders_v2', JSON.stringify({ buyers, suppliers, employees }));
              window.dispatchEvent(new CustomEvent('stakeholders-updated', { detail: { category: 'all', count: items.length } }));
            } catch (mergeErr) {
              console.warn("Error auto-merging cloud stakeholders into local storage:", mergeErr);
            }
          }
        } catch (e) {}

        // Global event dispatch so views can update reactively without freezing
        window.dispatchEvent(new CustomEvent('collection-synced', {
          detail: { collectionName, count: items.length }
        }));
      }

      return items;
    } catch (error: any) {
      console.warn(`Firestore getCollectionDocs notice for ${collectionName}:`, error?.message || error);
      if (fromServer) throw error;
      if (typeof window !== 'undefined') {
        const localData = getLocalBackup(collectionName);
        if (localData) {
          collectionCache.set(collectionName, { data: localData, timestamp: Date.now() - (CACHE_TTL_MS - 5000) });
          return localData;
        }
      }
      return [];
    } finally {
      inFlightQueries.delete(queryKey);
    }
  })();

  inFlightQueries.set(queryKey, queryPromise);
  return queryPromise;
}

// Helper: Get all documents from a collection with SWR (Stale-While-Revalidate) instant rendering & strict role boundary
export async function getCollectionDocs(collectionName: string, forceFresh = false): Promise<any[]> {
  const callerRole = getCurrentCallerRole();

  // Strict data isolation:
  // 1. Merchants cannot query corporate financial ledgers, patti, pending loadings, arrival entries, or stakeholder lists
  if (callerRole === 'merchant') {
    const forbiddenForMerchant = ['ledgers', 'patti', 'pending_loadings', 'arrival_entries', 'stakeholders', 'users'];
    if (forbiddenForMerchant.includes(collectionName)) {
      console.warn(`[Security Guard] Blocked unauthorized merchant query to collection: ${collectionName}`);
      return [];
    }
  }

  // 2. Operations Staff cannot query corporate financial ledgers or patti
  if (callerRole === 'employee') {
    const forbiddenForEmployee = ['ledgers', 'patti', 'users'];
    if (forbiddenForEmployee.includes(collectionName)) {
      console.warn(`[Security Guard] Blocked unauthorized staff query to collection: ${collectionName}`);
      return [];
    }
  }

  // Fast path 1: Fresh in-memory cached data
  if (!forceFresh) {
    const cached = collectionCache.get(collectionName);
    if (cached && (Date.now() - cached.timestamp < CACHE_TTL_MS)) {
      perfRecordFirestoreOp({
        collection: collectionName,
        op: 'getCollectionDocs',
        outcome: 'hit_memory',
        docCount: cached.data.length,
        durationMs: 0,
        forceFresh: false,
      });
      return cached.data;
    }

    // Fast path 2 (SWR): Instant LocalStorage Hydration for cold start & page refreshes (0ms delay)
    const localData = getLocalBackup(collectionName);
    if (localData && localData.length > 0) {
      // Seed in-memory cache temporarily
      collectionCache.set(collectionName, { data: localData, timestamp: Date.now() });
      perfRecordFirestoreOp({
        collection: collectionName,
        op: 'getCollectionDocs',
        outcome: 'hit_local',
        docCount: localData.length,
        durationMs: 0,
        forceFresh: false,
      });

      // Silently revalidate fresh Firestore data in background
      fetchAndSyncFreshCollection(collectionName).catch(err => {
        console.warn(`Background revalidation notice for ${collectionName}:`, err?.message || err);
      });

      return localData;
    }

    // Deduplicate in-flight queries
    const inFlight = inFlightQueries.get(collectionName);
    if (inFlight) {
      return inFlight;
    }
  } else {
    perfRecordFirestoreOp({
      collection: collectionName,
      op: 'getCollectionDocs',
      outcome: 'skipped',
      docCount: 0,
      durationMs: 0,
      forceFresh: true,
    });
  }

  // If forceFresh or no local data exists, await fresh fetch directly
  return fetchAndSyncFreshCollection(collectionName);
}

// Helper: Set/Write a specific document by ID with strict role isolation
export async function setCollectionDoc(collectionName: string, docId: string, data: any): Promise<boolean> {
  const callerRole = getCurrentCallerRole();

  if (callerRole === 'merchant') {
    const forbiddenForMerchant = ['ledgers', 'patti', 'pending_loadings', 'arrival_entries', 'product_inventory', 'users'];
    if (forbiddenForMerchant.includes(collectionName)) {
      console.warn(`[Security Guard] Blocked unauthorized merchant write to collection: ${collectionName}`);
      return false;
    }
    if (collectionName === 'stakeholders') {
      const myUid = auth.currentUser?.uid || localStorage.getItem('userId');
      const cleanId = String(docId).replace(/^#/, '');
      if (myUid && cleanId !== myUid) {
        console.warn(`[Security Guard] Merchant blocked from writing to foreign stakeholder document: ${docId}`);
        return false;
      }
    }
  }

  if (callerRole === 'employee') {
    const forbiddenForEmployee = ['ledgers', 'patti', 'users'];
    if (forbiddenForEmployee.includes(collectionName)) {
      console.warn(`[Security Guard] Blocked unauthorized staff write to collection: ${collectionName}`);
      return false;
    }
  }

  try {
    const fbAuth = await waitForAuthenticatedFirebaseUser();
    if (!PUBLIC_READ_COLLECTIONS.has(collectionName) && !fbAuth.authenticated) {
      return false;
    }
    const rawId = String(docId).trim().replace(/^#/, '');
    const cleanData = JSON.parse(JSON.stringify(safeDocument(collectionName, data)));
    if (cleanData && typeof cleanData === 'object' && cleanData.id) {
      cleanData.id = String(cleanData.id).trim().replace(/^#/, '');
    }
    
    // Write ONLY canonical rawId (Do NOT write duplicate '#id' document!)
    if (collectionName === 'product_inventory' && callerRole === 'admin') {
      // Stock edits can suspend an existing listing, never publish or reprice one.
      await runTransaction(db, async tx => {
        const ref = doc(db, 'store_catalog', rawId);
        const listing = await tx.get(ref);
        tx.set(doc(db, collectionName, rawId), cleanData, { merge: true });
        if (listing.exists()) {
          const status = cleanData.status === 'Discontinued' ? 'Hidden'
            : cleanData.status === 'Restocking' && listing.get('status') === 'Active'
              ? 'Restocking' : listing.get('status');
          tx.update(ref, { status, name: cleanData.name ?? listing.get('name'),
            supplier: cleanData.supplier ?? listing.get('supplier') });
        }
      });
    } else {
      await setDoc(doc(db, collectionName, rawId), cleanData, { merge: true });
    }

    // Clean up any legacy duplicate '#rawId' document in Firestore
    deleteDoc(doc(db, collectionName, `#${rawId}`)).catch(() => {});
    invalidateCollectionCache(collectionName);
    return true;
  } catch (error) {
    console.warn(`Firestore setDoc warning for ${collectionName}/${docId}:`, error);
    throw error;
  }
}

// Reserve both current and legacy IDs in the same transaction as the creation.
export async function createOfflinePlacedOrder(order: Record<string, any>) {
  if (!/^OFF-PO-[A-Z0-9-]+$/.test(order.id) || !order.isOfflineOrder) throw new Error('Invalid offline order.');
  const ref = doc(db, 'placed_orders', order.id);
  const legacy = doc(db, 'placed_orders', '#' + order.id);
  await runTransaction(db, async tx => {
    if ((await tx.get(ref)).exists() || (await tx.get(legacy)).exists()) {
      throw new Error('This PO reference already exists. Please place the order again.');
    }
    tx.set(ref, JSON.parse(JSON.stringify(order)));
  });
  invalidateCollectionCache('placed_orders');
}

// Helper: Run an atomic Firestore transaction on a placed_orders document
export async function runPlacedOrderTransaction<T = any>(
  orderId: string,
  updateFn: (currentDoc: any) => { updateFields?: Record<string, any>; shouldAbort?: boolean; abortReason?: string; result?: T } | null | undefined
): Promise<{ aborted: boolean; abortReason?: string; data?: any; result?: T } | null> {
  const rawId = String(orderId).trim().replace(/^#/, '');
  const docRef = doc(db, 'placed_orders', rawId);

  try {
    const outcome = await runTransaction(db, async (transaction) => {
      const snap = await transaction.get(docRef);
      if (!snap.exists()) {
        console.warn(`[runPlacedOrderTransaction] Document placed_orders/${rawId} does not exist in Firestore`);
        return null;
      }
      const currentData = snap.data() || {};
      const res = updateFn(currentData);
      if (!res || res.shouldAbort) {
        if (res?.abortReason) {
          console.warn(`[runPlacedOrderTransaction] Aborted for ${rawId}: ${res.abortReason}`);
        }
        return { aborted: true, abortReason: res?.abortReason, data: currentData, result: res?.result };
      }

      const cleanUpdate = JSON.parse(JSON.stringify(res.updateFields || {}));
      if (cleanUpdate && typeof cleanUpdate === 'object' && cleanUpdate.id) {
        cleanUpdate.id = String(cleanUpdate.id).trim().replace(/^#/, '');
      }

      transaction.set(docRef, cleanUpdate, { merge: true });
      return { aborted: false, data: { ...currentData, ...cleanUpdate }, result: res.result };
    });

    deleteDoc(doc(db, 'placed_orders', `#${rawId}`)).catch(() => {});
    invalidateCollectionCache('placed_orders');
    return outcome;
  } catch (error) {
    console.warn(`[runPlacedOrderTransaction] Transaction failed for placed_orders/${rawId}:`, error);
    throw error;
  }
}

// Helper: Real-time listener on a collection
export function subscribeCollectionDocs(collectionName: string, callback: (docs: any[]) => void): () => void {
  try {
    const callerRole = getCurrentCallerRole();
    const uid = auth.currentUser?.uid;
    const merchantScoped = ['placed_orders', 'orders', 'procurement_requests', 'buyer_registration_requests'];
    const targetRef =
      callerRole === 'merchant' && merchantScoped.includes(collectionName)
        ? (uid ? query(collection(db, collectionName), where('buyerId', '==', uid)) : null)
        : collection(db, collectionName);

    if (!targetRef) {
      return () => {};
    }

    return onSnapshot(targetRef, (snapshot) => {
      const docs = snapshot.docs.map(d => {
        const rawId = d.id.replace(/^#/, '');
        return { id: rawId, ...safeDocument(collectionName, d.data()) };
      });
      callback(docs);
    }, (err) => {
      console.warn(`Firestore snapshot listener notice on ${collectionName}:`, err);
    });
  } catch (e) {
    console.warn(`Failed to attach snapshot listener to ${collectionName}:`, e);
    return () => {};
  }
}

// Helper: Add a document with auto-generated ID
export async function addCollectionDoc(collectionName: string, data: any): Promise<any> {
  const callerRole = getCurrentCallerRole();
  if (callerRole === 'merchant') {
    const forbiddenForMerchant = ['ledgers', 'patti', 'pending_loadings', 'arrival_entries', 'product_inventory', 'users'];
    if (forbiddenForMerchant.includes(collectionName)) {
      console.warn(`[Security Guard] Blocked unauthorized merchant addDoc to collection: ${collectionName}`);
      return { id: `denied-${Date.now()}` };
    }
  }
  if (callerRole === 'employee') {
    const forbiddenForEmployee = ['ledgers', 'patti', 'users'];
    if (forbiddenForEmployee.includes(collectionName)) {
      console.warn(`[Security Guard] Blocked unauthorized staff addDoc to collection: ${collectionName}`);
      return { id: `denied-${Date.now()}` };
    }
  }

  try {
    const cleanData = JSON.parse(JSON.stringify(data));
    const docRef = await addDoc(collection(db, collectionName), cleanData);
    invalidateCollectionCache(collectionName);
    return { id: docRef.id, ...data };
  } catch (error) {
    console.warn(`Firestore addDoc warning for ${collectionName}:`, error);
    return { id: `local-${Date.now()}`, ...data };
  }
}

// Helper: Delete a document with strict role boundary and deterministic multi-key cleanup
export async function deleteCollectionDoc(collectionName: string, docId: string): Promise<void> {
  const callerRole = getCurrentCallerRole();
  if (callerRole === 'merchant') {
    console.warn(`[Security Guard] Merchant forbidden from deleting document in: ${collectionName}/${docId}`);
    return;
  }
  if (callerRole === 'employee') {
    const forbiddenForEmployee = ['ledgers', 'patti', 'users', 'placed_orders'];
    if (forbiddenForEmployee.includes(collectionName)) {
      console.warn(`[Security Guard] Staff blocked from deleting document in: ${collectionName}/${docId}`);
      return;
    }
  }

  const rawId = String(docId).trim().replace(/^#/, '');
  const hashedId = `#${rawId}`;
  const targets = Array.from(new Set([docId, rawId, hashedId].filter(Boolean)));

  try {
    if (collectionName === 'product_inventory' && callerRole === 'admin') {
      const batch = writeBatch(db);
      targets.forEach(id => batch.delete(doc(db, collectionName, id)));
      batch.delete(doc(db, 'store_catalog', rawId));
      await batch.commit();
      invalidateCollectionCache(collectionName);
      return;
    }
    const results = await Promise.allSettled(
      targets.map(id => deleteDoc(doc(db, collectionName, id)))
    );
    const failure = results.find(r => r.status === 'rejected');
    if (failure && failure.status === 'rejected') {
      console.error(`Firestore deleteCollectionDoc failure for ${collectionName}/${docId}:`, failure.reason);
      throw failure.reason;
    }
    invalidateCollectionCache(collectionName);
  } catch (error) {
    console.warn(`Firestore deleteCollectionDoc notice for ${collectionName}/${docId}:`, error);
    throw error;
  }
}

// Helper: Thoroughly clear all Firestore collections and LocalStorage for arrival entry, payments, orders, and ledgers
export async function clearAllFirestoreAndLocalData(): Promise<void> {
  const collectionsToClear = [
    'arrival_entries',
    'placed_orders',
    'procurement_requests',
    'ledgers',
    'product_inventory',
    'patti_history',
    'stakeholders_v2',
    'stakeholders',
    'complaints',
    'store_catalog',
    'store_config'
  ];
  for (const colName of collectionsToClear) {
    try {
      const snapshot = await getDocs(collection(db, colName));
      const deletePromises = snapshot.docs.map(docSnap => deleteDoc(doc(db, colName, docSnap.id)));
      await Promise.all(deletePromises);
      console.log(`Cleared Firestore collection: ${colName}`);
    } catch (e) {
      console.warn(`Error clearing collection ${colName}:`, e);
    }
  }

  invalidateCollectionCache();

  if (typeof window !== 'undefined') {
    localStorage.removeItem('arrival_entry_data_v4');
    localStorage.removeItem('arrival_entry_sheets_v4');
    localStorage.removeItem('placed_orders');
    localStorage.removeItem('procurement_requests');
    localStorage.removeItem('ledgers');
    localStorage.removeItem('just_placed_order');
    localStorage.removeItem('product_inventory');
    localStorage.removeItem('stakeholders_v2');
    localStorage.removeItem('deleted_product_inventory_ids');
    localStorage.removeItem('deleted_procurement_ids');
    localStorage.removeItem('deleted_ledger_ids');
    localStorage.removeItem('deleted_stakeholder_ids');
  }
}

// Helper: Update a document
export async function updateCollectionDoc(collectionName: string, docId: string, data: any): Promise<void> {
  try {
    await updateDoc(doc(db, collectionName, docId), data);
    invalidateCollectionCache(collectionName);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `${collectionName}/${docId}`);
  }
}

// Global Sync helper to persist entire arrays in controlled batches with rate limit resilience
export async function syncCollection(collectionName: string, localData: any[]): Promise<void> {
  if (!Array.isArray(localData) || localData.length === 0) return;
  try {
    // Filter out blank or empty spacer items to prevent sending hundreds of empty network calls
    const meaningfulItems = localData.filter((item) => {
      if (!item || typeof item !== 'object') return false;
      if (collectionName === 'arrival_entries') {
        return !!(item.partyName || item.millerName || item.billNo || item.vehicleNo || item.gatePassNo || item.qty || item.netAmt || item.rate || item.itemDesc || item.buyer);
      }
      return true;
    });

    if (meaningfulItems.length === 0) return;

    // Deduplicate items by canonical rawId
    const itemMap = new Map<string, any>();
    meaningfulItems.forEach((item, idx) => {
      const rawId = item.id ? String(item.id).trim().replace(/^#/, '') : `row-${idx}`;
      const cleanItem = JSON.parse(JSON.stringify(item));
      cleanItem.id = rawId;
      itemMap.set(rawId, cleanItem);
    });

    const uniqueItems = Array.from(itemMap.values());
    const BATCH_SIZE = 150;

    for (let i = 0; i < uniqueItems.length; i += BATCH_SIZE) {
      const chunk = uniqueItems.slice(i, i + BATCH_SIZE);
      let attempts = 0;
      let committed = false;

      while (attempts < 3 && !committed) {
        try {
          const batch = writeBatch(db);
          chunk.forEach((item) => {
            const docRef = doc(db, collectionName, item.id);
            batch.set(docRef, item, { merge: true });
          });
          await batch.commit();
          committed = true;
          if (i + BATCH_SIZE < uniqueItems.length) {
            await new Promise(res => setTimeout(res, 50));
          }
        } catch (err: any) {
          attempts++;
          console.warn(`[syncCollection] ${collectionName} batch attempt ${attempts} warning:`, err?.message || err);
          if (attempts >= 3) break;
          await new Promise(res => setTimeout(res, 300 * Math.pow(2, attempts - 1)));
        }
      }
    }

    invalidateCollectionCache(collectionName);
  } catch (error) {
    console.warn(`Background sync issue for ${collectionName}:`, error);
  }
}

// Helper: Create ledger entries for placed orders automatically with permanent non-positional subOrderId links
export async function createLedgerEntriesForOrder(groupedOrder: any): Promise<void> {
  try {
    const existingLocalLedgers = JSON.parse(localStorage.getItem('ledgers') || '[]');
    const cachedCloudLedgers = collectionCache.get('ledgers')?.data || [];
    const existingMerged = [
      ...(Array.isArray(cachedCloudLedgers) ? cachedCloudLedgers : []),
      ...(Array.isArray(existingLocalLedgers) ? existingLocalLedgers : []),
    ];

    const { newEntries } = buildAutoLinkedLedgerEntriesForOrder(groupedOrder, existingMerged);
    if (newEntries.length === 0) {
      return;
    }

    // Save to Firestore 'ledgers'
    for (const entry of newEntries) {
      await setDoc(doc(db, 'ledgers', entry.id), entry);
    }

    // Also update LocalStorage as a dual-write fallback (deduplicated by id)
    const seenIds = new Set(newEntries.map((e: any) => String(e.id)));
    const filteredExisting = (Array.isArray(existingLocalLedgers) ? existingLocalLedgers : []).filter(
      (l: any) => l && !seenIds.has(String(l.id))
    );
    localStorage.setItem('ledgers', JSON.stringify([...newEntries, ...filteredExisting]));
    try {
      localStorage.removeItem('cached_operational_orders');
    } catch {}
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('ledgers-updated'));
      window.dispatchEvent(new CustomEvent('operational-orders-updated'));
      window.dispatchEvent(new Event('storage'));
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'ledgers');
  }
}

// Helper: Mark ledger entries as Arrived automatically using purchaseOrderNo
export async function markLedgerEntriesAsArrived(
  poNo: string, 
  targetOrder?: any,
  customQtys?: {[subId: string]: number}, 
  customRates?: {[subId: string]: number},
  targetSubId?: string
): Promise<void> {
  try {
    const cloudLedgers = await getCollectionDocs('ledgers').catch(() => []);
    const localLedgers = JSON.parse(localStorage.getItem('ledgers') || '[]');

    const ledgersToSave: any[] = [];
    const mergedLedgersMap = new Map<string, any>();
    localLedgers.forEach((l: any) => { if (l && l.id) mergedLedgersMap.set(l.id, l); });
    cloudLedgers.forEach((l: any) => { if (l && l.id) mergedLedgersMap.set(l.id, l); });

    const allLedgers = Array.from(mergedLedgersMap.values());
    const poLedgers = allLedgers.filter((l: any) => l.purchaseOrderNo === poNo);

    poLedgers.forEach((l: any) => {
      let originalQty = Number(l.qty) || 0;
      let originalRate = originalQty > 0 ? (Number(l.amount) / originalQty) : 4200;
      let arrivedQty = originalQty;
      let arrivedRate = originalRate;

      if (targetOrder && targetOrder.originalOrders && targetOrder.originalOrders.length > 0) {
        const matchingSub = targetOrder.originalOrders.find((sub: any, sIdx: number) => {
          const sId = sub.id || sub.subOrderId || sub.supplierSubOrderNo || sub.subOrderNo || `sub-${sIdx}`;
          const subAllIds = [sId, sub.id, sub.subOrderId, sub.supplierSubOrderNo, sub.subOrderNo, sub.buyerRequestNo, sub.orderNo].filter(Boolean);
          if (targetSubId && !subAllIds.includes(targetSubId)) {
            return false;
          }
          if (l.subOrderId) {
            return subAllIds.includes(l.subOrderId);
          }
          if (targetSubId) {
            return subAllIds.includes(targetSubId);
          }
          if (l.partyType === 'Buyer') {
            return sub.buyer === l.partyName;
          } else {
            return (sub.supplier || sub.seller || targetOrder.origin) === l.partyName && (Number(sub.qty) === Number(l.qty));
          }
        });

        // If an individual sub-order was targeted and this ledger entry does not belong to it, skip
        if (!matchingSub) {
          return;
        }

        // Only process ledger entries for sub-orders that are actually marked arrived
        const isArrived = Boolean(matchingSub.isArrived === true || matchingSub.status === 'Arrived');
        if (!isArrived) {
          return;
        }

        const subId = matchingSub.id || '';
        originalQty = parseFloat(matchingSub.qty) || parseFloat(matchingSub.totalQty) || originalQty;
        originalRate = parseFloat(matchingSub.rate) || originalRate;

        if (customQtys && customQtys[subId] !== undefined) {
          arrivedQty = customQtys[subId];
        }
        if (customRates && customRates[subId] !== undefined) {
          arrivedRate = customRates[subId];
        }
      } else if (targetOrder) {
        if (customQtys && customQtys[poNo] !== undefined) {
          arrivedQty = customQtys[poNo];
        }
        if (customRates && customRates[poNo] !== undefined) {
          arrivedRate = customRates[poNo];
        }
      }

      if (arrivedQty < originalQty && arrivedQty > 0) {
        // 1. Arrived portion
        l.status = 'Arrived';
        l.qty = arrivedQty;
        l.amount = arrivedQty * arrivedRate;

        // 2. Pending portion (balance qtl pending to be loaded)
        const pendingEntryId = `${l.id}-pending-${Math.floor(1000 + Math.random() * 9000)}`;
        const pendingEntry = {
          ...l,
          id: pendingEntryId,
          qty: originalQty - arrivedQty,
          amount: (originalQty - arrivedQty) * originalRate,
          status: 'Placed'
        };
        ledgersToSave.push(pendingEntry);
      } else {
        l.status = 'Arrived';
        l.qty = arrivedQty;
        l.amount = arrivedQty * arrivedRate;
      }

      ledgersToSave.push(l);
    });

    const cloudPromises = ledgersToSave.map((l: any) => {
      return setDoc(doc(db, 'ledgers', l.id), l);
    });
    await Promise.all(cloudPromises);

    const updatedLocalMap = new Map<string, any>();
    localLedgers.forEach((l: any) => { if (l && l.id) updatedLocalMap.set(l.id, l); });
    ledgersToSave.forEach((l: any) => {
      updatedLocalMap.set(l.id, l);
    });

    const finalLocalList = Array.from(updatedLocalMap.values());
    localStorage.setItem('ledgers', JSON.stringify(finalLocalList));
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `ledgers-update-${poNo}`);
  }
}

// Helper: Automatically create high-speed arrival entry log row when order status goes to Arrived
export async function autoCreateArrivalEntryForIncomingLog(
  orderId: string, 
  targetOrder: any,
  customQtys?: {[subId: string]: number}, 
  customRates?: {[subId: string]: number},
  customBillNo?: string | {[subId: string]: string},
  lhPerQtl?: number | {[subId: string]: number},
  targetSubId?: string
): Promise<string> {
  try {
    if (!targetOrder) return orderId;

    const normPo = String(orderId).trim().toUpperCase().replace(/^#/, '');
    const todayStr = new Date().toISOString().split('T')[0];
    const rawOrderDate = targetOrder.arrivedDate || targetOrder.arrivedAt;
    const dateStr = rawOrderDate ? (normalizeDate(rawOrderDate) || todayStr) : todayStr;
    const targetMonthYear = getMonthYearFromDate(dateStr) || getCurrentMonthYearSheetName();
    const expectedSheetId = `sheet-${targetMonthYear.toLowerCase().replace(/[^a-z0-9]/g, '-')}`;

    // Untombstone sheet if it was previously marked deleted
    removeDeletedSheetId(expectedSheetId);
    removeDeletedSheetId(targetMonthYear);

    // 1. Read local sheets and local single data
    const rawSheets = localStorage.getItem('arrival_entry_sheets_v4');
    let sheets: any[] = [];
    if (rawSheets) {
      try {
        sheets = JSON.parse(rawSheets);
      } catch (e) {
        sheets = [];
      }
    }

    if (!Array.isArray(sheets) || sheets.length === 0) {
      const localSingle = JSON.parse(localStorage.getItem('arrival_entry_data_v4') || '[]');
      sheets = [{ id: expectedSheetId, name: targetMonthYear, data: Array.isArray(localSingle) && localSingle.length > 0 ? localSingle : [] }];
    }

    // Target the specific Month+Year sheet for this arrival date
    let targetSheetIndex = sheets.findIndex(s => 
      s && (
        s.name?.toLowerCase() === targetMonthYear.toLowerCase() || 
        s.id === expectedSheetId
      )
    );

    if (targetSheetIndex === -1) {
      const newSheet = {
        id: expectedSheetId,
        name: targetMonthYear,
        data: []
      };
      sheets.push(newSheet);
      targetSheetIndex = sheets.length - 1;
    }
    
    let currentGrid: any[] = Array.isArray(sheets[targetSheetIndex]?.data) ? [...sheets[targetSheetIndex].data] : [];

    // Ensure grid has at least 30 rows
    while (currentGrid.length < 30) {
      currentGrid.push({ id: `row-empty-${Date.now()}-${currentGrid.length}`, date: dateStr });
    }

    // 2. Formulate the arrival entries to inject
    const newItemsToInject: any[] = [];

    if (targetOrder.originalOrders && targetOrder.originalOrders.length > 0) {
      targetOrder.originalOrders.forEach((sub: any, sIdx: number) => {
        const subId = sub.id || sub.supplierSubOrderNo || sub.subOrderNo || `sub-${sIdx}`;
        // If an individual sub-order was targeted, skip non-matching sub-orders
        if (targetSubId) {
          const isMatch = subId === targetSubId || 
                          sub.id === targetSubId || 
                          sub.supplierSubOrderNo === targetSubId || 
                          sub.subOrderNo === targetSubId ||
                          sub.buyerRequestNo === targetSubId ||
                          sub.orderNo === targetSubId ||
                          `sub-${sIdx}` === targetSubId;
          if (!isMatch) return;
        }

        // CRITICAL FIX: In whole-order mode, ONLY process sub-orders that are actually marked arrived!
        // Unarrived sub-orders must NEVER be auto-injected into Arrival Entry!
        const isSubMarkedArrived = Boolean(sub.isArrived === true || sub.status === 'Arrived');
        if (!targetSubId && !isSubMarkedArrived) {
          return;
        }

        const qty = (customQtys && (customQtys[subId] !== undefined || (sub.id && customQtys[sub.id] !== undefined) || (sub.supplierSubOrderNo && customQtys[sub.supplierSubOrderNo] !== undefined) || customQtys[`sub-${sIdx}`] !== undefined))
          ? (customQtys[subId] ?? customQtys[sub.id] ?? customQtys[sub.supplierSubOrderNo] ?? customQtys[`sub-${sIdx}`])
          : (parseFloat(sub.arrivedQty) || parseFloat(sub.qty) || parseFloat(sub.totalQty) || 10);
        const rate = (customRates && (customRates[subId] !== undefined || (sub.id && customRates[sub.id] !== undefined) || (sub.supplierSubOrderNo && customRates[sub.supplierSubOrderNo] !== undefined) || customRates[`sub-${sIdx}`] !== undefined))
          ? (customRates[subId] ?? customRates[sub.id] ?? customRates[sub.supplierSubOrderNo] ?? customRates[`sub-${sIdx}`])
          : (parseFloat(sub.settledRate) || parseFloat(sub.rate) || 4200);
        const amount = qty * rate;
        
        const subCustomBill = (typeof customBillNo === 'object' && customBillNo !== null)
          ? (customBillNo[subId] || (sub.id && customBillNo[sub.id]) || (sub.supplierSubOrderNo && customBillNo[sub.supplierSubOrderNo]) || customBillNo[`sub-${sIdx}`] || '')
          : (typeof customBillNo === 'string' ? customBillNo : '');
        // CRITICAL FIX: Sub-order uses its own entered bill. If empty, leave blank - NEVER auto-generate BIL-XXXX!
        const bNo = subCustomBill.trim() || (sub.actualSupplierBillNo || sub.billNo || '').trim() || '';

        const isSubExplicitlyLifted = Boolean(
          (sub.isLifted || sub.redirectedTo) &&
          sub.redirectedTo &&
          String(sub.redirectedTo).trim().toLowerCase() !== String(sub.buyer || '').trim().toLowerCase()
        );
        const partyName = isSubExplicitlyLifted 
          ? (sub.redirectedTo || sub.buyer) 
          : (sub.buyer || targetOrder.buyer || "General Merchant");
        const isLifted = isSubExplicitlyLifted;
        const originalBuyer = isSubExplicitlyLifted ? (sub.buyer || '') : '';
        const redirectedTo = isSubExplicitlyLifted ? partyName : '';

        const subMiller = sanitizeSupplierName(sub.supplier || sub.seller || targetOrder.origin || targetOrder.supplier, "DIRECT MILL");

        // Explicit user arrival action: clear any previous tombstones so this arrival row is NEVER blocked
        const normSubId = String(subId).trim().toLowerCase();
        const normBNo = bNo ? String(bNo).trim().toLowerCase() : '';
        const normParty = partyName ? String(partyName).trim().toLowerCase() : '';

        if (normSubId) removeDeletedArrivalId(normSubId);
        if (normBNo) removeDeletedArrivalId(normBNo);
        if (normPo) removeDeletedArrivalId(normPo);
        if (normPo && normBNo) removeDeletedArrivalId(`${normPo.toLowerCase()}_${normBNo}`);
        if (normPo && normParty) removeDeletedArrivalId(`${normPo.toLowerCase()}_${normParty}`);
        if (normPo && normSubId) removeDeletedArrivalId(`${normPo.toLowerCase()}_${normSubId}`);

        const subLhRate = (typeof lhPerQtl === 'object' && lhPerQtl !== null)
          ? (lhPerQtl[subId] !== undefined ? Number(lhPerQtl[subId]) : (lhPerQtl[orderId] !== undefined ? Number(lhPerQtl[orderId]) : 0))
          : (typeof lhPerQtl === 'number' ? lhPerQtl : (sub.lhPerQtl || targetOrder.lhPerQtl || 0));

        const subLh = subLhRate > 0
          ? Math.round(qty * subLhRate)
          : (parseFloat(String(sub.lh || 0)) || 0);
        const netAmt = Math.max(0, amount - subLh);

        newItemsToInject.push({
          date: dateStr,
          subOrderId: subId,
          subIndex: sIdx,
          millerName: subMiller,
          place: sub.location || targetOrder.location || "MIRYALGUDA",
          brand: sub.brand || targetOrder.brand || targetOrder.product || "1121 Sella Rice",
          partyName,
          noOfDays: 0,
          noOfDayRec: 'Not Cleared',
          area: sub.area || targetOrder.area || "4TH BLOCK",
          billNo: bNo,
          qty,
          rate,
          amount: amount.toFixed(2),
          lh: subLh > 0 ? subLh : 0,
          lhPerQtl: subLhRate || 0,
          cc: 0,
          tds: 0,
          shortage: 0,
          seller: subMiller,
          diffIn: 0,
          netAmt: netAmt.toFixed(2),
          chqAm: 0,
          chqNo: '',
          chqDt: '',
          bank: '',
          purchaseOrderNo: normPo,
          mainPoNo: normPo,
          isLifted,
          originalBuyer,
          redirectedTo,
          lastUpdated: new Date().toISOString()
        });
      });
    } else {
      const totalQty = (customQtys && customQtys[orderId] !== undefined) 
        ? customQtys[orderId] 
        : parseFloat(targetOrder.items?.match(/\d+(\.\d+)?/)?.[0] || targetOrder.totalQty || targetOrder.qty || "10");
      const rate = (customRates && customRates[orderId] !== undefined) 
        ? customRates[orderId] 
        : (parseFloat(targetOrder.rate) || 4200);
      const amount = totalQty * rate;
      
      const singleCustomBill = (typeof customBillNo === 'object' && customBillNo !== null)
        ? (customBillNo[orderId] || '')
        : (typeof customBillNo === 'string' ? customBillNo : '');
      // CRITICAL FIX: If bill is not provided, leave blank - NEVER auto-generate BIL-XXXX!
      const bNo = singleCustomBill.trim() || (targetOrder.actualSupplierBillNo || targetOrder.billNo || '').trim() || '';

      const isOrderExplicitlyLifted = Boolean(
        (targetOrder.isLifted || targetOrder.redirectedShop || targetOrder.currentShop) &&
        (targetOrder.redirectedShop || targetOrder.currentShop) &&
        String(targetOrder.redirectedShop || targetOrder.currentShop).trim().toLowerCase() !== String(targetOrder.originalBuyer || targetOrder.buyer || '').trim().toLowerCase()
      );
      const partyName = isOrderExplicitlyLifted
        ? (targetOrder.currentShop || targetOrder.redirectedShop || targetOrder.buyer)
        : (targetOrder.buyer || "General Merchant");
      const isLifted = isOrderExplicitlyLifted;
      const originalBuyer = isOrderExplicitlyLifted ? (targetOrder.originalBuyer || targetOrder.buyer || '') : '';
      const redirectedTo = isOrderExplicitlyLifted ? partyName : '';

      const orderMiller = sanitizeSupplierName(targetOrder.supplier || targetOrder.seller || targetOrder.origin, "DIRECT MILL");

      // Explicit user arrival action: clear any previous tombstones so this arrival row is NEVER blocked
      const normBNo = bNo ? String(bNo).trim().toLowerCase() : '';
      const normParty = partyName ? String(partyName).trim().toLowerCase() : '';

      if (normPo) removeDeletedArrivalId(normPo);
      if (normBNo) removeDeletedArrivalId(normBNo);
      if (normPo && normBNo) removeDeletedArrivalId(`${normPo.toLowerCase()}_${normBNo}`);
      if (normPo && normParty) removeDeletedArrivalId(`${normPo.toLowerCase()}_${normParty}`);

      const singleLhRate = (typeof lhPerQtl === 'object' && lhPerQtl !== null)
        ? (lhPerQtl[orderId] !== undefined ? Number(lhPerQtl[orderId]) : 0)
        : (typeof lhPerQtl === 'number' ? lhPerQtl : (targetOrder.lhPerQtl || 0));

      const singleLh = singleLhRate > 0
        ? Math.round(totalQty * singleLhRate)
        : (parseFloat(String(targetOrder.lh || 0)) || 0);
      const netAmt = Math.max(0, amount - singleLh);

      newItemsToInject.push({
        date: dateStr,
        millerName: orderMiller,
        place: targetOrder.location || "MIRYALGUDA",
        brand: targetOrder.product || targetOrder.brand || "1121 Sella Rice",
        partyName,
        noOfDays: 0,
        noOfDayRec: 'Not Cleared',
        area: targetOrder.area || "4TH BLOCK",
        billNo: bNo,
        qty: totalQty,
        rate,
        amount: amount.toFixed(2),
        lh: singleLh > 0 ? singleLh : 0,
        lhPerQtl: singleLhRate || 0,
        cc: 0,
        tds: 0,
        shortage: 0,
        seller: orderMiller,
        diffIn: 0,
        netAmt: netAmt.toFixed(2),
        chqAm: 0,
        chqNo: '',
        chqDt: '',
        bank: '',
        purchaseOrderNo: normPo,
        mainPoNo: normPo,
        isLifted,
        originalBuyer,
        redirectedTo,
        lastUpdated: new Date().toISOString()
      });
    }

    if (newItemsToInject.length === 0) {
      return orderId;
    }

    const firstBillNo = newItemsToInject[0]?.billNo || orderId;

    // 3. Insert or update items in currentGrid without overwriting sibling sub-orders
    const usedIndices = new Set<number>();
    const targetSheetId = sheets[targetSheetIndex]?.id || expectedSheetId;
    const targetSheetName = sheets[targetSheetIndex]?.name || targetMonthYear;

    newItemsToInject.forEach((newItem, idx) => {
      const cleanBill = newItem.billNo ? String(newItem.billNo).trim().replace(/[^a-zA-Z0-9_-]/g, '') : '';
      const subSuffix = newItem.subOrderId ? `-${newItem.subOrderId}` : `-${idx + 1}`;
      const canonicalDocId = cleanBill ? `row-${targetSheetId}-${cleanBill}${subSuffix}` : `row-${targetSheetId}-${Date.now()}${subSuffix}`;
      newItem.id = canonicalDocId;

      const targetBill = newItem.billNo ? String(newItem.billNo).trim().toUpperCase() : '';
      const targetPo = newItem.purchaseOrderNo ? String(newItem.purchaseOrderNo).trim().toUpperCase().replace(/^#/, '') : '';
      const targetMainPo = newItem.mainPoNo ? String(newItem.mainPoNo).trim().toUpperCase().replace(/^#/, '') : '';
      const targetSubId = newItem.subOrderId;
      const targetParty = newItem.partyName ? String(newItem.partyName).trim().toUpperCase() : '';

      // Look for existing row with matching billNo, or matching purchaseOrderNo + sub-order identity
      const existingIdx = currentGrid.findIndex((r: any, rIdx: number) => {
        if (!r || usedIndices.has(rIdx)) return false;

        const rBill = r.billNo ? String(r.billNo).trim().toUpperCase() : '';
        const rPo = r.purchaseOrderNo ? String(r.purchaseOrderNo).trim().toUpperCase().replace(/^#/, '') : '';
        const rParty = r.partyName ? String(r.partyName).trim().toUpperCase() : '';
        const rSubId = r.subOrderId;

        // 1. Exact non-empty Bill No match
        if (targetBill && rBill && targetBill === rBill) {
          return true;
        }

        // 2. Sub-order ID match
        if (targetSubId && rSubId && targetSubId === rSubId) {
          return true;
        }

        // 3. Purchase Order match with sub-order disambiguation
        if ((targetPo && rPo && targetPo === rPo) || (targetMainPo && rPo && targetMainPo === rPo)) {
          if (targetSubId && rSubId) {
            return targetSubId === rSubId;
          }
          if (newItem.subIndex !== undefined && r.subIndex !== undefined) {
            return newItem.subIndex === r.subIndex;
          }
          if (targetParty && rParty && targetParty === rParty) {
            return true;
          }
          // If neither has subOrderId or party info, only match if it's an unfilled placeholder
          if (!targetSubId && !rSubId && !rParty && (!r.qty || parseFloat(r.qty) === 0)) {
            return true;
          }
        }

        return false;
      });

      if (existingIdx !== -1) {
        usedIndices.add(existingIdx);
        currentGrid[existingIdx] = {
          ...currentGrid[existingIdx],
          ...newItem,
          id: canonicalDocId
        };
      } else {
        // Find first blank row that has not been claimed in this run
        let blankIdx = currentGrid.findIndex((r: any, bIdx: number) => 
          !usedIndices.has(bIdx) && (!r || (!r.purchaseOrderNo && !r.partyName && !r.millerName && (!r.qty || parseFloat(r.qty) === 0)))
        );
        if (blankIdx !== -1) {
          usedIndices.add(blankIdx);
          currentGrid[blankIdx] = { ...newItem, id: canonicalDocId };
        } else {
          usedIndices.add(currentGrid.length);
          currentGrid.push({ ...newItem, id: canonicalDocId });
        }
      }
    });

    // 4. Save back to localStorage synchronously in the correct Month+Year sheet
    sheets[targetSheetIndex] = {
      ...sheets[targetSheetIndex],
      data: currentGrid
    };
    localStorage.setItem('arrival_entry_sheets_v4', JSON.stringify(sheets));
    localStorage.setItem('arrival_entry_data_v4', JSON.stringify(currentGrid));

    // Save goto_arrival_bill so ArrivalEntry highlights it
    sessionStorage.setItem('goto_arrival_bill', firstBillNo || normPo || orderId);

    // 5. Dual-write only the newly injected items to Cloud Firestore asynchronously
    const cloudFormatted = newItemsToInject.map((row, idx) => {
      const existingId = row.id && !String(row.id).startsWith('row-empty-') ? String(row.id).replace(/^#/, '') : null;
      const cleanBill = row.billNo ? String(row.billNo).trim().replace(/[^a-zA-Z0-9_-]/g, '') : '';
      const subSuffix = row.subOrderId ? `-${row.subOrderId}` : `-${idx + 1}`;
      const docId = existingId || (cleanBill ? `row-${targetSheetId}-${cleanBill}${subSuffix}` : `row-${targetSheetId}-${Date.now()}${subSuffix}`);
      return {
        ...row,
        id: docId,
        sheetId: targetSheetId,
        sheetName: targetSheetName
      };
    });
    
    // Explicitly write each document to ensure it immediately persists in Firestore
    cloudFormatted.forEach(cf => {
      setCollectionDoc('arrival_entries', cf.id, cf).catch(e => console.error('Cloud arrival entry set error:', e));
    });
    syncCollection('arrival_entries', cloudFormatted).catch(e => console.error('Cloud arrival entry sync error:', e));

    // Register this month sheet in Firestore
    setCollectionDoc('arrival_sheets', targetSheetId, {
      id: targetSheetId,
      name: targetSheetName,
      createdAt: Date.now()
    }).catch(() => {});

    // Notify all open tabs & components immediately
    window.dispatchEvent(new CustomEvent('arrival-entry-updated', { detail: { sheetId: targetSheetId, billNo: firstBillNo || normPo || orderId } }));
    window.dispatchEvent(new Event('storage'));

    return firstBillNo;
  } catch (error) {
    console.error("Arrival Registry creation error:", error);
    return orderId;
  }
}

// Helper: Update party ledger entries when an order or vehicle is lifted / redirected to a new shop
export async function updateLedgersForLifting(
  orderId: string,
  liftingShopName: string,
  liftingBillNo: string,
  liftingRecord: any,
  selectedSubOrderIds?: string[]
): Promise<void> {
  try {
    const rawLocal = localStorage.getItem('ledgers');
    let localLedgers: any[] = rawLocal ? JSON.parse(rawLocal) : [];
    
    let updated = false;
    const normPo = String(orderId).trim().toUpperCase().replace(/^#/, '');

    const updatedLedgers = localLedgers.map((l: any) => {
      if (!l) return l;
      
      const poInLedger = String(l.purchaseOrderNo || '').trim().toUpperCase().replace(/^#/, '');
      const isMatchingPO = poInLedger === normPo || l.id?.includes(orderId);
      
      if (isMatchingPO) {
        if (l.partyType === 'Buyer') {
          updated = true;
          return {
            ...l,
            originalPartyName: l.originalPartyName || l.partyName,
            partyName: liftingShopName,
            billNo: liftingBillNo || l.billNo,
            isLifted: true,
            liftingShopName,
            notes: `LIFTED TO ${liftingShopName} (Bill #${liftingBillNo || l.billNo || 'N/A'})`
          };
        }
      }
      return l;
    });

    if (updated) {
      localStorage.setItem('ledgers', JSON.stringify(updatedLedgers));
      await syncCollection('ledgers', updatedLedgers).catch(err => console.error("Cloud ledgers sync error:", err));
    }
  } catch (err) {
    console.error("Error updating ledgers for lifting:", err);
  }
}

/**
 * Removes an arrival entry row for a specific sub-order or order from both
 * localStorage ('arrival_entry_sheets_v4', 'arrival_entry_data_v4') and Cloud Firestore ('arrival_entries').
 */
export async function removeArrivalEntryForSubOrder(
  orderId: string,
  subOrderId?: string,
  billNo?: string,
  partyName?: string
): Promise<boolean> {
  if (typeof window === 'undefined') return false;

  try {
    const normPo = String(orderId || '').trim().toUpperCase().replace(/^#/, '');
    const normSub = String(subOrderId || '').trim().toLowerCase();
    const normBill = String(billNo || '').trim().toLowerCase();
    const normParty = String(partyName || '').trim().toLowerCase();

    // 1. Clean localStorage sheets
    const rawSheets = localStorage.getItem('arrival_entry_sheets_v4');
    let sheets: any[] = [];
    if (rawSheets) {
      try { sheets = JSON.parse(rawSheets); } catch (e) { sheets = []; }
    }

    let modified = false;
    const removedDocIds: string[] = [];

    sheets.forEach((sheet: any) => {
      if (!sheet || !Array.isArray(sheet.data)) return;
      sheet.data = sheet.data.map((row: any, idx: number) => {
        if (!row) return row;
        const rPo = String(row.purchaseOrderNo || row.mainPoNo || '').trim().toUpperCase().replace(/^#/, '');
        const rSub = String(row.subOrderId || '').trim().toLowerCase();
        const rBill = String(row.billNo || '').trim().toLowerCase();
        const rParty = String(row.partyName || row.buyer || '').trim().toLowerCase();

        let match = false;
        if (normSub && rSub && normSub === rSub) {
          match = true;
        } else if (normPo && rPo && normPo === rPo) {
          if (normParty && rParty && normParty === rParty) match = true;
          else if (normBill && rBill && normBill === rBill && normParty && rParty === normParty) match = true;
        } else if (normParty && rParty && normParty === rParty && normBill && rBill && normBill === rBill) {
          match = true;
        }

        if (match) {
          modified = true;
          if (row.id) removedDocIds.push(row.id);
          // Preserve grid structure by replacing with empty row placeholder
          return { id: `row-empty-${Date.now()}-${idx}`, date: row.date || '' };
        }
        return row;
      });
    });

    if (modified) {
      localStorage.setItem('arrival_entry_sheets_v4', JSON.stringify(sheets));
      if (sheets[0]?.data) {
        localStorage.setItem('arrival_entry_data_v4', JSON.stringify(sheets[0].data));
      }
    }

    // Also clean standalone arrival_entry_data_v4
    const rawData = localStorage.getItem('arrival_entry_data_v4');
    if (rawData) {
      try {
        const grid = JSON.parse(rawData);
        if (Array.isArray(grid)) {
          let gMod = false;
          const cleanedGrid = grid.map((row: any, idx: number) => {
            if (!row) return row;
            const rPo = String(row.purchaseOrderNo || row.mainPoNo || '').trim().toUpperCase().replace(/^#/, '');
            const rSub = String(row.subOrderId || '').trim().toLowerCase();
            const rBill = String(row.billNo || '').trim().toLowerCase();
            const rParty = String(row.partyName || row.buyer || '').trim().toLowerCase();

            let match = false;
            if (normSub && rSub && normSub === rSub) match = true;
            else if (normPo && rPo && normPo === rPo && normParty && rParty === normParty) match = true;
            else if (normParty && rParty && normParty === rParty && normBill && rBill && normBill === rBill) match = true;

            if (match) {
              gMod = true;
              return { id: `row-empty-${Date.now()}-${idx}`, date: row.date || '' };
            }
            return row;
          });
          if (gMod) {
            localStorage.setItem('arrival_entry_data_v4', JSON.stringify(cleanedGrid));
          }
        }
      } catch (e) {}
    }

    // 2. Remove from Firestore 'arrival_entries' collection asynchronously
    (async () => {
      try {
        const docs = await getCollectionDocs('arrival_entries').catch(() => []);
        if (Array.isArray(docs) && docs.length > 0) {
          const deletePromises: Promise<any>[] = [];
          docs.forEach((doc: any) => {
            if (!doc || !doc.id) return;
            const dPo = String(doc.purchaseOrderNo || doc.mainPoNo || '').trim().toUpperCase().replace(/^#/, '');
            const dSub = String(doc.subOrderId || '').trim().toLowerCase();
            const dBill = String(doc.billNo || '').trim().toLowerCase();
            const dParty = String(doc.partyName || doc.buyer || '').trim().toLowerCase();

            let match = false;
            if (normSub && dSub && normSub === dSub) match = true;
            else if (normPo && dPo && normPo === dPo && normParty && dParty && normParty === dParty) match = true;
            else if (normParty && dParty && normParty === dParty && normBill && dBill && normBill === dBill) match = true;
            else if (removedDocIds.includes(doc.id)) match = true;

            if (match) {
              deletePromises.push(deleteCollectionDoc('arrival_entries', doc.id).catch(() => {}));
            }
          });
          if (deletePromises.length > 0) {
            await Promise.allSettled(deletePromises);
          }
        }
      } catch (err) {
        console.warn("Error removing cloud arrival entry:", err);
      }
    })();

    // 3. Dispatch events so other tabs and views update immediately
    window.dispatchEvent(new Event('storage'));
    window.dispatchEvent(new CustomEvent('arrival-entry-updated', { detail: { orderId, subOrderId, billNo, partyName } }));

    return true;
  } catch (error) {
    console.error("Failed to remove arrival entry:", error);
    return false;
  }
}


