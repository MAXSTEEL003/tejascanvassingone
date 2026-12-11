import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { getFirebaseAdminApp } from "./firebaseTokenVerifier.js";
import firebaseConfig from "./firebaseAppletConfig.js";
import {
  buildPoQueryCandidates,
  createCorrectionRequestId,
  normalizePartyStrictCore,
  planPlacedOrderCorrection,
  stripHashId,
  validateCorrectionRequestPayload,
  type CorrectionPlan,
  type PlacedOrderEditLog,
  type RegisteredBuyerOption,
  type VerifiedEditorActor,
} from "../src/utils/placedOrderCorrectionCore.js";

export interface ServerCorrectionTxContext {
  getPlacedOrder: (orderId: string) => Promise<any | null>;
  getExistingEditLog: (requestId: string) => Promise<any | null>;
  getPoLedgers: (poCandidates: string[]) => Promise<any[]>;
  setPlacedOrderMerge: (orderId: string, fields: Record<string, any>) => void;
  setLedgerMerge: (ledgerId: string, data: Record<string, any>) => void;
  createEditLog: (logId: string, data: Record<string, any>) => void;
  serverTimestampSentinel: any;
  nowIso: string;
}

export interface ServerCorrectionFirestoreAdapter {
  runTransaction: <T>(
    fn: (tx: ServerCorrectionTxContext) => Promise<T>
  ) => Promise<T>;
  findRegisteredBuyer?: (dest: {
    id?: string;
    name: string;
  }) => Promise<RegisteredBuyerOption | null>;
  readEditLogs?: (orderId: string, poNumber?: string) => Promise<PlacedOrderEditLog[]>;
}

let cachedDirectoryBuyers: RegisteredBuyerOption[] | null = null;

function loadBundledDirectoryBuyers(): RegisteredBuyerOption[] {
  if (cachedDirectoryBuyers) return cachedDirectoryBuyers;
  try {
    let currentDir = "";
    try {
      if (typeof import.meta !== "undefined" && import.meta.url) {
        currentDir = path.dirname(fileURLToPath(import.meta.url));
      }
    } catch {}

    const candidatePaths = [
      currentDir ? path.join(currentDir, "../src/data/merchants_directory.json") : "",
      path.join(process.cwd(), "src/data/merchants_directory.json"),
      path.join(process.cwd(), "tejascanvassingone-main/src/data/merchants_directory.json"),
      "/var/task/src/data/merchants_directory.json",
    ].filter(Boolean);

    for (const p of candidatePaths) {
      if (fs.existsSync(p)) {
        const parsed = JSON.parse(fs.readFileSync(p, "utf-8"));
        if (Array.isArray(parsed)) {
          cachedDirectoryBuyers = parsed
            .filter((b: any) => b && b.name)
            .map((b: any) => ({
              id: b.id ? String(b.id).trim() : undefined,
              name: String(b.name).trim(),
              phone: b.phone ? String(b.phone).trim() : undefined,
              email: b.email ? String(b.email).trim() : undefined,
              gstin: b.gstin ? String(b.gstin).trim() : undefined,
              road: b.road ? String(b.road).trim() : undefined,
              address: b.address ? String(b.address).trim() : undefined,
              mandi: b.mandi ? String(b.mandi).trim() : undefined,
            }));
          return cachedDirectoryBuyers;
        }
      }
    }
  } catch (err: any) {
    console.warn("[Order Correction Server] Notice loading directory buyers:", err?.message);
  }
  cachedDirectoryBuyers = [];
  return cachedDirectoryBuyers;
}

function getAdminDbInstance() {
  const adminApp = getFirebaseAdminApp();
  if (!adminApp) return null;
  const dbId = (firebaseConfig.firestoreDatabaseId || "").trim();
  return dbId && dbId !== "(default)" ? getFirestore(adminApp, dbId) : getFirestore(adminApp);
}

/**
 * Resolves a buyer against Firestore `stakeholders` + bundled `merchants_directory.json`.
 */
