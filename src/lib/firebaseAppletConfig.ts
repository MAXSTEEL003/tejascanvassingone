import {
  PRODUCTION_FIREBASE_API_KEY,
  PRODUCTION_FIREBASE_AUTH_DOMAIN,
  PRODUCTION_FIREBASE_PROJECT_ID,
  isPreviewEnvironment,
  resolvePreviewFirebaseConfigFromEnv,
  type FirebaseClientOrServerConfig,
} from '../utils/previewIsolation';

export type FirebaseAppletConfig = FirebaseClientOrServerConfig;

export const PRODUCTION_FRONTEND_FIREBASE_CONFIG: Readonly<FirebaseAppletConfig> = Object.freeze({
  projectId: PRODUCTION_FIREBASE_PROJECT_ID,
  appId: '1:1063501578322:web:03bec37f537e6303ad9f8b',
  apiKey: PRODUCTION_FIREBASE_API_KEY,
  authDomain: PRODUCTION_FIREBASE_AUTH_DOMAIN,
  firestoreDatabaseId: '(default)',
  storageBucket: 'tejascanavssingstore.firebasestorage.app',
  messagingSenderId: '1063501578322',
  measurementId: 'G-DZFNV0HYN5',
});

/**
 * Resolves frontend Firebase configuration based on runtime environment.
 * - Production / standard dev: defaults safely to Production ("tejascanavssingstore").
 * - Vercel Preview: strictly requires explicit VITE_PREVIEW_FIREBASE_* staging config and FAILS CLOSED
 *   if missing or targeting Production ("tejascanavssingstore").
 */
export function resolveFrontendFirebaseConfig(envOverride?: Record<string, any>): FirebaseAppletConfig {
  const metaEnv =
    typeof import.meta !== 'undefined' && (import.meta as any).env
      ? (import.meta as any).env
      : undefined;
  const staticViteEnv: Record<string, string> = {};
  const assignIfNonEmpty = (key: string, val: unknown) => {
    if (typeof val === 'string' && val.trim()) {
      staticViteEnv[key] = val.trim();
    }
  };
  try {
    // Literal import.meta.env.* expressions so Vite statically replaces Preview staging web config in browser bundles
    // @ts-ignore
    assignIfNonEmpty('VERCEL_ENV', import.meta.env.VERCEL_ENV);
    // @ts-ignore
    assignIfNonEmpty('VITE_VERCEL_ENV', import.meta.env.VITE_VERCEL_ENV);
    // @ts-ignore
    assignIfNonEmpty('FORCE_PREVIEW_ISOLATION', import.meta.env.FORCE_PREVIEW_ISOLATION);
    // @ts-ignore
    assignIfNonEmpty('VITE_PREVIEW_FIREBASE_PROJECT_ID', import.meta.env.VITE_PREVIEW_FIREBASE_PROJECT_ID);
    // @ts-ignore
    assignIfNonEmpty('VITE_PREVIEW_FIREBASE_APP_ID', import.meta.env.VITE_PREVIEW_FIREBASE_APP_ID);
    // @ts-ignore
    assignIfNonEmpty('VITE_PREVIEW_FIREBASE_API_KEY', import.meta.env.VITE_PREVIEW_FIREBASE_API_KEY);
    // @ts-ignore
    assignIfNonEmpty('VITE_PREVIEW_FIREBASE_AUTH_DOMAIN', import.meta.env.VITE_PREVIEW_FIREBASE_AUTH_DOMAIN);
    // @ts-ignore
    assignIfNonEmpty('VITE_PREVIEW_FIREBASE_FIRESTORE_DATABASE_ID', import.meta.env.VITE_PREVIEW_FIREBASE_FIRESTORE_DATABASE_ID);
    // @ts-ignore
    assignIfNonEmpty('VITE_PREVIEW_FIREBASE_STORAGE_BUCKET', import.meta.env.VITE_PREVIEW_FIREBASE_STORAGE_BUCKET);
    // @ts-ignore
    assignIfNonEmpty('VITE_PREVIEW_FIREBASE_MESSAGING_SENDER_ID', import.meta.env.VITE_PREVIEW_FIREBASE_MESSAGING_SENDER_ID);
    // @ts-ignore
    assignIfNonEmpty('VITE_PREVIEW_FIREBASE_MEASUREMENT_ID', import.meta.env.VITE_PREVIEW_FIREBASE_MEASUREMENT_ID);
  } catch {}

  const nodeEnv = typeof process !== 'undefined' ? process.env : undefined;
  const effectiveEnv = envOverride || { ...(nodeEnv || {}), ...(metaEnv || {}), ...staticViteEnv };

  if (isPreviewEnvironment(effectiveEnv)) {
    return resolvePreviewFirebaseConfigFromEnv(effectiveEnv, { preferVitePrefix: true });
  }

  return { ...PRODUCTION_FRONTEND_FIREBASE_CONFIG };
}

export const firebaseConfig: FirebaseAppletConfig = resolveFrontendFirebaseConfig();

export default firebaseConfig;

// In browser bundles process.env is absent. Use the already validated Vite project.
export const isIsolatedFirebaseProject = firebaseConfig.projectId !== PRODUCTION_FIREBASE_PROJECT_ID;
