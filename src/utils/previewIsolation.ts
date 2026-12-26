export interface FirebaseClientOrServerConfig {
  projectId: string;
  appId: string;
  apiKey: string;
  authDomain: string;
  firestoreDatabaseId?: string;
  storageBucket?: string;
  messagingSenderId?: string;
  measurementId?: string;
  [key: string]: any;
}

export const PRODUCTION_FIREBASE_PROJECT_ID = 'tejascanavssingstore';
export const PRODUCTION_FIREBASE_AUTH_DOMAIN = 'tejascanavssingstore.firebaseapp.com';
export const PRODUCTION_FIREBASE_API_KEY = 'AIzaSyCrSNFnMxwSFIMQamZaNmwy1yWVqBU42l4';

const BLOCKED_PRODUCTION_PROJECT_IDS = new Set([
  'tejascanavssingstore',
  'tejas-canvassing',
]);

const RESERVED_PRODUCTION_EMAILS = new Set([
  'nani@tejasc.in',
  'tejasadinarayan@gmail.com',
  'tejascanvassing@gmail.com',
  'tejasadinarayan@riceaggregator.com',
  'admin@riceaggregator.com',
]);

const SAFE_SYNTHETIC_EMAIL_DOMAINS = [
  'example.com',
  'example.org',
  'example.net',
  'test.invalid',
  'preview.invalid',
  'localhost',
];

function readEnvStr(env: Record<string, any> | undefined, keys: string[]): string {
  if (!env) return '';
  for (const k of keys) {
    const raw = env[k];
    if (typeof raw === 'string' && raw.trim().length > 0) {
      return raw.trim();
    }
  }
  return '';
}

/**
 * Returns true strictly when running inside Vercel Preview or explicit Preview isolation verification.
 */
export function isPreviewEnvironment(
  env: Record<string, any> | undefined = typeof process !== 'undefined' ? process.env : undefined
): boolean {
  if (!env) return false;
  return (
    env.TEJAS_STAGE === 'staging' ||
    String(env.VERCEL_ENV || '').trim().toLowerCase() === 'preview' ||
    String(env.VITE_VERCEL_ENV || '').trim().toLowerCase() === 'preview' ||
    String(env.FORCE_PREVIEW_ISOLATION || '').trim().toLowerCase() === 'true'
  );
}

/**
 * Returns true whenever live Gmail/SMTP/Meta WhatsApp external transmission MUST be prevented.
 * Always enforced on Vercel Preview and cannot be disabled by client request headers/flags.
 */
export function isNotificationDryRunMode(
  env: Record<string, any> | undefined = typeof process !== 'undefined' ? process.env : undefined
): boolean {
  if (!env) return false;
  // A separate staging project may deliver only to explicitly approved recipients.
  // Vercel Preview and forced isolation always win, even if staging is misconfigured.
  if (env.TEJAS_STAGE === 'staging') {
    if (isPreviewEnvironment({ ...env, TEJAS_STAGE: '' })) return true;
    if (env.STAGING_LIVE_DELIVERY !== 'approved' || env.NOTIFICATION_DRY_RUN !== 'false' ||
        env.FIREBASE_AUTH_EMULATOR_HOST || env.FIRESTORE_EMULATOR_HOST) return true;
    try {
      const config = resolvePreviewFirebaseConfigFromEnv(env);
      return !env.STAGING_PROJECT_ID || config.projectId !== env.STAGING_PROJECT_ID;
    } catch {
      return true;
    }
  }
  if (isPreviewEnvironment(env)) return true;
  return String(env.NOTIFICATION_DRY_RUN || '').trim().toLowerCase() === 'true';
}

/**
 * Validates that a Preview staging Firebase configuration is complete and strictly
 * isolated from Production ("tejascanavssingstore"). Fails closed if invalid.
 */
