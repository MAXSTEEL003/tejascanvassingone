import { reserveManualDispatch } from '../backend/manualDispatch.js';
import { matchesSecret, savePartnerSecret } from '../backend/partnerCredentials.js';
import { activeStaff, staffBlocked, findStaff, changeStaff, type StaffRecord } from '../backend/staffStore.js';
import { recordOfflineReceipt } from '../backend/offlineReceipts.js';
import { isOfflinePlacedOrder } from '../src/utils/offlineOrderPolicy.js';
import express from "express";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";
import {
  getStoredOAuthCredentials,
  saveOAuthCredentials,
  isGmailOAuthConfigured,
  getAuthorizationUrl,
  exchangeCodeForTokens,
  sendEmailViaGmailApi,
  checkMailboxBounces,
  testGmailApiConnection,
} from "../backend/gmailOAuthService.js";
import {
  getTrackingRecord,
  getAllTrackingRecords,
  isOrderAlreadySent,
  queueEmailJob,
  updateTrackingStatus,
  recordAcknowledgement,
  recordEmailOpen,
  generateAcknowledgementToken,
  verifyAcknowledgementToken,
} from "../backend/poEmailTrackingStore.js";
import {
  syncPoToSupplierPortal,
  buildSupplierPortalPayload,
} from "../backend/supplierPortalService.js";
import {
  getSyncRecord,
  getAllSyncRecords,
} from "../backend/supplierPortalSyncStore.js";
import {
  processSupplierUpdateWebhook,
  syncAcceptedOrdersFromAppB,
} from "../backend/millerUpdatesService.js";
import {
  getAllMillerUpdates,
  getUnreadUpdatesCount,
  markUpdateAsRead,
  markAllUpdatesAsRead,
  removeTestUpdates,
  clearAllMillerUpdates,
} from "../backend/millerUpdatesStore.js";
import {
  verifyFirebaseIdToken,
  getFirebaseAdminApp,
  mintFirebaseCustomToken,
} from "../backend/firebaseTokenVerifier.js";
import { checkout, CheckoutConflict, InvalidCheckout } from '../backend/storeCheckout.js';
import { getFirestore as getAdminFirestore } from "firebase-admin/firestore";
import { getAuth as getAdminAuth } from "firebase-admin/auth";
import {
  executeServerLegacyLinkRepair,
  executeServerOrderCorrection,
  fetchServerOrderEditLogs,
  fetchServerPoLedgerLinkageReport,
} from "../backend/placedOrderCorrectionHandler.js";
import { handleBuyerMyOrdersRequest } from "../src/server/buyerMyOrdersHandler.js";
import { TC_COMPANY_LOGO_BASE64 } from "../backend/logoBase64.js";
import { getBackendPreviewIsolationStatus } from "../backend/firebaseAppletConfig.js";
import {
  isNotificationDryRunMode,
  isPreviewEnvironment,
  validatePreviewRecipient,
} from "../src/utils/previewIsolation.js";
import {
  DurableStorageUnavailableError,
  NotificationReliabilityService,
  classifyProviderOutcomeError,
  getDefaultNotificationAdapter,
  validateIndianMobileForWhatsApp,
  verifyDurableStorageStatus,
  type EmailDispatchJobPayload,
  type EmailProviderSendResult,
  type NotificationActor,
  type NotificationChannel,
  type WhatsAppDispatchJobPayload,
  type WhatsAppProviderSendResult,
} from "../src/server/notificationReliabilityService.js";

const currentDir = typeof __dirname !== "undefined" ? __dirname : process.cwd();
const isVercel = Boolean(process.env.VERCEL || process.env.NOW_REGION || process.env.AWS_LAMBDA_FUNCTION_NAME);

// Local environment: Load ONLY the inner project's .env file (never parent ../.env).
// In Vercel Production, environment variables injected by Vercel are authoritative and never overridden.
const projectRoot = fs.existsSync(path.join(process.cwd(), "package.json")) && fs.existsSync(path.join(process.cwd(), "server.ts"))
  ? process.cwd()
  : fs.existsSync(path.join(currentDir, "package.json"))
    ? currentDir
    : path.join(process.cwd(), "tejascanvassingone-main");

const projectEnv = path.join(projectRoot, ".env");
if (!isVercel && fs.existsSync(projectEnv)) {
  dotenv.config({ path: projectEnv, override: true });
}
const envCandidates = !isVercel && fs.existsSync(projectEnv) ? [projectEnv] : [];

/* ==========================================================================
   SECTION 1: AUTHENTICATION & CREDENTIAL MANAGEMENT
   ========================================================================== */
// Secret key for cryptographic HMAC-SHA256 session signatures
// Never accept a repository-wide signing key. Unconfigured local sessions expire on restart.
const configuredSigningSecret = process.env.AUTH_SECRET?.trim() || process.env.JWT_SECRET?.trim();
const SERVER_AUTH_SECRET = configuredSigningSecret || crypto.randomBytes(48).toString("hex");

// Default admin configuration (can be overridden via environment variables)
const DEFAULT_ADMIN_USER = (process.env.ADMIN_USERNAME || "tejasadinarayan").toLowerCase();
const DEFAULT_ADMIN_PASS = process.env.ADMIN_PASSWORD || crypto.randomBytes(48).toString("hex");

// Helper: Secure password hashing using PBKDF2
export function hashPassword(password: string, salt?: string): { hash: string; salt: string } {
  const generatedSalt = salt || crypto.randomBytes(16).toString("hex");
  const hash = crypto.pbkdf2Sync(password, generatedSalt, 10000, 64, "sha256").toString("hex");
  return { hash, salt: generatedSalt };
}

