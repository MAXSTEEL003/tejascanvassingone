import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { getAuth } from "firebase-admin/auth";
import { getFirebaseAdminApp } from "../../backend/firebaseTokenVerifier.js";
import {
  buildHistoricalBuyerOwnershipPlan,
  DEFAULT_PROTECTED_PO_IDS,
  type AdminConfirmedOwnershipMapping,
  type BuyerLedgerLinkRecord,
  type BuyerStakeholderRecord,
  type FirebaseAuthBuyerIdentity,
  type HistoricalOwnershipAuditReport,
  type PlacedOrderOwnershipPlan,
  type ProcurementOwnershipPlan,
} from "../utils/historicalBuyerOwnershipCore.js";

export interface MigrationActor {
  uid: string;
  email: string;
  name?: string;
}

export interface OwnershipMigrationTxContext {
  getDoc: (collectionName: string, docId: string) => Promise<any | null>;
  setDocMerge: (collectionName: string, docId: string, data: Record<string, any>) => void;
  updateDocFields: (collectionName: string, docId: string, fields: Record<string, any>) => void;
  deleteFieldSentinel: any;
  nowIso: string;
}

export interface OwnershipMigrationAdapter {
  readCollection: (collectionName: string) => Promise<any[]>;
  listAuthUsers?: () => Promise<FirebaseAuthBuyerIdentity[]>;
  runTransaction: <T>(fn: (tx: OwnershipMigrationTxContext) => Promise<T>) => Promise<T>;
}

export interface HistoricalMigrationOptions {
  dryRun?: boolean;
  runId: string;
  actor: MigrationActor;
  reason?: string;
  confirmedMappings?: AdminConfirmedOwnershipMapping[];
  protectedPoIds?: Iterable<string>;
}

export interface HistoricalMigrationResult {
  dryRun: boolean;
  runId: string;
  auditReport: HistoricalOwnershipAuditReport;
  appliedCount: number;
  skippedIdempotentCount: number;
  conflictCount: number;
  appliedLogs: Array<{
    logId: string;
    collection: "placed_orders" | "procurement_requests";
    documentId: string;
    status: "APPLIED" | "SKIPPED_IDEMPOTENT" | "CONFLICT" | "ERROR";
    error?: string;
  }>;
}

export interface HistoricalRollbackResult {
  success: boolean;
  status: "ROLLED_BACK" | "ALREADY_ROLLED_BACK" | "NOT_FOUND" | "CONCURRENCY_CONFLICT" | "PROTECTED_ORDER";
  migrationLogId: string;
  rollbackLogId?: string;
  collection?: string;
  documentId?: string;
  error?: string;
}

export function createAdminSdkOwnershipAdapter(adminDb: Firestore, adminApp?: any): OwnershipMigrationAdapter {
  return {
    async readCollection(collectionName: string): Promise<any[]> {
      const snap = await adminDb.collection(collectionName).get();
      return snap.docs.map((d) => ({ id: d.id, ...(d.data() || {}) }));
    },
    async listAuthUsers(): Promise<FirebaseAuthBuyerIdentity[]> {
      const app = adminApp || getFirebaseAdminApp();
      if (!app) return [];
      const authClient = getAuth(app);
      const out: FirebaseAuthBuyerIdentity[] = [];
      let pageToken: string | undefined;
      do {
        const res = await authClient.listUsers(1000, pageToken);
        for (const u of res.users) {
          out.push({
            uid: u.uid,
            email: u.email,
            emailVerified: Boolean(u.emailVerified),
            disabled: Boolean(u.disabled),
          });
        }
        pageToken = res.pageToken;
      } while (pageToken);
      return out;
    },
    async runTransaction<T>(fn: (tx: OwnershipMigrationTxContext) => Promise<T>): Promise<T> {
      const nowIso = new Date().toISOString();
      return adminDb.runTransaction(async (fsTx) => {
        const ctx: OwnershipMigrationTxContext = {
          async getDoc(collectionName: string, docId: string) {
            const ref = adminDb.collection(collectionName).doc(docId);
            const snap = await fsTx.get(ref);
            if (!snap.exists) return null;
            return { id: snap.id, ...(snap.data() || {}) };
          },
          setDocMerge(collectionName: string, docId: string, data: Record<string, any>) {
            const ref = adminDb.collection(collectionName).doc(docId);
            fsTx.set(ref, data, { merge: true });
          },
          updateDocFields(collectionName: string, docId: string, fields: Record<string, any>) {
            const ref = adminDb.collection(collectionName).doc(docId);
            fsTx.update(ref, fields);
          },
          deleteFieldSentinel: FieldValue.delete(),
          nowIso,
        };
        return fn(ctx);
      });
    },
  };
}

