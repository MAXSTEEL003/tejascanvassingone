import { isOfflinePlacedOrder } from '../utils/offlineOrderPolicy.js';
import { buyerRecipientKey, getManualWhatsAppRecipient, isManualOrder, missingManualWhatsAppRecipient } from '../utils/manualOrderWhatsApp.js';
import crypto from "crypto";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import {
  getFirebaseAdminApp,
  getExpectedFirebaseProjectId,
  getLastFirebaseAdminInitError,
} from "../../backend/firebaseTokenVerifier.js";
import firebaseConfig, { getBackendPreviewIsolationStatus } from "../../backend/firebaseAppletConfig.js";
import {
  isNotificationDryRunMode,
  isPreviewEnvironment,
  validatePreviewRecipient,
} from "../utils/previewIsolation.js";
import {
  applyEmailFailureGuard,
  applyWhatsAppFailureGuard,
  getSubOrderStableKey,
  mergeSubOrderNotificationOutcomes,
} from "../utils/orderNotificationMerge.js";
import {
  resolveOrderPlacementMeta,
  toValidIsoUtc,
} from "../utils/orderChronology.js";

export type NotificationChannel = "email" | "whatsapp";

export type NotificationJobStatus =
  | "Queued"
  | "Sending"
  | "Simulated"
  | "Sent"
  | "Accepted"
  | "Delivered"
  | "Read"
  | "Failed"
  | "Uncertain";

export type NotificationEventType =
  | "ORDER_PLACED"
  | "JOB_QUEUED"
  | "DISPATCH_ATTEMPT"
  | "EMAIL_SIMULATED"
  | "EMAIL_SENT"
  | "EMAIL_FAILED"
  | "EMAIL_UNCERTAIN"
  | "WHATSAPP_SIMULATED"
  | "WHATSAPP_ACCEPTED"
  | "WHATSAPP_SENT"
  | "WHATSAPP_DELIVERED"
  | "WHATSAPP_READ"
  | "WHATSAPP_FAILED"
  | "WHATSAPP_UNCERTAIN"
  | "MANUAL_RETRY"
  | "LEASE_RECOVERED";

export interface NotificationActor {
  uid?: string;
  email?: string;
  name?: string;
  role?: string;
  authMethod?: string;
}

export interface EmailDispatchJobPayload {
  to: string;
  from?: string;
  subject: string;
  html: string;
  text?: string;
  supplierName: string;
  poNumber: string;
  cc?: string;
}

export interface WhatsAppDispatchJobPayload {
  to: string;
  buyerName: string;
  brand: string;
  qty: string;
  rate: string;
  message?: string;
  templateName?: string;
  languageCode?: string;
  subOrderId?: string;
  supplierSubOrderNo?: string;
  subOrderNo?: string;
  buyerRequestNo?: string;
  orderNo?: string;
  poNumber: string;
}

export interface NotificationJobRecord {
  id: string;
  orderId: string;
  poNumber: string;
  channel: NotificationChannel;
  targetKey: string;
  subOrderId?: string;
  supplierSubOrderNo?: string;
  recipient: string;
  recipientName: string;
  status: NotificationJobStatus;
  attemptCount: number;
  leaseOwner: string | null;
  leaseAcquiredAt: string | null;
  leaseExpiresAt: string | null;
  externalCallDispatchedAt?: string | null;
  providerMessageId: string | null;
  threadId?: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  retryable: boolean;
  uncertain: boolean;
  lastActorUid?: string | null;
  lastActorEmail?: string | null;
  lastActorName?: string | null;
  correlationId?: string | null;
  emailPayload?: EmailDispatchJobPayload;
  whatsappPayload?: WhatsAppDispatchJobPayload;
  createdAt: string;
  updatedAt: string;
  sentAt?: string | null;
  acceptedAt?: string | null;
  deliveredAt?: string | null;
  readAt?: string | null;
  failedAt?: string | null;
}

export interface NotificationLogEntry {
  id: string;
  orderId: string;
  poNumber: string;
  jobId: string;
  subOrderId?: string | null;
  supplierSubOrderNo?: string | null;
  channel: NotificationChannel | "order";
  eventType: NotificationEventType;
  status: string;
  attemptNumber?: number;
  recipient?: string | null;
  recipientName?: string | null;
  providerMessageId?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  retryable?: boolean;
  details: string;
  actorUid?: string | null;
  actorEmail?: string | null;
  actorName?: string | null;
  correlationId?: string | null;
  timestampIso: string;
  timestamp?: any;
}

export interface EmailProviderSendResult {
  success: boolean;
  status: "Sent" | "Simulated" | "Failed" | "Uncertain";
  simulated?: boolean;
  messageId?: string;
  threadId?: string;
  method?: string;
  errorCode?: string;
  errorMessage?: string;
  retryable?: boolean;
  uncertain?: boolean;
}

export interface WhatsAppProviderSendResult {
  success: boolean;
  status: "Accepted" | "Simulated" | "Failed" | "Uncertain";
  simulated?: boolean;
  messageId?: string;
  formattedPhone?: string;
  errorCode?: string;
  errorMessage?: string;
  retryable?: boolean;
  uncertain?: boolean;
  metaResponse?: any;
}

export interface NotificationProviderExecutors {
  sendEmail: (payload: EmailDispatchJobPayload, ctx: { orderId: string; correlationId: string }) => Promise<EmailProviderSendResult>;
  sendWhatsApp: (payload: WhatsAppDispatchJobPayload, ctx: { orderId: string; correlationId: string }) => Promise<WhatsAppProviderSendResult>;
}

export interface NotificationTxContext {
  nowIso: string;
  serverTimestampSentinel: any;
  getPlacedOrder: (orderId: string) => Promise<any | null>;
  setPlacedOrderMerge: (orderId: string, fields: Record<string, any>) => void;
  getJob: (jobId: string) => Promise<NotificationJobRecord | null>;
  setJobMerge: (jobId: string, data: Partial<NotificationJobRecord>) => void;
  getLog: (logId: string) => Promise<NotificationLogEntry | null>;
  createLog: (logId: string, entry: NotificationLogEntry) => void;
}

export interface NotificationPersistenceAdapter {
  kind: "firestore-admin" | "memory";
  runTransaction: <T>(fn: (tx: NotificationTxContext) => Promise<T>) => Promise<T>;
  readOrderNotifications: (
    orderId: string,
    poNumber?: string
  ) => Promise<{
    order: any | null;
    jobs: NotificationJobRecord[];
    logs: NotificationLogEntry[];
  }>;
  findJobByProviderMessageId: (
    channel: NotificationChannel,
    messageId: string
  ) => Promise<NotificationJobRecord | null>;
  listJobs: (channel?: NotificationChannel) => Promise<NotificationJobRecord[]>;
  listRecoverableJobs: (nowIso: string, limit?: number) => Promise<NotificationJobRecord[]>;
}

export interface DispatchOrderNotificationsInput {
  orderId: string;
  poNumber?: string;
  orderSnapshot?: Record<string, any>;
  actor?: NotificationActor;
  isRetry?: boolean;
  retryChannel?: NotificationChannel | "all";
  targetSubOrderKey?: string;
  forceResendEmail?: boolean;
  forceResendWhatsApp?: boolean;
  correlationId?: string;
  emailRequest?: EmailDispatchJobPayload;
  whatsappRequests?: WhatsAppDispatchJobPayload[];
}

export interface DispatchOrderNotificationsResult {
  success: boolean;
  orderId: string;
  poNumber: string;
  correlationId: string;
  persistenceMode: "firestore-admin" | "memory";
  emailResult?: {
    jobId: string;
    status: NotificationJobStatus;
    skipped?: boolean;
    skipReason?: string;
    messageId?: string | null;
    errorCode?: string | null;
    error?: string | null;
    retryable?: boolean;
    uncertain?: boolean;
  };
  whatsappResults: Array<{
    jobId: string;
    subOrderId?: string;
    supplierSubOrderNo?: string;
    recipient: string;
    buyerName: string;
    status: NotificationJobStatus;
    skipped?: boolean;
    skipReason?: string;
    messageId?: string | null;
    errorCode?: string | null;
    error?: string | null;
    retryable?: boolean;
    uncertain?: boolean;
  }>;
  overallEmailStatus: string;
  overallWaStatus: string;
}

export const DEFAULT_LEASE_MS = 45_000;
export const MAX_WA_BATCH_CONCURRENCY = 2;
export const MAX_AUTO_RECOVERY_ATTEMPTS = 3;
export function recoverable(j:NotificationJobRecord,now:number) {
  if((j.attemptCount||0)>=MAX_AUTO_RECOVERY_ATTEMPTS || j.uncertain || isOfflinePlacedOrder(undefined,j.orderId,j.poNumber)) return false;
  if(j.status==='Sending') return !!j.leaseExpiresAt && Date.parse(j.leaseExpiresAt)<=now;
  return (j.attemptCount||0)<MAX_AUTO_RECOVERY_ATTEMPTS &&
    (j.status==='Queued'||(j.status==='Failed'&&j.retryable));
}

export class DurableStorageUnavailableError extends Error {
  readonly code = "DURABLE_STORAGE_UNAVAILABLE";
  readonly statusCode = 503;

  constructor(message?: string) {
    super(
      message ||
        "Durable Firestore notification storage is unavailable: Firebase Admin credentials failed to initialize. Configure FIREBASE_SERVICE_ACCOUNT_KEY to persist notification jobs and logs."
    );
    this.name = "DurableStorageUnavailableError";
  }
}

export function verifyDurableStorageStatus(env: NodeJS.ProcessEnv = process.env): {
  configured: boolean;
  adapterKind: "firestore-admin" | "memory" | "unavailable";
  projectId: string;
  hasServiceAccountKey: boolean;
  failClosedProtected: boolean;
  isHostedOrProduction: boolean;
  isPreview: boolean;
  dryRunMode: boolean;
  message: string;
} {
  const isPreview = isPreviewEnvironment(env);
  const dryRunMode = isNotificationDryRunMode(env);
  const previewIso = getBackendPreviewIsolationStatus(env);
  const projectId = getExpectedFirebaseProjectId(env) || String(firebaseConfig.projectId || "").trim() || "unknown";
  const hasServiceAccountKey = Boolean(
    env.FIREBASE_SERVICE_ACCOUNT_KEY || env.GOOGLE_APPLICATION_CREDENTIALS
  );
  const isTestEnv = env.NODE_ENV === "test" || Boolean(env.VITEST);
  const isHostedOrProduction = Boolean(
    !isTestEnv &&
      (env.VERCEL === "1" ||
        env.VERCEL_ENV === "production" ||
        env.VERCEL_ENV === "preview" ||
        isPreview ||
        env.NODE_ENV === "production")
  );

  // In Preview, fail closed immediately if staging Firebase configuration is missing or points to Production
  if (isPreview && !previewIso.valid) {
    return {
      configured: false,
      adapterKind: "unavailable",
      projectId: previewIso.projectId || "unconfigured-preview",
      hasServiceAccountKey,
      failClosedProtected: true,
      isHostedOrProduction,
      isPreview,
      dryRunMode,
      message: previewIso.error || "[Preview Isolation Error] Preview staging Firebase configuration missing or invalid.",
    };
  }

  const adminApp = getFirebaseAdminApp();
  const configured = Boolean(adminApp);
  const allowDevMemory = Boolean(
    isTestEnv || (!isHostedOrProduction && !isPreview && env.ALLOW_IN_MEMORY_NOTIFICATION_STORE === "true")
  );

  if (configured) {
    return {
      configured: true,
      adapterKind: "firestore-admin",
      projectId,
      hasServiceAccountKey,
      failClosedProtected: true,
      isHostedOrProduction,
      isPreview,
      dryRunMode,
      message: `Connected to durable Firestore Admin persistence (${projectId}).`,
    };
  }

  if (allowDevMemory) {
    return {
      configured: false,
      adapterKind: "memory",
      projectId,
      hasServiceAccountKey,
      failClosedProtected: !isHostedOrProduction,
      isHostedOrProduction,
      isPreview,
      dryRunMode,
      message: "Using explicit in-memory notification persistence (test/isolated local development mode).",
    };
  }

  const adminInitErr = getLastFirebaseAdminInitError();
  return {
    configured: false,
    adapterKind: "unavailable",
    projectId,
    hasServiceAccountKey,
    failClosedProtected: true,
    isHostedOrProduction,
    isPreview,
    dryRunMode,
    message:
      adminInitErr ||
      "Durable Firestore storage unavailable in production/hosted runtime (missing or invalid Firebase Admin credentials).",
  };
}