export async function resolveRegisteredBuyerWithDirectory(
  dest: { id?: string; name: string },
  firestoreStakeholders?: any[]
): Promise<RegisteredBuyerOption | null> {
  const wantId = String(dest?.id || "").trim().toLowerCase();
  const wantNameNorm = normalizePartyStrictCore(dest?.name);
  if (!wantId && !wantNameNorm) return null;

  const isBuyerRecord = (rec: any): boolean => {
    if (!rec || !rec.name) return false;
    const t = String(rec.type || "").toLowerCase();
    const r = String(rec.role || "").toLowerCase();
    if (t && t !== "buyers" && t !== "buyer") return false;
    if (r.includes("supplier") || r.includes("miller") || r.includes("employee") || r.includes("staff")) {
      return false;
    }
    return true;
  };

  const candidates = [
    ...(Array.isArray(firestoreStakeholders) ? firestoreStakeholders.filter(isBuyerRecord) : []),
    ...loadBundledDirectoryBuyers(),
  ];

  for (const b of candidates) {
    const bId = String(b.id || "").trim().toLowerCase();
    const bNameNorm = normalizePartyStrictCore(b.name);
    if (wantId && bId && wantId === bId && (!wantNameNorm || bNameNorm === wantNameNorm)) {
      return {
        id: b.id ? String(b.id).trim() : undefined,
        name: String(b.name).trim(),
        phone: b.phone ? String(b.phone).trim() : undefined,
      };
    }
  }

  for (const b of candidates) {
    const bNameNorm = normalizePartyStrictCore(b.name);
    if (wantNameNorm && bNameNorm === wantNameNorm) {
      return {
        id: b.id ? String(b.id).trim() : undefined,
        name: String(b.name).trim(),
        phone: b.phone ? String(b.phone).trim() : undefined,
      };
    }
  }

  return null;
}

/**
 * Creates a Firebase Admin SDK transactional adapter.
 * Returns null if Firebase Admin SDK credentials are not configured in this environment.
 */