function buildMigrationLogId(runId: string, collectionName: string, docId: string): string {
  const safeRun = String(runId).replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
  const safeDoc = String(docId).replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
  return `OWNMIG_${safeRun}_${collectionName}_${safeDoc}`;
}

export async function runHistoricalBuyerOwnershipMigration(
  adapter: OwnershipMigrationAdapter,
  options: HistoricalMigrationOptions
): Promise<HistoricalMigrationResult> {
  const dryRun = options.dryRun !== false; // Always default to safe dry-run
  if (!options.runId || !String(options.runId).trim()) {
    throw new Error("runId is required for idempotency and audit tracking.");
  }

  const [placedOrders, procurementRequests, stakeholdersRaw, ledgersRaw, authUsers] = await Promise.all([
    adapter.readCollection("placed_orders"),
    adapter.readCollection("procurement_requests"),
    adapter.readCollection("stakeholders"),
    adapter.readCollection("ledgers"),
    adapter.listAuthUsers ? adapter.listAuthUsers() : Promise.resolve([]),
  ]);

  const stakeholders: BuyerStakeholderRecord[] = stakeholdersRaw.filter(
    (s) => s && (!s.type || String(s.type).toLowerCase() === "buyers")
  );
  const ledgers: BuyerLedgerLinkRecord[] = ledgersRaw;

  const auditReport = buildHistoricalBuyerOwnershipPlan({
    placedOrders,
    procurementRequests,
    stakeholders,
    authUsers,
    ledgers,
    confirmedMappings: options.confirmedMappings,
    protectedPoIds: options.protectedPoIds || DEFAULT_PROTECTED_PO_IDS,
  });

  if (dryRun) {
    return {
      dryRun: true,
      runId: options.runId,
      auditReport,
      appliedCount: 0,
      skippedIdempotentCount: 0,
      conflictCount: 0,
      appliedLogs: [],
    };
  }

  const protectedSet = new Set<string>(
    Array.from(options.protectedPoIds || DEFAULT_PROTECTED_PO_IDS).map((s) =>
      String(s).trim().replace(/^#/, "").toUpperCase()
    )
  );

  const appliedLogs: HistoricalMigrationResult["appliedLogs"] = [];
  let appliedCount = 0;
  let skippedIdempotentCount = 0;
  let conflictCount = 0;

  // Apply Placed Orders updates one transaction per document so partial progress is atomic per PO
  for (const plan of auditReport.placedOrderPlans) {
    if (plan.protectedOrder) continue;
    const logId = buildMigrationLogId(options.runId, "placed_orders", plan.orderId);
    if (plan.action === "NO_OP_ALREADY_VERIFIED") {
      const existingSameRun = await adapter.runTransaction((tx) => tx.getDoc("historical_ownership_migration_logs", logId));
      if (existingSameRun) {
        skippedIdempotentCount++;
        appliedLogs.push({ logId, collection: "placed_orders", documentId: plan.orderId, status: "SKIPPED_IDEMPOTENT" });
      }
      continue;
    }
    if (plan.action !== "UPDATE_OWNERSHIP") continue;

    try {
      const status = await applySinglePlacedOrderMigration(adapter, {
        plan,
        logId,
        runId: options.runId,
        actor: options.actor,
        reason: options.reason || "Historical Buyer Ownership Backfill",
        protectedSet,
      });
      appliedLogs.push({ logId, collection: "placed_orders", documentId: plan.orderId, status });
      if (status === "APPLIED") appliedCount++;
      else if (status === "SKIPPED_IDEMPOTENT") skippedIdempotentCount++;
      else if (status === "CONFLICT") conflictCount++;
    } catch (err: any) {
      appliedLogs.push({
        logId,
        collection: "placed_orders",
        documentId: plan.orderId,
        status: "ERROR",
        error: err?.message || String(err),
      });
    }
  }

  for (const plan of auditReport.procurementPlans) {
    const logId = buildMigrationLogId(options.runId, "procurement_requests", plan.procurementId);
    if (plan.action === "NO_OP_ALREADY_VERIFIED") {
      const existingSameRun = await adapter.runTransaction((tx) => tx.getDoc("historical_ownership_migration_logs", logId));
      if (existingSameRun) {
        skippedIdempotentCount++;
        appliedLogs.push({ logId, collection: "procurement_requests", documentId: plan.procurementId, status: "SKIPPED_IDEMPOTENT" });
      }
      continue;
    }
    if (plan.action !== "UPDATE_OWNERSHIP" || !plan.targetBuyerId) continue;

    try {
      const status = await applySingleProcurementMigration(adapter, {
        plan,
        logId,
        runId: options.runId,
        actor: options.actor,
        reason: options.reason || "Historical Buyer Ownership Backfill",
      });
      appliedLogs.push({ logId, collection: "procurement_requests", documentId: plan.procurementId, status });
      if (status === "APPLIED") appliedCount++;
      else if (status === "SKIPPED_IDEMPOTENT") skippedIdempotentCount++;
      else if (status === "CONFLICT") conflictCount++;
    } catch (err: any) {
      appliedLogs.push({
        logId,
        collection: "procurement_requests",
        documentId: plan.procurementId,
        status: "ERROR",
        error: err?.message || String(err),
      });
    }
  }

  return {
    dryRun: false,
    runId: options.runId,
    auditReport,
    appliedCount,
    skippedIdempotentCount,
    conflictCount,
    appliedLogs,
  };
}

async function applySinglePlacedOrderMigration(
  adapter: OwnershipMigrationAdapter,
  params: {
    plan: PlacedOrderOwnershipPlan;
    logId: string;
    runId: string;
    actor: MigrationActor;
    reason: string;
    protectedSet: Set<string>;
  }
): Promise<"APPLIED" | "SKIPPED_IDEMPOTENT" | "CONFLICT"> {
  const { plan, logId, runId, actor, reason, protectedSet } = params;
  return adapter.runTransaction(async (tx) => {
    const existingLog = await tx.getDoc("historical_ownership_migration_logs", logId);
    if (existingLog) {
      return "SKIPPED_IDEMPOTENT";
    }

    const currentDoc = await tx.getDoc("placed_orders", plan.orderId);
    if (!currentDoc) {
      return "CONFLICT";
    }

    const poKey = String(currentDoc.poNumber || currentDoc.purchaseOrderNo || currentDoc.id)
      .trim()
      .replace(/^#/, "")
      .toUpperCase();
    if (protectedSet.has(poKey)) {
      return "CONFLICT";
    }

    const currentVersion = Number(currentDoc.ownershipMigrationVersion || 0);
    if (currentVersion !== plan.previousSnapshot.ownershipMigrationVersion) {
      return "CONFLICT";
    }

    const currentSubs = Array.isArray(currentDoc.originalOrders) ? currentDoc.originalOrders : [];
    const subUpdateMap = new Map<string, string>();
    for (const u of plan.targetSubOrderUpdates) {
      subUpdateMap.set(u.subOrderId, u.buyerId);
    }

    let conflictDetected = false;
    const nextSubs = currentSubs.map((sub: any, idx: number) => {
      const sid = String(sub?.subOrderId || sub?.id || `sub-${idx}`).trim();
      const targetBid = subUpdateMap.get(sid);
      if (!targetBid) return sub;
      const liveExistingBid = String(sub?.buyerId || "").trim();
      if (liveExistingBid && liveExistingBid !== targetBid) {
        conflictDetected = true;
        return sub;
      }
      // Preserve every original sub-order field (buyer name, qty, rate, supplier, etc.) and ONLY attach buyerId
      return {
        ...sub,
        buyerId: targetBid,
      };
    });

    if (conflictDetected) {
      return "CONFLICT";
    }

    const nextVersion = currentVersion + 1;
    const rootPatch: Record<string, any> = {
      originalOrders: nextSubs,
      buyerIds: plan.targetRootBuyerIds,
      ownershipMigrationVersion: nextVersion,
      lastOwnershipMigratedAt: tx.nowIso,
      _lastOwnershipMigrationLogId: logId,
    };

    if (plan.targetRootBuyerId) {
      rootPatch.buyerId = plan.targetRootBuyerId;
      rootPatch.userId = plan.targetRootUserId || plan.targetRootBuyerId;
    }

    tx.setDocMerge("placed_orders", plan.orderId, rootPatch);
    tx.setDocMerge("historical_ownership_migration_logs", logId, {
      id: logId,
      runId,
      action: "OWNERSHIP_BACKFILL",
      targetCollection: "placed_orders",
      documentId: plan.orderId,
      poNumber: plan.poNumber,
      actorUid: actor.uid,
      actorEmail: actor.email,
      actorName: actor.name || actor.email,
      reason,
      migratedAt: tx.nowIso,
      appliedVersion: nextVersion,
      rollbackStatus: "APPLIED",
      previousSnapshot: plan.previousSnapshot,
      appliedSnapshot: {
        buyerId: plan.targetRootBuyerId || null,
        userId: plan.targetRootUserId || null,
        buyerIds: plan.targetRootBuyerIds,
        subOrderUpdates: plan.targetSubOrderUpdates,
      },
    });

    return "APPLIED";
  });
}

async function applySingleProcurementMigration(
  adapter: OwnershipMigrationAdapter,
  params: {
    plan: ProcurementOwnershipPlan;
    logId: string;
    runId: string;
    actor: MigrationActor;
    reason: string;
  }
): Promise<"APPLIED" | "SKIPPED_IDEMPOTENT" | "CONFLICT"> {
  const { plan, logId, runId, actor, reason } = params;
  return adapter.runTransaction(async (tx) => {
    const existingLog = await tx.getDoc("historical_ownership_migration_logs", logId);
    if (existingLog) {
      return "SKIPPED_IDEMPOTENT";
    }

    const currentDoc = await tx.getDoc("procurement_requests", plan.procurementId);
    if (!currentDoc) {
      return "CONFLICT";
    }

    const currentVersion = Number(currentDoc.ownershipMigrationVersion || 0);
    if (currentVersion !== plan.previousSnapshot.ownershipMigrationVersion) {
      return "CONFLICT";
    }

    const liveExistingBid = String(currentDoc.buyerId || currentDoc.userId || "").trim();
    if (liveExistingBid && liveExistingBid !== plan.targetBuyerId) {
      return "CONFLICT";
    }

    const nextVersion = currentVersion + 1;
    tx.setDocMerge("procurement_requests", plan.procurementId, {
      buyerId: plan.targetBuyerId,
      userId: plan.targetBuyerId,
      ownershipMigrationVersion: nextVersion,
      lastOwnershipMigratedAt: tx.nowIso,
      _lastOwnershipMigrationLogId: logId,
    });

    tx.setDocMerge("historical_ownership_migration_logs", logId, {
      id: logId,
      runId,
      action: "OWNERSHIP_BACKFILL",
      targetCollection: "procurement_requests",
      documentId: plan.procurementId,
      actorUid: actor.uid,
      actorEmail: actor.email,
      actorName: actor.name || actor.email,
      reason,
      migratedAt: tx.nowIso,
      appliedVersion: nextVersion,
      rollbackStatus: "APPLIED",
      previousSnapshot: plan.previousSnapshot,
      appliedSnapshot: {
        buyerId: plan.targetBuyerId,
        userId: plan.targetBuyerId,
        verificationSource: plan.verificationSource,
      },
    });

    return "APPLIED";
  });
}

export async function rollbackHistoricalBuyerOwnershipMigration(
  adapter: OwnershipMigrationAdapter,
  params: {
    migrationLogId: string;
    actor: MigrationActor;
    reason?: string;
    protectedPoIds?: Iterable<string>;
  }
): Promise<HistoricalRollbackResult> {
  const protectedSet = new Set<string>(
    Array.from(params.protectedPoIds || DEFAULT_PROTECTED_PO_IDS).map((s) =>
      String(s).trim().replace(/^#/, "").toUpperCase()
    )
  );
  const rollbackLogId = `ROLLBACK_${params.migrationLogId}`;

  return adapter.runTransaction(async (tx) => {
    const logDoc = await tx.getDoc("historical_ownership_migration_logs", params.migrationLogId);
    if (!logDoc) {
      return {
        success: false,
        status: "NOT_FOUND",
        migrationLogId: params.migrationLogId,
        error: "Migration audit log entry not found.",
      };
    }

    if (logDoc.rollbackStatus === "ROLLED_BACK") {
      return {
        success: false,
        status: "ALREADY_ROLLED_BACK",
        migrationLogId: params.migrationLogId,
        collection: logDoc.targetCollection,
        documentId: logDoc.documentId,
        error: "Migration log entry has already been rolled back.",
      };
    }

    const col = String(logDoc.targetCollection || "");
    const docId = String(logDoc.documentId || "");
    const currentDoc = await tx.getDoc(col, docId);
    if (!currentDoc) {
      return {
        success: false,
        status: "NOT_FOUND",
        migrationLogId: params.migrationLogId,
        collection: col,
        documentId: docId,
        error: `Target document ${col}/${docId} no longer exists.`,
      };
    }

    if (col === "placed_orders") {
      const poKey = String(currentDoc.poNumber || currentDoc.purchaseOrderNo || docId)
        .trim()
        .replace(/^#/, "")
        .toUpperCase();
      if (protectedSet.has(poKey)) {
        return {
          success: false,
          status: "PROTECTED_ORDER",
          migrationLogId: params.migrationLogId,
          collection: col,
          documentId: docId,
          error: `PO ${poKey} is protected against automated ownership rollback.`,
        };
      }
    }

    if (Number(currentDoc.ownershipMigrationVersion || 0) !== Number(logDoc.appliedVersion || 0)) {
      return {
        success: false,
        status: "CONCURRENCY_CONFLICT",
        migrationLogId: params.migrationLogId,
        collection: col,
        documentId: docId,
        error: "Target document was modified after this migration log was recorded.",
      };
    }

    const prev = logDoc.previousSnapshot || {};
    const updateFields: Record<string, any> = {
      buyerId: prev.buyerId ? prev.buyerId : tx.deleteFieldSentinel,
      userId: prev.userId ? prev.userId : tx.deleteFieldSentinel,
      ownershipMigrationVersion: Number(prev.ownershipMigrationVersion || 0),
      lastOwnershipRolledBackAt: tx.nowIso,
      _lastOwnershipMigrationLogId: rollbackLogId,
    };

    if (col === "placed_orders") {
      updateFields.buyerIds = Array.isArray(prev.buyerIds) ? prev.buyerIds : tx.deleteFieldSentinel;
      const prevSubMap: Record<string, string | null> = prev.subOrderBuyerIds || {};
      const currentSubs = Array.isArray(currentDoc.originalOrders) ? currentDoc.originalOrders : [];
      updateFields.originalOrders = currentSubs.map((sub: any, idx: number) => {
        const sid = String(sub?.subOrderId || sub?.id || `sub-${idx}`).trim();
        if (!(sid in prevSubMap)) return sub;
        const prevBid = prevSubMap[sid];
        if (prevBid) {
          return { ...sub, buyerId: prevBid };
        }
        const clone = { ...sub };
        delete clone.buyerId;
        return clone;
      });
    }

    tx.updateDocFields(col, docId, updateFields);
    tx.setDocMerge("historical_ownership_migration_logs", params.migrationLogId, {
      rollbackStatus: "ROLLED_BACK",
      rolledBackAt: tx.nowIso,
      rollbackLogId,
    });
    tx.setDocMerge("historical_ownership_migration_logs", rollbackLogId, {
      id: rollbackLogId,
      action: "OWNERSHIP_ROLLBACK",
      revertedLogId: params.migrationLogId,
      targetCollection: col,
      documentId: docId,
      actorUid: params.actor.uid,
      actorEmail: params.actor.email,
      actorName: params.actor.name || params.actor.email,
      reason: params.reason || "Admin rollback of historical ownership migration",
      rolledBackAt: tx.nowIso,
    });

    return {
      success: true,
      status: "ROLLED_BACK",
      migrationLogId: params.migrationLogId,
      rollbackLogId,
      collection: col,
      documentId: docId,
    };
  });
}