// Helper: Timing-safe password verification
export function verifyPassword(password: string, expectedHash: string, salt: string): boolean {
  try {
    const computedHash = crypto.pbkdf2Sync(password, salt, 10000, 64, "sha256").toString("hex");
    const a = Buffer.from(computedHash, "hex");
    const b = Buffer.from(expectedHash, "hex");
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

// Pre-compute admin PBKDF2 hash (supports secure environment-injected hash or password)
const envAdminHash = process.env.ADMIN_PASSWORD_HASH;
const envAdminSalt = process.env.ADMIN_PASSWORD_SALT || "tejas_admin_salt_1977";
const adminSalt = envAdminSalt;
const adminPasswordRecord = envAdminHash
  ? { hash: envAdminHash, salt: envAdminSalt }
  : hashPassword(DEFAULT_ADMIN_PASS, adminSalt);

// In-memory & disk-persisted store for staff & employee credentials
type EmployeeCredential = StaffRecord;
function durableStaffEnabled() {
  return process.env.STAFF_STORE === "firestore" || (process.env.NODE_ENV !== "test" && (isVercel || process.env.NODE_ENV === "production"));
}
function staffDb() {
  const admin = getFirebaseAdminApp();
  if (!admin) throw new Error("Staff storage unavailable");
  return getAdminFirestore(admin);
}

const employeeStore = new Map<string, EmployeeCredential>();

// File persistence paths
const DATA_DIR = path.join(process.cwd(), "data");
const EMP_CREDS_FILE = path.join(DATA_DIR, "employee_credentials.json");

function ensureDataDir() {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
  } catch { }
}

function savePersistedEmployees() {
  if (process.env.NODE_ENV === "test") return;
  try {
    ensureDataDir();
    const list = Array.from(employeeStore.values()).map(e => {
      const { plainPassword, ...sanitized } = e as any;
      return sanitized;
    });
    fs.writeFileSync(EMP_CREDS_FILE, JSON.stringify(list, null, 2), "utf-8");
  } catch (e) {
    console.warn("Could not save persisted employee credentials to disk:", e);
  }
}

function loadPersistedEmployees() {
  if (process.env.NODE_ENV === "test") return;
  try {
    ensureDataDir();
    if (fs.existsSync(EMP_CREDS_FILE)) {
      const data = JSON.parse(fs.readFileSync(EMP_CREDS_FILE, "utf-8"));
      if (Array.isArray(data)) {
        data.forEach((c: any) => {
          if (c && c.username) {
            const { plainPassword, ...sanitized } = c;
            employeeStore.set(c.username.toLowerCase(), sanitized);
          }
        });
      }
    }
  } catch (e) {
    console.warn("Could not load persisted employee credentials from disk:", e);
  }
}

// Pre-seed default employee accounts with hashed passwords (never store plaintext)
function seedDefaultEmployees() {
  const defaults = [
    { id: "EMP-01", name: "Operations Employee", username: "employee", pass: process.env.EMPLOYEE_PASSWORD || "", role: "Operations Staff", email: "employee@tejasc.in" },
    { id: "EMP-02", name: "Senior Operations Staff", username: "employee1", pass: process.env.EMPLOYEE1_PASSWORD || "", role: "Operations Staff", email: "employee1@tejasc.in" },
    { id: "EMP-03", name: "Sortex Quality Officer", username: "sortex", pass: process.env.SORTEX_PASSWORD || "", role: "Quality Officer", email: "sortex@tejasc.in" }
  ];

  defaults.forEach(d => {
    if (!d.pass) return;
    const { hash, salt } = hashPassword(d.pass);
    employeeStore.set(d.username.toLowerCase(), {
      id: d.id,
      name: d.name,
      username: d.username.toLowerCase(),
      email: d.email,
      role: d.role,
      passwordHash: hash,
      salt: salt,
      updatedAt: new Date().toISOString()
    });
  });

  // Also load any custom employees saved to disk
  if (!durableStaffEnabled()) loadPersistedEmployees();
}

seedDefaultEmployees();

// Cryptographic JWT Implementation (No external library dependency, purely Node crypto)
// Rotate ADMIN_SESSION_EPOCH on every instance to invalidate password sessions
// independently of password changes. Never put the password hash in a claim.
function adminSessionVersion() {
  return crypto.createHmac("sha256", SERVER_AUTH_SECRET)
    .update(JSON.stringify(["admin-session-v1", adminPasswordRecord.hash, adminSalt, process.env.ADMIN_SESSION_EPOCH ?? ""]))
    .digest("base64url");
}

export interface AuthTokenPayload {
  adminVersion?: string;
  sub: string;
  username: string;
  role: "admin" | "employee" | "merchant";
  staffVersion?: string;
  email: string;
  name: string;
  exp: number;
  iat: number;
}

export function createSignedToken(payload: Omit<AuthTokenPayload, "iat" | "exp">, expiresInSeconds = 7 * 24 * 60 * 60): string {
  const now = Math.floor(Date.now() / 1000);
  const fullPayload: AuthTokenPayload = {
    ...payload,
    ...(payload.role === "admin" ? { adminVersion: adminSessionVersion() } : {}),
    iat: now,
    exp: now + expiresInSeconds,
  };

  const headerStr = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payloadStr = Buffer.from(JSON.stringify(fullPayload)).toString("base64url");
  const dataToSign = `${headerStr}.${payloadStr}`;
  const signature = crypto.createHmac("sha256", SERVER_AUTH_SECRET).update(dataToSign).digest("base64url");

  return `${dataToSign}.${signature}`;
}

export function verifySignedToken(token: string): AuthTokenPayload | null {
  try {
    if (!token || typeof token !== "string") return null;
    const parts = token.split(".");
    if (parts.length !== 3) return null;

    const [headerStr, payloadStr, signature] = parts;
    const dataToSign = `${headerStr}.${payloadStr}`;
    const expectedSig = crypto.createHmac("sha256", SERVER_AUTH_SECRET).update(dataToSign).digest("base64url");

    const sigA = Buffer.from(signature);
    const sigB = Buffer.from(expectedSig);
    if (sigA.length !== sigB.length || !crypto.timingSafeEqual(sigA, sigB)) {
      return null;
    }

    const payload: AuthTokenPayload = JSON.parse(Buffer.from(payloadStr, "base64url").toString("utf8"));
    const now = Math.floor(Date.now() / 1000);
    if (payload.role === "admin" && (process.env.ADMIN_LOGIN_DISABLED === "true" ||
        payload.adminVersion !== adminSessionVersion())) return null;
    if (!Number.isSafeInteger(payload.exp) || payload.exp <= now) {
      return null; // Expired
    }

    return payload;
  } catch {
    return null;
  }
}

// Express Auth Router
export const authRouter = express.Router();

// Feature deferral gate: Miller Portal is temporarily disabled until its dedicated authentication migration completes.
// Supplier PO dispatch & App A <-> App B webhook integrations (/api/integration/*, /api/webhooks/supplier-updates) remain active.
export function isMillerPortalEnabled(): boolean {
  return String(process.env.ENABLE_MILLER_PORTAL || "").toLowerCase().trim() === "true";
}

// 1. POST /api/auth/login
authRouter.post("/login", async (req, res) => {
  try {
    const { username, password, roleHint, firebaseIdToken } = req.body ?? {};
    const cleanUser = String(username || "").trim();
    const cleanPass = String(password || "").trim();
    const cleanFbIdToken = typeof firebaseIdToken === "string" ? firebaseIdToken.trim() : "";

    if (roleHint === "miller" && !isMillerPortalEnabled()) {
      return res.status(503).json({
        success: false,
        code: "MILLER_PORTAL_DISABLED",
        error: "Miller Portal is temporarily disabled for security maintenance. Main portal operations remain active.",
      });
    }

    if (!cleanUser || (!cleanPass && !(roleHint === "merchant" && cleanFbIdToken))) {
      return res.status(400).json({ success: false, error: "Username and password are required." });
    }

    const lowerUser = cleanUser.toLowerCase();

    // Valid admin identifiers
    const validAdminUsers = [
      DEFAULT_ADMIN_USER,
      "tejasadinarayan",
      "admin",
      "admintejas",
      "admintejas1679",
      "owner",
      "adinarayan",
      "nani@tejasc.in",
      "nani"
    ];
    const isAdminUser = validAdminUsers.includes(lowerUser);
    const isAdminPass = isAdminUser && verifyPassword(cleanPass, adminPasswordRecord.hash, adminPasswordRecord.salt);

    // Check Admin Authentication
    if (roleHint === "admin" || isAdminUser) {
      if (isAdminPass && process.env.ADMIN_LOGIN_DISABLED !== "true") {
        // A process-local key would invalidate the session on another serverless instance.
        if (!configuredSigningSecret && (isVercel || process.env.NODE_ENV === "production")) {
          console.error("Admin login requires a shared AUTH_SECRET or JWT_SECRET");
          return res.status(503).json({success:false, code:"ADMIN_SESSION_UNAVAILABLE",
            error:"Administrator session signing is unavailable. Contact the site administrator."});
        }
        // A private record also lets operators suspend the account immediately.
        if (durableStaffEnabled()) {
          try {
            const db = staffDb();
            const ref = db.doc("private_access/admin-tejas-01");
            const allowed = await db.runTransaction(async tx => {
              const control = (await tx.get(ref)).data();
              if (control?.disabled === true) return false;
              if (control?.version !== adminSessionVersion()) {
                tx.set(ref, {version: adminSessionVersion()}, {merge: true});
              }
              return true;
            });
            if (!allowed) return res.sendStatus(403);
          } catch {
            console.error("Admin login failed at session control lookup");
            return res.status(503).json({ success: false, code: "ADMIN_SESSION_UNAVAILABLE", error: "Administrator session verification unavailable." });
          }
        }
        const token = createSignedToken({
          sub: "admin-tejas-01",
          username: cleanUser || "tejasadinarayan",
          role: "admin",
          email: "nani@tejasc.in",
          name: "Tejas Adinarayan (Admin)",
        });

        const fbCustom = await mintFirebaseCustomToken("admin-tejas-01", {
          adminVersion: adminSessionVersion(),
          role: "admin",
          admin: true,
          username: cleanUser || "tejasadinarayan",
        });

        const firebaseAuthMessage =
          fbCustom.error === "firebase_admin_not_configured"
            ? "Backend Firebase Admin SDK (FIREBASE_SERVICE_ACCOUNT_KEY) is not configured on this server, so Firebase Auth custom tokens cannot be minted for username/password login. On localhost, use 'Sign in with Google' (authorized Admin email) or configure Firebase Admin / Auth Emulator."
            : fbCustom.error;

        return res.json({
          success: true,
          token,
          firebaseCustomToken: fbCustom.token || undefined,
          firebaseAuthAvailable: Boolean(fbCustom.token),
          ...(fbCustom.error ? { firebaseAuthError: fbCustom.error, firebaseAuthMessage } : {}),
          user: {
            sub: "admin-tejas-01",
            role: "admin",
            username: cleanUser || "tejasadinarayan",
            name: "Tejas Adinarayan (Admin)",
            email: "nani@tejasc.in",
          }
        });
      }

      if (roleHint === "admin" || isAdminUser) {
        return res.status(401).json({ success: false, error: "Invalid Admin Password. Access Denied." });
      }
    }

    // Check Employee Authentication
    const isEmployeeIdentifier = ["employee", "employee1", "sortex", "staff", "operations", "weighbridge"].includes(lowerUser);
    if (roleHint === "employee" || isEmployeeIdentifier) {
      // Find employee by username, email, phone, or id
      let empRecord = durableStaffEnabled() ? await findStaff(staffDb(), lowerUser) : employeeStore.get(lowerUser);
      if (!empRecord && !durableStaffEnabled()) {
        const lowerClean = cleanUser.toLowerCase();
        const digitsClean = cleanUser.replace(/\D/g, "");
        for (const record of employeeStore.values()) {
          if (
            record.username.toLowerCase() === lowerClean ||
            record.email.toLowerCase() === lowerClean ||
            record.id.toLowerCase() === lowerClean ||
            (record.phone && digitsClean.length >= 7 && record.phone.replace(/\D/g, '').includes(digitsClean))
          ) {
            empRecord = record;
            break;
          }
        }
      }

      const isRecordPass = Boolean(
        empRecord &&
        empRecord.passwordHash &&
        empRecord.salt &&
        verifyPassword(cleanPass, empRecord.passwordHash, empRecord.salt)
      );

      if (isRecordPass && empRecord) {
        const empStatus = String(empRecord.status || "").toLowerCase().trim();
        if (empRecord.disabled === true || ["disabled", "suspended", "revoked", "inactive", "blocked"].includes(empStatus)) {
          return res.status(403).json({
            success: false,
            error: "Employee account is disabled or revoked. Access Denied.",
          });
        }
        const empUid = empRecord.id || `emp-${empRecord.username || lowerUser}`;
        const displayName = empRecord.name || `${cleanUser.toUpperCase()} (Operations Staff)`;
        const displayEmail = empRecord.email || `${(empRecord.username || lowerUser)}@tejasc.in`;
        const token = createSignedToken({
          sub: empUid,
          username: empRecord.username || lowerUser,
          role: "employee",
          staffVersion: empRecord.sessionVersion,
          email: displayEmail,
          name: displayName,
        });

        const fbCustom = await mintFirebaseCustomToken(empUid, {
          role: "employee",
          staff: true,
          staffVersion: empRecord.sessionVersion,
          username: empRecord.username || lowerUser,
        });
        if (fbCustom.error === "user_disabled") {
          return res.status(403).json({
            success: false,
            error: "Employee Firebase account is disabled or revoked. Access Denied.",
          });
        }

        const firebaseAuthMessage =
          fbCustom.error === "firebase_admin_not_configured"
            ? "Backend Firebase Admin SDK (FIREBASE_SERVICE_ACCOUNT_KEY) is not configured on this server, so Firebase Auth custom tokens cannot be minted for staff login. Configure Firebase Admin credentials or Firebase Auth Emulator."
            : fbCustom.error;

        return res.json({
          success: true,
          token,
          firebaseCustomToken: fbCustom.token || undefined,
          firebaseAuthAvailable: Boolean(fbCustom.token),
          ...(fbCustom.error ? { firebaseAuthError: fbCustom.error, firebaseAuthMessage } : {}),
          user: {
            sub: empUid,
            role: "employee",
            username: empRecord.username || lowerUser,
            name: displayName,
            email: displayEmail,
          }
        });
      }

      if (roleHint === "employee" || isEmployeeIdentifier) {
        return res.status(401).json({
          success: false,
          error: "Invalid Employee credentials. Please check your assigned password."
        });
      }
    }

    // Check Merchant Authentication
    // Fail-closed: Only issue signed session credentials when either:
    // (A) Firebase Admin SDK cryptographically verifies a pre-authenticated Firebase ID token
    //     for a non-disabled Firebase Buyer account, OR
    // (B) A registered active Buyer in Firestore `stakeholders` matches an Admin-assigned password.
    // Nonexistent or unverified merchant identities MUST be rejected with HTTP 401.
    let resolvedEmail = cleanUser;
    let resolvedName = cleanUser.includes("@") ? cleanUser.split("@")[0].toUpperCase() : cleanUser.toUpperCase();
    let merchantSub = "";
    let firebaseCustomToken: string | undefined;
    let merchantVerified = false;

    const isPhone = /^[0-9+\s-]{8,15}$/.test(cleanUser);
    const cleanDigits = cleanUser.replace(/\D/g, "");
    if (isPhone) {
      resolvedEmail = `${cleanDigits}@tejasc.in`;
      resolvedName = `Merchant (+91 ${cleanDigits})`;
    } else if (!cleanUser.includes("@")) {
      const cleanU = cleanUser.toLowerCase().replace(/[^a-z0-9]/g, "");
      resolvedEmail = `${cleanU || "merchant"}@tejasc.in`;
    }

    const adminApp = getFirebaseAdminApp();
    if (!adminApp) {
      return res.status(401).json({
        success: false,
        code: "INVALID_CREDENTIALS",
        error: "Unauthorized: Invalid merchant credentials or Firebase verification required.",
      });
    }

    if (cleanFbIdToken) {
      try {
        const decoded = await getAdminAuth(adminApp).verifyIdToken(cleanFbIdToken, true);
        if (decoded?.role === 'employee' || decoded?.role === 'staff' || decoded?.staff === true) return res.sendStatus(403);
        if (!decoded?.uid) {
          return res.status(401).json({
            success: false,
            code: "INVALID_FIREBASE_TOKEN",
            error: "Unauthorized: Invalid Firebase buyer session.",
          });
        }

        const adminDb = getAdminFirestore(adminApp);
        const directDoc = await adminDb.collection("stakeholders").doc(decoded.uid).get().catch(() => null);
        let matchedStakeholder: { id: string; data: Record<string, any> } | null = null;
        if (directDoc && directDoc.exists) {
          matchedStakeholder = { id: directDoc.id, data: directDoc.data() || {} };
        } else if (decoded.email && decoded.email_verified === true) {
          const emailLower = decoded.email.toLowerCase().trim();
          const emailSnap = await adminDb
            .collection("stakeholders")
            .where("type", "==", "buyers")
            .where("email", "==", emailLower)
            .limit(2)
            .get()
            .catch(() => null);
          if (emailSnap && emailSnap.size === 1) {
            const d = emailSnap.docs[0];
            matchedStakeholder = { id: d.id, data: d.data() || {} };
          }
        }

        if (matchedStakeholder) {
          const b = matchedStakeholder.data;
          const buyerType = String(b.type || "buyers").toLowerCase().trim();
          if (buyerType !== "buyers") {
            return res.status(403).json({
              success: false,
              code: "ROLE_MISMATCH",
              error: "Account is not authorized for Buyer Portal access.",
            });
          }
          const buyerStatus = String(b.status || "").toLowerCase().trim();
          if (b.disabled === true || ["disabled", "suspended", "revoked", "inactive", "rejected", "blocked"].includes(buyerStatus)) {
            return res.status(403).json({
              success: false,
              error: "Buyer account is disabled or suspended. Access Denied.",
            });
          }
          const stId = String(b.id || matchedStakeholder.id).trim();
          const boundUid = String(b.firebaseUid || "").trim();
          const looksLikeOtherAuthUid =
            stId.length >= 20 && !stId.startsWith("BUY-") && !stId.startsWith("usr-") && stId !== decoded.uid;
          if ((boundUid && boundUid !== decoded.uid) || looksLikeOtherAuthUid) {
            return res.status(403).json({
              success: false,
              code: "IDENTITY_CONFLICT",
              error: "Buyer identity binding conflict. Access Denied.",
            });
          }
          merchantSub = stId;
          resolvedName = String(b.name || decoded.name || resolvedName);
          resolvedEmail = String(decoded.email || b.email || resolvedEmail);
        } else {
          merchantSub = decoded.uid;
          resolvedName = String(decoded.name || resolvedName);
          resolvedEmail = String(decoded.email || resolvedEmail);
        }
        merchantVerified = true;
      } catch (fbVerifyErr: any) {
        const msg = String(fbVerifyErr?.code || fbVerifyErr?.message || "");
        const isDisabledOrRevoked = msg.includes("user-disabled") || msg.includes("id-token-revoked");
        return res.status(isDisabledOrRevoked ? 403 : 401).json({
          success: false,
          code: isDisabledOrRevoked ? "ACCOUNT_DISABLED" : "INVALID_FIREBASE_TOKEN",
          error: isDisabledOrRevoked
            ? "Buyer Firebase account is disabled or revoked. Access Denied."
            : "Invalid Firebase authentication token. Access Denied.",
        });
      }
    } else {
      try {
        const adminDb = getAdminFirestore(adminApp);
        const snap = await adminDb.collection("stakeholders").where("type", "==", "buyers").get();
        const lowerInput = cleanUser.toLowerCase();
        const prefixInput = lowerInput.includes("@") ? lowerInput.split("@")[0] : lowerInput;

        for (const docSnap of snap.docs) {
          const b = docSnap.data() || {};
          const bUser = String(b.username || "").toLowerCase().trim();
          const bEmail = String(b.email || "").toLowerCase().trim();
          const bId = String(b.id || docSnap.id || "").toLowerCase().trim();
          const pDigits = String(b.phone || "").replace(/\D/g, "");

          const matches =
            (bUser && (bUser === lowerInput || bUser === prefixInput)) ||
            (bEmail && (bEmail === lowerInput || bEmail === resolvedEmail.toLowerCase())) ||
            (bId && bId === lowerInput) ||
            (cleanDigits.length >= 8 && pDigits.length >= 8 && (pDigits.endsWith(cleanDigits.slice(-10)) || cleanDigits.endsWith(pDigits.slice(-10))));

          if (matches) {
            const buyerStatus = String(b.status || "").toLowerCase().trim();
            if (b.disabled === true || ["disabled", "suspended", "revoked", "inactive", "rejected", "blocked"].includes(buyerStatus)) {
              return res.status(403).json({
                success: false,
                error: "Buyer account is disabled or suspended. Access Denied.",
              });
            }
            const rawAssigned = String(b.password || b.assignedPassword || "").trim();
            const expectedPass = rawAssigned === "adinarayan1977" ? "" : rawAssigned;
            const stored = await adminDb.collection("private_partners").doc(docSnap.id).get();
            if (!stored.exists && !expectedPass) {
              return res.status(401).json({
                success: false,
                code: "INVALID_CREDENTIALS",
                error: "Password authentication is not configured for this Buyer profile. Sign in with verified Firebase credentials.",
              });
            }
            const validPassword = stored.exists
              ? stored.get("type") === "buyers" && await matchesSecret(cleanPass, stored.data()!)
              : expectedPass === cleanPass;
            if (!validPassword) {
              return res.status(401).json({
                success: false,
                code: "WRONG_PASSWORD",
                error: "Incorrect password for this Buyer account. Access Denied.",
              });
            }
            merchantSub = String(b.id || docSnap.id);
            resolvedName = String(b.name || resolvedName);
            resolvedEmail = String(b.email || resolvedEmail);
            const fbCustom = await mintFirebaseCustomToken(merchantSub, {
              role: "merchant",
              username: b.username || prefixInput,
            });
            if (fbCustom.error === "user_disabled") {
              return res.status(403).json({
                success: false,
                error: "Buyer Firebase account is disabled. Access Denied.",
              });
            }
            if (fbCustom.token) {
              firebaseCustomToken = fbCustom.token;
            }
            merchantVerified = true;
            break;
          }
        }
      } catch (lookupErr: any) {
        console.warn("[Auth] Firestore stakeholder buyer lookup notice:", lookupErr?.message || lookupErr);
        return res.status(503).json({
          success: false,
          code: "AUTH_LOOKUP_UNAVAILABLE",
          error: "Unable to verify merchant account at this time.",
        });
      }
    }

    if (!merchantVerified || !merchantSub) {
      return res.status(401).json({
        success: false,
        code: "INVALID_CREDENTIALS",
        error: "Unauthorized: Invalid merchant credentials or account not registered.",
      });
    }

    const token = createSignedToken({
      sub: merchantSub,
      username: cleanUser,
      role: "merchant",
      email: resolvedEmail,
      name: resolvedName,
    });

    return res.json({
      success: true,
      token,
      ...(firebaseCustomToken ? { firebaseCustomToken } : {}),
      firebaseAuthAvailable: Boolean(adminApp),
      user: {
        sub: merchantSub,
        role: "merchant",
        username: cleanUser,
        name: resolvedName,
        email: resolvedEmail,
      }
    });
  } catch (err: any) {
    console.error("Auth login error:", err);
    return res.status(500).json({ success: false, error: "Internal authentication error." });
  }
});

// 2. GET /api/auth/verify (Token verification)
authRouter.get("/operations-orders", (_req, res) => res.sendStatus(403));

authRouter.get("/daily-rates", async (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  const session = verifySignedToken(req.headers.authorization?.replace(/^Bearer /, "") || "");
  if (session?.role !== "employee" || !durableStaffEnabled()) return res.sendStatus(403);
  try {
    const snapshot = await staffDb().collection("product_inventory").select("name","category","price","grade","bagSize").get();
    return res.json(snapshot.docs.map(d => ({ id: d.id, ...d.data() })));
  } catch { return res.sendStatus(503); }
});

authRouter.get("/verify", async (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  const authHeader = req.headers.authorization || req.headers["x-auth-token"];
  const token = typeof authHeader === "string"
    ? (authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : authHeader.trim())
    : null;

  if (!token) {
    return res.status(401).json({ valid: false, error: "No authentication token provided." });
  }

  const payload = verifySignedToken(token);
  if (!payload) {
    if (await verifyAdminRequest(req, {disallowBodyPassword:true, failClosed:true})) {
      return res.json({valid:true,user:{role:"admin"}});
    }
    return res.status(401).json({ valid: false, error: "Invalid or expired token." });
  }

  return res.json({
    valid: true,
    user: {
      sub: payload.sub,
      username: payload.username,
      role: payload.role,
      email: payload.email,
      name: payload.name,
    }
  });
});

// 3. POST /api/auth/verify-action (Admin sensitive action authorization)
authRouter.post("/verify-action", (req, res) => {
  const authHeader = req.headers.authorization || req.headers["x-auth-token"];
  const token = typeof authHeader === "string"
    ? (authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : authHeader.trim())
    : null;

  const { password, action } = req.body;

  // Option A: Token-based verification (must be admin)
  if (token) {
    const payload = verifySignedToken(token);
    if (payload && payload.role === "admin") {
      // If a confirmation password was also provided, verify it too
      if (password) {
        const clean = String(password).trim();
        if (!verifyPassword(clean, adminPasswordRecord.hash, adminPasswordRecord.salt)) {
          return res.status(401).json({ authorized: false, error: "Incorrect admin confirmation password." });
        }
      }
      return res.json({ authorized: true, action: action || "generic" });
    }
  }

  // Option B: Password-based verification
  if (!durableStaffEnabled() && process.env.ADMIN_LOGIN_DISABLED !== "true" && password) {
    const clean = String(password).trim();
    if (verifyPassword(clean, adminPasswordRecord.hash, adminPasswordRecord.salt)) {
      return res.json({ authorized: true, action: action || "generic" });
    }
  }

  return res.status(403).json({ authorized: false, error: "Action unauthorized. Admin privileges required." });
});

authRouter.post("/partner-password", async (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  if (!(await verifyAdminRequest(req, {disallowBodyPassword:true, failClosed:true}))) return res.sendStatus(403);
  const {id, type, password, createProfile} = req.body || {};
  if (typeof password !== "string" || !password.trim() || typeof id !== "string" ||
      !id || id.includes("/") || !["buyers","suppliers"].includes(type)) return res.sendStatus(400);
  try {
    await savePartnerSecret(staffDb(), id, type, password, createProfile);
    return res.json({success:true});
  } catch {
    return res.status(409).json({success:false,error:"Could not save profile credentials. Check profile and storage."});
  }
});

// 4. POST /api/auth/manage-employee (Admin employee creation / update with secure server-side hashing)
authRouter.post("/manage-employee", async (req, res) => {
  const isAuthorizedAdmin = await verifyAdminRequest(req, { disallowBodyPassword: true, failClosed: true });
  if (!isAuthorizedAdmin) {
    return res.status(403).json({ success: false, error: "Only Admin can manage employee credentials." });
  }

  const { action, employee } = req.body;
  if (!["create", "update", "delete"].includes(action)) {
    return res.status(400).json({ success: false, error: "Invalid employee action." });
  }
  if (!employee || (!employee.username && !employee.name)) {
    return res.status(400).json({ success: false, error: "Employee username or name is required." });
  }

  const rawUser = employee.username || (employee.name ? String(employee.name).toLowerCase().replace(/\s+/g, "_") : `emp_${Date.now()}`);
  const lowerUser = String(rawUser).trim().toLowerCase();

  if (durableStaffEnabled()) {
    try {
      const password = String(employee.password || "").trim();
      if (action === "create" && !password) return res.status(400).json({success:false,error:"Employee password required."});
      const result = await changeStaff(staffDb(), action, lowerUser, employee, password ? hashPassword(password) : undefined);
      if (!result) return res.status(409).json({success:false,error:"Employee account missing or conflicting."});
      return res.json({success:true, employee:result});
    } catch {
      return res.status(503).json({success:false,error:"Employee storage unavailable."});
    }
  }

  if (action === "delete") {
    const account = employee.id
      ? Array.from(employeeStore.values()).find(record => record.id === employee.id)
      : employeeStore.get(lowerUser);
    if (account) employeeStore.delete(account.username.toLowerCase());
    savePersistedEmployees();
    return res.json({ success: true, message: `Employee ${lowerUser} credentials deleted.` });
  }

  // Create or Update (never assign hardcoded default passwords on creation)
  const existingRecord = employeeStore.get(lowerUser);
  if (existingRecord && (action === "create" || (employee.id && existingRecord.id !== employee.id))) {
    return res.status(409).json({ success: false, error: "Employee username already belongs to an account." });
  }
  if (!existingRecord && employee.id && Array.from(employeeStore.values()).some(record => record.id === employee.id)) {
    return res.status(409).json({ success: false, error: "Use the existing employee login name." });
  }
  const suppliedPass = String(employee.password || "").trim();
  if (action === "create" && !suppliedPass) {
    return res.status(400).json({ success: false, error: "Explicit employee password is required." });
  }
  if (action === "update" && !suppliedPass && !existingRecord) {
    return res.status(400).json({ success: false, error: "Explicit password is required when creating new employee record." });
  }
  const { hash, salt } = suppliedPass
    ? hashPassword(suppliedPass)
    : { hash: existingRecord!.passwordHash, salt: existingRecord!.salt };

  const cred: EmployeeCredential = {
    id: existingRecord?.id || employee.id || `EMP-${Date.now()}`,
    disabled: typeof employee.disabled === "boolean" ? employee.disabled : existingRecord?.disabled,
    status: employee.status || existingRecord?.status,
    name: employee.name || "Operations Staff",
    username: lowerUser,
    email: employee.email || `${lowerUser}@tejasc.in`,
    role: employee.role || "Operations Staff",
    phone: employee.phone || "",
    passwordHash: hash,
    salt: salt,
    updatedAt: new Date().toISOString()
  };

  employeeStore.set(lowerUser, cred);
  savePersistedEmployees();

  // Return sanitized employee (WITHOUT passwordHash or salt)
  return res.json({
    success: true,
    employee: {
      id: cred.id,
      name: cred.name,
      username: cred.username,
      email: cred.email,
      role: cred.role,
      updatedAt: cred.updatedAt
    }
  });
});

// 5. GET /api/auth/employees (List staff accounts without exposing passwords)
authRouter.get("/employees", async (req, res) => {
  const authHeader = req.headers.authorization || req.headers["x-auth-token"];
  const token = typeof authHeader === "string"
    ? (authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : authHeader.trim())
    : null;

  const payload = token ? verifySignedToken(token) : null;
  if (!payload || payload.role !== "admin") {
    return res.status(403).json({ success: false, error: "Administrator authorization required." });
  }

  let employees = Array.from(employeeStore.values());
  if (durableStaffEnabled()) {
    try {
      employees = (await staffDb().collection("private_staff").get()).docs.map(d => d.data() as StaffRecord).filter(e => !e.deleted);
    } catch {
      return res.status(503).json({success:false,error:"Employee storage unavailable."});
    }
  }
  const sanitized = employees.filter(e => !staffBlocked(e)).map(e => ({
    id: e.id,
    name: e.name,
    username: e.username,
    email: e.email,
    role: e.role,
    updatedAt: e.updatedAt
  }));

  return res.json({ success: true, employees: sanitized });
});

/* ==========================================================================
   SECTION 2: META WHATSAPP CLOUD API WEBHOOKS
   ========================================================================== */
// Interfaces for Meta WhatsApp Cloud API Webhook Payloads
export interface WebhookMessage {
  from: string;
  id: string;
  timestamp: string;
  type: string;
  text?: { body: string };
  image?: { id: string; mime_type?: string; sha256?: string; caption?: string };
  document?: { id: string; filename?: string; mime_type?: string; caption?: string };
  audio?: { id: string; mime_type?: string };
  video?: { id: string; mime_type?: string; caption?: string };
  location?: { latitude: number; longitude: number; name?: string; address?: string };
  button?: { text: string; payload: string };
  interactive?: {
    type: string;
    button_reply?: { id: string; title: string };
    list_reply?: { id: string; title: string };
  };
  errors?: Array<{ code: number; title: string; message?: string }>;
  [key: string]: any;
}

export interface WebhookStatus {
  id: string;
  status: "sent" | "delivered" | "read" | "failed";
  timestamp: string;
  recipient_id: string;
  conversation?: {
    id: string;
    origin?: { type: string };
    expiration_timestamp?: string;
  };
  pricing?: {
    billable?: boolean;
    pricing_model?: string;
    category?: string;
  };
  errors?: Array<{
    code: number;
    title: string;
    message?: string;
    error_data?: { details: string };
  }>;
  [key: string]: any;
}

export interface WebhookChangeValue {
  messaging_product: string;
  metadata?: {
    display_phone_number?: string;
    phone_number_id?: string;
  };
  contacts?: Array<{
    profile?: { name?: string };
    wa_id: string;
  }>;
  messages?: WebhookMessage[];
  statuses?: WebhookStatus[];
  errors?: any[];
}

export interface WebhookChange {
  field: string;
  value: WebhookChangeValue;
}

export interface WebhookEntry {
  id: string;
  changes?: WebhookChange[];
}

export interface WebhookPayload {
  object: string;
  entry?: WebhookEntry[];
}

export interface WebhookRecordedEvent {
  id: string;
  type: "status" | "message";
  metaMessageId: string;
  status?: string;
  messageType?: string;
  from?: string; // masked for privacy
  timestamp: string;
  metaTimestamp?: string;
  errorCode?: number;
  errorMessage?: string;
  preview?: string;
}

// In-memory ring buffer for recent webhook events
const recentWebhookEvents: WebhookRecordedEvent[] = [];
const MAX_RECORDED_EVENTS = 100;

export function recordWebhookEvent(event: Omit<WebhookRecordedEvent, "id" | "timestamp">): WebhookRecordedEvent {
  const item: WebhookRecordedEvent = {
    id: `WHE-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    timestamp: new Date().toISOString(),
    ...event,
  };
  recentWebhookEvents.unshift(item);
  if (recentWebhookEvents.length > MAX_RECORDED_EVENTS) {
    recentWebhookEvents.pop();
  }
  return item;
}

export function getRecentWebhookEvents(): WebhookRecordedEvent[] {
  return [...recentWebhookEvents];
}

// In-memory deduplication cache
const processedEventCache = new Map<string, number>();
const MAX_CACHE_SIZE = 5000;
const DEDUP_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

export function isDuplicateEvent(eventId: string): boolean {
  if (!eventId) return false;
  const now = Date.now();

  if (processedEventCache.size > MAX_CACHE_SIZE) {
    for (const [key, timestamp] of processedEventCache.entries()) {
      if (now - timestamp > DEDUP_TTL_MS) {
        processedEventCache.delete(key);
      }
    }
  }

  if (processedEventCache.has(eventId)) {
    return true;
  }

  processedEventCache.set(eventId, now);
  return false;
}

export function clearProcessedEventCache(): void {
  processedEventCache.clear();
}

// Helper: Mask phone numbers in logs and audit trails
export function maskPhoneNumber(phone?: string): string {
  if (!phone) return "";
  const cleaned = phone.replace(/\D/g, "");
  if (cleaned.length <= 4) return "****";
  return cleaned.substring(0, 4) + "****" + cleaned.substring(cleaned.length - 2);
}

// Helper: Sanitize message preview to prevent leaking private text
export function sanitizeMessagePreview(text?: string): string {
  if (!text) return "";
  const trimmed = text.trim();
  return trimmed.substring(0, 30) + (trimmed.length > 30 ? "..." : "");
}

// Signature Verification Function
export function verifyMetaSignature(
  rawBody: Buffer | string | undefined | null,
  signatureHeader: string | undefined | null,
  appSecret: string | undefined | null
): { valid: boolean; error?: string; code?: number } {
  if (!appSecret) {
    const mustFailClosed =
      process.env.VERCEL_ENV === "production" ||
      process.env.VERCEL_ENV === "preview" ||
      isPreviewEnvironment(process.env) ||
      process.env.REQUIRE_META_WEBHOOK_SIGNATURE === "true" ||
      process.env.NODE_ENV === "production" || Boolean(process.env.K_SERVICE || process.env.VERCEL);

    if (mustFailClosed) {
      console.error("[WhatsApp Webhook] Rejecting webhook: META_APP_SECRET is required in Production and Preview.");
      return {
        valid: false,
        error: "Webhook signature verification misconfigured: META_APP_SECRET is missing.",
        code: 500,
      };
    }

    console.warn("[WhatsApp Webhook] META_APP_SECRET is not configured in non-production environment. Set META_APP_SECRET in Vercel to enforce strict HMAC signature validation.");
    return { valid: true };
  }

  if (!signatureHeader || typeof signatureHeader !== "string") {
    return {
      valid: false,
      error: "Missing X-Hub-Signature-256 header.",
      code: 401,
    };
  }

  if (rawBody === undefined || rawBody === null) {
    return {
      valid: false,
      error: "Missing raw request body for signature verification.",
      code: 400,
    };
  }

  const rawBuffer = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), "utf8");

  // Meta signature format: "sha256=<hex_digest>"
  const parts = signatureHeader.split("=");
  const sigHex = parts.length === 2 && parts[0] === "sha256" ? parts[1] : parts[0];

  if (!/^[0-9a-fA-F]{64}$/.test(sigHex)) {
    return {
      valid: false,
      error: "Malformed X-Hub-Signature-256 header format.",
      code: 401,
    };
  }

  const computedHex = crypto.createHmac("sha256", appSecret).update(rawBuffer).digest("hex");

  try {
    const a = Buffer.from(sigHex.toLowerCase(), "hex");
    const b = Buffer.from(computedHex.toLowerCase(), "hex");
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return {
        valid: false,
        error: "Invalid webhook signature (HMAC-SHA256 mismatch).",
        code: 401,
      };
    }
  } catch {
    return {
      valid: false,
      error: "Error verifying signature buffer.",
      code: 401,
    };
  }

  return { valid: true };
}

// GET Verification Handler
export function handleGetVerification(req: express.Request, res: express.Response) {
  const mode = req.query["hub.mode"] as string | undefined;
  const token = req.query["hub.verify_token"] as string | undefined;
  const challenge = req.query["hub.challenge"] as string | undefined;

  const expectedToken = process.env.META_WHATSAPP_VERIFY_TOKEN;

  if (!expectedToken) {
    console.error("[WhatsApp Webhook] Verification failed: META_WHATSAPP_VERIFY_TOKEN is not configured on server.");
    return res.status(500).type("text/plain").send("Webhook verify token not configured on server.");
  }

  // Meta requires hub.mode === "subscribe"
  if (mode === "subscribe" && token === expectedToken) {
    if (!challenge) {
      console.warn("[WhatsApp Webhook] Verification rejected: Missing hub.challenge in subscribe request.");
      return res.status(400).type("text/plain").send("Missing hub.challenge parameter.");
    }
    console.log("[WhatsApp Webhook] GET Verification successful! Returning challenge token.");
    // Return the challenge exactly as plain text with HTTP 200
    return res.status(200).type("text/plain").send(challenge);
  }

  console.warn("[WhatsApp Webhook] Verification rejected: Invalid mode or token mismatch.");
  return res.status(403).type("text/plain").send("Forbidden: Invalid verification request or token mismatch.");
}

// Status update callback type (may return Promise for durable Firestore persistence)
export type StatusUpdateCallback = (
  metaMessageId: string,
  status: "sent" | "delivered" | "read" | "failed",
  timestamp: string,
  errors?: any[],
  recipientMasked?: string
) => void | Promise<any>;

let onStatusUpdateListener: StatusUpdateCallback | null = null;

export function setStatusUpdateListener(listener: StatusUpdateCallback | null) {
  onStatusUpdateListener = listener;
}

// Extract raw body helper supporting Express verify buffer, Buffer body, and string fallback
export function extractRawBody(req: any): Buffer | null {
  if (req.rawBody && Buffer.isBuffer(req.rawBody)) {
    return req.rawBody;
  }
  if (Buffer.isBuffer(req.body)) {
    return req.body;
  }
  if (typeof req.rawBody === "string") {
    return Buffer.from(req.rawBody, "utf8");
  }
  return null;
}

// POST Webhook Reception Handler
export async function handlePostWebhook(req: express.Request, res: express.Response) {
  const sigHeader = (req.headers["x-hub-signature-256"] || req.get("x-hub-signature-256")) as string | undefined;
  const appSecret = process.env.META_APP_SECRET;

  const rawBuffer = extractRawBody(req);
  if (!rawBuffer) {
    console.error("[WhatsApp Webhook] Raw request body not captured. Check body-parser verify configuration.");
    return res.status(400).json({
      error: "Unable to verify signature: Raw request body was not captured.",
    });
  }

  // Step 1: Signature Verification
  const verification = verifyMetaSignature(rawBuffer, sigHeader, appSecret);
  if (!verification.valid) {
    console.warn(`[WhatsApp Webhook] Signature verification failed: ${verification.error}`);
    return res.status(verification.code || 401).json({
      error: verification.error,
    });
  }

  // Step 2: Validate expected webhook object
  const payload = req.body as WebhookPayload;
  if (!payload || payload.object !== "whatsapp_business_account") {
    console.warn("[WhatsApp Webhook] Rejected: Webhook object is not 'whatsapp_business_account'", {
      receivedObject: payload?.object,
    });
    return res.status(400).json({
      error: "Unexpected webhook object. Expected 'whatsapp_business_account'.",
    });
  }

  // Step 3: Parse entry & changes defensively
  const entries = Array.isArray(payload.entry) ? payload.entry : [];
  let processedStatusesCount = 0;
  let processedMessagesCount = 0;
  const pendingStatusPersists: Promise<any>[] = [];

  for (const entry of entries) {
    const changes = Array.isArray(entry.changes) ? entry.changes : [];
    for (const change of changes) {
      if (change.field !== "messages") continue;
      const value = change.value;
      if (!value) continue;

      // 3A: Process Outgoing Message Delivery Statuses
      if (Array.isArray(value.statuses)) {
        for (const status of value.statuses) {
          const statusId = status.id;
          const statusState = status.status; // "sent" | "delivered" | "read" | "failed"
          const statusTime = status.timestamp;

          if (!statusId || !statusState) continue;

          // Deduplication
          const dedupKey = `status:${statusId}:${statusState}`;
          if (isDuplicateEvent(dedupKey)) {
            console.log(`[WhatsApp Webhook] Skipping duplicate status event: ${dedupKey}`);
            continue;
          }

          processedStatusesCount++;

          const firstError = status.errors?.[0];
          const errorCode = firstError?.code;
          const errorMessage = firstError?.message || firstError?.title;

          console.log("[WhatsApp Webhook] Status update received:", {
            metaMessageId: statusId,
            status: statusState,
            timestamp: statusTime,
            recipient: maskPhoneNumber(status.recipient_id),
            ...(errorCode ? { errorCode, errorMessage } : {}),
          });

          // Record in audit log
          recordWebhookEvent({
            type: "status",
            metaMessageId: statusId,
            status: statusState,
            metaTimestamp: statusTime,
            from: maskPhoneNumber(status.recipient_id),
            errorCode,
            errorMessage,
            preview: `Status changed to ${statusState}`,
          });

          // Notify listener to correlate with dispatchHistory + persist to Firestore
          if (onStatusUpdateListener) {
            try {
              const maybePromise = onStatusUpdateListener(
                statusId,
                statusState,
                statusTime,
                status.errors,
                maskPhoneNumber(status.recipient_id)
              );
              if (maybePromise && typeof (maybePromise as Promise<any>).then === "function") {
                pendingStatusPersists.push(Promise.resolve(maybePromise).catch(error => {
                  processedEventCache.delete(dedupKey);
                  throw error;
                }));
              }
            } catch (listenerErr) {
              console.warn("[WhatsApp Webhook] Status listener error:", listenerErr);
            }
          }
        }
      }

      // 3B: Process Incoming Messages
      if (Array.isArray(value.messages)) {
        for (const msg of value.messages) {
          const msgId = msg.id;
          const msgFrom = msg.from;
          const msgType = msg.type || "unknown";
          const msgTime = msg.timestamp;

          if (!msgId) continue;

          // Deduplication
          const dedupKey = `msg:${msgId}`;
          if (isDuplicateEvent(dedupKey)) {
            console.log(`[WhatsApp Webhook] Skipping duplicate message event: ${dedupKey}`);
            continue;
          }

          processedMessagesCount++;

          let preview = `[${msgType.toUpperCase()}]`;
          if (msgType === "text" && msg.text?.body) {
            preview = sanitizeMessagePreview(msg.text.body);
          } else if (msgType === "image") {
            preview = msg.image?.caption ? `[IMAGE] ${sanitizeMessagePreview(msg.image.caption)}` : "[IMAGE Attachment]";
          } else if (msgType === "document") {
            preview = `[DOCUMENT] ${msg.document?.filename || "attachment"}`;
          } else if (msgType === "location") {
            preview = `[LOCATION] ${msg.location?.name || "Shared coordinates"}`;
          }

          console.log("[WhatsApp Webhook] Incoming message received:", {
            msgId,
            from: maskPhoneNumber(msgFrom),
            type: msgType,
            timestamp: msgTime,
          });

          // Record in audit trail
          recordWebhookEvent({
            type: "message",
            metaMessageId: msgId,
            messageType: msgType,
            from: maskPhoneNumber(msgFrom),
            metaTimestamp: msgTime,
            preview,
          });

          // Per security rules: Do NOT auto-reply and do NOT alter database/orders without explicit auth
        }
      }
    }
  }

  if (pendingStatusPersists.length > 0) {
    const writes = await Promise.allSettled(pendingStatusPersists);
    if (writes.some(write => write.status === "rejected")) {
      return res.status(503).json({ success: false, error: "Delivery receipt storage unavailable." });
    }
  }

  // Prompt acknowledgement: Meta expects HTTP 200 within a few seconds
  return res.status(200).json({
    success: true,
    status: "EVENT_RECEIVED",
    processed: {
      statuses: processedStatusesCount,
      messages: processedMessagesCount,
    },
  });
}

// Create Express Router
export const whatsappWebhookRouter = express.Router();

whatsappWebhookRouter.get("/", handleGetVerification);
whatsappWebhookRouter.get("", handleGetVerification);

whatsappWebhookRouter.post("/", handlePostWebhook);
whatsappWebhookRouter.post("", handlePostWebhook);

/* ==========================================================================
   SECTION 3: EXPRESS APPLICATION & CORE BUSINESS ROUTERS
   ========================================================================== */
// Load environment variables

const app = express();

// Normalize req.url when rewritten by Vercel serverless proxy (/api/(.*) -> /api)
// Normalize req.url when rewritten by Vercel serverless proxy (/api/(.*) -> /api?_path=/api/$1)
app.use((req, _res, next) => {
  let customPath = (
    req.headers["x-requested-path"] ||
    req.headers["x-original-url"] ||
    req.headers["x-forwarded-uri"] ||
    req.headers["x-invoke-path"] ||
    (req.query?._path ? String(req.query._path) : undefined)
  ) as string | undefined;

  if (!customPath && req.url && req.url.includes("_path=")) {
    try {
      const parsedUrl = new URL(req.url, "http://localhost");
      customPath = parsedUrl.searchParams.get("_path") || undefined;
    } catch { }
  }

  if (customPath && typeof customPath === "string" && customPath.startsWith("/")) {
    req.url = customPath;
  } else {
    const invokePath = (req.headers["x-invoke-path"] || req.headers["x-forwarded-uri"] || req.headers["x-matched-path"] || req.headers["x-vercel-matched-path"]) as string | undefined;
    if (invokePath && invokePath !== "/" && invokePath !== "/api" && invokePath !== "") {
      req.url = invokePath;
    }
  }
  next();
});

// Body parser with 10MB limit and rawBody buffer capture for HMAC-SHA256 signature verification
app.use(
  express.json({
    limit: "10mb",
    verify: (req: any, _res, buf) => {
      req.rawBody = buf;
    },
  })
);

// Payload-based route resolver for Vercel/proxies that collapse subpaths to / or /api
app.use((req, _res, next) => {
  if (req.method === "POST" && (req.url === "/" || req.url === "/api" || req.url === "/api/" || req.path === "/" || req.path === "/api")) {
    if (req.body?.to && (req.body?.poNumber || req.body?.supplierName || req.body?.htmlContent || req.body?.html || req.body?.batchId)) {
      req.url = "/api/dispatch-po";
    } else if (req.body?.to && (req.body?.templateName || req.body?.brand || req.body?.buyerName || req.body?.message || req.body?.phoneNumberId || req.body?.templateParams)) {
      req.url = "/api/dispatch-whatsapp";
    }
  }
  next();
});

app.use(async (req, res, next) => {
  if (!durableStaffEnabled()) return next();
  const raw = req.headers.authorization || req.get("x-auth-token");
  const payload = raw && verifySignedToken(raw.replace(/^Bearer /, "").trim());
  if (payload && payload.role === "admin") {
    try {
      const control = (await staffDb().doc("private_access/admin-tejas-01").get()).data();
      if (control?.disabled === true || control?.version !== payload.adminVersion) return res.sendStatus(401);
      return next();
    } catch { return res.status(503).json({code:"DURABLE_STORAGE_UNAVAILABLE",valid:false}); }
  }
  if (!payload || payload.role !== "employee") return next();
  try {
    if (await activeStaff(staffDb(), payload.sub, payload.staffVersion)) {
      if (req.method === 'GET' && /^\/(api\/)?auth\/(verify|daily-rates)\/?$/.test(req.path)) return next();
      return res.sendStatus(403);
    }
    return res.status(401).json({valid:false,error:"Staff session expired. Sign in again."});
  } catch {
    return res.status(503).json({valid:false,error:"Cannot verify staff session."});
  }
});

// Server-side Authentication & Session Authorization routes
app.use(["/api/auth", "/auth"], authRouter);

// Meta WhatsApp Cloud API Webhooks (GET verification & POST event reception)
// Support both /api/webhooks/whatsapp and /webhooks/whatsapp for local and Vercel serverless rewrites
app.use(["/api/webhooks/whatsapp", "/webhooks/whatsapp"], whatsappWebhookRouter);

// Health check endpoints for container and Cloud Run readiness/liveness probes
app.all(["/api/health", "/health", "/healthz", "/_ah/health", "/livez"], (req, res) => {
  const storageHealth = verifyDurableStorageStatus();
  const previewStatus = getBackendPreviewIsolationStatus();
  res.status(200).json({
    status: "ok",
    timestamp: new Date().toISOString(),
    previewIsolation: {
      isPreview: previewStatus.isPreview,
      configValid: previewStatus.valid,
      dryRunEnforced: isNotificationDryRunMode(),
      projectId: previewStatus.projectId,
      error: previewStatus.error,
    },
    durableNotificationStorage: {
      configured: storageHealth.configured,
      adapterKind: storageHealth.adapterKind,
      projectId: storageHealth.projectId,
      failClosedProtected: storageHealth.failClosedProtected,
    },
  });
});

app.get(["/readyz", "/api/readyz"], async (_req, res) => {
  const storage = verifyDurableStorageStatus();
  const preview = getBackendPreviewIsolationStatus();
  const adminApp = storage.configured ? getFirebaseAdminApp() : null;
  if (!preview.valid || !adminApp) {
    return res.status(503).json({ status: "not_ready", durableNotificationStorage: false });
  }

  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      getAdminFirestore(adminApp).collection("notification_jobs").select().limit(1).get(),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error("Readiness check timed out")), 2000);
      }),
    ]);
    return res.status(200).json({ status: "ready", durableNotificationStorage: true });
  } catch {
    return res.status(503).json({ status: "not_ready", durableNotificationStorage: false });
  } finally {
    if (timeout) clearTimeout(timeout);
  }
});

// In-memory log of recent dispatches for live verification
interface DispatchLogItem {
  id: string;
  type: "po_email" | "whatsapp" | "sms" | "quote_email";
  target: string;
  recipientName?: string;
  subject?: string;
  message?: string;
  timestamp: string;
  status: "sent" | "delivered" | "read" | "failed" | "delivered_real" | "delivered_simulated" | "accepted" | "simulated";
  details: string;
  directLink?: string;
  metaMessageId?: string;
  deliveryStatus?: string;
  deliveredAt?: string;
  readAt?: string;
  errorCode?: string | number;
  errorMessage?: string;
}

const dispatchHistory: DispatchLogItem[] = [];

function recordDispatch(item: Omit<DispatchLogItem, "id" | "timestamp">) {
  const logEntry: DispatchLogItem = {
    id: `DSP-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    timestamp: new Date().toISOString(),
    ...item,
  };
  dispatchHistory.unshift(logEntry);
  if (dispatchHistory.length > 50) dispatchHistory.pop();
  return logEntry;
}

// Correlate incoming Meta WhatsApp status updates with dispatchHistory and Firestore notification tracking
setStatusUpdateListener(async (metaMessageId, status, timestamp, errors, recipientMasked) => {
  const item = dispatchHistory.find((d) => d.metaMessageId === metaMessageId);
  if (item) {
    item.deliveryStatus = status;
    if (status === "delivered") {
      item.status = "delivered";
      item.deliveredAt = new Date(Number(timestamp) * 1000).toISOString();
      item.details = `Delivered to recipient on WhatsApp (Confirmed at ${item.deliveredAt}).`;
    } else if (status === "read") {
      item.status = "read";
      item.readAt = new Date(Number(timestamp) * 1000).toISOString();
      item.details = `Read by recipient on WhatsApp (Confirmed at ${item.readAt}).`;
    } else if (status === "failed") {
      item.status = "failed";
      const err = errors?.[0];
      item.errorCode = err?.code || "FAILED";
      item.errorMessage = err?.message || err?.title || "Message delivery failed";
      item.details = `WhatsApp delivery failed: ${item.errorMessage} (Code: ${item.errorCode})`;
    }
  }

  try {
    const result = await getDefaultNotificationService().handleMetaWebhookStatusEvent({
      metaMessageId,
      status,
      metaTimestamp: timestamp,
      recipientMasked,
      errors,
    });
    if (!result.foundJob && ['sent', 'delivered', 'read', 'failed'].includes(status)) {
      const app = getFirebaseAdminApp();
      const instant = new Date(Number(timestamp) * 1000);
      if (app && Number.isFinite(instant.getTime())) {
        await recordOfflineReceipt(getAdminFirestore(app), metaMessageId, status[0].toUpperCase() + status.slice(1), instant.toISOString());
      }
    }
  } catch (persistErr: any) {
    console.warn("[WhatsApp Webhook] Could not persist status event to Firestore.");
    throw persistErr;
  }
});

// ==========================================================================
// SECTION: OFFICIAL GMAIL API OAUTH 2.0 PURCHASE ORDER DISPATCHER & TRACKING
// ==========================================================================

// 1. AUTOMATIC PO DISPATCHING ENDPOINT (Section 5, 6, 9)
async function requiresManualOfflineDispatch(orderId: unknown, poNumber: unknown, snapshot?: unknown) {
  if (isOfflinePlacedOrder(snapshot, orderId, poNumber)) return true;
  const id = String(orderId || poNumber || "").trim().replace(/^#/, "");
  const adminApp = getFirebaseAdminApp();
  if (!id || id.includes("/") || !adminApp) return false;
  const order = await getAdminFirestore(adminApp).collection("placed_orders").doc(id).get();
  return isOfflinePlacedOrder(order.data());
}

app.post(["/api/dispatch-po", "/api/send-po-email", "/dispatch-po", "/send-po-email"], async (req, res) => {
  if (!(await verifyAdminRequest(req, { disallowBodyPassword: true, failClosed: true }))) {
    return res.status(401).json({
      success: false,
      error: "Unauthorized: Admin privileges required for purchase order dispatch. A verified Admin session token is required."
    });
  }
  try {
    const {
      to,
      supplierName: reqSupplierName,
      subject,
      htmlContent,
      textContent,
      poNumber: reqPoNumber,
      html,
      text,
      batchId,
      orderId: reqOrderId,
      pdfBase64,
      pdfFilename,
      isManualRetry,
      orderDetails,
      accessToken: reqAccessToken,
      googleAccessToken
    } = req.body;

    const effectiveToken = process.env.TEJAS_STAGE === "staging" ? undefined : reqAccessToken || googleAccessToken;

    const poNumber = reqPoNumber || orderDetails?.id;
    const supplier = String(reqSupplierName || orderDetails?.supplier || "Supplier").trim();
    const orderId = String(reqOrderId || batchId || poNumber || `PO-${Date.now()}`).trim();
    const poRef = String(poNumber || batchId || orderId).trim();
    const recipientEmail = String(to || "").trim();

    if (req.body?.manualOfflineSend !== true && await requiresManualOfflineDispatch(orderId, poRef, orderDetails)) {
      return res.status(409).json({ success: false, code: "OFFLINE_MANUAL_SEND_REQUIRED", error: "Offline purchase orders require an explicit manual send." });
    }

    // 1A. DUPLICATE-PREVENTION & IDEMPOTENCY CHECK (Section 9)
    if (!isNotificationDryRunMode() && !isManualRetry && isOrderAlreadySent(orderId)) {
      const existingRecord = getTrackingRecord(orderId);
      if (existingRecord?.status === "Sending") {
        return res.status(409).json({ success: false, code: "DISPATCH_IN_PROGRESS", error: "Email dispatch is still in progress." });
      }
      console.log(`[Email Dispatcher] Order ${orderId} already sent or processed (Status: ${existingRecord?.status}). Duplicate email prevented.`);
      return res.status(200).json({
        success: true,
        status: "already_sent",
        isLiveSent: true,
        alreadyProcessed: true,
        message: `Purchase Order ${orderId} has already been sent to ${existingRecord?.recipientEmail || recipientEmail}. Duplicate email prevented.`,
        record: existingRecord,
      });
    }

    // 1B. MISSING OR INVALID RECIPIENT EMAIL VALIDATION (Section 5)
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    const isValidEmail = recipientEmail && emailRegex.test(recipientEmail);

    if (!isValidEmail) {
      queueEmailJob({
        orderId,
        poRef,
        supplierName: supplier,
        recipientEmail: recipientEmail || "missing@supplier.invalid",
        pdfFilename: pdfFilename || `PO_${poRef}_Tejas_Canvassing.pdf`,
      });
      updateTrackingStatus(orderId, {
        status: "Bounced/Failed",
        failureReason: "Supplier email address is missing or invalid. Please update the supplier profile and retry.",
      }, {
        event: "Email Dispatch Aborted",
        details: "Recipient email is missing or improperly formatted. Placed order preserved without sending.",
        source: "backend",
      });

      return res.status(400).json({
        success: false,
        status: "failed",
        error: "Supplier email address is missing or invalid.",
        record: getTrackingRecord(orderId),
      });
    }

    const previewEmailGuard = validatePreviewRecipient("email", recipientEmail);
    if (!previewEmailGuard.allowed) {
      return res.status(400).json({
        success: false,
        status: "failed",
        code: previewEmailGuard.code,
        error: previewEmailGuard.reason,
      });
    }

    // Server-enforced Preview dry-run guard (never writes "Sending" or calls Gmail/SMTP)
    if (isNotificationDryRunMode()) {
      const simId = `sim_email_preview_${Date.now()}`;
      recordDispatch({
        type: "po_email",
        target: recipientEmail,
        recipientName: supplier,
        subject: subject || `Tejas Canvassing PO ${poRef}`,
        status: "simulated",
        details: `[DRY-RUN / SIMULATED — NOT SENT] Simulated PO email for ${orderId}.`,
      });
      return res.status(200).json({
        success: true,
        status: "Simulated",
        simulated: true,
        dryRun: true,
        isLiveSent: false,
        messageId: simId,
        message: `[DRY-RUN / SIMULATED — NOT SENT] Simulated PO email dispatch for ${recipientEmail}. No real Gmail or SMTP message was sent.`,
      });
    }

    const offlineManual = req.body.manualOfflineSend === true;
    const finish = offlineManual
      ? await reserveManualDispatch(staffDb(), orderId, "email", "", req.body.previousMessageId)
      : null;
    if (offlineManual && !finish) {
      return res.status(409).json({success:false,code:"DISPATCH_IN_PROGRESS",error:"Refresh the PO and check prior dispatch before resending."});
    }

    // 1C. CRYPTOGRAPHIC ACKNOWLEDGEMENT TOKEN & URL (Section 8)
    const host = req.get("host") || "tejascanvassing.com";
    const protocol = req.protocol === "https" || req.headers["x-forwarded-proto"] === "https" || /^([a-z0-9-]+\.)*tejascanvassing\.com(:[0-9]+)?$/i.test(host) ? "https" : "http";
    const baseUrl = `${protocol}://${host}`;

    const { token, dateStr } = generateAcknowledgementToken(orderId, recipientEmail);
    const ackUrl = `${baseUrl}/acknowledge-po?po=${encodeURIComponent(orderId)}&t=${token}&d=${dateStr}`;
    const trackingPixelUrl = `${baseUrl}/api/track-open?po=${encodeURIComponent(orderId)}&t=${token}&d=${dateStr}`;

    // 1D. QUEUE EMAIL JOB (Section 7)
    queueEmailJob({
      orderId,
      poRef,
      supplierName: supplier,
      recipientEmail,
      acknowledgementUrl: ackUrl,
    });

    updateTrackingStatus(orderId, { status: "Sending" }, {
      event: "Backend Processing",
      details: "Transmitting purchase order documents via official Gmail API OAuth 2.0 (nani@tejasc.in)...",
      source: "backend",
    });

    // 1E. COMPOSE CC RECIPIENTS (Ensure Admin receives a copy in their mailbox, excluding automatic personal copies)
    const disallowedCc = new Set(["tejasadinarayan@gmail.com", "tejascanvassing@gmail.com"]);
    const adminEmails = [
      ...(req.body.cc ? String(req.body.cc).split(",").map((s: string) => s.trim()) : []),
      ...(req.body.adminEmail ? [String(req.body.adminEmail).trim()] : []),
      process.env.GMAIL_SENDER_EMAIL || process.env.GMAIL_USER_EMAIL || "nani@tejasc.in",
      process.env.SMTP_FROM,
      process.env.SMTP_USER,
      ...(req.body.from ? [String(req.body.from).trim()] : [])
    ];
    const uniqueCc = Array.from(
      new Set(
        adminEmails
          .filter(Boolean)
          .map(e => String(e).trim().toLowerCase())
          .filter(e => e && e !== recipientEmail.toLowerCase() && !disallowedCc.has(e))
      )
    ).join(", ");

    // 1F. COMPOSE SUBJECT & HTML BODY (Preserve template exactly matching user's reference)
    const finalSubject = subject || "Tejas Canvassing: New purchase orders";
    let finalHtml = htmlContent || html || `<p>Purchase Order from Tejas Canvassing</p>`;
    const finalText = textContent || text || `Today's orders:\nOfficial Purchase Order for ${supplier}.`;

    if (!finalHtml.includes("/api/track-open")) {
      if (finalHtml.includes("</body>")) {
        finalHtml = finalHtml.replace("</body>", `<img src="${trackingPixelUrl}" width="1" height="1" alt="" style="display:none; width:1px; height:1px; border:0;" /></body>`);
      } else {
        finalHtml += `<img src="${trackingPixelUrl}" width="1" height="1" alt="" style="display:none; width:1px; height:1px; border:0;" />`;
      }
    }

    // 1G. TRANSMIT VIA GMAIL API OAUTH 2.0 OR LIVE SMTP
    const smtpUser = (process.env.SMTP_USER || process.env.GMAIL_SENDER_EMAIL || process.env.GMAIL_USER_EMAIL || process.env.GMAIL_USER || "nani@tejasc.in").trim();
    const rawSmtpPass = (process.env.SMTP_PASS || process.env.GMAIL_APP_PASSWORD || process.env.GMAIL_PASS || "").trim();
    const smtpPass = rawSmtpPass.replace(/\s+/g, "");
    const hasSmtpConfig = Boolean(smtpUser && smtpPass);
    const isServerOAuthConfigured = isGmailOAuthConfigured();
    const hasClientToken = Boolean(effectiveToken);
    const isTestEnv = process.env.NODE_ENV === "test" || Boolean(process.env.VITEST);

    let sentMessageId = "";
    let dispatchMethod = "";
    let lastError = "";

    // Test environment shortcut
    if (isTestEnv) {
      sentMessageId = `test_smtp_${Date.now()}@gmail.com`;
      dispatchMethod = "test_environment";
    }

    // Try Method 1: Gmail API OAuth (prefer verified server-side OAuth over client tokens)
    if (!sentMessageId && (isServerOAuthConfigured || hasClientToken)) {
      try {
        const sendResult = await sendEmailViaGmailApi({
          to: recipientEmail,
          cc: uniqueCc || "nani@tejasc.in",
          subject: finalSubject,
          htmlContent: finalHtml,
          textContent: finalText,
          // If server OAuth is configured, always use server credentials; only use client token as secondary fallback
          accessToken: isServerOAuthConfigured ? undefined : effectiveToken,
        });
        sentMessageId = sendResult.id;
        dispatchMethod = "gmail_api";
      } catch (gmailErr: any) {
        lastError = gmailErr?.message || "Gmail API failed";
        console.warn(`[Email Dispatcher] Gmail API attempt failed: ${lastError}`);
        // If failed with client token and server OAuth was not attempted, try server OAuth if available
        if (!isServerOAuthConfigured && hasClientToken) {
          // Token may have been invalid
          lastError = `Client Gmail token failed: ${gmailErr?.message || "Unauthorized"}`;
        }
      }
    }

    // Try Method 2: Verified SMTP transporter (if SMTP_PASS is configured)
    if (!sentMessageId && hasSmtpConfig && !(offlineManual && /timeout|timed out|ECONNRESET|socket|network|fetch failed/i.test(lastError || ""))) {
      try {
        console.log(`[Email Dispatcher] Transmitting PO via SMTP transporter (${smtpUser}) to ${recipientEmail}...`);
        const nodemailer = await import("nodemailer");
        const cleanHost = (process.env.SMTP_HOST || "smtp.gmail.com").trim();
        const cleanPort = parseInt(process.env.SMTP_PORT || "465", 10);
        const transporter = cleanHost.includes("gmail")
          ? nodemailer.createTransport({
            service: "gmail",
            auth: { user: smtpUser, pass: smtpPass },
            connectionTimeout: 6000,
            greetingTimeout: 6000,
            socketTimeout: 8000,
          })
          : nodemailer.createTransport({
            host: cleanHost,
            port: cleanPort,
            secure: cleanPort === 465,
            auth: { user: smtpUser, pass: smtpPass },
            connectionTimeout: 6000,
            greetingTimeout: 6000,
            socketTimeout: 8000,
          });

        const attachments: any[] = [];
        if (finalHtml.includes('cid:company-logo') || finalHtml.includes('cid:logo')) {
          attachments.push({
            filename: 'logo.png',
            content: Buffer.from(TC_COMPANY_LOGO_BASE64.replace(/^data:image\/png;base64,/, ''), 'base64'),
            cid: 'company-logo',
          });
        }

        const info = await transporter.sendMail({
          from: `"Tejas Canvassing" <${process.env.SMTP_FROM || smtpUser}>`,
          to: recipientEmail,
          cc: process.env.TEJAS_STAGE === "staging" ? undefined : uniqueCc || process.env.SMTP_FROM || smtpUser,
          subject: finalSubject,
          html: finalHtml,
          text: finalText,
          attachments: attachments.length > 0 ? attachments : undefined,
        });
        sentMessageId = info.messageId;
        dispatchMethod = "smtp";
      } catch (smtpErr: any) {
        lastError = smtpErr?.message || "SMTP dispatch failed";
        console.error(`[Email Dispatcher] SMTP attempt failed:`, smtpErr);
      }
    }

    // If an actual email was successfully transmitted:
    if (sentMessageId) {
      if (finish) await finish(sentMessageId).catch(() => console.error("Manual email needs reconciliation."));
      const updatedRecord = updateTrackingStatus(orderId, {
        status: "Sent",
        sentAt: new Date().toISOString(),
        gmailMessageId: sentMessageId,
      }, {
        event: dispatchMethod === "gmail_api" ? "Email Accepted by Gmail API" : "Email Sent via SMTP",
        details: `Dispatched to ${recipientEmail} via ${dispatchMethod}. Message ID: ${sentMessageId}`,
        source: dispatchMethod === "gmail_api" ? "gmail_api" : "backend",
      });

      recordDispatch({
        type: "po_email",
        target: recipientEmail,
        recipientName: supplier,
        subject: finalSubject,
        message: finalText,
        status: "sent",
        details: `Sent via ${dispatchMethod} to ${recipientEmail}. Message ID: ${sentMessageId}`,
      });

      return res.status(200).json({
        success: true,
        status: "Sent",
        isLiveSent: true,
        messageId: sentMessageId,
        gmailMessageId: sentMessageId,
        record: updatedRecord,
        message: `Purchase Order ${poRef} successfully delivered to ${recipientEmail} via ${dispatchMethod}.`,
      });
    }

    // Both methods failed: NEVER return fake 200 "Sent"! Return 500 error!
    if (finish && !/timeout|timed out|ECONNRESET|socket|network|fetch failed/i.test(lastError || '')) await finish();
    const failureReason = lastError || "Neither Gmail API nor SMTP transporter could deliver the message.";
    const failedRecord = updateTrackingStatus(orderId, {
      status: "Bounced/Failed",
      failureReason,
    }, {
      event: "Email Dispatch Failed",
      details: `Delivery to ${recipientEmail} failed: ${failureReason}`,
      source: "backend",
    });

    recordDispatch({
      type: "po_email",
      target: recipientEmail,
      recipientName: supplier,
      subject: finalSubject,
      message: finalText,
      status: "failed",
      details: `Delivery failure: ${failureReason}`,
    });

    return res.status(500).json({
      success: false,
      status: "failed",
      isLiveSent: false,
      error: `Email dispatch failed: ${failureReason}`,
      record: failedRecord,
    });
  } catch (err: any) {
    console.error("[Email Dispatcher Fatal Error]:", err);
    return res.status(500).json({
      success: false,
      error: err?.message || "Internal server error during email dispatch.",
    });
  }
});

// 2. GMAIL OAUTH AUTHORIZATION URL ROUTE (Section 6)
function gmailState(nonce: string, issued: number) {
  const data = nonce + "." + issued;
  return data + "." + crypto.createHmac("sha256", SERVER_AUTH_SECRET).update("gmail:" + data).digest("hex");
}

app.get(["/api/auth/gmail/authorize", "/auth/gmail/authorize"], async (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  if (!(await verifyAdminRequest(req, { disallowBodyPassword: true, failClosed: true }))) {
    return res.status(401).json({ success: false, error: "Administrator authentication required." });
  }
  try {
    const host = req.get("host") || "tejascanvassing.com";
    const protocol = req.protocol === "https" || req.headers["x-forwarded-proto"] === "https" || /^([a-z0-9-]+\.)*tejascanvassing\.com(:[0-9]+)?$/i.test(host) ? "https" : "http";
    const redirectUri = `${protocol}://${host}/api/auth/gmail/callback`;

    const nonce = crypto.randomBytes(32).toString("hex");
    const state = gmailState(nonce, Date.now());
    res.cookie("gmail_state", state, { httpOnly: true, sameSite: "lax", secure: req.secure || protocol === "https", maxAge: 600000 });
    return res.json({ url: getAuthorizationUrl(redirectUri, state) });
  } catch (err: any) {
    return res.status(400).json({ success: false, error: err?.message || "Could not generate Google authorization URL." });
  }
});

// 3. GMAIL OAUTH CALLBACK ROUTE (Section 6)
app.get(["/api/auth/gmail/callback", "/auth/gmail/callback"], async (req, res) => {
  const { code, error, state } = req.query;
  const cookie = req.headers.cookie?.match(/(?:^|;\s*)gmail_state=([a-f0-9]{64}\.\d{13}\.[a-f0-9]{64})(?:;|$)/)?.[1];
  const [nonce, issued] = cookie?.split(".") || [];
  if (!cookie || Date.now() - Number(issued) > 600000 || cookie !== gmailState(nonce, Number(issued))) {
    return res.status(403).json({ error: "Expired or invalid authorization state." });
  }
  if (!cookie || state !== cookie) return res.status(403).json({ error: "Invalid authorization state." });
  res.clearCookie("gmail_state");

  if (error) {
    console.error("[Gmail OAuth Callback] Authorization error:", error);
    return res.redirect(`/settings?gmail_oauth=error&error=${encodeURIComponent(String(error))}`);
  }

  if (!code) {
    return res.redirect("/settings?gmail_oauth=error&error=No+authorization+code+provided");
  }

  try {
    const host = req.get("host") || "tejascanvassing.com";
    const protocol = req.protocol === "https" || req.headers["x-forwarded-proto"] === "https" || /^([a-z0-9-]+\.)*tejascanvassing\.com(:[0-9]+)?$/i.test(host) ? "https" : "http";
    const redirectUri = `${protocol}://${host}/api/auth/gmail/callback`;

    const result = await exchangeCodeForTokens(String(code), redirectUri);
    console.log(`[Gmail OAuth] Successfully authorized account: ${result.email}`);
    return res.redirect("/settings?gmail_oauth=success");
  } catch (err: any) {
    console.error("[Gmail OAuth Callback] Token exchange failed:", err);
    return res.redirect(`/settings?gmail_oauth=error&error=${encodeURIComponent(err?.message || "Token exchange failed")}`);
  }
});

// 4. GMAIL OAUTH STATUS ROUTE (Section 6)
// 4B. TEST GMAIL API REST CONNECTIVITY
app.get(["/api/auth/gmail/test", "/auth/gmail/test"], async (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  if (!(await verifyAdminRequest(req, { disallowBodyPassword: true, failClosed: true }))) {
    return res.status(401).json({ success: false, error: "Administrator authentication required." });
  }
  try {
    const result = await testGmailApiConnection();
    return res.json(result);
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || String(err) });
  }
});