export function stripHashOrderId(id: any): string {
  return String(id || "").trim().replace(/^#/, "");
}

export function sanitizeDocKey(raw: any): string {
  const clean = String(raw || "")
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return clean || "default";
}

function stripUndefinedDeep<T>(obj: T): T {
  return JSON.parse(JSON.stringify(obj));
}

export function buildEmailJobId(orderId: string): string {
  return `${sanitizeDocKey(stripHashOrderId(orderId))}__email__supplier`;
}

export function buildWhatsAppJobId(orderId: string, subOrderTargetKey: string): string {
  return `${sanitizeDocKey(stripHashOrderId(orderId))}__whatsapp__${sanitizeDocKey(subOrderTargetKey)}`;
}

/**
 * Validates and formats an Indian mobile number strictly for WhatsApp Cloud API.
 * Rejects invalid numbers cleanly and NEVER substitutes any fallback phone number.
 */
export function validateIndianMobileForWhatsApp(rawPhone: string): {
  valid: boolean;
  e164?: string;
  digits?: string;
  national?: string;
  error?: string;
} {
  const cleaned = String(rawPhone || "").replace(/[^0-9]/g, "");
  if (!cleaned) {
    return { valid: false, error: "Customer phone number is missing." };
  }

  let national = "";
  if (cleaned.length === 10) {
    national = cleaned;
  } else if (cleaned.length === 12 && cleaned.startsWith("91")) {
    national = cleaned.slice(2);
  } else if (cleaned.length === 11 && cleaned.startsWith("0")) {
    national = cleaned.slice(1);
  } else {
    return {
      valid: false,
      error: `Invalid Indian mobile number length (${cleaned.length} digits). Expected 10-digit Indian mobile number.`,
    };
  }

  if (!/^[6-9]\d{9}$/.test(national)) {
    return {
      valid: false,
      error: `Invalid Indian mobile prefix for "+91${national}". Expected a 10-digit number starting with 6-9.`,
    };
  }

  return {
    valid: true,
    e164: `+91${national}`,
    digits: `91${national}`,
    national,
  };
}

/**
 * Classifies provider errors into permanent vs retryable vs uncertain timeout states.
 * Never claims guaranteed external non-delivery when an HTTP request times out after flight.
 */
export function classifyProviderOutcomeError(
  channel: NotificationChannel,
  opts: {
    httpStatus?: number;
    errorCode?: string | number | null;
    message?: string;
    isTimeout?: boolean;
    isNetworkReset?: boolean;
  }
): {
  errorCode: string;
  errorMessage: string;
  retryable: boolean;
  uncertain: boolean;
} {
  const codeStr = opts.errorCode !== undefined && opts.errorCode !== null ? String(opts.errorCode).trim() : "";
  const msg = String(opts.message || "").trim() || `${channel.toUpperCase()} dispatch failed`;
  const lowerMsg = msg.toLowerCase();

  const looksLikeTimeout =
    Boolean(opts.isTimeout) ||
    lowerMsg.includes("timeout") ||
    lowerMsg.includes("timed out") ||
    lowerMsg.includes("aborterror") ||
    lowerMsg.includes("etimedout") ||
    opts.httpStatus === 504 ||
    opts.httpStatus === 408;

  if (looksLikeTimeout) {
    return {
      errorCode: codeStr || "PROVIDER_TIMEOUT_UNCERTAIN",
      errorMessage: `${msg} (Provider request timed out; external delivery outcome is uncertain until confirmed.)`,
      retryable: true,
      uncertain: true,
    };
  }

  const looksLikeRateLimit =
    opts.httpStatus === 429 ||
    codeStr === "429" ||
    codeStr === "130429" ||
    codeStr === "131048" ||
    codeStr === "80007" ||
    lowerMsg.includes("rate limit") ||
    lowerMsg.includes("too many requests") ||
    lowerMsg.includes("quota");

  if (looksLikeRateLimit) {
    return {
      errorCode: codeStr || "RATE_LIMITED",
      errorMessage: msg,
      retryable: true,
      uncertain: false,
    };
  }

  const permanentWaCodes = new Set(["132001", "131030", "131026", "131009", "100", "INVALID_TEMPLATE_PARAMS", "INVALID_PHONE"]);
  if (channel === "whatsapp" && permanentWaCodes.has(codeStr)) {
    return {
      errorCode: codeStr,
      errorMessage: msg,
      retryable: false,
      uncertain: false,
    };
  }

  const transientHttp = opts.httpStatus === 500 || opts.httpStatus === 502 || opts.httpStatus === 503;
  return {
    errorCode: codeStr || (opts.httpStatus ? `HTTP_${opts.httpStatus}` : "PROVIDER_ERROR"),
    errorMessage: msg,
    retryable: Boolean(opts.isNetworkReset || transientHttp || lowerMsg.includes("econnreset") || lowerMsg.includes("fetch failed")),
    uncertain: false,
  };
}

/**
 * Masks sensitive portions of phone numbers in operational log text while remaining diagnosable.
 */
export function formatMaskedPhone(phone: string): string {
  const digits = String(phone || "").replace(/\D/g, "");
  if (digits.length < 4) return "***";
  return `+${digits.slice(0, 2)}****${digits.slice(-4)}`;
}

/**
 * Numeric rank for monotonic WhatsApp progression.
 * Ensures out-of-order delayed webhooks (e.g. `sent` arriving after `delivered` or `read`)
 * never downgrade newer states.
 */
export function getWhatsAppStatusRank(status: NotificationJobStatus | string | undefined): number {
  const norm = String(status || "").trim().toLowerCase();
  switch (norm) {
    case "queued":
      return 1;
    case "sending":
      return 2;
    case "failed":
    case "uncertain":
      return 3;
    case "accepted":
      return 4;
    case "sent":
      return 5;
    case "delivered":
      return 6;
    case "read":
      return 7;
    default:
      return 0;
  }
}

export interface InMemoryNotificationState {
  placedOrders: Map<string, any>;
  jobs: Map<string, NotificationJobRecord>;
  logs: Map<string, NotificationLogEntry>;
}

export function createInMemoryNotificationState(seed?: {
  placedOrders?: Record<string, any>;
  jobs?: Record<string, NotificationJobRecord>;
  logs?: Record<string, NotificationLogEntry>;
}): InMemoryNotificationState {
  return {
    placedOrders: new Map(Object.entries(seed?.placedOrders || {})),
    jobs: new Map(Object.entries(seed?.jobs || {})),
    logs: new Map(Object.entries(seed?.logs || {})),
  };
}

/**
 * Concurrency-safe in-memory Firestore-semantics transactional adapter.
 * Used in unit tests and serverless-restart persistence simulations
 * (by creating a new service instance bound to the same state).
 */
export function createInMemoryNotificationAdapter(
  sharedState?: InMemoryNotificationState
): NotificationPersistenceAdapter & { state: InMemoryNotificationState } {
  const state = sharedState || createInMemoryNotificationState();
  // Serializes transactions just like Firestore optimistic concurrency lock on hot docs
  let txQueue = Promise.resolve();

  const adapter: NotificationPersistenceAdapter & { state: InMemoryNotificationState } = {
    kind: "memory",
    state,
    runTransaction: async <T>(fn: (tx: NotificationTxContext) => Promise<T>): Promise<T> => {
      const run = async () => {
        const nowIso = new Date().toISOString();
        const stagedOrders = new Map<string, any>();
        const stagedJobs = new Map<string, any>();
        const stagedLogs = new Map<string, NotificationLogEntry>();

        const tx: NotificationTxContext = {
          nowIso,
          serverTimestampSentinel: nowIso,
          getPlacedOrder: async (orderId: string) => {
            const clean = stripHashOrderId(orderId);
            if (stagedOrders.has(clean)) return stripUndefinedDeep(stagedOrders.get(clean));
            const existing = state.placedOrders.get(clean);
            return existing ? stripUndefinedDeep(existing) : null;
          },
          setPlacedOrderMerge: (orderId: string, fields: Record<string, any>) => {
            const clean = stripHashOrderId(orderId);
            const base = stagedOrders.get(clean) || state.placedOrders.get(clean) || { id: clean };
            const merged = { ...base, ...stripUndefinedDeep(fields) };
            stagedOrders.set(clean, merged);
          },
          getJob: async (jobId: string) => {
            if (stagedJobs.has(jobId)) return stripUndefinedDeep(stagedJobs.get(jobId));
            const existing = state.jobs.get(jobId);
            return existing ? stripUndefinedDeep(existing) : null;
          },
          setJobMerge: (jobId: string, data: Partial<NotificationJobRecord>) => {
            const base = stagedJobs.get(jobId) || state.jobs.get(jobId) || { id: jobId };
            const merged = { ...base, ...stripUndefinedDeep(data) };
            stagedJobs.set(jobId, merged);
          },
          getLog: async (logId: string) => {
            if (stagedLogs.has(logId)) return stripUndefinedDeep(stagedLogs.get(logId)!);
            const existing = state.logs.get(logId);
            return existing ? stripUndefinedDeep(existing) : null;
          },
          createLog: (logId: string, entry: NotificationLogEntry) => {
            stagedLogs.set(logId, stripUndefinedDeep({ ...entry, id: logId }));
          },
        };

        const result = await fn(tx);
        stagedOrders.forEach((v, k) => state.placedOrders.set(k, v));
        stagedJobs.forEach((v, k) => state.jobs.set(k, v));
        stagedLogs.forEach((v, k) => state.logs.set(k, v));
        return result;
      };

      const next = txQueue.then(run, run);
      txQueue = next.then(
        () => undefined,
        () => undefined
      );
      return next;
    },
    readOrderNotifications: async (orderId: string, poNumber?: string) => {
      const cleanId = stripHashOrderId(orderId);
      const cleanPo = stripHashOrderId(poNumber || orderId);
      const order = state.placedOrders.get(cleanId) || null;
      const jobs = Array.from(state.jobs.values())
        .filter((j) => j.orderId === cleanId || (cleanPo && j.poNumber === cleanPo))
        .sort((a, b) => (Date.parse(a.createdAt || "") || 0) - (Date.parse(b.createdAt || "") || 0));
      const logs = Array.from(state.logs.values())
        .filter((l) => l.orderId === cleanId || (cleanPo && l.poNumber === cleanPo))
        .sort((a, b) => (Date.parse(a.timestampIso || "") || 0) - (Date.parse(b.timestampIso || "") || 0));
      return {
        order: order ? stripUndefinedDeep(order) : null,
        jobs: stripUndefinedDeep(jobs),
        logs: stripUndefinedDeep(logs),
      };
    },
    findJobByProviderMessageId: async (channel, messageId) => {
      const found = Array.from(state.jobs.values()).find(
        (j) => j.channel === channel && j.providerMessageId === messageId
      );
      return found ? stripUndefinedDeep(found) : null;
    },
    listJobs: async (channel) => {
      return Array.from(state.jobs.values())
        .filter((j) => !channel || j.channel === channel)
        .sort((a, b) => (Date.parse(b.updatedAt || b.createdAt || "") || 0) - (Date.parse(a.updatedAt || a.createdAt || "") || 0));
    },
    listRecoverableJobs: async (nowIso, limit = 25) => {
      const nowMs = Date.parse(nowIso) || Date.now();
      return Array.from(state.jobs.values())
        .filter(j=>recoverable(j,nowMs))
        .slice(0, limit);
    },
  };

  return adapter;
}

function getAdminFirestoreDb() {
  const adminApp = getFirebaseAdminApp();
  if (!adminApp) return null;
  const dbId = (firebaseConfig.firestoreDatabaseId || "").trim();
  return dbId && dbId !== "(default)" ? getFirestore(adminApp, dbId) : getFirestore(adminApp);
}

/**
 * Creates a Firebase Admin Firestore adapter backed by `placed_orders`,
 * `notification_jobs`, and `notification_logs`.
 * Returns null if Firebase Admin credentials are not configured in this environment.
 */
export function createFirebaseAdminNotificationAdapter(adminDb=getAdminFirestoreDb()): NotificationPersistenceAdapter | null {
  if (!adminDb) return null;

  return {
    kind: "firestore-admin",
    runTransaction: async <T>(fn: (tx: NotificationTxContext) => Promise<T>): Promise<T> => {
      return adminDb.runTransaction(async (adminTx) => {
        const nowIso = new Date().toISOString();
        const txCtx: NotificationTxContext = {
          nowIso,
          serverTimestampSentinel: FieldValue.serverTimestamp(),
          getPlacedOrder: async (orderId: string) => {
            const clean = stripHashOrderId(orderId);
            const snap = await adminTx.get(adminDb.collection("placed_orders").doc(clean));
            if (!snap.exists) return null;
            return { id: snap.id.replace(/^#/, ""), ...snap.data() };
          },
          setPlacedOrderMerge: (orderId: string, fields: Record<string, any>) => {
            const clean = stripHashOrderId(orderId);
            adminTx.set(adminDb.collection("placed_orders").doc(clean), stripUndefinedDeep(fields), {
              merge: true,
            });
          },
          getJob: async (jobId: string) => {
            const snap = await adminTx.get(adminDb.collection("notification_jobs").doc(jobId));
            if (!snap.exists) return null;
            return { id: snap.id, ...snap.data() } as NotificationJobRecord;
          },
          setJobMerge: (jobId: string, data: Partial<NotificationJobRecord>) => {
            adminTx.set(adminDb.collection("notification_jobs").doc(jobId), stripUndefinedDeep(data), {
              merge: true,
            });
          },
          getLog: async (logId: string) => {
            const snap = await adminTx.get(adminDb.collection("notification_logs").doc(logId));
            if (!snap.exists) return null;
            return { id: snap.id, ...snap.data() } as NotificationLogEntry;
          },
          createLog: (logId: string, entry: NotificationLogEntry) => {
            const cleanEntry = stripUndefinedDeep({ ...entry, timestamp: undefined });
            adminTx.set(adminDb.collection("notification_logs").doc(logId), {
              ...cleanEntry,
              timestamp: FieldValue.serverTimestamp(),
            });
          },
        };
        return fn(txCtx);
      });
    },
    readOrderNotifications: async (orderId: string, poNumber?: string) => {
      const cleanId = stripHashOrderId(orderId);
      const cleanPo = stripHashOrderId(poNumber || orderId);
      const orderSnap = await adminDb.collection("placed_orders").doc(cleanId).get();
      const order = orderSnap.exists ? { id: orderSnap.id.replace(/^#/, ""), ...orderSnap.data() } : null;

      const jobQueries = [
        adminDb.collection("notification_jobs").where("orderId", "==", cleanId).get(),
      ];
      const logQueries = [
        adminDb.collection("notification_logs").where("orderId", "==", cleanId).get(),
      ];
      if (cleanPo && cleanPo !== cleanId) {
        jobQueries.push(adminDb.collection("notification_jobs").where("poNumber", "==", cleanPo).get());
        logQueries.push(adminDb.collection("notification_logs").where("poNumber", "==", cleanPo).get());
      }

      const [jobSnaps, logSnaps] = await Promise.all([
        Promise.all(jobQueries),
        Promise.all(logQueries),
      ]);

      const jobMap = new Map<string, NotificationJobRecord>();
      jobSnaps.forEach((s) => {
        s.docs.forEach((d) => jobMap.set(d.id, { id: d.id, ...d.data() } as NotificationJobRecord));
      });

      const logMap = new Map<string, NotificationLogEntry>();
      logSnaps.forEach((s) => {
        s.docs.forEach((d) => {
          const raw = d.data() as any;
          const iso =
            toValidIsoUtc(raw.timestampIso) ||
            toValidIsoUtc(raw.timestamp) ||
            "";
          logMap.set(d.id, {
            ...(raw as NotificationLogEntry),
            id: d.id,
            timestampIso: iso,
          });
        });
      });

      return {
        order,
        jobs: Array.from(jobMap.values()).sort(
          (a, b) => (Date.parse(a.createdAt || "") || 0) - (Date.parse(b.createdAt || "") || 0)
        ),
        logs: Array.from(logMap.values()).sort(
          (a, b) => (Date.parse(a.timestampIso || "") || 0) - (Date.parse(b.timestampIso || "") || 0)
        ),
      };
    },
    findJobByProviderMessageId: async (channel, messageId) => {
      if (!messageId) return null;
      const snap = await adminDb
        .collection("notification_jobs")
        .where("providerMessageId", "==", messageId)
        .where("channel", "==", channel)
        .limit(1)
        .get();
      if (snap.empty) return null;
      const d = snap.docs[0];
      return { id: d.id, ...d.data() } as NotificationJobRecord;
    },
    listJobs: async (channel) => {
      let ref: FirebaseFirestore.Query = adminDb.collection("notification_jobs");
      if (channel) ref = ref.where("channel", "==", channel);
      const snap = await ref.limit(150).get();
      return snap.docs
        .map((d) => ({ id: d.id, ...d.data() } as NotificationJobRecord))
        .sort((a, b) => (Date.parse(b.updatedAt || b.createdAt || "") || 0) - (Date.parse(a.updatedAt || a.createdAt || "") || 0));
    },
    listRecoverableJobs: async (nowIso, limit = 25) => {
      const nowMs = Date.parse(nowIso) || Date.now();
      const pages = await Promise.all(['Queued','Sending','Failed'].map(async status=>{
        const base=adminDb.collection('notification_jobs').where('status','==',status).limit(Math.max(25,limit));
        const found:NotificationJobRecord[]=[];
        let cursor:FirebaseFirestore.QueryDocumentSnapshot | undefined;
        while(found.length<limit) {
          const page=await (cursor?base.startAfter(cursor):base).get();
          for(const d of page.docs) {
            const job={...d.data(),id:d.id} as NotificationJobRecord;
            if(!recoverable(job,nowMs)) continue;
            const order = job.orderId ? (await adminDb.collection('placed_orders').doc(job.orderId).get()).data() : undefined;
            if(!isOfflinePlacedOrder(order,job.orderId,job.poNumber)) found.push(job);
            if(found.length===limit) break;
          }
          if(page.size<Math.max(25,limit)) break;
          cursor=page.docs[page.size-1];
        }
        return found;
      }));
      return [...new Map(pages.flat().map(j=>[j.id,j])).values()]
        .sort((a,b)=>String(a.updatedAt||a.createdAt).localeCompare(String(b.updatedAt||b.createdAt))).slice(0,limit);
    },
  };
}

/**
 * Shared fallback in-memory state when Firebase Admin credentials are unavailable (dev/test).
 */
const processFallbackState = createInMemoryNotificationState();

export function getDefaultNotificationAdapter(
  env: NodeJS.ProcessEnv = process.env
): NotificationPersistenceAdapter {
  const firestoreAdapter = createFirebaseAdminNotificationAdapter();
  if (firestoreAdapter) {
    return firestoreAdapter;
  }

  const status = verifyDurableStorageStatus(env);
  if (status.adapterKind === "memory") {
    return createInMemoryNotificationAdapter(processFallbackState);
  }

  throw new DurableStorageUnavailableError(status.message);
}

/**
 * Durable backend notification service.
 * Ensures:
 * 1. Placed Orders are persisted with immutable placement timestamps before dispatch.
 * 2. Durable `notification_jobs` + `notification_logs` are created per channel/recipient.
 * 3. External Gmail/WhatsApp API calls occur OUTSIDE Firestore transactions.
 * 4. Duplicate/concurrent requests are fenced with transactional lease locks.
 * 5. Webhook delivery/read/failed events update monotonically and idempotently.
 */
export class NotificationReliabilityService {
  private readonly adapter: NotificationPersistenceAdapter;
  private readonly executors: NotificationProviderExecutors;
  private readonly workerInstanceId: string;

  constructor(
    executors: NotificationProviderExecutors,
    adapter?: NotificationPersistenceAdapter
  ) {
    this.executors = executors;
    this.adapter = adapter || getDefaultNotificationAdapter();
    this.workerInstanceId = `wrk_${crypto.randomBytes(6).toString("hex")}`;
  }

  getAdapterKind(): "firestore-admin" | "memory" {
    return this.adapter.kind;
  }

  private async runWithConcurrencyLimit<T, R>(
    items: T[],
    limit: number,
    worker: (item: T, idx: number) => Promise<R>
  ): Promise<R[]> {
    const results: R[] = new Array(items.length);
    let nextIdx = 0;

    const runner = async () => {
      while (nextIdx < items.length) {
        const myIdx = nextIdx++;
        results[myIdx] = await worker(items[myIdx], myIdx);
      }
    };

    const poolSize = Math.min(Math.max(1, limit), Math.max(1, items.length));
    await Promise.all(Array.from({ length: poolSize }, () => runner()));
    return results;
  }

  /**
   * Acquires an atomic dispatch lease inside a Firestore transaction.
   * Never lets an external HTTP request run while holding a transaction.
   */
  private async acquireJobLease(params: {
    jobId: string;
    orderId: string;
    poNumber: string;
    channel: NotificationChannel;
    targetKey: string;
    subOrderId?: string;
    supplierSubOrderNo?: string;
    recipient: string;
    recipientName: string;
    emailPayload?: EmailDispatchJobPayload;
    whatsappPayload?: WhatsAppDispatchJobPayload;
    actor?: NotificationActor;
    correlationId: string;
    isRetry: boolean;
    forceResend: boolean;
  }): Promise<{
    acquired: boolean;
    reason?: "ALREADY_SUCCEEDED" | "IN_FLIGHT";
    job: NotificationJobRecord;
    recoveredStaleLease: boolean;
  }> {
    return this.adapter.runTransaction(async (tx) => {
      const nowIso = tx.nowIso;
      const nowMs = Date.parse(nowIso) || Date.now();
      const leaseExpiresAt = new Date(nowMs + DEFAULT_LEASE_MS).toISOString();
      const existing = await tx.getJob(params.jobId);

      const succeededStatuses: NotificationJobStatus[] =
        params.channel === "email"
          ? ["Sent", "Simulated"]
          : ["Accepted", "Sent", "Delivered", "Read", "Simulated"];

      if (existing) {
        // Prevent duplicate/automatic resend when already successful unless explicit forceResend
        if (succeededStatuses.includes(existing.status) && !params.forceResend) {
          return {
            acquired: false,
            reason: "ALREADY_SUCCEEDED" as const,
            job: existing,
            recoveredStaleLease: false,
          };
        }

        // Prevent concurrent double-click/duplicate invocation while lease is still active
        if (
          existing.status === "Sending" &&
          existing.leaseExpiresAt &&
          (Date.parse(existing.leaseExpiresAt) || 0) > nowMs
        ) {
          return {
            acquired: false,
            reason: "IN_FLIGHT" as const,
            job: existing,
            recoveredStaleLease: false,
          };
        }
      }

      const recoveredStaleLease = Boolean(
        existing &&
          existing.status === "Sending" &&
          existing.leaseExpiresAt &&
          (Date.parse(existing.leaseExpiresAt) || 0) <= nowMs
      );

      const nextAttempt = (existing?.attemptCount || 0) + 1;
      const updatedJob: NotificationJobRecord = {
        id: params.jobId,
        orderId: params.orderId,
        poNumber: params.poNumber,
        channel: params.channel,
        targetKey: params.targetKey,
        subOrderId: params.subOrderId || existing?.subOrderId,
        supplierSubOrderNo: params.supplierSubOrderNo || existing?.supplierSubOrderNo,
        recipient: params.recipient,
        recipientName: params.recipientName,
        status: "Sending",
        attemptCount: nextAttempt,
        leaseOwner: this.workerInstanceId,
        leaseAcquiredAt: nowIso,
        leaseExpiresAt,
        providerMessageId: existing?.providerMessageId || null,
        threadId: existing?.threadId || null,
        lastErrorCode: null,
        lastErrorMessage: null,
        retryable: false,
        uncertain: false,
        lastActorUid: params.actor?.uid || existing?.lastActorUid || null,
        lastActorEmail: params.actor?.email || existing?.lastActorEmail || null,
        lastActorName: params.actor?.name || existing?.lastActorName || null,
        correlationId: params.correlationId,
        ...(params.emailPayload ? { emailPayload: params.emailPayload } : existing?.emailPayload ? { emailPayload: existing.emailPayload } : {}),
        ...(params.whatsappPayload ? { whatsappPayload: params.whatsappPayload } : existing?.whatsappPayload ? { whatsappPayload: existing.whatsappPayload } : {}),
        createdAt: existing?.createdAt || nowIso,
        updatedAt: nowIso,
        sentAt: existing?.sentAt || null,
        acceptedAt: existing?.acceptedAt || null,
        deliveredAt: existing?.deliveredAt || null,
        readAt: existing?.readAt || null,
        failedAt: existing?.failedAt || null,
      };

      tx.setJobMerge(params.jobId, updatedJob);

      if (recoveredStaleLease) {
        const recLogId = `rec_${params.jobId}_${nextAttempt}_${Date.now()}`;
        tx.createLog(recLogId, {
          id: recLogId,
          orderId: params.orderId,
          poNumber: params.poNumber,
          jobId: params.jobId,
          subOrderId: params.subOrderId || null,
          supplierSubOrderNo: params.supplierSubOrderNo || null,
          channel: params.channel,
          eventType: "LEASE_RECOVERED",
          status: "Recovering",
          attemptNumber: nextAttempt,
          recipient: params.channel === "whatsapp" ? formatMaskedPhone(params.recipient) : params.recipient,
          recipientName: params.recipientName,
          details: `Recovered stale in-flight lease expired at ${existing?.leaseExpiresAt} prior to attempt #${nextAttempt}.`,
          actorUid: params.actor?.uid || null,
          actorEmail: params.actor?.email || null,
          actorName: params.actor?.name || null,
          correlationId: params.correlationId,
          timestampIso: nowIso,
        });
      }

      if (params.isRetry) {
        const retryLogId = `retry_${params.jobId}_${nextAttempt}_${crypto.randomBytes(3).toString("hex")}`;
        tx.createLog(retryLogId, {
          id: retryLogId,
          orderId: params.orderId,
          poNumber: params.poNumber,
          jobId: params.jobId,
          subOrderId: params.subOrderId || null,
          supplierSubOrderNo: params.supplierSubOrderNo || null,
          channel: params.channel,
          eventType: "MANUAL_RETRY",
          status: "Retry Initiated",
          attemptNumber: nextAttempt,
          recipient: params.channel === "whatsapp" ? formatMaskedPhone(params.recipient) : params.recipient,
          recipientName: params.recipientName,
          details: `Admin ${params.actor?.name || params.actor?.email || "Administrator"} initiated manual ${params.channel} retry (Attempt #${nextAttempt}).`,
          actorUid: params.actor?.uid || null,
          actorEmail: params.actor?.email || null,
          actorName: params.actor?.name || null,
          correlationId: params.correlationId,
          timestampIso: nowIso,
        });
      }

      const attemptLogId = `att_${params.jobId}_${nextAttempt}_${crypto.randomBytes(3).toString("hex")}`;
      tx.createLog(attemptLogId, {
        id: attemptLogId,
        orderId: params.orderId,
        poNumber: params.poNumber,
        jobId: params.jobId,
        subOrderId: params.subOrderId || null,
        supplierSubOrderNo: params.supplierSubOrderNo || null,
        channel: params.channel,
        eventType: "DISPATCH_ATTEMPT",
        status: "Sending",
        attemptNumber: nextAttempt,
        recipient: params.channel === "whatsapp" ? formatMaskedPhone(params.recipient) : params.recipient,
        recipientName: params.recipientName,
        details: `${params.channel === "email" ? "Gmail PO dispatch" : "Meta WhatsApp dispatch"} attempt #${nextAttempt} started for ${params.recipientName}.`,
        actorUid: params.actor?.uid || null,
        actorEmail: params.actor?.email || null,
        actorName: params.actor?.name || null,
        correlationId: params.correlationId,
        timestampIso: nowIso,
      });

      return {
        acquired: true,
        job: updatedJob,
        recoveredStaleLease,
      };
    });
  }

  /**
   * Ensures the PO doc & baseline ORDER_PLACED log + QUEUED jobs exist before dispatching.
   * Never mutates an existing `officialPlacedAt`, `placedAt`, or `createdAt`.
   */
  private async prepareDurablePlacementAndJobs(
    input: DispatchOrderNotificationsInput,
    cleanOrderId: string,
    poNumber: string,
    correlationId: string
  ): Promise<boolean> {
    return this.adapter.runTransaction(async (tx) => {
      const nowIso = tx.nowIso;
      const existingOrder = await tx.getPlacedOrder(cleanOrderId);

      if (isOfflinePlacedOrder(existingOrder, cleanOrderId, poNumber) || isOfflinePlacedOrder(input.orderSnapshot)) {
        return false;
      }

      // Firestore requires the complete read phase before any log, order or job write.
      const orderPlacedLogId = `ord_placed_${sanitizeDocKey(cleanOrderId)}`;
      const existingPlacedLog = await tx.getLog(orderPlacedLogId);
      const emailJobId = buildEmailJobId(cleanOrderId);
      const existingEmailJob = input.emailRequest ? await tx.getJob(emailJobId) : null;
      const whatsappJobs = await Promise.all((input.whatsappRequests || []).map(async waReq => {
        const subKey = getSubOrderStableKey({
          id: waReq.subOrderId,
          supplierSubOrderNo: waReq.supplierSubOrderNo,
          subOrderNo: waReq.subOrderNo,
          buyerRequestNo: waReq.buyerRequestNo,
          orderNo: waReq.orderNo,
          buyer: waReq.buyerName,
          product: waReq.brand,
          qty: waReq.qty,
          rate: waReq.rate,
        });
        const waJobId = buildWhatsAppJobId(cleanOrderId, subKey);
        const existingWaJob = await tx.getJob(waJobId);
        return { waReq, subKey, waJobId, existingWaJob };
      }));

      if (!existingOrder && input.orderSnapshot) {
        const snapMeta = resolveOrderPlacementMeta(input.orderSnapshot);
        const officialPlacedAt = snapMeta.officialPlacedAtIso || nowIso;
        tx.setPlacedOrderMerge(cleanOrderId, {
          ...input.orderSnapshot,
          id: cleanOrderId,
          poNumber,
          purchaseOrderNo: poNumber,
          officialPlacedAt,
          placedAt: toValidIsoUtc(input.orderSnapshot.placedAt) || officialPlacedAt,
          createdAt: toValidIsoUtc(input.orderSnapshot.createdAt) || officialPlacedAt,
        });
      } else if (existingOrder && !toValidIsoUtc(existingOrder.officialPlacedAt)) {
        // Backfill ONLY if `placedAt` or `createdAt` genuinely already exists on the record
        const resolved = resolveOrderPlacementMeta(existingOrder);
        if (resolved.officialPlacedAtIso) {
          tx.setPlacedOrderMerge(cleanOrderId, {
            officialPlacedAt: resolved.officialPlacedAtIso,
          });
        }
      }

      if (!existingPlacedLog) {
        const placementMeta = resolveOrderPlacementMeta(existingOrder || input.orderSnapshot || {});
        const placedTsIso = placementMeta.officialPlacedAtIso || nowIso;
        tx.createLog(orderPlacedLogId, {
          id: orderPlacedLogId,
          orderId: cleanOrderId,
          poNumber,
          jobId: `order_${cleanOrderId}`,
          channel: "order",
          eventType: "ORDER_PLACED",
          status: "Placed",
          recipientName: existingOrder?.supplier || input.orderSnapshot?.supplier || input.emailRequest?.supplierName || "Supplier",
          details: `Purchase Order #${poNumber} officially created and persisted.`,
          actorUid: input.actor?.uid || null,
          actorEmail: input.actor?.email || null,
          actorName: input.actor?.name || null,
          correlationId,
          timestampIso: placedTsIso,
        });
      }

      // Persist durable queued Email job if provided and not yet existing
      if (input.emailRequest) {
        if (!existingEmailJob) {
          tx.setJobMerge(emailJobId, {
            id: emailJobId,
            orderId: cleanOrderId,
            poNumber,
            channel: "email",
            targetKey: "supplier",
            recipient: input.emailRequest.to || "",
            recipientName: input.emailRequest.supplierName || "Supplier",
            status: "Queued",
            attemptCount: 0,
            leaseOwner: null,
            leaseAcquiredAt: null,
            leaseExpiresAt: null,
            providerMessageId: null,
            threadId: null,
            lastErrorCode: null,
            lastErrorMessage: null,
            retryable: true,
            uncertain: false,
            lastActorUid: input.actor?.uid || null,
            lastActorEmail: input.actor?.email || null,
            lastActorName: input.actor?.name || null,
            correlationId,
            emailPayload: input.emailRequest,
            createdAt: nowIso,
            updatedAt: nowIso,
          });
        }
      }

      // Persist durable queued WhatsApp jobs for each recipient
      for (const { waReq, subKey, waJobId, existingWaJob } of whatsappJobs) {
        if (!existingWaJob) {
          tx.setJobMerge(waJobId, {
            id: waJobId,
            orderId: cleanOrderId,
            poNumber,
            channel: "whatsapp",
            targetKey: subKey,
            subOrderId: waReq.subOrderId,
            supplierSubOrderNo: waReq.supplierSubOrderNo,
            recipient: waReq.to || "",
            recipientName: waReq.buyerName || "Buyer",
            status: "Queued",
            attemptCount: 0,
            leaseOwner: null,
            leaseAcquiredAt: null,
            leaseExpiresAt: null,
            providerMessageId: null,
            lastErrorCode: null,
            lastErrorMessage: null,
            retryable: true,
            uncertain: false,
            lastActorUid: input.actor?.uid || null,
            lastActorEmail: input.actor?.email || null,
            lastActorName: input.actor?.name || null,
            correlationId,
            whatsappPayload: waReq,
            createdAt: nowIso,
            updatedAt: nowIso,
          });
        }
      }
      return true;
    });
  }

  /**
   * Executes durable independent Email and WhatsApp dispatch for an order.
   * Safe against double-click, browser tab closure right after submitting request,
   * partial channel failures, rate limits, and concurrent sub-order edits.
   */
  async dispatchOrderNotificationsDurable(
    input: DispatchOrderNotificationsInput
  ): Promise<DispatchOrderNotificationsResult> {
    const cleanOrderId = stripHashOrderId(input.orderId || input.poNumber);
    const poNumber = stripHashOrderId(input.poNumber || input.orderId || cleanOrderId);
    const correlationId = input.correlationId || `corr_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
    const retryChannel = input.retryChannel || "all";

    const prepared = await this.prepareDurablePlacementAndJobs(input, cleanOrderId, poNumber, correlationId);
    if (!prepared) {
      return {
        success: false,
        orderId: cleanOrderId,
        poNumber,
        correlationId,
        persistenceMode: this.adapter.kind,
        whatsappResults: [],
        overallEmailStatus: "Not Sent",
        overallWaStatus: "Not Sent",
      };
    }

    const runEmailTask = async () => {
      if (!input.emailRequest || (retryChannel !== "all" && retryChannel !== "email")) {
        return undefined;
      }

      const emailJobId = buildEmailJobId(cleanOrderId);
      const emailTo = String(input.emailRequest.to || "").trim();
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

      if (!emailTo || !emailRegex.test(emailTo)) {
        const errCode = "INVALID_SUPPLIER_EMAIL";
        const errMsg = `Supplier email is missing or invalid for "${input.emailRequest.supplierName || "Supplier"}".`;
        await this.commitEmailOutcome({
          orderId: cleanOrderId,
          poNumber,
          jobId: emailJobId,
          recipient: emailTo || "missing",
          recipientName: input.emailRequest.supplierName || "Supplier",
          status: "Failed",
          errorCode: errCode,
          errorMessage: errMsg,
          retryable: false,
          uncertain: false,
          actor: input.actor,
          correlationId,
          emailPayload: input.emailRequest,
        });
        return {
          jobId: emailJobId,
          status: "Failed" as const,
          errorCode: errCode,
          error: errMsg,
          retryable: false,
          uncertain: false,
        };
      }

      const previewEmailCheck = validatePreviewRecipient("email", emailTo);
      if (!previewEmailCheck.allowed) {
        const errCode = previewEmailCheck.code || "PREVIEW_REAL_RECIPIENT_BLOCKED";
        const errMsg = previewEmailCheck.reason || "Real supplier email blocked in Preview environment.";
        await this.commitEmailOutcome({
          orderId: cleanOrderId,
          poNumber,
          jobId: emailJobId,
          recipient: "[REDACTED_REAL_RECIPIENT]",
          recipientName: input.emailRequest.supplierName || "Supplier",
          status: "Failed",
          errorCode: errCode,
          errorMessage: errMsg,
          retryable: false,
          uncertain: false,
          actor: input.actor,
          correlationId,
        });
        return {
          jobId: emailJobId,
          status: "Failed" as const,
          errorCode: errCode,
          error: errMsg,
          retryable: false,
          uncertain: false,
        };
      }

      const lease = await this.acquireJobLease({
        jobId: emailJobId,
        orderId: cleanOrderId,
        poNumber,
        channel: "email",
        targetKey: "supplier",
        recipient: emailTo,
        recipientName: input.emailRequest.supplierName || "Supplier",
        emailPayload: input.emailRequest,
        actor: input.actor,
        correlationId,
        isRetry: Boolean(input.isRetry),
        forceResend: Boolean(input.forceResendEmail),
      });

      if (!lease.acquired) {
        return {
          jobId: emailJobId,
          status: lease.job.status,
          skipped: true,
          skipReason: lease.reason,
          messageId: lease.job.providerMessageId,
        };
      }

      // Mark external call dispatched inside durable state before HTTP wire request
      await this.markExternalCallStarted(emailJobId);

      // External provider call OUTSIDE Firestore transaction
      let res: EmailProviderSendResult;
      try {
        res = await this.executors.sendEmail(input.emailRequest, {
          orderId: cleanOrderId,
          correlationId,
        });
      } catch (err: any) {
        const classified = classifyProviderOutcomeError("email", {
          message: err?.message || "Email dispatch exception",
          isTimeout: err?.name === "TimeoutError" || err?.name === "AbortError",
        });
        res = {
          success: false,
          status: classified.uncertain ? "Uncertain" : "Failed",
          errorCode: classified.errorCode,
          errorMessage: classified.errorMessage,
          retryable: classified.retryable,
          uncertain: classified.uncertain,
        };
      }

      const finalStatus: NotificationJobStatus =
        res.simulated || res.status === "Simulated"
          ? "Simulated"
          : res.success
          ? "Sent"
          : res.uncertain || res.status === "Uncertain"
          ? "Uncertain"
          : "Failed";

      await this.commitEmailOutcome({
        orderId: cleanOrderId,
        poNumber,
        jobId: emailJobId,
        recipient: emailTo,
        recipientName: input.emailRequest.supplierName || "Supplier",
        status: finalStatus,
        attemptNumber: lease.job.attemptCount,
        messageId: res.messageId,
        threadId: res.threadId,
        method: res.method,
        errorCode: res.errorCode,
        errorMessage: res.errorMessage,
        retryable: res.retryable,
        uncertain: res.uncertain || finalStatus === "Uncertain",
        actor: input.actor,
        correlationId,
      });

      return {
        jobId: emailJobId,
        status: finalStatus,
        messageId: res.messageId || null,
        errorCode: res.errorCode || null,
        error: res.errorMessage || null,
        retryable: Boolean(res.retryable),
        uncertain: Boolean(res.uncertain || finalStatus === "Uncertain"),
      };
    };

    const waRequestsFiltered =
      retryChannel === "all" || retryChannel === "whatsapp"
        ? (input.whatsappRequests || []).filter((req) => {
            if (!input.targetSubOrderKey) return true;
            const key = getSubOrderStableKey({
              id: req.subOrderId,
              supplierSubOrderNo: req.supplierSubOrderNo,
              subOrderNo: req.subOrderNo,
              buyerRequestNo: req.buyerRequestNo,
              orderNo: req.orderNo,
              buyer: req.buyerName,
              product: req.brand,
              qty: req.qty,
              rate: req.rate,
            });
            return key === input.targetSubOrderKey || req.subOrderId === input.targetSubOrderKey || req.supplierSubOrderNo === input.targetSubOrderKey;
          })
        : [];

    const runAllWhatsAppTasks = async () => {
      if (waRequestsFiltered.length === 0) return [];
      const placedOrder = await this.adapter.runTransaction(tx => tx.getPlacedOrder(cleanOrderId));
      const persistedSubs = Array.isArray(placedOrder?.originalOrders) && placedOrder.originalOrders.length
        ? placedOrder.originalOrders
        : placedOrder ? [placedOrder] : [];


      return this.runWithConcurrencyLimit(
        waRequestsFiltered,
        MAX_WA_BATCH_CONCURRENCY,
        async (waReq) => {
          const subKey = getSubOrderStableKey({
            id: waReq.subOrderId,
            supplierSubOrderNo: waReq.supplierSubOrderNo,
            subOrderNo: waReq.subOrderNo,
            buyerRequestNo: waReq.buyerRequestNo,
            orderNo: waReq.orderNo,
            buyer: waReq.buyerName,
            product: waReq.brand,
            qty: waReq.qty,
            rate: waReq.rate,
          });
          const waJobId = buildWhatsAppJobId(cleanOrderId, subKey);

          const persistedSub = persistedSubs.find((sub: any) =>
            getSubOrderStableKey(sub) === subKey || (waReq.subOrderId && sub.id === waReq.subOrderId)
          );
          const submittedManual = isManualOrder({ id: waReq.subOrderId, buyerRequestNo: waReq.buyerRequestNo });
          const manual = isManualOrder(persistedSub) || submittedManual;
          const approvedNumber = manual && persistedSub ? getManualWhatsAppRecipient(persistedSub) : '';
          const phoneCheck = validateIndianMobileForWhatsApp(waReq.to);
          const manualRecipientMismatch = manual && (!approvedNumber || approvedNumber !== phoneCheck.digits
            || buyerRecipientKey(persistedSub?.buyer) !== buyerRecipientKey(waReq.buyerName));
          if (manualRecipientMismatch || !phoneCheck.valid || !phoneCheck.digits) {
            const errCode = manualRecipientMismatch ? "UNCONFIRMED_MANUAL_RECIPIENT" : "INVALID_PHONE";
            const errMsg = manualRecipientMismatch ? missingManualWhatsAppRecipient : phoneCheck.error || "Invalid Indian WhatsApp phone number.";
            const rejectedRecipient = manualRecipientMismatch ? "" : waReq.to;
            await this.commitWhatsAppSubOrderOutcome({
              orderId: cleanOrderId,
              poNumber,
              jobId: waJobId,
              targetKey: subKey,
              subOrderId: waReq.subOrderId,
              supplierSubOrderNo: waReq.supplierSubOrderNo,
              subOrderNo: waReq.subOrderNo,
              buyerRequestNo: waReq.buyerRequestNo,
              orderNo: waReq.orderNo,
              recipient: rejectedRecipient || "missing",
              recipientName: waReq.buyerName || "Buyer",
              status: "Failed",
              errorCode: errCode,
              errorMessage: errMsg,
              retryable: false,
              uncertain: false,
              actor: input.actor,
              correlationId,
              whatsappPayload: { ...waReq, to: rejectedRecipient },
            });
            return {
              jobId: waJobId,
              subOrderId: waReq.subOrderId,
              supplierSubOrderNo: waReq.supplierSubOrderNo,
              recipient: rejectedRecipient || "",
              buyerName: waReq.buyerName,
              status: "Failed" as const,
              errorCode: errCode,
              error: errMsg,
              retryable: false,
              uncertain: false,
            };
          }

          const previewPhoneCheck = validatePreviewRecipient("whatsapp", phoneCheck.digits);
          if (!previewPhoneCheck.allowed) {
            const errCode = previewPhoneCheck.code || "PREVIEW_REAL_RECIPIENT_BLOCKED";
            const errMsg = previewPhoneCheck.reason || "Real customer phone number blocked in Preview environment.";
            await this.commitWhatsAppSubOrderOutcome({
              orderId: cleanOrderId,
              poNumber,
              jobId: waJobId,
              targetKey: subKey,
              subOrderId: waReq.subOrderId,
              supplierSubOrderNo: waReq.supplierSubOrderNo,
              subOrderNo: waReq.subOrderNo,
              buyerRequestNo: waReq.buyerRequestNo,
              orderNo: waReq.orderNo,
              recipient: "910000000000",
              recipientName: waReq.buyerName || "Buyer",
              status: "Failed",
              errorCode: errCode,
              errorMessage: errMsg,
              retryable: false,
              uncertain: false,
              actor: input.actor,
              correlationId,
            });
            return {
              jobId: waJobId,
              subOrderId: waReq.subOrderId,
              supplierSubOrderNo: waReq.supplierSubOrderNo,
              recipient: "[REDACTED_REAL_PHONE]",
              buyerName: waReq.buyerName,
              status: "Failed" as const,
              errorCode: errCode,
              error: errMsg,
              retryable: false,
              uncertain: false,
            };
          }

          const lease = await this.acquireJobLease({
            jobId: waJobId,
            orderId: cleanOrderId,
            poNumber,
            channel: "whatsapp",
            targetKey: subKey,
            subOrderId: waReq.subOrderId,
            supplierSubOrderNo: waReq.supplierSubOrderNo,
            recipient: phoneCheck.digits,
            recipientName: waReq.buyerName || "Buyer",
            whatsappPayload: { ...waReq, to: phoneCheck.digits },
            actor: input.actor,
            correlationId,
            isRetry: Boolean(input.isRetry),
            forceResend: Boolean(input.forceResendWhatsApp),
          });

          if (!lease.acquired) {
            return {
              jobId: waJobId,
              subOrderId: waReq.subOrderId,
              supplierSubOrderNo: waReq.supplierSubOrderNo,
              recipient: phoneCheck.e164 || phoneCheck.digits,
              buyerName: waReq.buyerName,
              status: lease.job.status,
              skipped: true,
              skipReason: lease.reason,
              messageId: lease.job.providerMessageId,
            };
          }

          // Safe single backoff retry ONLY when provider explicitly responds with 429 / rate limit;
          // never auto-retry timeouts because external Meta acceptance might have occurred.
          await this.markExternalCallStarted(waJobId);
          let res: WhatsAppProviderSendResult;
          try {
            res = await this.executors.sendWhatsApp(
              { ...waReq, to: phoneCheck.digits },
              { orderId: cleanOrderId, correlationId }
            );
            if (!res.success && !res.uncertain && (res.errorCode === "RATE_LIMITED" || res.errorCode === "130429" || res.errorCode === "429")) {
              await new Promise((r) => setTimeout(r, 350));
              res = await this.executors.sendWhatsApp(
                { ...waReq, to: phoneCheck.digits },
                { orderId: cleanOrderId, correlationId }
              );
            }
          } catch (err: any) {
            const classified = classifyProviderOutcomeError("whatsapp", {
              message: err?.message || "WhatsApp dispatch exception",
              isTimeout: err?.name === "TimeoutError" || err?.name === "AbortError",
            });
            res = {
              success: false,
              status: classified.uncertain ? "Uncertain" : "Failed",
              errorCode: classified.errorCode,
              errorMessage: classified.errorMessage,
              retryable: classified.retryable,
              uncertain: classified.uncertain,
            };
          }

          const finalStatus: NotificationJobStatus =
            res.simulated || res.status === "Simulated"
              ? "Simulated"
              : res.success
              ? "Accepted"
              : res.uncertain || res.status === "Uncertain"
              ? "Uncertain"
              : "Failed";

          await this.commitWhatsAppSubOrderOutcome({
            orderId: cleanOrderId,
            poNumber,
            jobId: waJobId,
            targetKey: subKey,
            subOrderId: waReq.subOrderId,
            supplierSubOrderNo: waReq.supplierSubOrderNo,
            subOrderNo: waReq.subOrderNo,
            buyerRequestNo: waReq.buyerRequestNo,
            orderNo: waReq.orderNo,
            recipient: phoneCheck.digits,
            recipientName: waReq.buyerName || "Buyer",
            status: finalStatus,
            attemptNumber: lease.job.attemptCount,
            messageId: res.messageId,
            errorCode: res.errorCode,
            errorMessage: res.errorMessage,
            retryable: res.retryable,
            uncertain: res.uncertain || finalStatus === "Uncertain",
            actor: input.actor,
            correlationId,
          });

          return {
            jobId: waJobId,
            subOrderId: waReq.subOrderId,
            supplierSubOrderNo: waReq.supplierSubOrderNo,
            recipient: phoneCheck.e164 || phoneCheck.digits,
            buyerName: waReq.buyerName,
            status: finalStatus,
            messageId: res.messageId || null,
            errorCode: res.errorCode || null,
            error: res.errorMessage || null,
            retryable: Boolean(res.retryable),
            uncertain: Boolean(res.uncertain || finalStatus === "Uncertain"),
          };
        }
      );
    };

    // Execute Email and WhatsApp COMPLETELY INDEPENDENTLY via Promise.allSettled
    const [emailOutcome, waOutcome] = await Promise.allSettled([
      runEmailTask(),
      runAllWhatsAppTasks(),
    ]);

    const emailResult = emailOutcome.status === "fulfilled" ? emailOutcome.value : undefined;
    const whatsappResults = waOutcome.status === "fulfilled" ? waOutcome.value : [];

    const readBack = await this.adapter.readOrderNotifications(cleanOrderId, poNumber);
    const overallEmailStatus = readBack.order?.poEmailStatus || emailResult?.status || "Pending";
    const overallWaStatus =
      readBack.order?.whatsappStatus ||
      (whatsappResults.some((w) => w.status === "Failed")
        ? "Failed"
        : whatsappResults.some((w) => w.status === "Simulated")
        ? "Simulated"
        : whatsappResults.some((w) => w.status === "Accepted" || w.status === "Delivered" || w.status === "Read")
        ? "Accepted"
        : "Pending");

    return {
      success: Boolean(
        (!input.emailRequest || emailResult?.status === "Sent" || emailResult?.status === "Simulated" || emailResult?.skipped) &&
          (whatsappResults.length === 0 ||
            whatsappResults.every(
              (w) =>
                w.status === "Accepted" ||
                w.status === "Sent" ||
                w.status === "Delivered" ||
                w.status === "Read" ||
                w.status === "Simulated" ||
                w.skipped
            ))
      ),
      orderId: cleanOrderId,
      poNumber,
      correlationId,
      persistenceMode: this.adapter.kind,
      emailResult,
      whatsappResults,
      overallEmailStatus,
      overallWaStatus,
    };
  }

  private async commitEmailOutcome(params: {
    orderId: string;
    poNumber: string;
    jobId: string;
    recipient: string;
    recipientName: string;
    status: NotificationJobStatus;
    attemptNumber?: number;
    messageId?: string;
    threadId?: string;
    method?: string;
    errorCode?: string;
    errorMessage?: string;
    retryable?: boolean;
    uncertain?: boolean;
    actor?: NotificationActor;
    correlationId: string;
    emailPayload?: EmailDispatchJobPayload;
  }): Promise<void> {
    await this.adapter.runTransaction(async (tx) => {
      const nowIso = tx.nowIso;
      const existingOrder = await tx.getPlacedOrder(params.orderId);
      const existingJob = await tx.getJob(params.jobId);

      const isSent = params.status === "Sent";
      const isSimulated = params.status === "Simulated";
      const isUncertain = params.status === "Uncertain" || Boolean(params.uncertain);

      // Update durable job record
      tx.setJobMerge(params.jobId, {
        id: params.jobId,
        orderId: params.orderId,
        poNumber: params.poNumber,
        channel: "email",
        targetKey: "supplier",
        recipient: params.recipient,
        recipientName: params.recipientName,
        status: params.status,
        leaseOwner: null,
        leaseExpiresAt: null,
        providerMessageId: params.messageId || existingJob?.providerMessageId || null,
        threadId: params.threadId || existingJob?.threadId || null,
        lastErrorCode: isSent || isSimulated ? null : params.errorCode || null,
        lastErrorMessage: isSent || isSimulated ? null : params.errorMessage || null,
        retryable: isSent || isSimulated ? false : Boolean(params.retryable),
        uncertain: isSent || isSimulated ? false : isUncertain,
        updatedAt: nowIso,
        sentAt: isSent ? existingJob?.sentAt || nowIso : existingJob?.sentAt || null,
        failedAt: !isSent && !isSimulated && !isUncertain ? nowIso : existingJob?.failedAt || null,
        ...(params.emailPayload ? { emailPayload: params.emailPayload } : {}),
      });

      // Append chronological notification log entry
      const logId = `em_${params.jobId}_${params.attemptNumber || existingJob?.attemptCount || 1}_${crypto.randomBytes(3).toString("hex")}`;
      tx.createLog(logId, {
        id: logId,
        orderId: params.orderId,
        poNumber: params.poNumber,
        jobId: params.jobId,
        channel: "email",
        eventType: isSimulated
          ? "EMAIL_SIMULATED"
          : isSent
          ? "EMAIL_SENT"
          : isUncertain
          ? "EMAIL_UNCERTAIN"
          : "EMAIL_FAILED",
        status: params.status,
        attemptNumber: params.attemptNumber || existingJob?.attemptCount || 1,
        recipient: params.recipient,
        recipientName: params.recipientName,
        providerMessageId: params.messageId || null,
        errorCode: isSent || isSimulated ? null : params.errorCode || null,
        errorMessage: isSent || isSimulated ? null : params.errorMessage || null,
        retryable: isSent || isSimulated ? false : Boolean(params.retryable),
        details: isSimulated
          ? `[DRY-RUN / SIMULATED — NOT SENT] Simulated PO email dispatch for ${params.recipient}. No external Gmail or SMTP request was sent.`
          : isSent
          ? `Gmail accepted PO email for ${params.recipient} (${params.method || "gmail_api"}). Message ID: ${params.messageId || "accepted"}.`
          : `PO email dispatch ${isUncertain ? "outcome uncertain" : "failed"} for ${params.recipient}: ${params.errorMessage || "Unknown error"}`,
        actorUid: params.actor?.uid || null,
        actorEmail: params.actor?.email || null,
        actorName: params.actor?.name || null,
        correlationId: params.correlationId,
        timestampIso: nowIso,
      });

      // Atomically update placed_orders WITHOUT touching officialPlacedAt / placedAt / createdAt
      if (existingOrder) {
        if (isSimulated) {
          tx.setPlacedOrderMerge(params.orderId, {
            purchaseOrderSent: false,
            poEmailStatus: "Simulated",
            poEmailDryRun: true,
            poEmailError: null,
            lastEmailDispatchedAt: nowIso,
            emailDispatchMethod: "preview_dry_run",
            smtpMessageId: params.messageId || null,
          });
        } else if (isSent) {
          tx.setPlacedOrderMerge(params.orderId, {
            purchaseOrderSent: true,
            // Set purchaseOrderSentAt ONLY once if absent; never mutate immutable placement fields
            purchaseOrderSentAt: existingOrder.purchaseOrderSentAt || nowIso,
            lastEmailDispatchedAt: nowIso,
            poEmailStatus: "Sent",
            poEmailError: null,
            smtpMessageId: params.messageId || existingOrder.smtpMessageId || null,
            emailDispatchMethod: params.method || existingOrder.emailDispatchMethod || null,
            sellerEmail: params.recipient,
          });
        } else {
          const guard = applyEmailFailureGuard(
            existingOrder,
            params.errorMessage || "Email dispatch failed"
          );
          if (!guard.shouldAbort && guard.updateFields) {
            tx.setPlacedOrderMerge(params.orderId, {
              ...guard.updateFields,
              poEmailErrorCode: params.errorCode || null,
              poEmailUncertain: isUncertain,
            });
          }
        }
      }
    });
  }

  private async commitWhatsAppSubOrderOutcome(params: {
    orderId: string;
    poNumber: string;
    jobId: string;
    targetKey: string;
    subOrderId?: string;
    supplierSubOrderNo?: string;
    subOrderNo?: string;
    buyerRequestNo?: string;
    orderNo?: string;
    recipient: string;
    recipientName: string;
    status: NotificationJobStatus;
    attemptNumber?: number;
    messageId?: string;
    errorCode?: string;
    errorMessage?: string;
    retryable?: boolean;
    uncertain?: boolean;
    actor?: NotificationActor;
    correlationId: string;
    whatsappPayload?: WhatsAppDispatchJobPayload;
  }): Promise<void> {
    await this.adapter.runTransaction(async (tx) => {
      const nowIso = tx.nowIso;
      const existingOrder = await tx.getPlacedOrder(params.orderId);
      const existingJob = await tx.getJob(params.jobId);

      const isSimulated = params.status === "Simulated";
      const isAccepted = params.status === "Accepted" || params.status === "Sent" || params.status === "Delivered" || params.status === "Read";
      const isUncertain = params.status === "Uncertain" || Boolean(params.uncertain);

      const currentRank = getWhatsAppStatusRank(existingJob?.status);
      const nextRank = getWhatsAppStatusRank(params.status);
      const finalJobStatus =
        existingJob && currentRank > nextRank && existingJob.status !== "Sending"
          ? existingJob.status
          : params.status;

      tx.setJobMerge(params.jobId, {
        id: params.jobId,
        orderId: params.orderId,
        poNumber: params.poNumber,
        channel: "whatsapp",
        targetKey: params.targetKey,
        subOrderId: params.subOrderId || existingJob?.subOrderId,
        supplierSubOrderNo: params.supplierSubOrderNo || existingJob?.supplierSubOrderNo,
        recipient: params.recipient,
        recipientName: params.recipientName,
        status: finalJobStatus,
        leaseOwner: null,
        leaseExpiresAt: null,
        providerMessageId: params.messageId || existingJob?.providerMessageId || null,
        lastErrorCode: isAccepted || isSimulated ? null : params.errorCode || null,
        lastErrorMessage: isAccepted || isSimulated ? null : params.errorMessage || null,
        retryable: isAccepted || isSimulated ? false : Boolean(params.retryable),
        uncertain: isAccepted || isSimulated ? false : isUncertain,
        updatedAt: nowIso,
        acceptedAt: isAccepted ? existingJob?.acceptedAt || nowIso : existingJob?.acceptedAt || null,
        failedAt: !isAccepted && !isSimulated && !isUncertain ? nowIso : existingJob?.failedAt || null,
        ...(params.whatsappPayload ? { whatsappPayload: params.whatsappPayload } : {}),
      });

      const logId = `wa_${params.jobId}_${params.attemptNumber || existingJob?.attemptCount || 1}_${crypto.randomBytes(3).toString("hex")}`;
      tx.createLog(logId, {
        id: logId,
        orderId: params.orderId,
        poNumber: params.poNumber,
        jobId: params.jobId,
        subOrderId: params.subOrderId || null,
        supplierSubOrderNo: params.supplierSubOrderNo || null,
        channel: "whatsapp",
        eventType: isSimulated
          ? "WHATSAPP_SIMULATED"
          : isAccepted
          ? "WHATSAPP_ACCEPTED"
          : isUncertain
          ? "WHATSAPP_UNCERTAIN"
          : "WHATSAPP_FAILED",
        status: params.status,
        attemptNumber: params.attemptNumber || existingJob?.attemptCount || 1,
        recipient: formatMaskedPhone(params.recipient),
        recipientName: params.recipientName,
        providerMessageId: params.messageId || null,
        errorCode: isAccepted || isSimulated ? null : params.errorCode || null,
        errorMessage: isAccepted || isSimulated ? null : params.errorMessage || null,
        retryable: isAccepted || isSimulated ? false : Boolean(params.retryable),
        details: isSimulated
          ? `[DRY-RUN / SIMULATED — NOT SENT] Simulated Meta WhatsApp dispatch for ${params.recipientName} (${formatMaskedPhone(params.recipient)}). No real WhatsApp message was sent.`
          : isAccepted
          ? `Meta Cloud API accepted WhatsApp notification for ${params.recipientName} (${formatMaskedPhone(params.recipient)}). Message ID: ${params.messageId || "accepted"}.`
          : `WhatsApp notification ${isUncertain ? "outcome uncertain" : "failed"} for ${params.recipientName}: ${params.errorMessage || "Unknown error"}`,
        actorUid: params.actor?.uid || null,
        actorEmail: params.actor?.email || null,
        actorName: params.actor?.name || null,
        correlationId: params.correlationId,
        timestampIso: nowIso,
      });

      if (existingOrder) {
        if (isSimulated) {
          tx.setPlacedOrderMerge(params.orderId, {
            whatsappSent: false,
            whatsappStatus: "Simulated",
            whatsappDryRun: true,
            whatsappError: null,
          });
          return;
        }
        const currentOriginal = Array.isArray(existingOrder.originalOrders)
          ? existingOrder.originalOrders
          : [];
        if (currentOriginal.length > 0) {
          const outcomeStatus = isAccepted ? "Accepted" : "Failed";
          const { mergedSubOrders, overallWaStatus, overallWaError } = mergeSubOrderNotificationOutcomes(
            currentOriginal,
            [
              {
                stableKey: params.targetKey,
                subId: params.subOrderId,
                supplierSubOrderNo: params.supplierSubOrderNo,
                subOrderNo: params.subOrderNo,
                buyerRequestNo: params.buyerRequestNo,
                orderNo: params.orderNo,
                phone: params.recipient,
                whatsappSent: isAccepted,
                whatsappStatus: outcomeStatus,
                whatsappErrorCode: params.errorCode,
                whatsappError: isAccepted ? undefined : params.errorMessage || "WhatsApp notification failed",
                whatsappMessageId: params.messageId,
                whatsappSentAt: isAccepted ? nowIso : undefined,
              },
            ],
            existingOrder
          );

          tx.setPlacedOrderMerge(params.orderId, {
            originalOrders: mergedSubOrders,
            whatsappSent: overallWaStatus === "Accepted" || overallWaStatus === "Delivered",
            whatsappStatus: overallWaStatus,
            whatsappError: overallWaError,
            whatsappSentAt:
              overallWaStatus === "Accepted" || overallWaStatus === "Delivered"
                ? existingOrder.whatsappSentAt || nowIso
                : existingOrder.whatsappSentAt || null,
          });
        } else {
          if (isAccepted) {
            tx.setPlacedOrderMerge(params.orderId, {
              whatsappSent: true,
              whatsappStatus:
                existingOrder.whatsappStatus === "Delivered" ? "Delivered" : "Accepted",
              whatsappError: null,
              whatsappMessageId: params.messageId || existingOrder.whatsappMessageId || null,
              whatsappSentAt: existingOrder.whatsappSentAt || nowIso,
            });
          } else {
            const guard = applyWhatsAppFailureGuard(
              existingOrder,
              params.errorMessage || "WhatsApp notification failed"
            );
            if (!guard.shouldAbort && guard.updateFields) {
              tx.setPlacedOrderMerge(params.orderId, { ...guard.updateFields, whatsappErrorCode: params.errorCode || null });
            }
          }
        }
      }
    });
  }

  /**
   * Idempotently and monotonically persists incoming Meta WhatsApp webhook statuses
   * (`sent` -> `delivered` -> `read` or `failed`) to `notification_jobs`,
   * `notification_logs`, and `placed_orders`.
   */
  async handleMetaWebhookStatusEvent(params: {
    metaMessageId: string;
    status: "sent" | "delivered" | "read" | "failed" | string;
    metaTimestamp?: string | number;
    recipientMasked?: string;
    errors?: Array<{ code?: number | string; message?: string; title?: string }>;
  }): Promise<{
    foundJob: boolean;
    duplicate: boolean;
    applied: boolean;
    orderId?: string;
    resultingStatus?: NotificationJobStatus;
  }> {
    const cleanMsgId = String(params.metaMessageId || "").trim();
    const rawStatus = String(params.status || "").trim().toLowerCase();
    if (!cleanMsgId || !rawStatus) {
      return { foundJob: false, duplicate: false, applied: false };
    }

    const job = await this.adapter.findJobByProviderMessageId("whatsapp", cleanMsgId);
    if (!job) {
      return { foundJob: false, duplicate: false, applied: false };
    }

    const mappedStatus: NotificationJobStatus =
      rawStatus === "read"
        ? "Read"
        : rawStatus === "delivered"
        ? "Delivered"
        : rawStatus === "sent"
        ? "Sent"
        : rawStatus === "failed"
        ? "Failed"
        : "Accepted";

    const mappedEventType: NotificationEventType =
      rawStatus === "read"
        ? "WHATSAPP_READ"
        : rawStatus === "delivered"
        ? "WHATSAPP_DELIVERED"
        : rawStatus === "sent"
        ? "WHATSAPP_SENT"
        : "WHATSAPP_FAILED";

    const metaEpochSec = Number(params.metaTimestamp);
    const eventTimestampIso =
      Number.isFinite(metaEpochSec) && metaEpochSec > 0
        ? new Date(metaEpochSec * 1000).toISOString()
        : new Date().toISOString();

    const dedupLogId = sanitizeDocKey(`wh_${cleanMsgId}_${rawStatus}_${params.metaTimestamp || "0"}`);

    const txResult = await this.adapter.runTransaction(async (tx) => {
      const existingLog = await tx.getLog(dedupLogId);
      if (existingLog) {
        return { duplicate: true, applied: false, resultingStatus: job.status };
      }

      const currentJob = (await tx.getJob(job.id)) || job;
      const currentOrder = await tx.getPlacedOrder(currentJob.orderId);

      const firstErr = Array.isArray(params.errors) ? params.errors[0] : undefined;
      const errCode = firstErr?.code !== undefined ? String(firstErr.code) : null;
      const errMessage = firstErr?.message || firstErr?.title || (mappedStatus === "Failed" ? "Meta webhook reported delivery failure." : null);

      const currentRank = getWhatsAppStatusRank(currentJob.status);
      const incomingRank = getWhatsAppStatusRank(mappedStatus);

      // Always record the immutable webhook arrival in notification_logs for full chronological visibility,
      // while applying monotonic guard to job.status and placed_orders.
      const details =
        mappedStatus === "Failed"
          ? `Meta webhook reported delivery failure${errCode ? ` (Code: ${errCode})` : ""}: ${errMessage}`
          : `Meta webhook confirmed message status "${rawStatus.toUpperCase()}" (Message ID: ${cleanMsgId}).`;

      tx.createLog(dedupLogId, {
        id: dedupLogId,
        orderId: currentJob.orderId,
        poNumber: currentJob.poNumber,
        jobId: currentJob.id,
        subOrderId: currentJob.subOrderId || null,
        supplierSubOrderNo: currentJob.supplierSubOrderNo || null,
        channel: "whatsapp",
        eventType: mappedEventType,
        status: mappedStatus,
        recipient: params.recipientMasked || formatMaskedPhone(currentJob.recipient),
        recipientName: currentJob.recipientName,
        providerMessageId: cleanMsgId,
        errorCode: errCode,
        errorMessage: errMessage,
        details,
        timestampIso: eventTimestampIso,
      });

      // Do not allow stale `sent` or `failed` to overwrite newer `Delivered` or `Read`
      const shouldAdvanceStatus =
        incomingRank > currentRank ||
        (mappedStatus === "Failed" && currentRank < getWhatsAppStatusRank("Delivered"));

      const nextStatus: NotificationJobStatus = shouldAdvanceStatus ? mappedStatus : currentJob.status;

      const jobPatch: Partial<NotificationJobRecord> = {
        status: nextStatus,
        updatedAt: tx.nowIso,
        ...(rawStatus === "sent" && !currentJob.sentAt ? { sentAt: eventTimestampIso } : {}),
        ...(rawStatus === "delivered" && !currentJob.deliveredAt ? { deliveredAt: eventTimestampIso } : {}),
        ...(rawStatus === "read" && !currentJob.readAt ? { readAt: eventTimestampIso } : {}),
        ...(mappedStatus === "Failed" && shouldAdvanceStatus
          ? {
              failedAt: eventTimestampIso,
              lastErrorCode: errCode,
              lastErrorMessage: errMessage,
              retryable: classifyProviderOutcomeError("whatsapp", {
                errorCode: errCode,
                message: errMessage || undefined,
              }).retryable,
            }
          : {}),
      };
      tx.setJobMerge(currentJob.id, jobPatch);

      if (currentOrder && shouldAdvanceStatus) {
        const mappedOrderWaStatus: "Accepted" | "Delivered" | "Failed" =
          nextStatus === "Delivered" || nextStatus === "Read"
            ? "Delivered"
            : nextStatus === "Failed"
            ? "Failed"
            : "Accepted";

        const currentOriginal = Array.isArray(currentOrder.originalOrders)
          ? currentOrder.originalOrders
          : [];

        if (currentOriginal.length > 0) {
          const { mergedSubOrders, overallWaStatus, overallWaError } =
            mergeSubOrderNotificationOutcomes(
              currentOriginal,
              [
                {
                  stableKey: currentJob.targetKey,
                  subId: currentJob.subOrderId,
                  supplierSubOrderNo: currentJob.supplierSubOrderNo,
                  phone: currentJob.recipient,
                  whatsappSent: mappedOrderWaStatus !== "Failed",
                  whatsappStatus: mappedOrderWaStatus,
                  providerDeliveryFailure: mappedOrderWaStatus === "Failed",
                  whatsappErrorCode: errCode,
                  whatsappError: mappedOrderWaStatus === "Failed" ? errMessage || undefined : undefined,
                  whatsappMessageId: cleanMsgId,
                  whatsappSentAt: currentJob.acceptedAt || eventTimestampIso,
                },
              ],
              currentOrder
            );

          tx.setPlacedOrderMerge(currentJob.orderId, {
            originalOrders: mergedSubOrders,
            whatsappSent: overallWaStatus === "Accepted" || overallWaStatus === "Delivered",
            whatsappStatus: overallWaStatus,
            whatsappError: overallWaError,
            whatsappDeliveryStage: rawStatus,
            ...(rawStatus === "delivered" ? { whatsappDeliveredAt: eventTimestampIso } : {}),
            ...(rawStatus === "read" ? { whatsappReadAt: eventTimestampIso } : {}),
          });
        } else {
          tx.setPlacedOrderMerge(currentJob.orderId, {
            whatsappSent: mappedOrderWaStatus !== "Failed",
            whatsappStatus: mappedOrderWaStatus,
            whatsappErrorCode: mappedOrderWaStatus === "Failed" ? errCode : null,
            whatsappError: mappedOrderWaStatus === "Failed" ? errMessage || "Delivery failed" : null,
            whatsappDeliveryStage: rawStatus,
            ...(rawStatus === "delivered" ? { whatsappDeliveredAt: eventTimestampIso } : {}),
            ...(rawStatus === "read" ? { whatsappReadAt: eventTimestampIso } : {}),
          });
        }
      }

      return { duplicate: false, applied: shouldAdvanceStatus, resultingStatus: nextStatus };
    });

    return {
      foundJob: true,
      duplicate: txResult.duplicate,
      applied: txResult.applied,
      orderId: job.orderId,
      resultingStatus: txResult.resultingStatus,
    };
  }

  private async markExternalCallStarted(jobId: string): Promise<void> {
    await this.adapter.runTransaction(async (tx) => {
      const existing = await tx.getJob(jobId);
      if (existing && existing.status === "Sending") {
        tx.setJobMerge(jobId, {
          externalCallDispatchedAt: tx.nowIso,
          updatedAt: tx.nowIso,
        });
      }
    });
  }

  /**
   * Reconciles a stuck expired Sending lease that ALREADY fired an outbound provider request
   * (where Gmail/Meta may have accepted the message before the lambda terminated).
   * Never automatically re-sends; either finalizes from providerMessageId or transitions safely to Uncertain.
   */
  private async reconcileExpiredInFlightJob(
    jobId: string,
    actor?: NotificationActor
  ): Promise<{
    handled: boolean;
    action: "RECONCILED_ACCEPTED" | "MARKED_UNCERTAIN" | "SKIPPED";
    status: NotificationJobStatus;
  }> {
    return this.adapter.runTransaction(async (tx) => {
      const current = await tx.getJob(jobId);
      if (!current || current.status !== "Sending") {
        return {
          handled: false,
          action: "SKIPPED" as const,
          status: current?.status || "Queued",
        };
      }

      const nowMs = Date.parse(tx.nowIso) || Date.now();
      if (current.leaseExpiresAt && (Date.parse(current.leaseExpiresAt) || 0) > nowMs) {
        return { handled: false, action: "SKIPPED" as const, status: current.status };
      }

      // Case 1: Provider already returned a message ID before crash -> finalize without resending
      if (current.providerMessageId) {
        const reconciledStatus: NotificationJobStatus =
          current.channel === "email" ? "Sent" : "Accepted";
        tx.setJobMerge(jobId, {
          status: reconciledStatus,
          leaseOwner: null,
          leaseExpiresAt: null,
          updatedAt: tx.nowIso,
        });
        const logId = `rec_fin_${sanitizeDocKey(jobId)}_${Date.now()}`;
        tx.createLog(logId, {
          id: logId,
          orderId: current.orderId,
          poNumber: current.poNumber,
          jobId,
          subOrderId: current.subOrderId || null,
          supplierSubOrderNo: current.supplierSubOrderNo || null,
          channel: current.channel,
          eventType: "LEASE_RECOVERED",
          status: reconciledStatus,
          attemptNumber: current.attemptCount,
          recipient:
            current.channel === "whatsapp"
              ? formatMaskedPhone(current.recipient)
              : current.recipient,
          recipientName: current.recipientName,
          providerMessageId: current.providerMessageId,
          details: `Finalized interrupted job as ${reconciledStatus} using persisted provider message ID (${current.providerMessageId}) without resending.`,
          actorUid: actor?.uid || "system-recovery",
          actorEmail: actor?.email || null,
          actorName: actor?.name || "Durable Recovery Worker",
          timestampIso: tx.nowIso,
        });
        return { handled: true, action: "RECONCILED_ACCEPTED" as const, status: reconciledStatus };
      }

      // Case 2: External call had ALREADY been dispatched before crash -> mark Uncertain; NEVER auto-resend
      if (current.externalCallDispatchedAt) {
        const errCode = "LEASE_EXPIRED_UNCERTAIN";
        const errMsg =
          "Serverless execution terminated after contacting provider; delivery/acceptance outcome is uncertain. Manual verification required before retrying.";
        tx.setJobMerge(jobId, {
          status: "Uncertain",
          uncertain: true,
          retryable: true,
          leaseOwner: null,
          leaseExpiresAt: null,
          lastErrorCode: errCode,
          lastErrorMessage: errMsg,
          updatedAt: tx.nowIso,
        });
        const logId = `rec_unc_${sanitizeDocKey(jobId)}_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`;
        tx.createLog(logId, {
          id: logId,
          orderId: current.orderId,
          poNumber: current.poNumber,
          jobId,
          subOrderId: current.subOrderId || null,
          supplierSubOrderNo: current.supplierSubOrderNo || null,
          channel: current.channel,
          eventType: current.channel === "email" ? "EMAIL_UNCERTAIN" : "WHATSAPP_UNCERTAIN",
          status: "Uncertain",
          attemptNumber: current.attemptCount,
          recipient:
            current.channel === "whatsapp"
              ? formatMaskedPhone(current.recipient)
              : current.recipient,
          recipientName: current.recipientName,
          errorCode: errCode,
          errorMessage: errMsg,
          retryable: true,
          details: errMsg,
          actorUid: actor?.uid || "system-recovery",
          actorEmail: actor?.email || null,
          actorName: actor?.name || "Durable Recovery Worker",
          timestampIso: tx.nowIso,
        });
        return { handled: true, action: "MARKED_UNCERTAIN" as const, status: "Uncertain" as const };
      }

      return { handled: false, action: "SKIPPED" as const, status: current.status };
    });
  }

  /**
   * Unattended recoverable background worker sweep:
   * - Dispatches durable `Queued` jobs created before browser closure / serverless interruption.
   * - Retries transient pre-acceptance `Failed` jobs (`retryable === true && !uncertain && attemptCount < 3`).
   * - Safely reconciles expired `Sending` leases: never auto-resends jobs where external call already started.
   * - Enforces bounded concurrency (`2`), batch limit (`10`), and max wall-clock deadline (`20s`).
   */
  async recoverStalledJobs(
    actor?: NotificationActor,
    options?: { limit?: number; concurrency?: number; maxWallTimeMs?: number }
  ): Promise<{
    scanned: number;
    oldestScannedAgeSeconds: number;
    recovered: number;
    markedUncertain: number;
    skipped: number;
    timedOutEarly: boolean;
    results: Array<{ jobId: string; orderId: string; channel: NotificationChannel; status: string }>;
  }> {
    const limit = Math.min(Math.max(1, options?.limit || 10), 25);
    const concurrency = Math.min(Math.max(1, options?.concurrency || 2), 3);
    const maxWallTimeMs = Math.min(Math.max(1000, options?.maxWallTimeMs || 20_000), 25_000);
    const startedAt = Date.now();
    const nowIso = new Date(startedAt).toISOString();
    const candidates = await this.adapter.listRecoverableJobs(nowIso, limit);

    let recovered = 0;
    let markedUncertain = 0;
    let skipped = 0;
    let timedOutEarly = false;

    const results = await this.runWithConcurrencyLimit(candidates, concurrency, async (job) => {
      if (Date.now() - startedAt > maxWallTimeMs) {
        timedOutEarly = true;
        skipped++;
        return { jobId: job.id, orderId: job.orderId, channel: job.channel, status: "Deferred" };
      }

      // Skip permanent or already-uncertain or retry-exhausted jobs
      if (
        job.uncertain ||
        job.status === "Uncertain" ||
        (job.status === "Failed" && !job.retryable) ||
        (job.attemptCount || 0) >= MAX_AUTO_RECOVERY_ATTEMPTS
      ) {
        skipped++;
        return { jobId: job.id, orderId: job.orderId, channel: job.channel, status: job.status };
      }

      const offline = await this.adapter.runTransaction(async (tx) =>
        isOfflinePlacedOrder(await tx.getPlacedOrder(job.orderId), job.orderId, job.poNumber)
      );
      if (offline) {
        skipped++;
        return { jobId: job.id, orderId: job.orderId, channel: job.channel, status: job.status };
      }

      // Check expired Sending lease with externalCallDispatchedAt or providerMessageId BEFORE dispatch
      if (job.status === "Sending") {
        const reconciled = await this.reconcileExpiredInFlightJob(job.id, actor);
        if (reconciled.handled) {
          if (reconciled.action === "MARKED_UNCERTAIN") markedUncertain++;
          else recovered++;
          return {
            jobId: job.id,
            orderId: job.orderId,
            channel: job.channel,
            status: reconciled.status,
          };
        }
      }

      if (job.channel === "email" && job.emailPayload) {
        const res = await this.dispatchOrderNotificationsDurable({
          orderId: job.orderId,
          poNumber: job.poNumber,
          actor: actor || { uid: "system-recovery", name: "Durable Recovery Worker" },
          retryChannel: "email",
          emailRequest: job.emailPayload,
          correlationId: `rec_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
        });
        const st = res.emailResult?.status || job.status;
        if (res.emailResult?.skipped) skipped++;
        else recovered++;
        return { jobId: job.id, orderId: job.orderId, channel: "email" as const, status: st };
      }

      if (job.channel === "whatsapp" && job.whatsappPayload) {
        const res = await this.dispatchOrderNotificationsDurable({
          orderId: job.orderId,
          poNumber: job.poNumber,
          actor: actor || { uid: "system-recovery", name: "Durable Recovery Worker" },
          retryChannel: "whatsapp",
          targetSubOrderKey: job.targetKey,
          whatsappRequests: [job.whatsappPayload],
          correlationId: `rec_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
        });
        const firstWa = res.whatsappResults[0];
        const st = firstWa?.status || job.status;
        if (firstWa?.skipped) skipped++;
        else recovered++;
        return { jobId: job.id, orderId: job.orderId, channel: "whatsapp" as const, status: st };
      }

      skipped++;
      return { jobId: job.id, orderId: job.orderId, channel: job.channel, status: job.status };
    });

    return {
      scanned: candidates.length,
      oldestScannedAgeSeconds: candidates.reduce((maxAge, job) => {
        const created = Date.parse(job.createdAt);
        return Number.isFinite(created) ? Math.max(maxAge, Math.floor((startedAt - created) / 1000)) : maxAge;
      }, 0),
      recovered,
      markedUncertain,
      skipped,
      timedOutEarly,
      results,
    };
  }

  async getOrderNotificationHistory(orderId: string, poNumber?: string) {
    const data = await this.adapter.readOrderNotifications(orderId, poNumber);
    const placementMeta = resolveOrderPlacementMeta(data.order || {});
    return {
      order: data.order,
      placementMeta,
      jobs: data.jobs,
      logs: data.logs,
    };
  }

  async getAllJobs(channel?: NotificationChannel) {
    return this.adapter.listJobs(channel);
  }
}