export function createFirebaseAdminCorrectionAdapter(): ServerCorrectionFirestoreAdapter | null {
  const adminDb = getAdminDbInstance();
  if (!adminDb) return null;

  return {
    findRegisteredBuyer: async (dest) => {
      const snap = await adminDb.collection("stakeholders").get();
      const cloudBuyers = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      return resolveRegisteredBuyerWithDirectory(dest, cloudBuyers);
    },
    runTransaction: async (fn) => {
      return adminDb.runTransaction(async (adminTx) => {
        const nowIso = new Date().toISOString();
        const txCtx: ServerCorrectionTxContext = {
          serverTimestampSentinel: FieldValue.serverTimestamp(),
          nowIso,
          getPlacedOrder: async (orderId: string) => {
            const clean = stripHashId(orderId);
            const snap = await adminTx.get(adminDb.collection("placed_orders").doc(clean));
            if (!snap.exists) return null;
            return { id: snap.id.replace(/^#/, ""), ...snap.data() };
          },
          getExistingEditLog: async (requestId: string) => {
            const snap = await adminTx.get(
              adminDb.collection("placed_order_edit_logs").doc(requestId)
            );
            return snap.exists ? snap.data() : null;
          },
          getPoLedgers: async (poCandidates: string[]) => {
            if (poCandidates.length === 0) return [];
            const q = adminDb
              .collection("ledgers")
              .where("purchaseOrderNo", "in", poCandidates);
            const snap = await adminTx.get(q);
            return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
          },
          setPlacedOrderMerge: (orderId: string, fields: Record<string, any>) => {
            const clean = stripHashId(orderId);
            const cleanData = JSON.parse(JSON.stringify(fields));
            adminTx.set(adminDb.collection("placed_orders").doc(clean), cleanData, {
              merge: true,
            });
          },
          setLedgerMerge: (ledgerId: string, data: Record<string, any>) => {
            const cleanData = JSON.parse(JSON.stringify(data));
            adminTx.set(adminDb.collection("ledgers").doc(ledgerId), cleanData, {
              merge: true,
            });
          },
          createEditLog: (logId: string, data: Record<string, any>) => {
            const cleanData = JSON.parse(
              JSON.stringify({
                ...data,
                timestamp: undefined,
              })
            );
            adminTx.set(adminDb.collection("placed_order_edit_logs").doc(logId), {
              ...cleanData,
              timestamp: FieldValue.serverTimestamp(),
            });
          },
        };
        return fn(txCtx);
      });
    },
    readEditLogs: async (orderId: string, poNumber?: string) => {
      const cleanId = stripHashId(orderId);
      const cleanPo = stripHashId(poNumber || orderId);
      const queries = [
        adminDb
          .collection("placed_order_edit_logs")
          .where("parentOrderId", "==", cleanId)
          .get(),
      ];
      if (cleanPo && cleanPo !== cleanId) {
        queries.push(
          adminDb
            .collection("placed_order_edit_logs")
            .where("poNumber", "==", cleanPo)
            .get()
        );
      }
      const snapshots = await Promise.all(queries);
      const map = new Map<string, PlacedOrderEditLog>();
      snapshots.forEach((snap) => {
        snap.docs.forEach((d) => {
          const data = d.data() as any;
          const tsMillis =
            typeof data?.timestamp?.toMillis === "function"
              ? data.timestamp.toMillis()
              : Date.parse(data?.timestampIso || data?.timestamp || "") || 0;
          map.set(d.id, {
            ...data,
            id: d.id,
            timestampIso:
              tsMillis > 0 ? new Date(tsMillis).toISOString() : data?.timestampIso || "",
          });
        });
      });
      return Array.from(map.values()).sort((a, b) => {
        const tA = Date.parse(a.timestampIso || "") || 0;
        const tB = Date.parse(b.timestampIso || "") || 0;
        return tB - tA;
      });
    },
  };
}

function mapFailureCodeToHttpStatus(code?: string): number {
  switch (code) {
    case "PROHIBITED_FIELD":
    case "VALIDATION_ERROR":
    case "NO_CHANGES":
    case "UNREGISTERED_BUYER":
      return 400;
    case "CONCURRENCY_CONFLICT":
    case "DUPLICATE_REQUEST":
    case "UNSAFE_ACCOUNTING_STATE":
      return 409;
    case "LEDGER_LINK_MISSING":
    case "LEDGER_LINK_AMBIGUOUS":
    case "AMBIGUOUS_SUBORDER":
      return 422;
    case "FIREBASE_ADMIN_UNCONFIGURED":
      return 503;
    default:
      return 500;
  }
}

export interface ServerOrderCorrectionResponse {
  statusCode: number;
  body: {
    success: boolean;
    error?: string;
    code?: string;
    plan?: CorrectionPlan;
    order?: any;
    auditLog?: PlacedOrderEditLog;
    affectedLedgerDocIds?: string[];
  };
}

/**
 * Executes an authenticated, atomic, server-authoritative Placed Order correction,
 * synchronizing linked Ledger documents and recording a tamper-resistant audit log.
 */
export async function executeServerOrderCorrection(
  rawBody: any,
  verifiedActor: VerifiedEditorActor,
  options?: { adapter?: ServerCorrectionFirestoreAdapter | null }
): Promise<ServerOrderCorrectionResponse> {
  if (!verifiedActor || !verifiedActor.uid || !verifiedActor.email) {
    return {
      statusCode: 401,
      body: {
        success: false,
        code: "UNAUTHORIZED",
        error: "Authenticated administrator identity is required.",
      },
    };
  }

  const validation = validateCorrectionRequestPayload(rawBody);
  if (validation.ok === false) {
    return {
      statusCode: mapFailureCodeToHttpStatus(validation.code),
      body: {
        success: false,
        code: validation.code,
        error: validation.error,
      },
    };
  }

  const { orderId, input } = validation;
  const adapter =
    options && "adapter" in options
      ? options.adapter
      : createFirebaseAdminCorrectionAdapter();

  if (!adapter) {
    return {
      statusCode: 503,
      body: {
        success: false,
        code: "FIREBASE_ADMIN_UNCONFIGURED",
        error:
          "Server-side Firebase Admin credentials are not configured on this server (missing FIREBASE_SERVICE_ACCOUNT_KEY, GOOGLE_APPLICATION_CREDENTIALS, or FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY). Configure Firebase Admin SDK credentials to enable audited order corrections.",
      },
    };
  }

  // Authoritatively verify destination buyer against Buyers directory on BUYER_TRANSFERRED
  let enrichedInput = input;
  if (input.actionType === "BUYER_TRANSFERRED") {
    const dest = input.transferDestinationBuyer;
    if (!dest || !dest.name) {
      return {
        statusCode: 400,
        body: {
          success: false,
          code: "VALIDATION_ERROR",
          error: "Destination buyer selection is required for Buyer Transfer.",
        },
      };
    }

    const registeredBuyer = adapter.findRegisteredBuyer
      ? await adapter.findRegisteredBuyer({ id: dest.id, name: dest.name })
      : await resolveRegisteredBuyerWithDirectory({ id: dest.id, name: dest.name });

    if (!registeredBuyer) {
      return {
        statusCode: 400,
        body: {
          success: false,
          code: "UNREGISTERED_BUYER",
          error: `Buyer "${dest.name}" is not registered in the Buyers directory. Register new buyers separately before transferring orders.`,
        },
      };
    }
    enrichedInput = {
      ...input,
      transferDestinationBuyer: registeredBuyer,
    };
  }

  const requestId =
    input.requestId || createCorrectionRequestId(orderId);

  try {
    const txResult = await adapter.runTransaction<{
      ok: boolean;
      code?: string;
      error?: string;
      plan?: CorrectionPlan;
    }>(async (tx) => {
      const currentOrder = await tx.getPlacedOrder(orderId);
      if (!currentOrder) {
        return {
          ok: false,
          code: "VALIDATION_ERROR",
          error: `Purchase Order placed_orders/${orderId} was not found in Firestore.`,
        };
      }

      const existingLog = await tx.getExistingEditLog(requestId);
      if (existingLog) {
        return {
          ok: false,
          code: "DUPLICATE_REQUEST",
          error:
            "Duplicate submission detected: this correction request has already been committed.",
        };
      }

      const poCandidates = buildPoQueryCandidates(currentOrder);
      const ledgerDocs = await tx.getPoLedgers(poCandidates);

      const planRes = planPlacedOrderCorrection(
        currentOrder,
        ledgerDocs,
        {
          ...enrichedInput,
          requestId,
        },
        verifiedActor,
        {
          timestampValue: tx.serverTimestampSentinel,
          timestampIso: tx.nowIso,
        }
      );

      if (planRes.ok === false) {
        return {
          ok: false,
          code: planRes.code,
          error: planRes.error,
        };
      }

      const { plan } = planRes;
      tx.setPlacedOrderMerge(orderId, plan.updatedOrderUpdateFields);
      for (const ledg of plan.updatedLedgerDocs) {
        tx.setLedgerMerge(String(ledg.id), ledg);
      }
      tx.createEditLog(plan.auditLog.id, plan.auditLog);

      return { ok: true, plan };
    });

    if (!txResult.ok || !txResult.plan) {
      return {
        statusCode: mapFailureCodeToHttpStatus(txResult.code),
        body: {
          success: false,
          code: txResult.code || "VALIDATION_ERROR",
          error: txResult.error || "Order correction rejected.",
        },
      };
    }

    const clientAuditLog: PlacedOrderEditLog = {
      ...txResult.plan.auditLog,
      timestamp: txResult.plan.auditLog.timestampIso,
    };

    return {
      statusCode: 200,
      body: {
        success: true,
        plan: {
          ...txResult.plan,
          auditLog: clientAuditLog,
        },
        order: txResult.plan.mergedOrderData,
        auditLog: clientAuditLog,
        affectedLedgerDocIds: txResult.plan.affectedLedgerDocIds,
      },
    };
  } catch (err: any) {
    return {
      statusCode: 500,
      body: {
        success: false,
        code: "TRANSACTION_FAILED",
        error:
          err?.message ||
          "Server Firestore transaction failed and rolled back cleanly. No order, ledger, or audit changes were saved.",
      },
    };
  }
}

export async function fetchServerOrderEditLogs(
  orderId: string,
  poNumber?: string,
  options?: { adapter?: ServerCorrectionFirestoreAdapter | null }
): Promise<{
  statusCode: number;
  body: { success: boolean; logs?: PlacedOrderEditLog[]; code?: string; error?: string };
}> {
  const cleanId = stripHashId(orderId);
  if (!cleanId) {
    return {
      statusCode: 400,
      body: { success: false, code: "VALIDATION_ERROR", error: "Order ID is required." },
    };
  }

  const adapter =
    options && "adapter" in options
      ? options.adapter
      : createFirebaseAdminCorrectionAdapter();

  if (!adapter || !adapter.readEditLogs) {
    return {
      statusCode: 503,
      body: {
        success: false,
        code: "FIREBASE_ADMIN_UNCONFIGURED",
        error:
          "Server-side Firebase Admin credentials are not configured to query placed_order_edit_logs.",
      },
    };
  }

  try {
    const logs = await adapter.readEditLogs(cleanId, poNumber);
    return {
      statusCode: 200,
      body: { success: true, logs },
    };
  } catch (err: any) {
    return {
      statusCode: 500,
      body: {
        success: false,
        code: "LOG_FETCH_FAILED",
        error: err?.message || "Failed to fetch audit logs.",
      },
    };
  }
}