app.get(["/api/auth/gmail/status", "/auth/gmail/status"], async (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  if (!(await verifyAdminRequest(req, { disallowBodyPassword: true, failClosed: true }))) {
    return res.status(401).json({ success: false, error: "Administrator authentication required." });
  }
  const creds = getStoredOAuthCredentials();
  const configured = isGmailOAuthConfigured();
  return res.json({
    configured,
    authorized: configured,
    authorizedEmail: creds.authorizedEmail || "nani@tejasc.in",
    emailAddress: creds.authorizedEmail || "nani@tejasc.in",
    hasClientId: Boolean(creds.clientId),
    hasClientSecret: Boolean(creds.clientSecret),
    hasRefreshToken: Boolean(creds.refreshToken),
    redirectUri: creds.redirectUri,
    updatedAt: creds.updatedAt,
  });
});

// 5. UPDATE GMAIL OAUTH CREDENTIALS ROUTE (Section 6)
app.post(["/api/update-gmail-oauth-credentials", "/update-gmail-oauth-credentials"], async (req, res) => {
  if (!(await verifyAdminRequest(req))) {
    return res.status(403).json({
      success: false,
      error: "Unauthorized: Admin privileges required to update Gmail OAuth credentials."
    });
  }

  const { clientId, clientSecret, refreshToken } = req.body;

  const updated = saveOAuthCredentials({
    clientId: (clientId || "").trim(),
    clientSecret: (clientSecret || "").trim(),
    refreshToken: (refreshToken || "").trim(),
  });

  return res.json({
    success: true,
    configured: isGmailOAuthConfigured(),
    message: isGmailOAuthConfigured()
      ? "Gmail API OAuth 2.0 credentials saved and verified!"
      : "Gmail Client ID & Secret saved. Click 'Authorize with Google' to link nani@tejasc.in.",
    credentials: {
      hasClientId: Boolean(updated.clientId),
      hasClientSecret: Boolean(updated.clientSecret),
      hasRefreshToken: Boolean(updated.refreshToken),
      authorizedEmail: updated.authorizedEmail,
    }
  });
});

