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
  const nodeEnv = typeof process !== 'undefined' ? process.env : undefined;
  const effectiveEnv = envOverride || { ...(nodeEnv || {}), ...(metaEnv || {}) };

  if (isPreviewEnvironment(effectiveEnv)) {
    return resolvePreviewFirebaseConfigFromEnv(effectiveEnv, { preferVitePrefix: true });
  }

  return { ...PRODUCTION_FRONTEND_FIREBASE_CONFIG };
}

export const firebaseConfig: FirebaseAppletConfig = resolveFrontendFirebaseConfig();

export default firebaseConfig;