export function validateStagingFirebaseConfigForPreview(
  config: Partial<FirebaseClientOrServerConfig> | null | undefined,
  sourceLabel = 'Preview environment'
): FirebaseClientOrServerConfig {
  if (!config || typeof config !== 'object') {
    throw new Error(
      `[Preview Isolation Error] ${sourceLabel} Firebase configuration object is missing.`
    );
  }

  const projectId = String(config.projectId || '').trim();
  const appId = String(config.appId || '').trim();
  const apiKey = String(config.apiKey || '').trim();
  const authDomain = String(config.authDomain || '').trim();

  const missing: string[] = [];
  if (!projectId) missing.push('PREVIEW_FIREBASE_PROJECT_ID');
  if (!appId) missing.push('PREVIEW_FIREBASE_APP_ID');
  if (!apiKey) missing.push('PREVIEW_FIREBASE_API_KEY');
  if (!authDomain) missing.push('PREVIEW_FIREBASE_AUTH_DOMAIN');

  if (missing.length > 0) {
    throw new Error(
      `[Preview Isolation Error] ${sourceLabel} requires explicit staging Firebase configuration. Missing: ${missing.join(', ')}. Production fallback is blocked in Preview.`
    );
  }

  if (BLOCKED_PRODUCTION_PROJECT_IDS.has(projectId.toLowerCase())) {
    throw new Error(
      `[Preview Isolation Error] Preview environment cannot target production Firebase project "${projectId}". Configure a dedicated staging Firebase project.`
    );
  }

  if (authDomain.toLowerCase().includes('tejascanavssingstore')) {
    throw new Error(
      `[Preview Isolation Error] Preview authDomain "${authDomain}" points to Production. Configure an isolated staging authDomain.`
    );
  }

  if (apiKey === PRODUCTION_FIREBASE_API_KEY) {
    throw new Error(
      `[Preview Isolation Error] Preview environment cannot reuse the Production Firebase web API key.`
    );
  }

  return {
    ...config,
    projectId,
    appId,
    apiKey,
    authDomain,
    firestoreDatabaseId: String(config.firestoreDatabaseId || '(default)').trim() || '(default)',
    storageBucket: String(config.storageBucket || '').trim(),
    messagingSenderId: String(config.messagingSenderId || '').trim(),
    measurementId: String(config.measurementId || '').trim(),
  };
}

/**
 * Extracts and validates Preview staging Firebase configuration from environment variables.
 * Rejects any leaked Production projectId, authDomain, or API key on either PREVIEW_* or VITE_PREVIEW_* keys.
 */
export function resolvePreviewFirebaseConfigFromEnv(
  env: Record<string, any> | undefined,
  options?: { preferVitePrefix?: boolean }
): FirebaseClientOrServerConfig {
  // Check both backend and Vite prefixes for accidental Production references or split-brain mismatch
  const backendProjectId = readEnvStr(env, ['PREVIEW_FIREBASE_PROJECT_ID']);
  const viteProjectId = readEnvStr(env, ['VITE_PREVIEW_FIREBASE_PROJECT_ID']);
  const allProjectIds = [backendProjectId, viteProjectId].filter(Boolean);
  for (const pid of allProjectIds) {
    if (BLOCKED_PRODUCTION_PROJECT_IDS.has(pid.toLowerCase())) {
      throw new Error(
        `[Preview Isolation Error] Preview environment cannot target production Firebase project "${pid}". Configure a dedicated staging Firebase project.`
      );
    }
  }
  if (backendProjectId && viteProjectId && backendProjectId !== viteProjectId) {
    throw new Error(
      `[Preview Isolation Error] Frontend (VITE_PREVIEW_FIREBASE_PROJECT_ID="${viteProjectId}") and backend (PREVIEW_FIREBASE_PROJECT_ID="${backendProjectId}") must target the same staging Firebase project.`
    );
  }

  const allAuthDomains = [
    readEnvStr(env, ['PREVIEW_FIREBASE_AUTH_DOMAIN']),
    readEnvStr(env, ['VITE_PREVIEW_FIREBASE_AUTH_DOMAIN']),
  ].filter(Boolean);
  for (const domain of allAuthDomains) {
    if (domain.toLowerCase().includes('tejascanavssingstore')) {
      throw new Error(
        `[Preview Isolation Error] Preview authDomain "${domain}" points to Production. Configure an isolated staging authDomain.`
      );
    }
  }

  const allApiKeys = [
    readEnvStr(env, ['PREVIEW_FIREBASE_API_KEY']),
    readEnvStr(env, ['VITE_PREVIEW_FIREBASE_API_KEY']),
  ].filter(Boolean);
  for (const key of allApiKeys) {
    if (key === PRODUCTION_FIREBASE_API_KEY) {
      throw new Error(
        `[Preview Isolation Error] Preview environment cannot reuse the Production Firebase web API key.`
      );
    }
  }

  const orderKeys = (suffix: string) =>
    options?.preferVitePrefix
      ? [`VITE_PREVIEW_FIREBASE_${suffix}`, `PREVIEW_FIREBASE_${suffix}`]
      : [`PREVIEW_FIREBASE_${suffix}`, `VITE_PREVIEW_FIREBASE_${suffix}`];

  const candidate: Partial<FirebaseClientOrServerConfig> = {
    projectId: readEnvStr(env, orderKeys('PROJECT_ID')),
    appId: readEnvStr(env, orderKeys('APP_ID')),
    apiKey: readEnvStr(env, orderKeys('API_KEY')),
    authDomain: readEnvStr(env, orderKeys('AUTH_DOMAIN')),
    firestoreDatabaseId: readEnvStr(env, orderKeys('FIRESTORE_DATABASE_ID')) || '(default)',
    storageBucket: readEnvStr(env, orderKeys('STORAGE_BUCKET')),
    messagingSenderId: readEnvStr(env, orderKeys('MESSAGING_SENDER_ID')),
    measurementId: readEnvStr(env, orderKeys('MEASUREMENT_ID')),
  };

  return validateStagingFirebaseConfigForPreview(candidate, 'Vercel Preview');
}