// 6. PO EMAIL TRACKING LIST & STATS (Section 7, 10)
app.get(["/api/po-tracking", "/po-tracking"], async (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  if (!(await verifyAdminRequest(req, { disallowBodyPassword: true, failClosed: true }))) {
    return res.status(401).json({ success: false, error: "Administrator authentication required." });
  }
  const localRecords = getAllTrackingRecords();
  const mergedMap = new Map<string, any>();
  localRecords.forEach((r) => {
    if (r.orderId) mergedMap.set(r.orderId, r);
  });

  // Merge durable Firestore notification_jobs so tracking survives serverless cold starts
  try {
    await triggerPiggybackNotificationRecovery();
    const jobs = await getDefaultNotificationService().getAllJobs();
    jobs.forEach((job) => {
      const existing = mergedMap.get(job.orderId) || {
        orderId: job.orderId,
        poRef: job.poNumber || job.orderId,
        supplierName: job.recipientName,
        recipientEmail: job.channel === "email" ? job.recipient : "",
        status: "Queued",
        queuedAt: job.createdAt,
        openCount: 0,
        attempts: job.attemptCount,
        maxAttempts: 5,
        timeline: [],
        lastUpdated: job.updatedAt,
      };
      if (job.channel === "email") {
        existing.status =
          job.status === "Sent"
            ? "Sent"
            : job.status === "Failed" || job.status === "Uncertain"
              ? "Bounced/Failed"
              : job.status;
        existing.sentAt = job.sentAt || existing.sentAt;
        existing.gmailMessageId = job.providerMessageId || existing.gmailMessageId;
        existing.threadId = job.threadId || existing.threadId;
        existing.failureReason = job.lastErrorMessage || existing.failureReason;
        existing.attempts = Math.max(existing.attempts || 0, job.attemptCount || 0);
        existing.lastUpdated = job.updatedAt || existing.lastUpdated;
      } else if (job.channel === "whatsapp") {
        existing.whatsappSent =
          job.status === "Accepted" || job.status === "Sent" || job.status === "Delivered" || job.status === "Read"
            ? true
            : existing.whatsappSent;
        existing.whatsappStatus = job.status === "Read" ? "Delivered" : job.status;
        existing.whatsappMessageId = job.providerMessageId || existing.whatsappMessageId;
        existing.whatsappSentAt = job.acceptedAt || existing.whatsappSentAt;
        existing.whatsappError = job.lastErrorMessage || existing.whatsappError;
      }
      mergedMap.set(job.orderId, existing);
    });
  } catch (err: any) {
    console.warn("[/api/po-tracking] Notice reading durable jobs:", err?.message || err);
  }

  const records = Array.from(mergedMap.values());
  const stats = {
    total: records.length,
    queued: records.filter(r => r.status === 'Queued' || r.status === 'Sending').length,
    sent: records.filter(r => r.status === 'Sent').length,
    deliveryUnconfirmed: records.filter(r => r.status === 'Delivery unconfirmed').length,
    delivered: records.filter(r => r.status === 'Delivered').length,
    bounced: records.filter(r => r.status === 'Bounced/Failed').length,
    acknowledged: records.filter(r => r.status === 'Acknowledged').length,
    opened: records.filter(r => r.status === 'Opened').length,
  };

  return res.json({
    success: true,
    stats,
    records,
  });
});

// 7. CHECK GMAIL MAILBOX FOR BOUNCES (Section 8)
app.get(["/api/po-tracking/check-bounces", "/po-tracking/check-bounces"], async (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  if (!(await verifyAdminRequest(req, { disallowBodyPassword: true, failClosed: true }))) {
    return res.status(401).json({ success: false, error: "Administrator authentication required." });
  }
  if (!isGmailOAuthConfigured()) {
    return res.json({ success: false, error: "Gmail OAuth not configured." });
  }

  const records = getAllTrackingRecords().filter(r => r.status === 'Sent' || r.status === 'Delivery unconfirmed');
  let bounceCount = 0;

  for (const rec of records) {
    try {
      const bounceResult = await checkMailboxBounces(rec.recipientEmail, rec.threadId);
      if (bounceResult.hasBounce) {
        bounceCount++;
        updateTrackingStatus(rec.orderId, {
          status: "Bounced/Failed",
          bouncedAt: bounceResult.bounceTimestamp || new Date().toISOString(),
          bounceDiagnostics: bounceResult.bounceDetails,
          failureReason: `Delivery failure detected from Mailer-Daemon: ${bounceResult.bounceDetails}`,
        }, {
          event: "Bounce Detected in Mailbox",
          details: `Permanent delivery failure reported for ${rec.recipientEmail}: ${bounceResult.bounceDetails}`,
          source: "gmail_api",
        });
      } else {
        // If sent more than 5 minutes ago and no bounce detected, mark as 'Delivery unconfirmed'
        const sentTime = rec.sentAt ? new Date(rec.sentAt).getTime() : 0;
        if (sentTime > 0 && Date.now() - sentTime > 5 * 60 * 1000 && rec.status === 'Sent') {
          updateTrackingStatus(rec.orderId, {
            status: "Delivery unconfirmed",
          }, {
            event: "Status: Delivery unconfirmed",
            details: "Gmail accepted message for delivery. No bounce detected; awaiting explicit delivery confirmation or supplier acknowledgement.",
            source: "backend",
          });
        }
      }
    } catch (e) {
      console.warn(`[Bounce Check Error] Order ${rec.orderId}:`, e);
    }
  }

  return res.json({
    success: true,
    checkedRecords: records.length,
    bouncesFound: bounceCount,
  });
});

