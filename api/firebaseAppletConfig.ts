import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import {
  PRODUCTION_FIREBASE_API_KEY,
  PRODUCTION_FIREBASE_AUTH_DOMAIN,
  PRODUCTION_FIREBASE_PROJECT_ID,
  isPreviewEnvironment,
  resolvePreviewFirebaseConfigFromEnv,
  validateStagingFirebaseConfigForPreview,
  type FirebaseClientOrServerConfig,
} from "../src/utils/previewIsolation.js";

export type FirebaseAppletConfig = FirebaseClientOrServerConfig;

export const EXPECTED_FIREBASE_PROJECT_ID = PRODUCTION_FIREBASE_PROJECT_ID;

/**
 * Verified non-sensitive public client web configuration for tejascanavssingstore.
 * Client configuration contains standard web application credentials, never service account private keys.
 */
export const DEFAULT_CONFIG: Readonly<FirebaseAppletConfig> = Object.freeze({
  projectId: PRODUCTION_FIREBASE_PROJECT_ID,
  appId: "1:1063501578322:web:03bec37f537e6303ad9f8b",
  apiKey: PRODUCTION_FIREBASE_API_KEY,
  authDomain: PRODUCTION_FIREBASE_AUTH_DOMAIN,
  firestoreDatabaseId: "(default)",
  storageBucket: "tejascanavssingstore.firebasestorage.app",
  messagingSenderId: "1063501578322",
  measurementId: "G-DZFNV0HYN5",
});

/**
 * Validates that a Firebase configuration object is well-formed, contains all required fields,
 * and matches the strictly intended project (tejascanavssingstore).
 * Fails clearly if any required value is missing or inconsistent.
 */
export function validateFirebaseConfig(
  config: FirebaseAppletConfig,
  sourceLabel = "configuration"
): FirebaseAppletConfig {
  if (!config || typeof config !== "object") {
    throw new Error(`[Firebase Config Error] ${sourceLabel} is null, undefined, or not an object.`);
  }

  const requiredFields: (keyof FirebaseAppletConfig)[] = ["projectId", "appId", "apiKey", "authDomain"];
  for (const field of requiredFields) {
    const val = config[field];
    if (!val || typeof val !== "string" || !val.trim()) {
      throw new Error(`[Firebase Config Error] ${sourceLabel} is missing required non-empty field: "${field}".`);
    }
  }

  if (config.projectId !== EXPECTED_FIREBASE_PROJECT_ID) {
    throw new Error(
      `[Firebase Config Error] Security mismatch in ${sourceLabel}: expected projectId "${EXPECTED_FIREBASE_PROJECT_ID}", but received "${config.projectId}". Unintended project selection is strictly blocked.`
    );
  }

  return config;
}

export function resolveBackendFirebaseConfig(
  env: Record<string, any> = process.env
): FirebaseAppletConfig {
  if (isPreviewEnvironment(env)) {
    // Preview strictly refuses firebase-applet-config.json and DEFAULT_CONFIG ("tejascanavssingstore").
    return resolvePreviewFirebaseConfigFromEnv(env);
  }
  return validateStagingOrProdConfigFromDisk(env);
}

let previewInitError: string | null = null;

function validateStagingOrProdConfigFromDisk(_env?: Record<string, any>): FirebaseAppletConfig {
  let loadedConfig: FirebaseAppletConfig | null = null;
  let configSource = "DEFAULT_CONFIG";

  try {
    let currentDir = "";
    try {
      if (typeof import.meta !== "undefined" && import.meta.url) {
        currentDir = path.dirname(fileURLToPath(import.meta.url));
      }
    } catch {}

    const candidatePaths = [
      currentDir ? path.join(currentDir, "../firebase-applet-config.json") : "",
      path.join(process.cwd(), "firebase-applet-config.json"),
      path.join(process.cwd(), "tejascanvassingone-main", "firebase-applet-config.json"),
      "/var/task/firebase-applet-config.json",
    ].filter(Boolean);

    for (const p of candidatePaths) {
      if (fs.existsSync(p)) {
        const raw = fs.readFileSync(p, "utf-8");
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") {
          configSource = `file:${p}`;
          // Merge with defaults and validate strictly
          loadedConfig = validateFirebaseConfig({ ...DEFAULT_CONFIG, ...parsed }, configSource);
          break;
        }
      }
    }
  } catch (err: any) {
    // If it's an explicit validation failure (mismatch or missing field), fail immediately!
    if (err?.message?.includes("[Firebase Config Error]")) {
      throw err;
    }
    // Filesystem or JSON parse error falls through to default config
  }

  if (!loadedConfig) {
    loadedConfig = validateFirebaseConfig(DEFAULT_CONFIG, configSource);
  }

  return loadedConfig;
}

function loadFirebaseConfig(): FirebaseAppletConfig {
  if (isPreviewEnvironment(process.env)) {
    try {
      previewInitError = null;
      const cfg = resolvePreviewFirebaseConfigFromEnv(process.env);
      return validateStagingFirebaseConfigForPreview(cfg, "Vercel Preview backend");
    } catch (err: any) {
      previewInitError = err?.message || "[Preview Isolation Error] Preview staging Firebase configuration is missing or invalid.";
      console.error(previewInitError);
      // Fail-closed sentinel: NEVER returns tejascanavssingstore in Preview!
      return {
        projectId: "",
        appId: "",
        apiKey: "",
        authDomain: "",
        firestoreDatabaseId: "(default)",
      };
    }
  }

  return validateStagingOrProdConfigFromDisk(process.env);
}

export function getBackendPreviewIsolationStatus(
  env: Record<string, any> = process.env
): {
  isPreview: boolean;
  valid: boolean;
  projectId: string;
  error: string | null;
} {
  const isPreview = isPreviewEnvironment(env);
  if (!isPreview) {
    return {
      isPreview: false,
      valid: true,
      projectId: firebaseConfig.projectId || EXPECTED_FIREBASE_PROJECT_ID,
      error: null,
    };
  }
  try {
    const resolved = resolvePreviewFirebaseConfigFromEnv(env);
    return {
      isPreview: true,
      valid: true,
      projectId: resolved.projectId,
      error: null,
    };
  } catch (err: any) {
    return {
      isPreview: true,
      valid: false,
      projectId: "",
      error: err?.message || previewInitError || "Preview staging Firebase config invalid.",
    };
  }
}

export const firebaseConfig: FirebaseAppletConfig = loadFirebaseConfig();
export default firebaseConfig;