/**
 * Guards Preview test flows against sending/logging real customer phone numbers or supplier emails.
 * In Production or test environments (non-Preview), passes cleanly.
 */
export function validatePreviewRecipient(
  channel: 'email' | 'whatsapp',
  recipient: string,
  env: Record<string, any> | undefined = typeof process !== 'undefined' ? process.env : undefined
): { allowed: boolean; code?: string; reason?: string } {
  if (!isPreviewEnvironment(env)) {
    return { allowed: true };
  }

  if (env?.TEJAS_STAGE === 'staging') {
    const input = String(recipient || '');
    const email = channel === 'email';
    const valid = email ? /^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(input) : /^(?:\+?91)?[6-9]\d{9}$/.test(input);
    const value = email ? input.toLowerCase() : '91' + input.slice(-10);
    const list = String(email ? env.STAGING_ALLOWED_EMAILS || '' : env.STAGING_ALLOWED_PHONES || '')
      .split(',').map(item => item.trim().toLowerCase());
    if (!valid || /[\r\n]/.test(input) || !list.includes(value)) {
      return { allowed: false, code: 'STAGING_RECIPIENT_BLOCKED', reason: 'Recipient is not approved for staging.' };
    }
    return { allowed: true };
  }
  const raw = String(recipient || '').trim();
  if (!raw) {
    return { allowed: true };
  }

  if (channel === 'email') {
    const emailLower = raw.toLowerCase();
    const allowList = readEnvStr(env, ['PREVIEW_ALLOWED_TEST_EMAILS'])
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (allowList.includes(emailLower)) {
      return { allowed: true };
    }

    if (RESERVED_PRODUCTION_EMAILS.has(emailLower)) {
      return {
        allowed: false,
        code: 'PREVIEW_REAL_RECIPIENT_BLOCKED',
        reason: `Preview isolation policy blocked production email address "${emailLower}". Use a synthetic test email (@example.com or *.invalid).`,
      };
    }

    const atIdx = emailLower.lastIndexOf('@');
    const domain = atIdx !== -1 ? emailLower.slice(atIdx + 1) : '';
    const extraDomains = readEnvStr(env, ['PREVIEW_ALLOWED_EMAIL_DOMAINS'])
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);

    const isSyntheticDomain =
      SAFE_SYNTHETIC_EMAIL_DOMAINS.includes(domain) ||
      extraDomains.includes(domain) ||
      domain.endsWith('.test') ||
      domain.endsWith('.invalid');

    if (!isSyntheticDomain) {
      return {
        allowed: false,
        code: 'PREVIEW_REAL_RECIPIENT_BLOCKED',
        reason: `Preview isolation policy blocked real external email domain "${domain || raw}". Use synthetic test addresses (@example.com, *.test, *.invalid) or PREVIEW_ALLOWED_TEST_EMAILS.`,
      };
    }

    return { allowed: true };
  }

  // WhatsApp recipient validation in Preview
  const digits = raw.replace(/[^0-9]/g, '');
  const normalized12 =
    digits.length === 10
      ? `91${digits}`
      : digits.length === 12 && digits.startsWith('91')
        ? digits
        : digits;

  const allowedPhones = readEnvStr(env, ['PREVIEW_ALLOWED_TEST_PHONES'])
    .split(',')
    .map((p) => p.replace(/[^0-9]/g, ''))
    .filter(Boolean)
    .map((p) => (p.length === 10 ? `91${p}` : p));

  if (allowedPhones.includes(normalized12)) {
    return { allowed: true };
  }

  // Reserved synthetic Indian test number blocks for safe Preview QA
  const isReservedSyntheticPhone = /^91(?:999990\d{4}|900000\d{4}|800000\d{4}|000000\d{4})$/.test(
    normalized12
  );
  if (!isReservedSyntheticPhone) {
    return {
      allowed: false,
      code: 'PREVIEW_REAL_RECIPIENT_BLOCKED',
      reason: `Preview isolation policy blocked real customer phone number in Preview environment. Use synthetic test numbers (999990xxxx / 900000xxxx / 800000xxxx) or PREVIEW_ALLOWED_TEST_PHONES.`,
    };
  }

  return { allowed: true };
}