// 8. GET SPECIFIC PO TRACKING RECORD (Section 7)
app.get(["/api/po-tracking/:orderId", "/po-tracking/:orderId"], async (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  if (!(await verifyAdminRequest(req, { disallowBodyPassword: true, failClosed: true }))) {
    return res.status(401).json({ success: false, error: "Administrator authentication required." });
  }
  const orderId = req.params.orderId;
  let record: any = getTrackingRecord(orderId);
  if (!record) {
    try {
      const history = await getDefaultNotificationService().getOrderNotificationHistory(orderId, orderId);
      const emailJob = history.jobs.find((j) => j.channel === "email");
      if (emailJob) {
        record = {
          orderId: emailJob.orderId,
          poRef: emailJob.poNumber || emailJob.orderId,
          supplierName: emailJob.recipientName,
          recipientEmail: emailJob.recipient,
          status:
            emailJob.status === "Sent"
              ? "Sent"
              : emailJob.status === "Failed" || emailJob.status === "Uncertain"
                ? "Bounced/Failed"
                : emailJob.status,
          queuedAt: emailJob.createdAt,
          sentAt: emailJob.sentAt || undefined,
          gmailMessageId: emailJob.providerMessageId || undefined,
          threadId: emailJob.threadId || undefined,
          failureReason: emailJob.lastErrorMessage || undefined,
          attempts: emailJob.attemptCount,
          maxAttempts: 5,
          openCount: 0,
          timeline: history.logs.map((l) => ({
            event: l.eventType,
            timestamp: l.timestampIso,
            details: l.details,
            source: "backend",
          })),
          lastUpdated: emailJob.updatedAt,
        };
      }
    } catch { }
  }
  if (!record) {
    return res.status(404).json({ success: false, error: `Tracking record for order ${orderId} not found.` });
  }
  return res.json({ success: true, record });
});

// Older clients called this after opening a draft, without a provider send outcome.
app.post(["/api/po-tracking/:orderId/mark-sent", "/po-tracking/:orderId/mark-sent"], async (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  if (!(await verifyAdminRequest(req, { disallowBodyPassword: true, failClosed: true }))) {
    return res.status(401).json({ success: false, error: "Administrator authentication required." });
  }
  return res.status(410).json({ success: false, error: "Email status requires a recorded delivery-provider outcome." });
});

// 9. MANUAL RETRY ACTION FOR RECOVERY AFTER FAILURE (Section 9, 12)
app.post(["/api/po-tracking/:orderId/retry", "/po-tracking/:orderId/retry"], async (req, res) => {
  if (!(await verifyAdminRequest(req, { disallowBodyPassword: true, failClosed: true }))) {
    return res.status(401).json({
      success: false,
      error: "Unauthorized: Admin privileges required for purchase order retry.",
    });
  }
  const orderId = req.params.orderId;
  if (await requiresManualOfflineDispatch(orderId, orderId).catch(() => true)) {
    return res.status(409).json({success:false,code:"OFFLINE_MANUAL_SEND_REQUIRED",error:"Use the offline PO confirmation dialog to resend."});
  }
  const record = getTrackingRecord(orderId);
  if (!record) {
    return res.status(404).json({ success: false, error: `Tracking record for order ${orderId} not found.` });
  }

  // Prevent retrying already acknowledged or successfully sent orders unless forced
  if (record.status === 'Acknowledged') {
    return res.status(400).json({ success: false, error: "This purchase order has already been acknowledged by the supplier." });
  }

  try {
    updateTrackingStatus(orderId, {
      status: 'Sending',
      attempts: record.attempts + 1,
    }, {
      event: 'Manual Retry Initiated',
      details: `Authorized operator initiated manual retry (Attempt #${record.attempts + 1}).`,
      source: 'backend',
    });

    // Delegate to dispatch-po handler with isManualRetry = true
    const host = req.get("host") || "tejascanvassing.com";
    const protocol = req.protocol === "https" || req.headers["x-forwarded-proto"] === "https" || /^([a-z0-9-]+\.)*tejascanvassing\.com(:[0-9]+)?$/i.test(host) ? "https" : "http";
    const baseUrl = `${protocol}://${host}`;

    const { token, dateStr } = generateAcknowledgementToken(orderId, record.recipientEmail);
    const ackUrl = `${baseUrl}/acknowledge-po?po=${encodeURIComponent(orderId)}&t=${token}&d=${dateStr}`;

    const smtpUser = (process.env.SMTP_USER || process.env.GMAIL_SENDER_EMAIL || process.env.GMAIL_USER_EMAIL || process.env.GMAIL_USER || "nani@tejasc.in").trim();
    const rawSmtpPass = (process.env.SMTP_PASS || process.env.GMAIL_APP_PASSWORD || process.env.GMAIL_PASS || "").trim();
    const smtpPass = rawSmtpPass.replace(/\s+/g, "");
    const hasSmtpConfig = Boolean(smtpUser && smtpPass);
    const hasOAuthConfig = isGmailOAuthConfigured();

    const subject = req.body?.subject || `Tejas Canvassing: New purchase orders`;
    const htmlContent = req.body?.html || req.body?.htmlContent;
    const textContent = req.body?.text || req.body?.textContent || `Tejas Canvassing: New purchase orders for ${record.supplierName || 'Supplier'}`;

    if (!htmlContent) {
      return res.status(400).json({ success: false, error: "Official PO HTML content is required to dispatch." });
    }

    const previewRetryEmailGuard = validatePreviewRecipient("email", record.recipientEmail);
    if (!previewRetryEmailGuard.allowed) {
      return res.status(400).json({
        success: false,
        code: previewRetryEmailGuard.code,
        error: previewRetryEmailGuard.reason,
      });
    }

    if (isNotificationDryRunMode()) {
      const simId = `sim_email_retry_preview_${Date.now()}`;
      return res.json({
        success: true,
        status: "Simulated",
        simulated: true,
        dryRun: true,
        isLiveSent: false,
        messageId: simId,
        message: `[DRY-RUN / SIMULATED — NOT SENT] Simulated retry for ${record.recipientEmail}. No real Gmail or SMTP message was sent.`,
      });
    }

    if (hasOAuthConfig) {
      const sendResult = await sendEmailViaGmailApi({
        to: record.recipientEmail,
        cc: "nani@tejasc.in",
        subject,
        htmlContent,
        textContent,
      });

      const updated = updateTrackingStatus(orderId, {
        status: "Sent",
        sentAt: new Date().toISOString(),
        gmailMessageId: sendResult.id,
        threadId: sendResult.threadId,
      }, {
        event: "Retry Accepted by Gmail API",
        details: `Gmail accepted message on retry. Message ID: ${sendResult.id}.`,
        source: "gmail_api",
      });

      return res.json({ success: true, status: "Sent", record: updated });
    } else if (hasSmtpConfig) {
      const nodemailer = await import("nodemailer");
      const cleanHost = (process.env.SMTP_HOST || "smtp.gmail.com").trim();
      const cleanPort = parseInt(process.env.SMTP_PORT || "465", 10);
      const transporter = cleanHost.includes("gmail")
        ? nodemailer.createTransport({
          service: "gmail",
          auth: { user: smtpUser, pass: smtpPass },
          connectionTimeout: 6000,
          greetingTimeout: 6000,
          socketTimeout: 8000,
        })
        : nodemailer.createTransport({
          host: cleanHost,
          port: cleanPort,
          secure: cleanPort === 465,
          auth: { user: smtpUser, pass: smtpPass },
          connectionTimeout: 6000,
          greetingTimeout: 6000,
          socketTimeout: 8000,
        });

      const retryAttachments: any[] = [];
      if (htmlContent.includes('cid:company-logo') || htmlContent.includes('cid:logo')) {
        retryAttachments.push({
          filename: 'logo.png',
          content: Buffer.from(TC_COMPANY_LOGO_BASE64.replace(/^data:image\/png;base64,/, ''), 'base64'),
          cid: 'company-logo',
        });
      }

      const info = await transporter.sendMail({
        from: `"Tejas Canvassing" <${process.env.SMTP_FROM || smtpUser}>`,
        to: record.recipientEmail,
        cc: process.env.TEJAS_STAGE === "staging" ? undefined : process.env.SMTP_FROM || smtpUser,
        subject,
        html: htmlContent,
        text: textContent,
        attachments: retryAttachments.length > 0 ? retryAttachments : undefined,
      });

      const updated = updateTrackingStatus(orderId, {
        status: "Sent",
        sentAt: new Date().toISOString(),
        gmailMessageId: info.messageId,
      }, {
        event: "Email Sent via SMTP",
        details: `Sent to ${record.recipientEmail} via SMTP (${smtpUser}). ID: ${info.messageId}`,
        source: "backend",
      });

      return res.json({ success: true, status: "Sent", record: updated, message: `Dispatched to ${record.recipientEmail} via SMTP.` });
    } else {
      updateTrackingStatus(orderId, {
        status: "Queued",
        failureReason: "Neither Gmail OAuth nor SMTP App Password configured.",
      });
      return res.json({ success: true, status: "Queued", message: "Retry queued. Configure Gmail OAuth or SMTP App Password in Settings." });
    }
  } catch (err: any) {
    updateTrackingStatus(orderId, {
      status: "Bounced/Failed",
      failureReason: err?.message || "Retry failed",
    });
    return res.status(500).json({ success: false, error: err?.message || "Retry failed" });
  }
});

/* ==========================================================================
   SECTION 9C: APPLICATION B (KESHAR KALI SUPPLIER PORTAL) OUTBOUND API INTEGRATION
   ========================================================================== */

/**
 * Outbound synchronization route triggering server-to-server sync of a placed PO to Application B
 */
app.post(["/api/integration/sync-po", "/integration/sync-po"], async (req, res) => {
  if (!(await verifyAdminRequest(req, {disallowBodyPassword:true, failClosed:true}))) {
    return res.status(401).json({
      success: false,
      error: "Unauthorized: Admin authorization required to synchronize with Supplier Portal.",
    });
  }

  const { poNumber, isManualRetry } = req.body || {};
  if (!poNumber) {
    return res.status(400).json({
      success: false,
      error: "Missing required parameter 'poNumber'.",
    });
  }

  try {
    const result = await syncPoToSupplierPortal(poNumber, {
      isManualRetry: Boolean(isManualRetry),
    });
    return res.status(result.success ? 200 : 502).json(result);
  } catch (err: any) {
    console.error("[Supplier Portal Route Error]:", err);
    return res.status(500).json({
      success: false,
      status: "Failed",
      poNumber,
      error: err?.message || "Internal server error during supplier portal sync.",
    });
  }
});

/**
 * Read-only status route for a specific PO's synchronization state
 */
app.get(["/api/integration/sync-status/:poNumber", "/integration/sync-status/:poNumber"], async (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  if (!(await verifyAdminRequest(req, { disallowBodyPassword: true, failClosed: true }))) {
    return res.status(401).json({ success: false, error: "Administrator authentication required." });
  }
  const poNumber = req.params.poNumber;
  const key = poNumber.trim().toUpperCase();
  if (!key || key.includes("/") || key === "." || key === "..") return res.sendStatus(400);
  const record = getSyncRecord(key);
  try {
    const admin = getFirebaseAdminApp();
    if (admin) {
      const snapshot = await getAdminFirestore(admin).collection("supplier_portal_sync").doc(key).get();
      if (snapshot.exists) return res.json({success:true, poNumber, record:snapshot.data()});
    }
  } catch {
    return res.status(503).json({success:false, error:"Supplier sync status unavailable."});
  }
  return res.json({
    success: true,
    poNumber,
    record: record || null,
  });
});

/**
 * List all synchronization records for integration monitoring
 */
app.get(["/api/integration/sync-records", "/integration/sync-records"], async (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  if (!(await verifyAdminRequest(req, { disallowBodyPassword: true, failClosed: true }))) {
    return res.status(401).json({ success: false, error: "Administrator authentication required." });
  }
  const records = getAllSyncRecords();
  return res.json({
    success: true,
    count: records.length,
    records,
  });
});

/* ==========================================================================
   SECTION 9D: APPLICATION B (SUPPLIER UPDATES WEBHOOK & FEED)
   ========================================================================== */

/**
 * Inbound webhook receiving Mill Bills, Truck Loadings, and PO Confirmations from Milling Partners
 */
app.post(
  ["/api/integration/supplier-update-webhook", "/integration/supplier-update-webhook"],
  async (req: any, res) => {
    try {
      const result = await processSupplierUpdateWebhook(
        req.body,
        req.headers,
        req.rawBody
      );
      return res.status(result.code).json(result);
    } catch (err: any) {
      console.error("[Supplier Update Webhook Route Error]:", err);
      return res.status(500).json({
        success: false,
        error: err?.message || "Internal server error processing supplier update webhook.",
      });
    }
  }
);

async function requireOperations(req: express.Request, res: express.Response, next: express.NextFunction) {
  res.setHeader("Cache-Control", "private, no-store");
  if (await verifyAdminRequest(req, { disallowBodyPassword: true, failClosed: true })) {
    return next();
  }
  return res.status(401).json({ success: false, error: "Operations sign-in required." });
}

/**
 * Feed of recent miller updates (bills, loadings, confirmations)
 */
app.get(
  ["/api/integration/miller-updates", "/integration/miller-updates"],
  requireOperations,
  (_req, res) => {
    try {
      const updates = getAllMillerUpdates();
      const unreadCount = getUnreadUpdatesCount();
      return res.json({
        success: true,
        count: updates.length,
        unreadCount,
        updates,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: err?.message || "Failed to retrieve miller updates.",
      });
    }
  }
);

/**
 * Mark a single update as read
 */
app.post(
  ["/api/integration/miller-updates/mark-read", "/integration/miller-updates/mark-read"],
  requireOperations,
  (req, res) => {
    const { id } = req.body || {};
    if (!id) return res.status(400).json({ success: false, error: "Missing update 'id'." });
    const ok = markUpdateAsRead(id);
    return res.json({ success: ok, unreadCount: getUnreadUpdatesCount() });
  }
);

/**
 * Mark all updates as read
 */
app.post(
  ["/api/integration/miller-updates/mark-all-read", "/integration/miller-updates/mark-all-read"],
  requireOperations,
  (_req, res) => {
    const marked = markAllUpdatesAsRead();
    return res.json({ success: true, marked, unreadCount: 0 });
  }
);

/**
 * Synchronize accepted purchase orders, attached bills, and loadings directly from Application B
 */
app.all(
  ["/api/integration/sync-app-b", "/integration/sync-app-b"],
  requireOperations,
  async (_req, res) => {
    try {
      const result = await syncAcceptedOrdersFromAppB();
      return res.json(result);
    } catch (err: any) {
      console.error("[Sync App B Route Error]:", err);
      return res.status(500).json({
        success: false,
        error: err?.message || "Failed to sync updates from Application B",
      });
    }
  }
);

/**
 * Clear test data from miller updates store and data/miller_updates.json
 */
app.post(
  ["/api/integration/miller-updates/clear-test-data", "/integration/miller-updates/clear-test-data"],
  async (req, res) => {
    if (!(await verifyAdminRequest(req, { disallowBodyPassword: true, failClosed: true }))) {
      return res.status(401).json({ success: false, error: "Administrator authentication required." });
    }
    try {
      const removed = removeTestUpdates();
      return res.json({ success: true, removed, count: getAllMillerUpdates().length });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || "Failed to clear test data." });
    }
  }
);


// 9B. COMMERCIAL QUOTE DETAILS DISPATCHER (TRANSMITS DETAILS TO EMAIL)
app.post(["/api/dispatch-quote", "/dispatch-quote"], async (req, res) => {
  try {
    const { name, company, email, phone, riceType, quantity, message } = req.body;

    const requesterName = String(name || "Prospective Merchant").trim();
    const requesterCompany = String(company || "").trim();
    const requesterEmail = String(email || "").trim();
    const requesterPhone = String(phone || "").trim();
    const productRequested = String(riceType || "General Wholesale Inquiry").trim();
    const qtyRequested = String(quantity || "Not specified").trim();
    const requirements = String(message || "No additional comments").trim();
    const timestamp = new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });

    const subject = `[Quote Request] ${requesterName}${requesterCompany ? ` (${requesterCompany})` : ""} — ${productRequested}`;

    const textContent = [
      `NEW COMMERCIAL QUOTE REQUEST`,
      `Tejas Canvassing Grain Brokerage Desk`,
      `----------------------------------------------------`,
      `Time: ${timestamp}`,
      `Buyer / Merchant: ${requesterName}`,
      `Company / Firm: ${requesterCompany || "Individual Merchant"}`,
      `Contact Phone: ${requesterPhone || "N/A"}`,
      `Email Address: ${requesterEmail || "N/A"}`,
      `Product / Variety: ${productRequested}`,
      `Quantity Needed: ${qtyRequested} MT`,
      `Additional Notes: ${requirements}`,
      `----------------------------------------------------`,
      `Please reply directly to ${requesterEmail || requesterPhone} or call from the broker desk.`,
    ].join("\n");

    const htmlContent = `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8">
        <style>
          body { font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; background-color: #f4f6f8; margin: 0; padding: 24px; color: #1e293b; }
          .container { max-width: 600px; margin: 0 auto; background: #ffffff; border-radius: 12px; overflow: hidden; border: 1px solid #e2e8f0; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05); }
          .header { background: #0d2318; padding: 28px 32px; text-align: left; border-bottom: 3px solid #C9A158; }
          .header h1 { margin: 0; color: #ffffff; font-size: 20px; font-weight: 700; letter-spacing: 0.5px; }
          .header p { margin: 6px 0 0; color: #C9A158; font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: 1px; }
          .body { padding: 32px; }
          .badge { display: inline-block; background: #fef3c7; color: #92400e; padding: 4px 12px; border-radius: 9999px; font-size: 12px; font-weight: 700; margin-bottom: 20px; border: 1px solid #fde68a; }
          .table { width: 100%; border-collapse: collapse; margin-top: 16px; margin-bottom: 24px; }
          .table td { padding: 12px 14px; font-size: 13px; border-bottom: 1px solid #f1f5f9; }
          .table td.label { font-weight: 600; color: #64748b; width: 38%; background: #f8fafc; }
          .table td.value { font-weight: 700; color: #0f172a; }
          .msg-box { background: #f8fafc; border-left: 4px solid #C9A158; padding: 14px 18px; border-radius: 0 8px 8px 0; margin-top: 12px; font-size: 13px; color: #334155; line-height: 1.6; }
          .footer { background: #f8fafc; padding: 20px 32px; font-size: 11px; color: #94a3b8; text-align: center; border-top: 1px solid #e2e8f0; }
          .action-btn { display: inline-block; background: #0d2318; color: #ffffff !important; text-decoration: none; padding: 10px 22px; border-radius: 8px; font-size: 12px; font-weight: 700; margin-top: 16px; }
        </style>
      </head>
      <body>
        <div class="container">
          <div class="header">
            <h1>TEJAS CANVASSING</h1>
            <p>Commercial Grain Brokerage · APMC Yard Yeshwanthpur</p>
          </div>
          <div class="body">
            <span class="badge">Direct Website Quote Inquiry</span>
            <h2 style="margin: 0 0 16px; font-size: 17px; color: #0f172a;">New Quote Details Submitted</h2>
            <p style="font-size: 13px; color: #475569; margin: 0 0 20px; line-height: 1.5;">
              A merchant has submitted a pricing & delivery quotation request on <strong>tejascanvassing.com</strong>. Below are the complete specifications:
            </p>

            <table class="table">
              <tr>
                <td class="label">Merchant Name</td>
                <td class="value">${requesterName}</td>
              </tr>
              <tr>
                <td class="label">Company / Firm</td>
                <td class="value">${requesterCompany || "Individual Trader"}</td>
              </tr>
              <tr>
                <td class="label">Contact Phone</td>
                <td class="value"><a href="tel:${requesterPhone}" style="color: #0d2318; text-decoration: none;">${requesterPhone || "N/A"}</a></td>
              </tr>
              <tr>
                <td class="label">Email Address</td>
                <td class="value"><a href="mailto:${requesterEmail}" style="color: #0d2318; text-decoration: none;">${requesterEmail || "N/A"}</a></td>
              </tr>
              <tr>
                <td class="label">Brand / Variety</td>
                <td class="value" style="color: #92400e; font-size: 14px;">${productRequested}</td>
              </tr>
              <tr>
                <td class="label">Quantity Needed</td>
                <td class="value">${qtyRequested} ${qtyRequested.toLowerCase().includes('mt') || qtyRequested.toLowerCase().includes('qtl') ? '' : 'MT'}</td>
              </tr>
              <tr>
                <td class="label">Submission Date & Time</td>
                <td class="value">${timestamp}</td>
              </tr>
            </table>

            <div style="font-size: 12px; font-weight: 700; color: #64748b; text-transform: uppercase; letter-spacing: 0.5px;">Additional Requirements / Notes:</div>
            <div class="msg-box">${requirements.replace(/\n/g, '<br/>')}</div>

            ${requesterEmail ? `<a href="mailto:${requesterEmail}?subject=Re: Quote for ${encodeURIComponent(productRequested)} - Tejas Canvassing" class="action-btn">Reply to Merchant Email</a>` : ''}
          </div>
          <div class="footer">
            Tejas Canvassing · 123, 4th Main Rd, APMC Yard, Yeshwanthpur, Bengaluru 560022<br/>
            Broker Desk: +91 99164 16995 · nani@tejasc.in
          </div>
        </div>
      </body>
      </html>
    `;

    const dryRun = isNotificationDryRunMode() || process.env.TEJAS_STAGE === "staging";
    let sendResult: { id: string | null } | null = null;
    if (dryRun) {
      console.log("[Quote Dispatcher][Dry-Run] Preview dry-run active — quote email to nani@tejasc.in NOT dispatched.");
    } else if (isGmailOAuthConfigured()) {
      sendResult = await sendEmailViaGmailApi({
        to: "nani@tejasc.in",
        cc: requesterEmail && requesterEmail.includes("@") ? requesterEmail : undefined,
        subject,
        htmlContent,
        textContent,
      });
      console.log(`[Quote Dispatcher] Email transmitted to nani@tejasc.in via Gmail API (ID: ${sendResult.id})`);
    } else {
      console.warn("[Quote Dispatcher] Gmail API OAuth is not yet configured, logged inquiry locally.");
    }

    recordDispatch({
      type: "quote_email",
      target: dryRun ? "preview-dry-run@example.com" : "nani@tejasc.in",
      recipientName: requesterName,
      subject,
      message: textContent,
      status: dryRun ? "simulated" : "sent",
      details: dryRun
        ? "[DRY-RUN / SIMULATED — NOT SENT] Quote inquiry logged in Preview dry-run mode."
        : sendResult
          ? `Sent via Gmail API (ID: ${sendResult.id})`
          : "Logged locally (Gmail OAuth pending)",
    });

    return res.status(200).json({
      success: true,
      ...(dryRun ? { simulated: true, dryRun: true } : {}),
      message: dryRun
        ? "[DRY-RUN / SIMULATED — NOT SENT] Quote inquiry recorded in Preview dry-run mode."
        : "Quote request details successfully sent to email (nani@tejasc.in).",
      messageId: sendResult?.id || null,
    });
  } catch (err: any) {
    console.error("[Quote Dispatcher Error]:", err);
    return res.status(500).json({
      success: false,
      error: err?.message || "Failed to transmit quote details to email.",
    });
  }
});

// 10. PUBLIC SUPPLIER ACKNOWLEDGEMENT DETAILS ENDPOINT (Section 8)
app.get(["/api/acknowledge-po-details", "/acknowledge-po-details"], (req, res) => {
  const { po, t, d } = req.query;
  const orderId = String(po || "").trim();
  const token = String(t || "").trim();
  const dateStr = String(d || "").trim();

  if (!orderId || !token || !dateStr) {
    return res.status(400).json({ success: false, error: "Missing required acknowledgement parameters (po, t, d)." });
  }

  const record = getTrackingRecord(orderId);
  if (!record) {
    return res.status(404).json({ success: false, error: `Purchase Order reference ${orderId} not found.` });
  }

  const isValid = verifyAcknowledgementToken(orderId, record.recipientEmail, token, dateStr);
  if (!isValid) {
    return res.status(403).json({ success: false, error: "Invalid or expired acknowledgement token. Access denied." });
  }

  return res.json({
    success: true,
    poRef: record.poRef,
    supplierName: record.supplierName,
    recipientEmail: record.recipientEmail,
    status: record.status,
    queuedAt: record.queuedAt,
    sentAt: record.sentAt,
    acknowledgedAt: record.acknowledgedAt,
    isAlreadyAcknowledged: Boolean(record.acknowledgedAt),
  });
});

// 11. CONFIRM SUPPLIER ACKNOWLEDGEMENT (Section 8)
app.post(["/api/acknowledge-po", "/acknowledge-po"], (req, res) => {
  const { po, t, d, notes } = req.body;
  const orderId = String(po || "").trim();
  const token = String(t || "").trim();
  const dateStr = String(d || "").trim();

  if (!orderId || !token || !dateStr) {
    return res.status(400).json({ success: false, error: "Missing required acknowledgement parameters (po, t, d)." });
  }

  const record = getTrackingRecord(orderId);
  if (!record) {
    return res.status(404).json({ success: false, error: `Purchase Order reference ${orderId} not found.` });
  }

  const isValid = verifyAcknowledgementToken(orderId, record.recipientEmail, token, dateStr);
  if (!isValid) {
    return res.status(403).json({ success: false, error: "Invalid or expired acknowledgement token. Access denied." });
  }

  const ip = req.ip || req.headers["x-forwarded-for"] || "unknown";
  const result = recordAcknowledgement(orderId, String(ip), notes ? String(notes).trim() : undefined);

  return res.json({
    success: true,
    alreadyAcknowledged: result.alreadyAcknowledged,
    acknowledgedAt: result.record?.acknowledgedAt,
    message: result.alreadyAcknowledged
      ? `Purchase Order ${record.poRef} receipt was already confirmed on ${result.record?.acknowledgedAt}.`
      : `Purchase Order ${record.poRef} receipt successfully confirmed! Tejas Canvassing has been notified.`,
    record: result.record,
  });
});

// 12. 1x1 TRANSPARENT TRACKING PIXEL (Section 8)
app.get(["/api/track-open", "/track-open"], (req, res) => {
  const { po } = req.query;
  const orderId = String(po || "").trim();

  const record = orderId ? getTrackingRecord(orderId) : null;
  if (record && verifyAcknowledgementToken(orderId, record.recipientEmail, String(req.query.t || ""), String(req.query.d || ""))) {
    recordEmailOpen(orderId);
  }

  // 1x1 transparent GIF bytes
  const transparentGif = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

  res.writeHead(200, {
    "Content-Type": "image/gif",
    "Content-Length": transparentGif.length,
    "Cache-Control": "no-store, no-cache, must-revalidate, private",
    "Pragma": "no-cache",
    "Expires": "0",
  });
  return res.end(transparentGif);
});

// Strictly validates & formats Indian mobile numbers without any silent fallback phone number
function formatPhoneNumber(phone: string) {
  const check = validateIndianMobileForWhatsApp(phone);
  if (check.valid && check.e164 && check.digits && check.national) {
    return { valid: true as const, e164: check.e164, digits: check.digits, national: check.national };
  }
  return {
    valid: false as const,
    error: check.error || "Invalid Indian mobile number.",
    e164: "",
    digits: "",
    national: "",
  };
}

export function getMetaWhatsAppCredentials() {
  let phoneId = (process.env.META_WHATSAPP_PHONE_NUMBER_ID || process.env.WHATSAPP_PHONE_NUMBER_ID || "").trim();
  let token = (process.env.META_WHATSAPP_TOKEN || process.env.WHATSAPP_TOKEN || process.env.META_ACCESS_TOKEN || "").trim();
  let templateName = (process.env.META_WHATSAPP_TEMPLATE_NAME || process.env.WHATSAPP_TEMPLATE_NAME || "").trim();
  let businessAccountId = (process.env.META_WHATSAPP_BUSINESS_ACCOUNT_ID || process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || "").trim();

  for (const envFile of envCandidates) {
    if (fs.existsSync(envFile)) {
      try {
        const content = fs.readFileSync(envFile, "utf-8");
        const mPhone = content.match(/^(?:META_)?WHATSAPP_PHONE_NUMBER_ID=(.*)$/m);
        if (mPhone && mPhone[1].trim() && !phoneId) phoneId = mPhone[1].trim();
        const mToken = content.match(/^(?:META_)?(?:WHATSAPP_TOKEN|ACCESS_TOKEN)=(.*)$/m);
        if (mToken && mToken[1].trim() && !token) token = mToken[1].trim();
        const mTemplate = content.match(/^(?:META_)?WHATSAPP_TEMPLATE_NAME=(.*)$/m);
        if (mTemplate && mTemplate[1].trim() && !templateName) templateName = mTemplate[1].trim();
        const mWaba = content.match(/^(?:META_)?WHATSAPP_BUSINESS_ACCOUNT_ID=(.*)$/m);
        if (mWaba && mWaba[1].trim() && !businessAccountId) businessAccountId = mWaba[1].trim();
      } catch { }
    }
  }

  return {
    phoneId: phoneId.replace(/^["']|["']$/g, '').trim(),
    token: token.replace(/^["']|["']$/g, '').trim(),
    templateName: templateName.replace(/^["']|["']$/g, '').trim(),
    businessAccountId: businessAccountId.replace(/^["']|["']$/g, '').trim()
  };
}

export function getMetaTemplateName(): string {
  const creds = getMetaWhatsAppCredentials();
  const configured = creds.templateName || (process.env.META_WHATSAPP_TEMPLATE_NAME || "").trim();
  if (configured && configured !== "order_placed_notification") {
    return configured;
  }
  return "order_notify";
}

// REAL DISPATCH ROUTER: WHATSAPP NOTIFICATIONS via Meta WhatsApp Cloud API or Direct WhatsApp
app.post(["/api/dispatch-whatsapp", "/dispatch-whatsapp"], async (req, res) => {
  if (!(await verifyAdminRequest(req, { disallowBodyPassword: true, failClosed: true }))) {
    return res.status(401).json({
      success: false,
      error: "Unauthorized: Admin privileges required for WhatsApp dispatch. A verified Admin session token is required."
    });
  }

  const {
    to,
    buyerName,
    message,
    orderId,
    poNumber,
    contentSid,
    templateParams: reqTemplateParams,
    languageCode,
  } = req.body;

  if (req.body?.manualOfflineSend !== true) {
    try {
      if (await requiresManualOfflineDispatch(orderId, poNumber)) {
        return res.status(409).json({ success: false, code: "OFFLINE_MANUAL_SEND_REQUIRED", error: "Offline purchase orders require an explicit manual send." });
      }
    } catch {
      return res.status(503).json({ success: false, error: "Could not verify the order before dispatch." });
    }
  }

  // Enforce secure server-side Meta credentials only - never accept client tokens or phone IDs
  const metaCreds = getMetaWhatsAppCredentials();
  const activePhoneId = metaCreds.phoneId || process.env.META_WHATSAPP_PHONE_NUMBER_ID || "";
  const activeToken = metaCreds.token || process.env.META_WHATSAPP_TOKEN || "";
  const activeTemplate = metaCreds.templateName || (process.env.META_WHATSAPP_TEMPLATE_NAME && process.env.META_WHATSAPP_TEMPLATE_NAME !== "order_placed_notification" ? process.env.META_WHATSAPP_TEMPLATE_NAME : "") || "order_notify";
  const activeLang = String(languageCode || process.env.META_WHATSAPP_LANGUAGE_CODE || "en").trim() || "en";

  if (!to || (!message && !contentSid && !activeTemplate && !reqTemplateParams)) {
    return res.status(400).json({ error: "Recipient phone number ('to') and order notification details are required." });
  }

  const phoneFormatted = formatPhoneNumber(String(to));
  if (!phoneFormatted.valid) {
    return res.status(400).json({
      success: false,
      gateway: "meta_whatsapp",
      status: "Failed",
      errorCode: "INVALID_PHONE",
      error: phoneFormatted.error,
    });
  }
  const { e164, digits } = phoneFormatted;
  const previewPhoneGuard = validatePreviewRecipient("whatsapp", digits);
  if (!previewPhoneGuard.allowed) {
    return res.status(400).json({
      success: false,
      gateway: "meta_whatsapp",
      status: "Failed",
      errorCode: previewPhoneGuard.code || "PREVIEW_REAL_RECIPIENT_BLOCKED",
      error: previewPhoneGuard.reason,
    });
  }

  if (isNotificationDryRunMode()) {
    const simId = `sim_wa_preview_${Date.now()}`;
    const logged = recordDispatch({
      type: "whatsapp",
      target: e164,
      recipientName: buyerName || "Buyer",
      message: String(message || `Simulated Template: ${activeTemplate}`),
      status: "simulated",
      deliveryStatus: "simulated",
      metaMessageId: simId,
      details: `[DRY-RUN / SIMULATED — NOT SENT] Simulated WhatsApp dispatch in Preview dry-run mode (Message ID: ${simId}). No real Meta message sent.`,
    });
    return res.status(200).json({
      success: true,
      gateway: "meta_whatsapp",
      status: "Simulated",
      simulated: true,
      dryRun: true,
      isLiveSent: false,
      messageId: simId,
      formattedPhone: e164,
      message: "[DRY-RUN / SIMULATED — NOT SENT] Preview dry-run mode prevented live WhatsApp transmission.",
      log: logged,
    });
  }

  const waDirectUrl = `https://api.whatsapp.com/send?phone=${digits}&text=${encodeURIComponent(message || "")}`;

  // 1. Check for Meta WhatsApp Cloud API Credentials on server
  if (activePhoneId && activeToken) {
    console.log("[Meta WhatsApp Cloud API] Initiating dispatch:", {
      destination: maskPhoneNumber(digits),
      phoneId: activePhoneId,
      template: activeTemplate || "(raw text)",
    });

    try {
      const sendMetaMessage = async (payload: any) => {
        const response = await fetch(`https://graph.facebook.com/v21.0/${activePhoneId}/messages`, {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${activeToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(8500),
        });
        const text = await response.text();
        let parsed: any = {};
        try { parsed = JSON.parse(text); } catch { parsed = { raw: text }; }
        return { response, data: parsed };
      };

      // Validate template parameters for order notification
      let pBuyer = String(buyerName || req.body.customerName || req.body.recipientName || "").trim();
      let pBrand = String(req.body.brand || req.body.product || req.body.items || "").trim();
      let pQty = String(req.body.qty || req.body.quantity || "").trim();
      let pRate = String(req.body.rate || req.body.price || "").trim();

      if (Array.isArray(reqTemplateParams) && reqTemplateParams.length >= 4) {
        pBuyer = pBuyer || String(reqTemplateParams[0] || "").trim();
        pBrand = pBrand || String(reqTemplateParams[1] || "").trim();
        pQty = pQty || String(reqTemplateParams[2] || "").trim();
        pRate = pRate || String(reqTemplateParams[3] || "").trim();
      }

      // Check if we have complete 4-parameter set for the approved template
      const hasFullOrderParams = Boolean(pBuyer && pBrand && pQty && pRate);

      let metaPayload: any;
      let finalMessage = String(message || "").trim();

      if (activeTemplate && hasFullOrderParams) {
        const templateParamsList = [pBuyer, pBrand, pQty, pRate];
        finalMessage = finalMessage || `Hello ${pBuyer},\n\nOrder placed successfully.\n\nBrand: ${pBrand}\nQuantity: ${pQty} QTL\nRate: ₹${pRate}/QTL\n\nThank you,\nTejas Canvassing`;

        metaPayload = {
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to: digits,
          type: "template",
          template: {
            name: activeTemplate,
            language: { code: activeLang },
            components: [
              {
                type: "body",
                parameters: templateParamsList.map(p => ({ type: "text", text: String(p) }))
              }
            ]
          }
        };
      } else if (finalMessage) {
        metaPayload = {
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to: digits,
          type: "text",
          text: {
            preview_url: false,
            body: finalMessage
          }
        };
      } else {
        return res.status(400).json({
          success: false,
          error: `Template "${activeTemplate}" requires 4 parameters: buyerName, brand, qty, rate.`,
          errorCode: "INVALID_TEMPLATE_PARAMS"
        });
      }

      const manual = req.body.manualOfflineSend === true;
      const finish = manual ? await reserveManualDispatch(staffDb(), String(orderId), "whatsapp", req.body.subOrderId, req.body.previousMessageId) : null;
      if (manual && !finish) {
        return res.status(409).json({success:false,code:"DISPATCH_IN_PROGRESS",error:"Check the current suborder status before resending."});
      }
      const { response: metaResponse, data: metaData } = await sendMetaMessage(metaPayload);

      console.log("[Meta WhatsApp API Response]:", {
        status: metaResponse.status,
        errorCode: metaData.error?.code
      });

      if (metaResponse.ok && !metaData.error && metaData.messages?.[0]?.id) {
        const messageId = metaData.messages[0].id;
        if (finish) await finish(messageId).catch(() => console.error("Manual WhatsApp needs reconciliation."));
        const logged = recordDispatch({
          type: "whatsapp",
          target: e164,
          recipientName: buyerName || pBuyer || "Buyer",
          message: finalMessage || `Meta Template: ${activeTemplate}`,
          status: "accepted",
          deliveryStatus: "accepted",
          metaMessageId: messageId,
          details: `Accepted by Meta Graph API (Message ID: ${messageId}, Destination: ${digits}). Awaiting delivery webhook confirmation.`,
          directLink: waDirectUrl
        });

        const trackingRef = String(poNumber || orderId || "").trim();
        if (req.body.manualOfflineSend === true && req.body.subOrderId && isOfflinePlacedOrder(null, trackingRef) && !trackingRef.includes("/")) {
          const admin = getFirebaseAdminApp();
          if (admin) {
            try {
              await recordOfflineReceipt(getAdminFirestore(admin), messageId, "Accepted", new Date().toISOString(), {
                orderId: trackingRef, subId: String(req.body.subOrderId),
              });
            } catch {
              // Meta has accepted the send. Returning a send failure here would encourage duplicate sends.
              console.error("[Offline PO] Could not persist WhatsApp receipt linkage.");
            }
          }
        }
        if (trackingRef) {
          try {
            updateTrackingStatus(trackingRef, {
              whatsappSent: true,
              whatsappSentAt: new Date().toISOString(),
              whatsappMessageId: messageId,
            }, {
              event: "WhatsApp Notification Accepted",
              details: `Notification accepted by Meta Graph API for ${digits} (Message ID: ${messageId}). Awaiting webhook delivery receipt.`,
              source: "backend",
            });
          } catch { }
        }

        // Return HTTP 200 with clear Accepted status (not claiming delivered yet)
        return res.status(200).json({
          success: true,
          gateway: "meta_whatsapp",
          status: "Accepted",
          isLiveSent: false,
          messageId,
          formattedPhone: e164,
          directUrl: waDirectUrl,
          message: `WhatsApp notification accepted by Meta Graph API for ${e164} (Message ID: ${messageId}). Delivery status will update via webhook.`,
          metaResponse: metaData,
          log: logged
        });
      } else {
        if (finish && metaResponse.status >= 400 && metaResponse.status < 500) await finish();
        const errorMsg = metaData.error?.message || metaData.error?.error_user_msg || `Meta WhatsApp API error (HTTP ${metaResponse.status})`;
        const errorCode = metaData.error?.code || metaResponse.status;
        const httpStatus = metaResponse.status >= 400 ? metaResponse.status : 400;

        console.warn(`[Meta WhatsApp Cloud API Error] HTTP ${httpStatus}, Code ${errorCode}:`, errorMsg);

        const logged = recordDispatch({
          type: "whatsapp",
          target: e164,
          recipientName: buyerName || pBuyer || "Buyer",
          message: finalMessage || `Meta Template: ${activeTemplate}`,
          status: "failed",
          details: `Meta WhatsApp Error (Code ${errorCode}): ${errorMsg}`,
          directLink: waDirectUrl
        });

        return res.status(httpStatus).json({
          success: false,
          gateway: "meta_whatsapp",
          status: "Failed",
          error: errorMsg,
          errorCode,
          metaResponse: metaData,
          directUrl: waDirectUrl,
          formattedPhone: e164,
          log: logged
        });
      }
    } catch (networkErr: any) {
      console.error("[Meta WhatsApp Network Failure]:", networkErr);
      const logged = recordDispatch({
        type: "whatsapp",
        target: e164,
        recipientName: buyerName || "Buyer",
        message: message || `Meta Template: ${activeTemplate}`,
        status: "failed",
        details: `Meta WhatsApp Network Error: ${networkErr?.message || "Failed to reach Meta Graph API"}`,
        directLink: waDirectUrl
      });

      return res.status(502).json({
        success: false,
        gateway: "meta_whatsapp",
        status: "Failed",
        error: `Could not reach Meta WhatsApp Cloud API servers: ${networkErr?.message || "Network Timeout"}.`,
        errorCode: "NETWORK_ERROR",
        directUrl: waDirectUrl,
        formattedPhone: e164,
        log: logged
      });
    }
  }

  // If server credentials are missing, return 500 error
  return res.status(500).json({
    success: false,
    gateway: "meta_whatsapp",
    status: "Failed",
    error: "Meta WhatsApp Cloud API credentials (phone number ID or token) are not configured on the server. Please define META_WHATSAPP_PHONE_NUMBER_ID and META_WHATSAPP_TOKEN.",
    errorCode: "SERVER_CREDENTIALS_MISSING",
    directUrl: waDirectUrl,
    formattedPhone: e164
  });
});

// REAL DISPATCH ROUTER: SMS NOTIFICATIONS
app.post(["/api/dispatch-sms", "/dispatch-sms"], async (req, res) => {
  const { to, recipientName, message } = req.body;

  if (!to || !message) {
    return res.status(400).json({ error: "Recipient phone number ('to') and 'message' are required." });
  }

  const { e164, national } = formatPhoneNumber(String(to));
  const smsDirectUrl = `sms:${e164}?body=${encodeURIComponent(message)}`;

  const logged = recordDispatch({
    type: "sms",
    target: e164,
    recipientName: recipientName || "Recipient",
    message,
    status: "delivered_simulated",
    details: `Simulated dispatch recorded in backend logs; direct SMS link generated.`,
    directLink: smsDirectUrl,
  });

  return res.status(200).json({
    success: true,
    status: "simulated_success",
    isConfigured: false,
    isLiveSent: false,
    formattedPhone: e164,
    directUrl: smsDirectUrl,
    message: `SMS notification recorded. Click direct SMS link to send immediately.`,
    log: logged,
  });
});

// Helper to verify admin authorization for sensitive operations and dispatch endpoints
export async function verifyAdminRequest(
  req: express.Request,
  options: { disallowBodyPassword?: boolean; failClosed?: boolean } = {}
): Promise<boolean> {
  const authHeader = req.headers.authorization || req.headers["x-auth-token"];
  const token = typeof authHeader === "string"
    ? (authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : authHeader.trim())
    : null;

  // On dispatch endpoints (where disallowBodyPassword is true), failClosed defaults to true
  const shouldFailClosed = durableStaffEnabled() || (options.failClosed ?? options.disallowBodyPassword ?? false);

  if (token) {
    // 1. Check server-signed token HMAC (created via /api/auth/login)
    const payload = verifySignedToken(token);
    if (payload && payload.role === "admin") {
      return true;
    }

    // 2. Cryptographically verify Firebase ID Token using Google's trusted public certificates & Admin SDK
    const fbResult = await verifyFirebaseIdToken(token, undefined, {
      checkRevoked: true,
      failClosed: shouldFailClosed,
    });
    if (fbResult.valid && fbResult.isAdmin) {
      return true;
    }

    // 3. Test token allowance ONLY during automated test execution
    if (process.env.NODE_ENV === "test" && (token === "test-admin-token" || token === "test-firebase-token")) {
      return true;
    }
  }

  // Reject body password if disallowBodyPassword is set (strictly enforced on PO and WhatsApp notification dispatches)
  if (options.disallowBodyPassword || durableStaffEnabled() || process.env.ADMIN_LOGIN_DISABLED === "true") {
    return false;
  }

  // Accept admin password in body for administrative setup routes only
  const bodyPassword = req.body?.adminPassword || req.body?.password;
  if (bodyPassword) {
    const cleanPass = String(bodyPassword).trim();
    if (verifyPassword(cleanPass, adminPasswordRecord.hash, adminPasswordRecord.salt)) {
      return true;
    }
  }

  // NEVER trust x-admin-email without verified authentication
  return false;
}

export interface VerifiedAdminActor {
  authorized: boolean;
  statusCode?: number;
  error?: string;
  editor?: {
    uid: string;
    email: string;
    name: string;
    authMethod: "server-hmac" | "firebase-google" | "test";
    firebaseUid?: string | null;
    firebaseEmail?: string | null;
    verifiedAt: string;
  };
}

/**
 * Cryptographically verifies an administrator request and resolves the editor's
 * authoritative identity from the verified token itself (never trusting client claims).
 */
export async function resolveVerifiedAdminActor(req: express.Request): Promise<VerifiedAdminActor> {
  const authHeader = req.headers.authorization || req.headers["x-auth-token"];
  const token = typeof authHeader === "string"
    ? (authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : authHeader.trim())
    : null;

  if (!token) {
    return {
      authorized: false,
      statusCode: 401,
      error: "Authentication required. Missing administrator token.",
    };
  }

  let primaryEditor: VerifiedAdminActor["editor"] | null = null;

  // 1. Verify server-signed HMAC admin token
  const hmacPayload = verifySignedToken(token);
  if (hmacPayload) {
    if (hmacPayload.role !== "admin") {
      return {
        authorized: false,
        statusCode: 403,
        error: "Forbidden: Only authorized administrators can modify placed orders.",
      };
    }
    primaryEditor = {
      uid: String(hmacPayload.sub || hmacPayload.username || "admin").trim(),
      email: String(hmacPayload.email || "nani@tejasc.in").toLowerCase().trim(),
      name: String(hmacPayload.name || hmacPayload.username || "Administrator").trim(),
      authMethod: "server-hmac",
      verifiedAt: new Date().toISOString(),
    };
  } else {
    // 2. Verify Firebase ID Token (RS256 + revocation check + admin whitelist, fail-closed)
    const fbResult = await verifyFirebaseIdToken(token, undefined, {
      checkRevoked: true,
      failClosed: true,
    });
    if (fbResult.valid && fbResult.isAdmin && fbResult.uid && fbResult.email) {
      primaryEditor = {
        uid: fbResult.uid,
        email: fbResult.email.toLowerCase().trim(),
        name: fbResult.email,
        authMethod: "firebase-google",
        firebaseUid: fbResult.uid,
        firebaseEmail: fbResult.email.toLowerCase().trim(),
        verifiedAt: new Date().toISOString(),
      };
    } else if (process.env.NODE_ENV === "test" && (token === "test-admin-token" || token === "test-firebase-token")) {
      primaryEditor = {
        uid: "test-admin-uid",
        email: "nani@tejasc.in",
        name: "Test Administrator",
        authMethod: "test",
        firebaseUid: "test-admin-uid",
        firebaseEmail: "nani@tejasc.in",
        verifiedAt: new Date().toISOString(),
      };
    } else {
      return {
        authorized: false,
        statusCode: 401,
        error: fbResult.error || "Invalid, expired, or unauthorized administrator session.",
      };
    }
  }

  // Optional secondary Firebase token check: reject cleanly if explicitly supplied and invalid
  const secondaryFbToken = typeof req.body?.firebaseIdToken === "string" ? req.body.firebaseIdToken.trim() : "";
  if (secondaryFbToken && primaryEditor.authMethod !== "firebase-google") {
    const fbCheck = await verifyFirebaseIdToken(secondaryFbToken, undefined, {
      checkRevoked: true,
      failClosed: true,
    });
    if (!fbCheck.valid || !fbCheck.isAdmin || !fbCheck.uid) {
      return {
        authorized: false,
        statusCode: 401,
        error: fbCheck.error || "Attached Firebase ID token is invalid or unauthorized.",
      };
    }
    primaryEditor.firebaseUid = fbCheck.uid;
    primaryEditor.firebaseEmail = (fbCheck.email || "").toLowerCase().trim();
  }

  return {
    authorized: true,
    editor: primaryEditor,
  };
}

// Authorize & attest Placed Order Correction / Buyer Transfer session (NO email/WhatsApp dispatch)
app.post(["/api/orders/authorize-correction", "/orders/authorize-correction"], async (req, res) => {
  try {
    const verification = await resolveVerifiedAdminActor(req);
    if (!verification.authorized || !verification.editor) {
      return res.status(verification.statusCode || 403).json({
        authorized: false,
        error: verification.error || "Administrator authorization required.",
      });
    }

    return res.json({
      authorized: true,
      editor: verification.editor,
    });
  } catch (err: any) {
    return res.status(500).json({
      authorized: false,
      error: err?.message || "Failed to verify administrator authorization.",
    });
  }
});

// Server-authoritative atomic Placed Order Correction / Buyer Transfer endpoint
// Supports both Google Admin Firebase ID tokens and Username/Password HMAC Admin tokens
// without requiring browser Firebase Auth. NEVER sends Gmail or WhatsApp notifications.
app.post(["/api/orders/correct", "/orders/correct"], async (req, res) => {
  try {
    const verification = await resolveVerifiedAdminActor(req);
    if (!verification.authorized || !verification.editor) {
      return res.status(verification.statusCode || 403).json({
        success: false,
        code: verification.statusCode === 401 ? "UNAUTHORIZED" : "FORBIDDEN",
        error: verification.error || "Administrator authorization required.",
      });
    }

    const result = await executeServerOrderCorrection(req.body, verification.editor);
    return res.status(result.statusCode).json(result.body);
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      code: "SERVER_ERROR",
      error: err?.message || "Failed to execute server-authoritative order correction.",
    });
  }
});

// Read-only PO sub-order <-> Buyer/Supplier Ledger linkage inspection (Admin-only)
app.get(["/api/orders/:orderId/linkage-status", "/orders/:orderId/linkage-status"], async (req, res) => {
  try {
    const verification = await resolveVerifiedAdminActor(req);
    if (!verification.authorized || !verification.editor) {
      return res.status(verification.statusCode || 403).json({
        success: false,
        code: verification.statusCode === 401 ? "UNAUTHORIZED" : "FORBIDDEN",
        error: verification.error || "Administrator authorization required.",
      });
    }

    const orderId = String(req.params.orderId || "").trim();
    const result = await fetchServerPoLedgerLinkageReport(orderId, verification.editor);
    return res.status(result.statusCode).json(result.body);
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      code: "SERVER_ERROR",
      error: err?.message || "Failed to inspect PO Ledger linkage.",
    });
  }
});

// Server-authoritative atomic Legacy PO <-> Ledger link repair endpoint (Admin-only)
// Assigns permanent non-positional subOrderId values without modifying financial amounts or buyers.
app.post(["/api/orders/repair-ledger-links", "/orders/repair-ledger-links"], async (req, res) => {
  try {
    const verification = await resolveVerifiedAdminActor(req);
    if (!verification.authorized || !verification.editor) {
      return res.status(verification.statusCode || 403).json({
        success: false,
        code: verification.statusCode === 401 ? "UNAUTHORIZED" : "FORBIDDEN",
        error: verification.error || "Administrator authorization required.",
      });
    }

    const result = await executeServerLegacyLinkRepair(req.body, verification.editor);
    return res.status(result.statusCode).json(result.body);
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      code: "SERVER_ERROR",
      error: err?.message || "Failed to execute legacy PO Ledger link repair.",
    });
  }
});

app.post(['/api/buyer/checkout','/buyer/checkout'],async (req,res)=>{
  const admin=getFirebaseAdminApp();
  if(!admin) return res.status(503).json({success:false});
  const token=req.headers.authorization?.match(/^Bearer (.+)$/i)?.[1];
  if(!token) return res.status(401).json({success:false});
  const user=await getAdminAuth(admin).verifyIdToken(token,true).catch(()=>null);
  if(!user) return res.status(401).json({success:false});
  if (user.role === 'employee' || user.role === 'staff' || user.staff === true) return res.sendStatus(403);
  try {
    const result=await checkout(getAdminFirestore(admin),user,req.body);
    return res.json({success:true,...result});
  } catch(error){
    return res.status(error instanceof InvalidCheckout?400:error instanceof CheckoutConflict?409:503).json({success:false});
  }
});

// Secure server-side projection for authenticated Buyer "My Orders":
// Never exposes grouped PO sibling buyers' details, batch totals, or unrelated records.
app.get(["/api/buyer/my-orders", "/buyer/my-orders"], async (req, res) => {
  try {
    return await handleBuyerMyOrdersRequest(req, res, {
      verifyHmacToken: (token: string) => verifySignedToken(token),
    });
  } catch (err: any) {
    console.error("Error in /api/buyer/my-orders:", err);
    return res.status(500).json({
      success: false,
      code: "SERVER_ERROR",
      error: "Failed to load buyer orders projection.",
    });
  }
});

async function executeServerPoEmailSend(
  payload: EmailDispatchJobPayload,
  ctx?: { orderId?: string; correlationId?: string; effectiveToken?: string }
): Promise<EmailProviderSendResult> {
  const disallowedCc = new Set(["tejasadinarayan@gmail.com", "tejascanvassing@gmail.com"]);
  const recipientEmail = String(payload.to || "").trim();
  const poRef = String(payload.poNumber || ctx?.orderId || "").trim();
  const supplier = String(payload.supplierName || "Supplier").trim();

  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!recipientEmail || !emailRegex.test(recipientEmail)) {
    return {
      success: false,
      status: "Failed",
      errorCode: "INVALID_SUPPLIER_EMAIL",
      errorMessage: "Supplier email address is missing or invalid.",
      retryable: false,
      uncertain: false,
    };
  }

  const previewEmailCheck = validatePreviewRecipient("email", recipientEmail);
  if (!previewEmailCheck.allowed) {
    return {
      success: false,
      status: "Failed",
      errorCode: previewEmailCheck.code || "PREVIEW_REAL_RECIPIENT_BLOCKED",
      errorMessage: previewEmailCheck.reason || "Real recipient email blocked in Preview.",
      retryable: false,
      uncertain: false,
    };
  }

  if (isNotificationDryRunMode()) {
    return {
      success: true,
      simulated: true,
      status: "Simulated",
      messageId: `sim_email_preview_${Date.now()}`,
      method: "preview_dry_run",
    };
  }

  const adminEmails = [
    ...(payload.cc ? String(payload.cc).split(",").map((s) => s.trim()) : []),
    process.env.GMAIL_SENDER_EMAIL || process.env.GMAIL_USER_EMAIL || "nani@tejasc.in",
    process.env.SMTP_FROM,
    process.env.SMTP_USER,
    ...(payload.from ? [String(payload.from).trim()] : []),
  ];
  const uniqueCc = Array.from(
    new Set(
      adminEmails
        .filter(Boolean)
        .map((e) => String(e).trim().toLowerCase())
        .filter((e) => e && e !== recipientEmail.toLowerCase() && !disallowedCc.has(e))
    )
  ).join(", ");

  const finalSubject = payload.subject || `Tejas Canvassing: Purchase Order ${poRef} - ${supplier}`;
  const finalHtml = payload.html || `<p>Purchase Order ${poRef} from Tejas Canvassing</p>`;
  const finalText = payload.text || `Official Purchase Order ${poRef} for ${supplier}.`;

  const isTestEnv = process.env.NODE_ENV === "test" || Boolean(process.env.VITEST);
  if (isTestEnv && process.env.FORCE_REAL_NOTIFICATION_EXECUTOR_IN_TEST !== "true") {
    return {
      success: true,
      status: "Sent",
      messageId: `test_smtp_${Date.now()}@gmail.com`,
      method: "test_environment",
    };
  }

  const smtpUser = (
    process.env.SMTP_USER ||
    process.env.GMAIL_SENDER_EMAIL ||
    process.env.GMAIL_USER_EMAIL ||
    process.env.GMAIL_USER ||
    "nani@tejasc.in"
  ).trim();
  const rawSmtpPass = (
    process.env.SMTP_PASS ||
    process.env.GMAIL_APP_PASSWORD ||
    process.env.GMAIL_PASS ||
    ""
  ).trim();
  const smtpPass = rawSmtpPass.replace(/\s+/g, "");
  const hasSmtpConfig = Boolean(smtpUser && smtpPass);
  const isServerOAuthConfigured = isGmailOAuthConfigured();
  const hasClientToken = Boolean(ctx?.effectiveToken);

  let lastClassified: ReturnType<typeof classifyProviderOutcomeError> | null = null;

  if (isServerOAuthConfigured || hasClientToken) {
    try {
      const sendResult = await sendEmailViaGmailApi({
        to: recipientEmail,
        cc: uniqueCc || "nani@tejasc.in",
        subject: finalSubject,
        htmlContent: finalHtml,
        textContent: finalText,
        accessToken: isServerOAuthConfigured ? undefined : ctx?.effectiveToken,
      });
      return {
        success: true,
        status: "Sent",
        messageId: sendResult.id,
        threadId: sendResult.threadId,
        method: "gmail_api",
      };
    } catch (gmailErr: any) {
      lastClassified = classifyProviderOutcomeError("email", {
        httpStatus: gmailErr?.httpStatus,
        errorCode: gmailErr?.errorCode,
        message: gmailErr?.message || "Gmail API failed",
        isTimeout: gmailErr?.name === "TimeoutError" || gmailErr?.name === "AbortError",
      });
    }
  }

  if (hasSmtpConfig && !lastClassified?.uncertain) {
    try {
      const nodemailer = await import("nodemailer");
      const cleanHost = (process.env.SMTP_HOST || "smtp.gmail.com").trim();
      const cleanPort = parseInt(process.env.SMTP_PORT || "465", 10);
      const transporter = cleanHost.includes("gmail")
        ? nodemailer.createTransport({
          service: "gmail",
          auth: { user: smtpUser, pass: smtpPass },
          connectionTimeout: 6000,
          greetingTimeout: 6000,
          socketTimeout: 8000,
        })
        : nodemailer.createTransport({
          host: cleanHost,
          port: cleanPort,
          secure: cleanPort === 465,
          auth: { user: smtpUser, pass: smtpPass },
          connectionTimeout: 6000,
          greetingTimeout: 6000,
          socketTimeout: 8000,
        });

      const attachments: any[] = [];
      if (finalHtml.includes("cid:company-logo") || finalHtml.includes("cid:logo")) {
        attachments.push({
          filename: "logo.png",
          content: Buffer.from(TC_COMPANY_LOGO_BASE64.replace(/^data:image\/png;base64,/, ""), "base64"),
          cid: "company-logo",
        });
      }

      const info = await transporter.sendMail({
        from: `"Tejas Canvassing" <${process.env.SMTP_FROM || smtpUser}>`,
        to: recipientEmail,
        cc: process.env.TEJAS_STAGE === "staging" ? undefined : uniqueCc || process.env.SMTP_FROM || smtpUser,
        subject: finalSubject,
        html: finalHtml,
        text: finalText,
        attachments: attachments.length > 0 ? attachments : undefined,
      });

      return {
        success: true,
        status: "Sent",
        messageId: info.messageId,
        method: "smtp",
      };
    } catch (smtpErr: any) {
      lastClassified = classifyProviderOutcomeError("email", {
        errorCode: smtpErr?.code || smtpErr?.responseCode,
        message: smtpErr?.message || "SMTP dispatch failed",
        isTimeout: smtpErr?.code === "ETIMEDOUT",
      });
    }
  }

  return {
    success: false,
    status: lastClassified?.uncertain ? "Uncertain" : "Failed",
    errorCode: lastClassified?.errorCode || "EMAIL_PROVIDER_UNAVAILABLE",
    errorMessage:
      lastClassified?.errorMessage ||
      "Neither Gmail API nor SMTP transporter could deliver the message.",
    retryable: lastClassified?.retryable ?? true,
    uncertain: lastClassified?.uncertain ?? false,
  };
}

async function executeServerWhatsAppSend(
  payload: WhatsAppDispatchJobPayload
): Promise<WhatsAppProviderSendResult> {
  const phoneCheck = validateIndianMobileForWhatsApp(payload.to);
  if (!phoneCheck.valid || !phoneCheck.digits || !phoneCheck.e164) {
    return {
      success: false,
      status: "Failed",
      errorCode: "INVALID_PHONE",
      errorMessage: phoneCheck.error || "Invalid Indian mobile number.",
      retryable: false,
      uncertain: false,
    };
  }

  const previewPhoneCheck = validatePreviewRecipient("whatsapp", phoneCheck.digits);
  if (!previewPhoneCheck.allowed) {
    return {
      success: false,
      status: "Failed",
      errorCode: previewPhoneCheck.code || "PREVIEW_REAL_RECIPIENT_BLOCKED",
      errorMessage: previewPhoneCheck.reason || "Real customer phone number blocked in Preview.",
      retryable: false,
      uncertain: false,
    };
  }

  if (isNotificationDryRunMode()) {
    return {
      success: true,
      simulated: true,
      status: "Simulated",
      messageId: `sim_wamid_preview_${Date.now()}`,
      formattedPhone: phoneCheck.e164,
    };
  }

  const metaCreds = getMetaWhatsAppCredentials();
  const activePhoneId = metaCreds.phoneId || process.env.META_WHATSAPP_PHONE_NUMBER_ID || "";
  const activeToken = metaCreds.token || process.env.META_WHATSAPP_TOKEN || "";
  const activeTemplate =
    payload.templateName ||
    metaCreds.templateName ||
    (process.env.META_WHATSAPP_TEMPLATE_NAME &&
      process.env.META_WHATSAPP_TEMPLATE_NAME !== "order_placed_notification"
      ? process.env.META_WHATSAPP_TEMPLATE_NAME
      : "") ||
    "order_notify";
  const activeLang = String(payload.languageCode || process.env.META_WHATSAPP_LANGUAGE_CODE || "en").trim() || "en";

  if (!activePhoneId || !activeToken) {
    return {
      success: false,
      status: "Failed",
      errorCode: "SERVER_CREDENTIALS_MISSING",
      errorMessage:
        "Meta WhatsApp Cloud API credentials (phone number ID or token) are not configured on the server.",
      retryable: true,
      uncertain: false,
    };
  }

  const pBuyer = String(payload.buyerName || "").trim();
  const pBrand = String(payload.brand || "").trim();
  const pQty = String(payload.qty || "").trim();
  const pRate = String(payload.rate || "").trim();

  if (!pBuyer || !pBrand || !pQty || !pRate) {
    return {
      success: false,
      status: "Failed",
      errorCode: "INVALID_TEMPLATE_PARAMS",
      errorMessage: `Template "${activeTemplate}" requires 4 parameters: buyerName, brand, qty, rate.`,
      retryable: false,
      uncertain: false,
    };
  }

  const metaPayload = {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: phoneCheck.digits,
    type: "template",
    template: {
      name: activeTemplate,
      language: { code: activeLang },
      components: [
        {
          type: "body",
          parameters: [pBuyer, pBrand, pQty, pRate].map((p) => ({
            type: "text",
            text: String(p),
          })),
        },
      ],
    },
  };

  try {
    const response = await fetch(`https://graph.facebook.com/v21.0/${activePhoneId}/messages`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${activeToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(metaPayload),
      signal: AbortSignal.timeout(8500),
    });

    const text = await response.text();
    let metaData: any = {};
    try {
      metaData = JSON.parse(text);
    } catch {
      metaData = { raw: text };
    }

    if (response.ok && !metaData.error) {
      return {
        success: true,
        status: "Accepted",
        messageId: metaData.messages?.[0]?.id || "accepted",
        formattedPhone: phoneCheck.e164,
        metaResponse: metaData,
      };
    }

    const classified = classifyProviderOutcomeError("whatsapp", {
      httpStatus: response.status,
      errorCode: metaData.error?.code || response.status,
      message:
        metaData.error?.message ||
        metaData.error?.error_user_msg ||
        `Meta WhatsApp API error (HTTP ${response.status})`,
    });

    return {
      success: false,
      status: classified.uncertain ? "Uncertain" : "Failed",
      formattedPhone: phoneCheck.e164,
      errorCode: classified.errorCode,
      errorMessage: classified.errorMessage,
      retryable: classified.retryable,
      uncertain: classified.uncertain,
      metaResponse: metaData,
    };
  } catch (err: any) {
    const classified = classifyProviderOutcomeError("whatsapp", {
      message: err?.message || "Failed to reach Meta WhatsApp Cloud API",
      isTimeout: err?.name === "TimeoutError" || err?.name === "AbortError",
      isNetworkReset: true,
    });

    return {
      success: false,
      status: classified.uncertain ? "Uncertain" : "Failed",
      formattedPhone: phoneCheck.e164,
      errorCode: classified.errorCode,
      errorMessage: classified.errorMessage,
      retryable: classified.retryable,
      uncertain: classified.uncertain,
    };
  }
}

let cachedNotificationService: NotificationReliabilityService | null = null;
let lastPiggybackRecoveryMs = 0;

export function resetDefaultNotificationService() {
  cachedNotificationService = null;
}

export function getDefaultNotificationService(): NotificationReliabilityService {
  const storageStatus = verifyDurableStorageStatus();
  if (cachedNotificationService) {
    if (
      storageStatus.isHostedOrProduction &&
      cachedNotificationService.getAdapterKind() !== "firestore-admin" &&
      !storageStatus.configured
    ) {
      throw new DurableStorageUnavailableError(storageStatus.message);
    }
    return cachedNotificationService;
  }

  const adapter = getDefaultNotificationAdapter();
  cachedNotificationService = new NotificationReliabilityService(
    {
      sendEmail: (payload, ctx) => executeServerPoEmailSend(payload, ctx),
      sendWhatsApp: (payload) => executeServerWhatsAppSend(payload),
    },
    adapter
  );
  return cachedNotificationService;
}

function handleNotificationRouteError(res: express.Response, err: any, fallbackMessage: string) {
  if (err instanceof DurableStorageUnavailableError || err?.code === "DURABLE_STORAGE_UNAVAILABLE") {
    return res.status(503).json({
      success: false,
      code: "DURABLE_STORAGE_UNAVAILABLE",
      error: err?.message || "Durable Firestore notification storage is unavailable.",
    });
  }
  return res.status(500).json({
    success: false,
    code: "SERVER_ERROR",
    error: err?.message || fallbackMessage,
  });
}

async function triggerPiggybackNotificationRecovery() {
  const status = verifyDurableStorageStatus();
  if (!status.configured) return;
  const now = Date.now();
  if (now - lastPiggybackRecoveryMs < 30_000) return;
  lastPiggybackRecoveryMs = now;
  try {
    await getDefaultNotificationService().recoverStalledJobs(
      { uid: "system-piggyback", name: "Automatic Server Recovery" },
      { limit: 5, concurrency: 2, maxWallTimeMs: 4000 }
    );
  } catch (err: any) {
    console.warn("[Piggyback Recovery Notice]:", err?.message || err);
  }
}

function verifyCronBearerSecret(req: express.Request): boolean {
  const cronSecret = String(process.env.CRON_SECRET || "").trim();
  if (!cronSecret) return false;
  const authHeader = String(req.headers.authorization || "");
  if (!authHeader.startsWith("Bearer ")) return false;
  const presented = authHeader.slice(7).trim();
  if (!presented) return false;
  const a = Buffer.from(presented, "utf8");
  const b = Buffer.from(cronSecret, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Durable backend notification dispatch & tracking routes
app.post(["/api/orders/:orderId/dispatch-notifications", "/orders/:orderId/dispatch-notifications"], async (req, res) => {
  try {
    const verification = await resolveVerifiedAdminActor(req);
    if (!verification.authorized || !verification.editor) {
      return res.status(verification.statusCode || 401).json({
        success: false,
        code: verification.statusCode === 401 ? "UNAUTHORIZED" : "FORBIDDEN",
        error: verification.error || "Administrator authentication required for durable notification dispatch.",
      });
    }

    const orderId = String(req.params.orderId || req.body?.orderId || "").trim();
    const actor: NotificationActor = {
      uid: verification.editor.uid,
      email: verification.editor.email,
      name: verification.editor.name,
      authMethod: verification.editor.authMethod,
    };

    const result = await getDefaultNotificationService().dispatchOrderNotificationsDurable({
      orderId,
      poNumber: req.body?.poNumber || orderId,
      orderSnapshot: req.body?.orderSnapshot,
      actor,
      isRetry: Boolean(req.body?.isRetry),
      retryChannel: req.body?.retryChannel || "all",
      targetSubOrderKey: req.body?.targetSubOrderKey,
      forceResendEmail: Boolean(req.body?.forceResendEmail),
      forceResendWhatsApp: Boolean(req.body?.forceResendWhatsApp),
      emailRequest: req.body?.emailRequest,
      whatsappRequests: Array.isArray(req.body?.whatsappRequests) ? req.body.whatsappRequests : [],
    });

    return res.status(200).json(result);
  } catch (err: any) {
    console.error("[Durable Notification Dispatch Error]:", err);
    return handleNotificationRouteError(res, err, "Failed to execute durable notification dispatch.");
  }
});

app.post(["/api/orders/:orderId/notifications/retry", "/orders/:orderId/notifications/retry"], async (req, res) => {
  try {
    const verification = await resolveVerifiedAdminActor(req);
    if (!verification.authorized || !verification.editor) {
      return res.status(verification.statusCode || 401).json({
        success: false,
        code: verification.statusCode === 401 ? "UNAUTHORIZED" : "FORBIDDEN",
        error: verification.error || "Administrator authentication required to retry notifications.",
      });
    }

    const orderId = String(req.params.orderId || "").trim();
    const channelRaw = String(req.body?.channel || "all").toLowerCase();
    const retryChannel: NotificationChannel | "all" =
      channelRaw === "email" || channelRaw === "whatsapp" ? channelRaw : "all";

    const actor: NotificationActor = {
      uid: verification.editor.uid,
      email: verification.editor.email,
      name: verification.editor.name,
      authMethod: verification.editor.authMethod,
    };

    const service = getDefaultNotificationService();
    const existing = await service.getOrderNotificationHistory(orderId, req.body?.poNumber);
    const storedEmailJob = existing.jobs.find((j) => j.channel === "email");
    const storedWaJobs = existing.jobs.filter((j) => j.channel === "whatsapp");

    const result = await service.dispatchOrderNotificationsDurable({
      orderId,
      poNumber: req.body?.poNumber || orderId,
      actor,
      isRetry: true,
      retryChannel,
      targetSubOrderKey: req.body?.targetSubOrderKey,
      forceResendEmail: Boolean(req.body?.forceResendEmail),
      forceResendWhatsApp: Boolean(req.body?.forceResendWhatsApp),
      emailRequest: req.body?.emailRequest || storedEmailJob?.emailPayload,
      whatsappRequests:
        Array.isArray(req.body?.whatsappRequests) && req.body.whatsappRequests.length > 0
          ? req.body.whatsappRequests
          : storedWaJobs.map((j) => j.whatsappPayload).filter(Boolean),
    });

    return res.status(200).json(result);
  } catch (err: any) {
    console.error("[Notification Retry Error]:", err);
    return handleNotificationRouteError(res, err, "Failed to retry order notifications.");
  }
});

app.get(["/api/orders/:orderId/notification-logs", "/orders/:orderId/notification-logs"], async (req, res) => {
  try {
    const authHeader = req.headers.authorization || req.headers["x-auth-token"];
    const token =
      typeof authHeader === "string"
        ? authHeader.startsWith("Bearer ")
          ? authHeader.slice(7).trim()
          : authHeader.trim()
        : null;

    let isAuthorizedReader = false;
    if (token) {
      const hmacPayload = verifySignedToken(token);
      if (hmacPayload?.role === "admin") {
        isAuthorizedReader = true;
      } else {
        const fbResult = await verifyFirebaseIdToken(token, undefined, {
          checkRevoked: true,
          failClosed: true,
        });
        if (fbResult.valid && fbResult.isAdmin) {
          isAuthorizedReader = true;
        } else if (process.env.NODE_ENV === "test" && (token === "test-admin-token" || token === "test-firebase-token")) {
          isAuthorizedReader = true;
        }
      }
    }

    if (!isAuthorizedReader) {
      return res.status(401).json({
        success: false,
        code: "UNAUTHORIZED",
        error: "Authenticated administrator session required to read notification logs.",
      });
    }

    const orderId = String(req.params.orderId || "").trim();
    const poNumber = typeof req.query.poNumber === "string" ? req.query.poNumber.trim() : undefined;
    const service = getDefaultNotificationService();
    const history = await service.getOrderNotificationHistory(orderId, poNumber);

    return res.status(200).json({
      success: true,
      orderId,
      poNumber: poNumber || orderId,
      persistenceMode: service.getAdapterKind(),
      placementMeta: history.placementMeta,
      jobs: history.jobs,
      logs: history.logs,
    });
  } catch (err: any) {
    console.error("[Notification Logs Error]:", err);
    return handleNotificationRouteError(res, err, "Failed to load order notification logs.");
  }
});

// Admin-only recovery trigger
app.post(["/api/admin/notifications/recover", "/admin/notifications/recover"], async (req, res) => {
  try {
    const verification = await resolveVerifiedAdminActor(req);
    if (!verification.authorized || !verification.editor) {
      return res.status(verification.statusCode || 401).json({
        success: false,
        code: verification.statusCode === 401 ? "UNAUTHORIZED" : "FORBIDDEN",
        error: verification.error || "Administrator authentication required.",
      });
    }

    const summary = await getDefaultNotificationService().recoverStalledJobs({
      uid: verification.editor.uid,
      email: verification.editor.email,
      name: verification.editor.name,
      authMethod: verification.editor.authMethod,
    });
    return res.status(200).json({ success: true, ...summary });
  } catch (err: any) {
    return handleNotificationRouteError(res, err, "Failed to recover pending notification jobs.");
  }
});

// Scheduled cron recovery endpoint (CRON_SECRET Bearer required, or verified Admin session)
const handleScheduledCronRecovery = async (req: express.Request, res: express.Response) => {
  try {
    let actor: NotificationActor | null = null;

    if (verifyCronBearerSecret(req)) {
      actor = {
        uid: "vercel-cron-scheduler",
        name: "Scheduled Durable Recovery Cron",
        authMethod: "cron-secret",
      };
    } else {
      const verification = await resolveVerifiedAdminActor(req);
      if (verification.authorized && verification.editor) {
        actor = {
          uid: verification.editor.uid,
          email: verification.editor.email,
          name: verification.editor.name,
          authMethod: verification.editor.authMethod,
        };
      }
    }

    if (!actor) {
      return res.status(401).json({
        success: false,
        code: "UNAUTHORIZED",
        error: "Unauthorized: Valid CRON_SECRET bearer token or authenticated Admin session required.",
      });
    }

    const summary = await getDefaultNotificationService().recoverStalledJobs(actor, {
      limit: Math.min(25, Math.max(1, Number.parseInt(process.env.TEJAS_RECOVERY_BATCH_LIMIT || "", 10) || 10)),
      concurrency: 2,
      maxWallTimeMs: 20_000,
    });
    const lagThresholdSeconds = 15 * 60;
    if (summary.oldestScannedAgeSeconds >= lagThresholdSeconds || summary.timedOutEarly) {
      console.warn("[Notification recovery] Backlog needs attention", {
        oldestScannedAgeSeconds: summary.oldestScannedAgeSeconds,
        scanned: summary.scanned,
        timedOutEarly: summary.timedOutEarly,
      });
    }
    return res.status(200).json({ success: true, ...summary });
  } catch (err: any) {
    return handleNotificationRouteError(res, err, "Scheduled notification recovery failed.");
  }
};
app.get(["/api/cron/recover-notifications", "/cron/recover-notifications"], handleScheduledCronRecovery);
app.post(["/api/cron/recover-notifications", "/cron/recover-notifications"], handleScheduledCronRecovery);

// Read-only chronological Audit Change Logs for Placed Orders
app.get(["/api/orders/:orderId/edit-logs", "/orders/:orderId/edit-logs"], async (req, res) => {
  try {
    const authHeader = req.headers.authorization || req.headers["x-auth-token"];
    const token = typeof authHeader === "string"
      ? (authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : authHeader.trim())
      : null;

    let isAuthorizedReader = false;
    if (token) {
      const hmacPayload = verifySignedToken(token);
      if (hmacPayload?.role === "admin") {
        isAuthorizedReader = true;
      } else {
        const fbResult = await verifyFirebaseIdToken(token, undefined, {
          checkRevoked: true,
          failClosed: true,
        });
        if (fbResult.valid && fbResult.isAdmin) {
          isAuthorizedReader = true;
        } else if (process.env.NODE_ENV === "test" && (token === "test-admin-token" || token === "test-firebase-token")) {
          isAuthorizedReader = true;
        }
      }
    }

    if (!isAuthorizedReader) {
      return res.status(401).json({
        success: false,
        code: "UNAUTHORIZED",
        error: "Authenticated administrator session required to read edit logs.",
      });
    }

    const orderId = String(req.params.orderId || "").trim();
    const poNumber = typeof req.query.poNumber === "string" ? req.query.poNumber.trim() : undefined;
    const result = await fetchServerOrderEditLogs(orderId, poNumber);
    return res.status(result.statusCode).json(result.body);
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      code: "SERVER_ERROR",
      error: err?.message || "Failed to retrieve order edit logs.",
    });
  }
});

// DISPATCH HISTORY & LIVE TEST BENCH ROUTE
app.get(["/api/dispatch-history", "/dispatch-history"], async (req, res) => {
  if (!(await verifyAdminRequest(req, { disallowBodyPassword: true, failClosed: true }))) {
    return res.status(401).json({ success: false, error: "Administrator authentication required." });
  }
  res.setHeader("Cache-Control", "private, no-store");
  const smtpConfigured = !!(
    process.env.SMTP_HOST &&
    process.env.SMTP_USER &&
    process.env.SMTP_PASS
  );
  const metaWhatsappConfigured = !!(
    process.env.META_WHATSAPP_PHONE_NUMBER_ID &&
    process.env.META_WHATSAPP_TOKEN
  );
  const webhookConfigured = {
    verifyToken: !!process.env.META_WHATSAPP_VERIFY_TOKEN,
    appSecret: !!process.env.META_APP_SECRET,
  };

  res.json({
    logs: dispatchHistory,
    configured: {
      smtp: smtpConfigured,
      metaWhatsapp: metaWhatsappConfigured,
      aisensy: metaWhatsappConfigured, // Backward compatibility alias
      webhook: Boolean(webhookConfigured.verifyToken && webhookConfigured.appSecret),
    },
    metaWhatsappPhoneNumberId: process.env.META_WHATSAPP_PHONE_NUMBER_ID || null,
    metaWhatsappTokenPrefix: null,
    metaWhatsappTemplateName: getMetaTemplateName(),
    metaWhatsappWabaId: process.env.META_WHATSAPP_BUSINESS_ACCOUNT_ID || "",
    webhookConfigured,
    recentWebhookEvents: getRecentWebhookEvents().slice(0, 20),
  });
});

// UPDATE & CONNECT META WHATSAPP CLOUD API ROUTE
const handleUpdateMetaWhatsapp = async (req: any, res: any) => {
  if (!(await verifyAdminRequest(req))) {
    return res.status(403).json({
      success: false,
      error: "Unauthorized: Admin privileges required to update Meta WhatsApp credentials."
    });
  }

  const { phoneNumberId, accessToken, wabaId, templateName, apiKey } = req.body;
  const token = accessToken || apiKey; // Support either field name

  if (!phoneNumberId || !token) {
    return res.status(400).json({ error: "Meta WhatsApp Phone Number ID and Access Token are required." });
  }

  if ([phoneNumberId, token, wabaId, templateName].some(value => /[\r\n]/.test(String(value || "")))) {
    return res.status(400).json({ error: "Invalid multiline credential." });
  }
  const cleanPhoneId = String(phoneNumberId).trim();
  const cleanToken = String(token).trim().replace(/^["']|["']$/g, '');
  const cleanWabaId = String(wabaId || "").trim();
  const cleanTemplate = String(templateName || "").trim();

  const actualPhoneId = cleanPhoneId;
  const actualWabaId = cleanWabaId;

  // Set in current Node process memory
  process.env.META_WHATSAPP_PHONE_NUMBER_ID = actualPhoneId;
  process.env.META_WHATSAPP_TOKEN = cleanToken;
  if (actualWabaId) process.env.META_WHATSAPP_BUSINESS_ACCOUNT_ID = actualWabaId;
  if (cleanTemplate) process.env.META_WHATSAPP_TEMPLATE_NAME = cleanTemplate;

  const isServerless = !!(process.env.VERCEL || process.env.NOW_REGION || process.env.AWS_LAMBDA_FUNCTION_NAME);

  // In non-serverless local environments, persist to .env
  if (!isServerless && process.env.NODE_ENV !== "test") {
    try {
      const fs = await import("fs");
      const path = await import("path");
      const envPath = path.join(process.cwd(), ".env");
      let envContent = "";
      if (fs.existsSync(envPath)) {
        envContent = fs.readFileSync(envPath, "utf-8");
      }

      const updateOrAdd = (key: string, val: string, text: string) => {
        const regex = new RegExp(`^${key}=.*$`, "m");
        if (regex.test(text)) {
          return text.replace(regex, `${key}=${val}`);
        }
        return `${text}\n${key}=${val}`;
      };

      envContent = updateOrAdd("META_WHATSAPP_PHONE_NUMBER_ID", cleanPhoneId, envContent);
      envContent = updateOrAdd("META_WHATSAPP_TOKEN", cleanToken, envContent);
      if (cleanWabaId) envContent = updateOrAdd("META_WHATSAPP_BUSINESS_ACCOUNT_ID", cleanWabaId, envContent);
      if (cleanTemplate) envContent = updateOrAdd("META_WHATSAPP_TEMPLATE_NAME", cleanTemplate, envContent);
      fs.writeFileSync(envPath, envContent.trim() + "\n", "utf-8");
    } catch (fsErr) {
      console.warn("Could not write Meta WhatsApp credentials to .env file:", fsErr);
    }
  }

  return res.json({
    success: true,
    message: isServerless
      ? "Meta WhatsApp Cloud API credentials updated in runtime memory. On Vercel serverless, persist credentials via Vercel Project Settings -> Environment Variables."
      : "Meta WhatsApp Cloud API credentials connected and saved successfully!",
    phoneNumberId: cleanPhoneId,
    tokenPrefix: null,
    templateName: cleanTemplate,
    isServerless,
  });
};

app.post(["/api/update-meta-whatsapp-credentials", "/update-meta-whatsapp-credentials", "/api/update-aisensy-credentials", "/update-aisensy-credentials"], handleUpdateMetaWhatsapp);

// UPDATE & TEST SMTP CREDENTIALS ROUTE
app.post(["/api/update-smtp-credentials", "/update-smtp-credentials"], async (req, res) => {
  if (!(await verifyAdminRequest(req))) {
    return res.status(403).json({
      success: false,
      error: "Unauthorized: Admin privileges required to update SMTP credentials."
    });
  }

  const { host, port, user, pass, from } = req.body;
  if (!host || !user || !pass) {
    return res.status(400).json({ error: "host, user (email), and pass are required" });
  }

  const cleanHost = String(host).trim();
  const cleanPort = parseInt(port) || (cleanHost.includes("gmail") ? 465 : 587);
  const cleanUser = String(user).trim();
  const cleanPass = String(pass).trim();
  const cleanFrom = String(from || cleanUser).trim();

  try {
    const nodemailer = await import("nodemailer");
    const transporter = cleanHost.includes("gmail")
      ? nodemailer.createTransport({
        service: "gmail",
        auth: { user: cleanUser, pass: cleanPass },
      })
      : nodemailer.createTransport({
        host: cleanHost,
        port: cleanPort,
        secure: cleanPort === 465,
        auth: { user: cleanUser, pass: cleanPass },
      });

    // Test verify the connection with SMTP server
    await transporter.verify();

    // Update process.env
    process.env.SMTP_HOST = cleanHost;
    process.env.SMTP_PORT = String(cleanPort);
    process.env.SMTP_USER = cleanUser;
    process.env.SMTP_PASS = cleanPass;
    process.env.SMTP_FROM = cleanFrom;

    const isServerless = !!(process.env.VERCEL || process.env.NOW_REGION || process.env.AWS_LAMBDA_FUNCTION_NAME);

    // Persist to .env only in local non-serverless environment
    if (!isServerless && process.env.NODE_ENV !== "test") {
      try {
        const fs = await import("fs");
        const path = await import("path");
        const envPath = path.join(process.cwd(), ".env");
        let envContent = "";
        if (fs.existsSync(envPath)) {
          envContent = fs.readFileSync(envPath, "utf-8");
        }

        const updateOrAdd = (key: string, val: string, text: string) => {
          const regex = new RegExp(`^${key}=.*$`, "m");
          if (regex.test(text)) {
            return text.replace(regex, `${key}=${val}`);
          }
          return `${text}\n${key}=${val}`;
        };

        envContent = updateOrAdd("SMTP_HOST", cleanHost, envContent);
        envContent = updateOrAdd("SMTP_PORT", String(cleanPort), envContent);
        envContent = updateOrAdd("SMTP_USER", cleanUser, envContent);
        envContent = updateOrAdd("SMTP_PASS", cleanPass, envContent);
        envContent = updateOrAdd("SMTP_FROM", cleanFrom, envContent);
        fs.writeFileSync(envPath, envContent.trim() + "\n", "utf-8");
      } catch (fsErr) {
        console.warn("Could not write to .env file:", fsErr);
      }
    }

    return res.json({
      success: true,
      message: `SMTP connection established successfully to ${cleanHost}:${cleanPort}! Real emails will now be delivered live to inboxes.`,
      host: cleanHost,
      user: cleanUser,
      isServerless
    });
  } catch (err: any) {
    console.warn("[SMTP Verification Error]:", err?.message || err);
    return res.status(401).json({
      success: false,
      error: `SMTP connection failed: ${err?.message || "Check your host, username, and password."}`,
      details: err?.code || err?.response || String(err)
    });
  }
});

// Unhandled API Route 404 JSON Fallback (ensures API routes never return HTML index.html)
app.all(["/api/*", "/api"], (req, res) => {
  res.status(404).json({ error: "API endpoint not found", path: req.originalUrl || req.url });
});

// Global Express error handler
app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (err instanceof SyntaxError && "body" in err) {
    console.warn("[Express Error] Malformed JSON payload received:", err.message);
    return res.status(400).json({ error: "Invalid JSON payload format." });
  }
  console.error("Unhandled Express error:", err);
  if (res.headersSent) {
    return next(err);
  }
  res.status(500).json({ error: "Internal Server Error", message: err?.message || "An unexpected error occurred." });
});

export default app;
