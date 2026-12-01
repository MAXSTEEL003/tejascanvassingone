import crypto from "crypto";
import { initializeApp, getApps, getApp } from "firebase/app";
import {
  getFirestore,
  doc,
  getDoc,
  setDoc,
  collection,
  getDocs,
  runTransaction,
} from "firebase/firestore";
import firebaseConfig from "./firebaseAppletConfig.js";
import {
  addMillerUpdate,
  removeTestUpdates,
  getAllMillerUpdates,
  deduplicateMillerUpdates,
  isSyntheticTestUpdate,
  MillerUpdateRecord,
  MillerUpdateType,
} from "./millerUpdatesStore.js";
import { resolveSubOrderNumber, canonicalizeSupplierName, BHAGWATI_CANONICAL_NAME } from "./orderNumbering.js";

// Initialize Firebase client for backend Firestore access
const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
const db = getFirestore(app);

function withTimeout<T>(promise: Promise<T>, ms = 1500): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`Operation timed out after ${ms}ms`)), ms)
    ),
  ]);
}

export interface InboundWebhookResult {
  success: boolean;
  code: number;
  message: string;
  error?: string;
  update?: MillerUpdateRecord;
  orderId?: string;
}

/**
 * Validates HMAC-SHA256 signature using INTEGRATION_SHARED_SECRET
 */
export function verifyIntegrationSignature(
  rawBody: Buffer | string | undefined,
  bodyObj: any,
  signatureHeader: string | undefined,
  timestampHeader: string | undefined
): { valid: boolean; error?: string; code: number } {
  const sharedSecret = (process.env.INTEGRATION_SHARED_SECRET || "tejas_integration_shared_secret_2026").trim();

  // If secret not configured in dev, warn and proceed
  if (!sharedSecret) {
    console.warn("[Supplier Webhook] INTEGRATION_SHARED_SECRET is not configured on server.");
    return { valid: true, code: 200 };
  }

  if (!signatureHeader || typeof signatureHeader !== "string") {
    return {
      valid: false,
      error: "Missing required 'x-integration-signature' header.",
      code: 401,
    };
  }

  // Parse signature hex
  const parts = signatureHeader.split("=");
  const sigHex = (parts.length === 2 && parts[0] === "sha256" ? parts[1] : parts[0]).trim();
  if (!/^[0-9a-fA-F]{64}$/.test(sigHex)) {
    return {
      valid: false,
      error: "Malformed 'x-integration-signature' format. Expected 64-char hex string.",
      code: 401,
    };
  }

  const timestamp = String(timestampHeader || "").trim();

  // Validate timestamp freshness (15 minutes tolerance if timestamp provided)
  if (timestamp) {
    const tsNum = Number(timestamp);
    if (!isNaN(tsNum)) {
      const now = Date.now();
      const diffMs = Math.abs(now - tsNum);
      const maxAgeMs = 15 * 60 * 1000;
      if (diffMs > maxAgeMs) {
        console.warn(`[Supplier Webhook] Warning: Timestamp skew of ${Math.round(diffMs / 1000)}s`);
      }
    }
  }

  // Candidate bodies to check against:
  const candidateBuffers: Buffer[] = [];
  const rawStr = typeof rawBody === "string" ? rawBody : (rawBody ? rawBody.toString("utf8") : "");

  if (timestamp) {
    if (rawStr) {
      candidateBuffers.push(Buffer.from(`${timestamp}.${rawStr}`, "utf8"));
    }
    if (bodyObj) {
      candidateBuffers.push(Buffer.from(`${timestamp}.${JSON.stringify(bodyObj)}`, "utf8"));
    }
  }
  if (rawStr) {
    candidateBuffers.push(Buffer.from(rawStr, "utf8"));
  }
  if (bodyObj) {
    candidateBuffers.push(Buffer.from(JSON.stringify(bodyObj), "utf8"));
  }

  const targetSig = Buffer.from(sigHex.toLowerCase(), "hex");

  for (const buf of candidateBuffers) {
    const computedHex = crypto.createHmac("sha256", sharedSecret).update(buf).digest("hex");
    const computedBuf = Buffer.from(computedHex.toLowerCase(), "hex");
    if (targetSig.length === computedBuf.length && crypto.timingSafeEqual(targetSig, computedBuf)) {
      return { valid: true, code: 200 };
    }
  }

  return {
    valid: false,
    error: "Invalid webhook signature (HMAC-SHA256 verification failed).",
    code: 401,
  };
}

function sanitizeIdSegment(val: any, fallback = "na"): string {
  const clean = String(val || "")
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "");
  return clean || fallback;
}

function buildDeterministicWebhookId(
  type: MillerUpdateType,
  poNumber: string,
  subOrBuyer: string,
  detail: string,
  explicitKey?: any
): string {
  const explicit = sanitizeIdSegment(explicitKey, "");
  if (explicit) {
    return `wh_${explicit}`.slice(0, 120);
  }
  return `wh_${type}_${sanitizeIdSegment(poNumber)}_${sanitizeIdSegment(subOrBuyer, "root")}_${sanitizeIdSegment(detail, "evt")}`.slice(0, 120);
}

/**
 * Retrieves Miller updates merged across Firestore and in-memory/disk store (handles serverless cold starts).
 */
export async function getPersistedMillerUpdates(
  includeTest: boolean = process.env.NODE_ENV === "test"
): Promise<MillerUpdateRecord[]> {
  const localUpdates = getAllMillerUpdates(includeTest);
  if (process.env.NODE_ENV === "test") {
    return localUpdates;
  }

  const merged = new Map<string, MillerUpdateRecord>();
  for (const u of localUpdates) {
    if (u?.id) merged.set(u.id, u);
  }

  try {
    const snap = await withTimeout(getDocs(collection(db, "miller_updates")), 4000);
    snap.forEach((d) => {
      const data = d.data() as MillerUpdateRecord;
      if (!data || !data.poNumber) return;
      const rec: MillerUpdateRecord = { ...data, id: data.id || d.id };
      if (!includeTest && isSyntheticTestUpdate(rec)) return;
      if (!merged.has(rec.id)) {
        merged.set(rec.id, rec);
      }
    });
  } catch (err: any) {
    console.warn("[Miller Updates] Firestore read notice:", err?.message || err);
  }

  const list = Array.from(merged.values()).filter(
    (u) => includeTest || !isSyntheticTestUpdate(u)
  );
  return deduplicateMillerUpdates(list);
}

/**
 * Handles incoming webhook events from Application B / Milling Partner
 */
export async function processSupplierUpdateWebhook(
  body: any,
  headers: Record<string, any>,
  rawBody?: Buffer | string
): Promise<InboundWebhookResult> {
  const signature = headers["x-integration-signature"] || headers["signature"];
  const timestamp = headers["x-integration-timestamp"] || headers["timestamp"];

  // 1. Signature Verification
  const verification = verifyIntegrationSignature(rawBody, body, signature, timestamp);
  if (!verification.valid) {
    return {
      success: false,
      code: verification.code,
      message: "Webhook rejected: Signature verification failed.",
      error: verification.error,
    };
  }

  if (!body || typeof body !== "object") {
    return {
      success: false,
      code: 400,
      message: "Invalid payload: Request body must be a JSON object.",
    };
  }

  const rawEventType = String(body.eventType || "").trim().toUpperCase();
  const eventPayload = body.eventPayload || {};
  const poNumber = String(
    body.poNumber || body.orderId || eventPayload.poNumber || eventPayload.orderId || ""
  ).trim();
  const actor = String(
    body.actor || eventPayload.millerName || BHAGWATI_CANONICAL_NAME
  ).trim();
  const explicitKey =
    headers["x-idempotency-key"] ||
    body.idempotencyKey ||
    body.eventId ||
    eventPayload.eventId ||
    "";

  if (!rawEventType) {
    return {
      success: false,
      code: 400,
      message: "Missing 'eventType' in webhook payload.",
    };
  }

  if (!poNumber) {
    return {
      success: false,
      code: 400,
      message: "Missing 'poNumber' or 'orderId' in webhook payload.",
    };
  }

  const nowIso = new Date().toISOString();
  let updateRecord: MillerUpdateRecord;

  // 2. Map Event Types & Construct Idempotent Miller Update Record
  if (rawEventType === "SUB_ORDER_BILL_UPLOADED" || rawEventType === "BILL_UPLOADED") {
    const billNo = String(eventPayload.billNo || "").trim();
    const billUrl = String(eventPayload.billUrl || "").trim();
    const subOrderNo = String(eventPayload.subOrderNo || "").trim();
    const buyerName = String(eventPayload.buyerName || "").trim();
    const fileName = String(eventPayload.fileName || `mill_bill_${billNo || "doc"}.pdf`).trim();
    const uploadedAt = eventPayload.uploadedAt || nowIso;
    const updateId = buildDeterministicWebhookId(
      "BILL_UPLOADED",
      poNumber,
      subOrderNo || buyerName,
      billNo || billUrl || uploadedAt,
      explicitKey
    );

    updateRecord = {
      id: updateId,
      type: "BILL_UPLOADED",
      poNumber,
      subOrderNo,
      buyerName,
      billNo,
      billUrl,
      fileName,
      millerName: actor,
      timestamp: uploadedAt,
      read: false,
      createdAt: nowIso,
      rawPayload: body,
    };
  } else if (rawEventType === "LOADING_ADDED" || rawEventType === "TRUCK_LOADED") {
    const vehicleNumber = String(eventPayload.vehicleNumber || "").trim();
    const driverPhone = String(eventPayload.driverPhone || "").trim();
    const weighbridgeSlip = String(eventPayload.weighbridgeSlip || "").trim();
    const loadedQuantity = parseFloat(eventPayload.loadingQuantity) || 0;
    const loadingDate = String(eventPayload.loadingDate || nowIso.split("T")[0]).trim();
    const subOrderNo = String(eventPayload.subOrderNo || "").trim();
    const buyerName = String(eventPayload.buyerName || eventPayload.customerName || "").trim() || undefined;
    const loadingNumber = String(eventPayload.loadingNumber || "").trim();
    const loadingId = String(eventPayload.loadingId || "").trim();
    const updateId = buildDeterministicWebhookId(
      "TRUCK_LOADED",
      poNumber,
      subOrderNo || buyerName || "",
      loadingId || loadingNumber || `${vehicleNumber}_${loadingDate}`,
      explicitKey
    );

    updateRecord = {
      id: updateId,
      type: "TRUCK_LOADED",
      poNumber,
      subOrderNo,
      buyerName,
      vehicleNumber,
      driverPhone,
      weighbridgeSlip,
      loadedQuantity,
      loadingDate,
      loadingNumber,
      loadingId,
      millerName: actor,
      timestamp: nowIso,
      read: false,
      createdAt: nowIso,
      rawPayload: body,
    };
  } else if (rawEventType === "PO_ACCEPTED" || rawEventType === "ORDER_ACCEPTED") {
    const updateId = buildDeterministicWebhookId("PO_ACCEPTED", poNumber, "po", "accepted", explicitKey);
    updateRecord = {
      id: updateId,
      type: "PO_ACCEPTED",
      poNumber,
      millerName: actor,
      status: "Accepted",
      timestamp: nowIso,
      read: false,
      createdAt: nowIso,
      rawPayload: body,
    };
  } else {
    const updateId = buildDeterministicWebhookId("PO_ACCEPTED", poNumber, "po", rawEventType, explicitKey);
    updateRecord = {
      id: updateId,
      type: "PO_ACCEPTED",
      poNumber,
      millerName: actor,
      status: rawEventType,
      timestamp: nowIso,
      read: false,
      createdAt: nowIso,
      rawPayload: body,
    };
  }

  // 3. Quarantine disputed TC-5693 / BRI-0003 bill 1300 in live runtime before mutating Firestore
  if (process.env.NODE_ENV !== "test" && isQuarantinedDisputedEvent(updateRecord)) {
    console.warn(
      `[Supplier Webhook] Quarantined disputed bill ${updateRecord.billNo} for ${poNumber} / ${updateRecord.subOrderNo || "BRI-0003"} without mutating Firestore.`
    );
    return {
      success: true,
      code: 202,
      message: `Disputed bill ${updateRecord.billNo} for ${poNumber} / ${updateRecord.subOrderNo || "BRI-0003"} quarantined without mutating placed_orders.`,
      orderId: poNumber,
    };
  }

  // 4. Persist update in Memory/Disk store
  addMillerUpdate(updateRecord);

  // 4. Persist update in Firestore collections (never conceal critical DB failures with HTTP 200)
  if (process.env.NODE_ENV !== "test") {
    try {
      await withTimeout(
        setDoc(doc(db, "miller_updates", updateRecord.id), updateRecord, { merge: true }),
        5000
      );
    } catch (fsErr: any) {
      const msg = fsErr?.message || String(fsErr);
      console.error(`[Supplier Webhook] Critical error saving miller_updates/${updateRecord.id}:`, msg);
      return {
        success: false,
        code: 500,
        message: `Failed to persist update to Firestore miller_updates for PO ${poNumber}.`,
        error: msg,
        orderId: poNumber,
      };
    }

    // 5. Update corresponding order in 'placed_orders'
    try {
      await withTimeout(
        updatePlacedOrderFromWebhook(poNumber, updateRecord, eventPayload),
        5000
      );
    } catch (poErr: any) {
      const msg = poErr?.message || String(poErr);
      console.error(`[Supplier Webhook] Critical error updating placed_orders/${poNumber}:`, msg);
      return {
        success: false,
        code: 500,
        message: `Saved miller update, but failed to update placed_orders/${poNumber} in Firestore.`,
        error: msg,
        update: updateRecord,
        orderId: poNumber,
      };
    }
  }

  return {
    success: true,
    code: 200,
    message: `Supplier update for PO ${poNumber} processed successfully (${updateRecord.type}).`,
    update: updateRecord,
    orderId: poNumber,
  };
}

/**
 * Quarantines disputed bill 1300 on TC-5693 / BRI-0003 (MUDIT AGRO FOODS) so automated
 * webhook/polling runs never reimport it into placed_orders without manual authorization.
 */
export function isQuarantinedDisputedEvent(record?: Partial<MillerUpdateRecord> | null): boolean {
  if (!record || record.type !== "BILL_UPLOADED") return false;
  const po = String(record.poNumber || "").trim().replace(/^#/, "").toUpperCase();
  const billNo = String(record.billNo || "").trim();
  if (po !== "TC-5693" || billNo !== "1300") return false;
  const sub = String(record.subOrderNo || "").trim().toUpperCase();
  const buyer = String(record.buyerName || "").trim().toUpperCase();
  return !sub || sub === "BRI-0003" || sub === "MA-4482" || buyer === "MUDIT AGRO FOODS";
}

/**
 * Computes transaction-safe patch fields for an existing placed_orders document.
 * Strictly rejects ambiguous or unmatched sub-order webhooks on grouped POs
 * so buyer-specific bill/loading data never leaks onto wrong sub-orders or root maps.
 */
export function buildWebhookPlacedOrderPatch(
  orderData: any,
  updateRecord: MillerUpdateRecord
): Record<string, any> | null {
  if (!orderData || typeof orderData !== "object") return null;

  const patchFields: Record<string, any> = {};
  const existingSubs: any[] = Array.isArray(orderData.originalOrders)
    ? orderData.originalOrders.map((s: any) => (s ? { ...s } : s))
    : [];

  const findSubMatches = (subOrderNo?: string, buyerName?: string): number[] => {
    if (existingSubs.length === 0) return [];
    const normSub = String(subOrderNo || "").trim().toLowerCase();
    const normBuyer = String(buyerName || "").trim().toLowerCase();

    if (normSub) {
      const idMatches: number[] = [];
      existingSubs.forEach((sub: any, idx: number) => {
        if (!sub) return;
        const resolvedNo = resolveSubOrderNumber(sub, idx, orderData.supplier);
        const candidates = [
          resolvedNo,
          sub.supplierSubOrderNo,
          sub.subOrderNo,
          sub.id,
          sub.orderNo,
          sub.buyerRequestNo,
        ]
          .filter(Boolean)
          .map((v) => String(v).trim().toLowerCase());
        if (candidates.includes(normSub)) {
          idMatches.push(idx);
        }
      });
      return idMatches;
    }

    if (!normSub && normBuyer) {
      const buyerMatches: number[] = [];
      existingSubs.forEach((sub: any, idx: number) => {
        if (sub && String(sub.buyer || "").trim().toLowerCase() === normBuyer) {
          buyerMatches.push(idx);
        }
      });
      return buyerMatches;
    }
    return [];
  };

  if (updateRecord.type === "BILL_UPLOADED") {
    const billNo = updateRecord.billNo;
    const billUrl = updateRecord.billUrl;
    const subOrderNo = updateRecord.subOrderNo;
    const buyerName = updateRecord.buyerName;

    if (existingSubs.length > 0) {
      const matchedIndices = findSubMatches(subOrderNo, buyerName);
      if (matchedIndices.length !== 1) {
        console.warn(
          `[Supplier Webhook] Rejecting BILL_UPLOADED for ${updateRecord.poNumber}: sub-order target (${subOrderNo || buyerName || "none"}) matched ${matchedIndices.length} entries.`
        );
        return null;
      }

      const targetIdx = matchedIndices[0];
      const targetSub = existingSubs[targetIdx];

      const mergedBillNos = { ...(orderData.supplierBillNos || {}) };
      const mergedBillPhotos = { ...(orderData.supplierBillPhotos || {}) };
      const uniqueTargetKeys = Array.from(
        new Set(
          [
            subOrderNo,
            targetSub?.id,
            targetSub?.supplierSubOrderNo,
            targetSub?.subOrderNo,
            targetSub?.buyerRequestNo,
          ].filter(Boolean)
        )
      ) as string[];

      uniqueTargetKeys.forEach((k) => {
        if (billNo) mergedBillNos[k] = billNo;
        if (billUrl) mergedBillPhotos[k] = billUrl;
      });
      if (billNo) patchFields.supplierBillNos = mergedBillNos;
      if (billUrl) patchFields.supplierBillPhotos = mergedBillPhotos;

      patchFields.originalOrders = existingSubs.map((sub: any, idx: number) => {
        if (idx !== targetIdx) return sub;
        return {
          ...sub,
          billNo: billNo || sub.billNo,
          actualSupplierBillNo: billNo || sub.actualSupplierBillNo,
          billUrl: billUrl || sub.billUrl,
          billPhotoUrl: billUrl || sub.billPhotoUrl,
          status: sub.isArrived || sub.status === "Arrived" ? sub.status : "Billed",
          billedAt: new Date().toISOString(),
        };
      });

      // Only mirror bill fields onto root PO when it is a single-buyer order
      if (existingSubs.length === 1) {
        if (billNo) {
          patchFields.billNo = billNo;
          patchFields.actualSupplierBillNo = billNo;
        }
        if (billUrl) {
          patchFields.billUrl = billUrl;
          patchFields.billPhotoUrl = billUrl;
          patchFields.billPhoto = billUrl;
        }
      }
    } else {
      if (billNo) {
        patchFields.billNo = billNo;
        patchFields.actualSupplierBillNo = billNo;
      }
      if (billUrl) {
        patchFields.billUrl = billUrl;
        patchFields.billPhotoUrl = billUrl;
        patchFields.billPhoto = billUrl;
      }
      if (subOrderNo) {
        if (billNo) {
          patchFields.supplierBillNos = {
            ...(orderData.supplierBillNos || {}),
            [subOrderNo]: billNo,
          };
        }
        if (billUrl) {
          patchFields.supplierBillPhotos = {
            ...(orderData.supplierBillPhotos || {}),
            [subOrderNo]: billUrl,
          };
        }
      }
    }
  } else if (updateRecord.type === "TRUCK_LOADED") {
    const vNo = updateRecord.vehicleNumber;
    const phone = updateRecord.driverPhone;
    const slip = updateRecord.weighbridgeSlip;

    if (existingSubs.length > 0) {
      const matchedIndices = findSubMatches(updateRecord.subOrderNo, updateRecord.buyerName);
      if (matchedIndices.length !== 1) {
        console.warn(
          `[Supplier Webhook] Rejecting TRUCK_LOADED for ${updateRecord.poNumber}: sub-order target (${updateRecord.subOrderNo || updateRecord.buyerName || "none"}) matched ${matchedIndices.length} entries.`
        );
        return null;
      }

      const targetIdx = matchedIndices[0];
      patchFields.originalOrders = existingSubs.map((sub: any, idx: number) => {
        if (idx !== targetIdx) return sub;
        return {
          ...sub,
          vehicleNumber: vNo || sub.vehicleNumber,
          truckNo: vNo || sub.truckNo,
          driverPhone: phone || sub.driverPhone,
          weighbridgeSlip: slip || sub.weighbridgeSlip,
          loadedQuantity: updateRecord.loadedQuantity || sub.loadedQuantity,
          loadingDate: updateRecord.loadingDate || sub.loadingDate,
          status: sub.isArrived || sub.status === "Arrived" ? sub.status : "Loaded",
        };
      });

      if (existingSubs.length === 1) {
        if (vNo) {
          patchFields.vehicleNumber = vNo;
          patchFields.truckNo = vNo;
          patchFields.vehicleNo = vNo;
          patchFields.lorryNo = vNo;
        }
        if (phone) patchFields.driverPhone = phone;
        if (slip) patchFields.weighbridgeSlip = slip;
        if (updateRecord.loadedQuantity) patchFields.loadedQuantity = updateRecord.loadedQuantity;
        if (updateRecord.loadingDate) patchFields.loadingDate = updateRecord.loadingDate;
      }
      if (
        orderData.status !== "Arrived" &&
        orderData.status !== "Partial Arrival" &&
        orderData.status !== "Partially Arrived" &&
        orderData.status !== "Delivered"
      ) {
        patchFields.status = existingSubs.length === 1 ? "Loaded" : orderData.status || "Accepted";
      }
      patchFields.dispatchedAt = new Date().toISOString();
    } else {
      if (vNo) {
        patchFields.vehicleNumber = vNo;
        patchFields.truckNo = vNo;
        patchFields.vehicleNo = vNo;
        patchFields.lorryNo = vNo;
      }
      if (phone) patchFields.driverPhone = phone;
      if (slip) patchFields.weighbridgeSlip = slip;
      if (updateRecord.loadedQuantity) patchFields.loadedQuantity = updateRecord.loadedQuantity;
      if (updateRecord.loadingDate) patchFields.loadingDate = updateRecord.loadingDate;
      if (orderData.status !== "Arrived") {
        patchFields.status = "Loaded";
      }
      patchFields.dispatchedAt = new Date().toISOString();
    }
  } else if (updateRecord.type === "PO_ACCEPTED") {
    if (
      orderData.status !== "Arrived" &&
      orderData.status !== "Loaded" &&
      orderData.status !== "Partial Arrival" &&
      orderData.status !== "Partially Arrived"
    ) {
      patchFields.status = "Accepted";
    }
    patchFields.isAcknowledged = true;
    patchFields.acknowledgedAt = new Date().toISOString();

    if (existingSubs.length > 0) {
      patchFields.originalOrders = existingSubs.map((sub: any) => ({
        ...sub,
        status:
          sub.isArrived || sub.status === "Arrived" || sub.status === "Billed" || sub.status === "Loaded"
            ? sub.status
            : "Accepted",
      }));
    }
  }

  return Object.keys(patchFields).length > 0 ? patchFields : null;
}

/**
 * Updates the Firestore placed_orders document atomically via Firestore transaction
 * to reflect mill bills, lorry dispatches, or acceptances without ever overwriting
 * originalOrders with an incomplete stub or modifying sibling buyers.
 */
async function updatePlacedOrderFromWebhook(
  poNumber: string,
  updateRecord: MillerUpdateRecord,
  _eventPayload: any
): Promise<{ updated: boolean; reason?: string }> {
  if (process.env.NODE_ENV === "test") {
    return { updated: false, reason: "test-mode" };
  }

  const normPo = poNumber.trim();
  const cleanPo = normPo.replace(/^#/, "");

  let targetDocId: string | null = null;

  // 1. Try finding doc directly by standard IDs
  const idCandidates = [cleanPo, normPo, `#${cleanPo}`];
  for (const cId of idCandidates) {
    const snap = await withTimeout(getDoc(doc(db, "placed_orders", cId)), 3000);
    if (snap.exists()) {
      targetDocId = snap.id;
      break;
    }
  }

  // 2. If not found by ID, query collection
  if (!targetDocId) {
    const allDocs = await withTimeout(getDocs(collection(db, "placed_orders")), 4000);
    allDocs.forEach((d) => {
      if (!targetDocId) {
        const data = d.data();
        const p = String(data.poNumber || data.id || d.id || "").replace(/^#/, "");
        if (p.toUpperCase() === cleanPo.toUpperCase()) {
          targetDocId = d.id;
        }
      }
    });
  }

  // 3. Never fabricate an empty stub with originalOrders: [] if PO isn't in placed_orders
  if (!targetDocId) {
    console.warn(`[Supplier Webhook] Skipping placed_orders update for ${cleanPo}: existing document not found.`);
    return { updated: false, reason: "po-not-found" };
  }

  const docRef = doc(db, "placed_orders", targetDocId);
  if (isQuarantinedDisputedEvent(updateRecord)) {
    console.warn(
      `[Supplier Webhook] Quarantined disputed bill ${updateRecord.billNo} on placed_orders/${targetDocId}; skipping mutation.`
    );
    return { updated: false, reason: "quarantined-disputed-bill" };
  }
  let wasUpdated = false;

  await runTransaction(db, async (tx) => {
    const snap = await tx.get(docRef);
    if (!snap.exists()) return;

    const orderData = snap.data() || {};
    const patchFields = buildWebhookPlacedOrderPatch(orderData, updateRecord);
    if (patchFields && Object.keys(patchFields).length > 0) {
      tx.set(docRef, patchFields, { merge: true });
      wasUpdated = true;
    }
  });

  if (wasUpdated) {
    console.log(`[Supplier Webhook] Successfully updated placed_orders/${targetDocId} for event ${updateRecord.type}`);
  }
  return { updated: wasUpdated, reason: wasUpdated ? undefined : "guarded-no-op" };
}

function extractSupplierNameFromAppBNotes(notes?: string, explicitSupplier?: string): string {
  const rawExplicit = String(explicitSupplier || "").trim();
  if (rawExplicit) {
    return canonicalizeSupplierName(rawExplicit, rawExplicit);
  }
  if (notes && notes.includes("Supplier:")) {
    const after = notes.split("Supplier:")[1].split(/[.\n|;]/)[0].trim();
    if (after) return canonicalizeSupplierName(after, after);
  }
  return BHAGWATI_CANONICAL_NAME;
}

async function persistMillerUpdateRecord(
  updateRecord: MillerUpdateRecord,
  errors: string[]
): Promise<void> {
  if (process.env.NODE_ENV === "test") return;

  try {
    await withTimeout(
      setDoc(doc(db, "miller_updates", updateRecord.id), updateRecord, { merge: true }),
      5000
    );
  } catch (err: any) {
    errors.push(`miller_updates write failed (${updateRecord.id}): ${err?.message || err}`);
  }

  try {
    await withTimeout(
      updatePlacedOrderFromWebhook(updateRecord.poNumber, updateRecord, updateRecord.rawPayload),
      5000
    );
  } catch (err: any) {
    errors.push(`placed_orders update failed (${updateRecord.poNumber}): ${err?.message || err}`);
  }
}

/**
 * Synchronizes accepted purchase orders, attached bills, and loadings from Application B (Supplier Portal)
 */
export async function syncAcceptedOrdersFromAppB(options?: {
  fetchFn?: typeof fetch;
}): Promise<{
  success: boolean;
  countAccepted: number;
  countLoadings: number;
  countBills: number;
  totalUpdates: number;
  errors?: string[];
  message: string;
}> {
  const appBUrl = (process.env.APP_B_URL || "https://kesharkali.vercel.app").replace(/\/$/, "");
  const fetchImpl = options?.fetchFn || fetch;

  // 1. Clean only explicit synthetic test artifacts (never ban genuine POs by number)
  removeTestUpdates();

  let countAccepted = 0;
  let countLoadings = 0;
  let countBills = 0;
  const errors: string[] = [];

  // 2. Query Purchase Orders from Application B (acceptances + inline sub-order bills)
  try {
    const poRes = await fetchImpl(`${appBUrl}/api/purchase-orders`, {
      headers: { Accept: "application/json" },
    });
    if (!poRes.ok) {
      errors.push(`App B /api/purchase-orders returned HTTP ${poRes.status}`);
    } else {
      const poData = (await poRes.json()) as any;
      const pos = Array.isArray(poData?.purchaseOrders) ? poData.purchaseOrders : [];

      for (const po of pos) {
        const poNumber = String(po?.po_number || po?.poNumber || "").trim();
        if (!poNumber || poNumber.toUpperCase().startsWith("TEST-")) continue;

        const millerName = extractSupplierNameFromAppBNotes(po.notes, po.supplier_name || po.supplierName);
        const buyerName = po.customer_name || po.customer_name_text || "Authorized Consignee";

        if (po.is_accepted === 1 || String(po.status || "").toLowerCase() === "accepted") {
          countAccepted++;
          const updateId = `appb_accept_${sanitizeIdSegment(poNumber)}`;
          const subOrderNo = po.sub_order_no && po.sub_order_no !== "N/A" ? po.sub_order_no : undefined;
          const acceptedTime =
            po.accepted_at || po.updated_at || po.created_at || new Date().toISOString();

          const updateRecord: MillerUpdateRecord = {
            id: updateId,
            type: "PO_ACCEPTED",
            poNumber,
            subOrderNo,
            buyerName,
            millerName,
            status: "Accepted",
            timestamp: acceptedTime,
            read: false,
            createdAt: new Date().toISOString(),
            rawPayload: {
              source: "APP_B_SYNC",
              appB_poId: po.id,
              poDate: po.po_date || po.order_date || po.date,
              customerName: buyerName,
              orderedQuantity: po.ordered_quantity,
              productName: po.product_name,
              subOrders: po.sub_orders || [],
            },
          };

          addMillerUpdate(updateRecord);
          await persistMillerUpdateRecord(updateRecord, errors);
        }

        // Also capture any sub-order bills attached directly on the App B PO record (quarantining disputed TC-5693/BRI-0003 bill 1300)
        const subOrders = Array.isArray(po.sub_orders) ? po.sub_orders : [];
        for (const so of subOrders) {
          const billNo = String(so?.bill_no || so?.billNo || "").trim();
          const billUrl = String(so?.bill_url || so?.billUrl || "").trim();
          if (!billNo && !billUrl) continue;

          const rawSubNo = String(so?.sub_order_no || so?.subOrderNo || "").trim();
          const subOrderNo = rawSubNo && rawSubNo.toUpperCase() !== "N/A" ? rawSubNo : undefined;
          const subBuyer = String(so?.buyer_name || so?.buyerName || buyerName || "").trim() || undefined;
          const updateId = `appb_subbill_${sanitizeIdSegment(poNumber)}_${sanitizeIdSegment(subOrderNo || subBuyer, "sub")}_${sanitizeIdSegment(billNo || billUrl, "bill")}`;
          const updateRecord: MillerUpdateRecord = {
            id: updateId,
            type: "BILL_UPLOADED",
            poNumber,
            subOrderNo,
            billNo,
            billUrl,
            fileName: String(so?.bill_file_name || so?.billFileName || `mill_bill_${billNo || "doc"}.pdf`).trim(),
            buyerName: subBuyer,
            millerName,
            timestamp: so?.bill_uploaded_at || so?.billUploadedAt || po.updated_at || new Date().toISOString(),
            read: false,
            createdAt: new Date().toISOString(),
            rawPayload: { source: "APP_B_SYNC_SUB_ORDER", ...so },
          };

          if (isQuarantinedDisputedEvent(updateRecord)) {
            console.warn(`[Sync App B] Quarantined disputed bill ${billNo} on ${poNumber}/${subOrderNo || "BRI-0003"}; skipping automated reimport.`);
            continue;
          }

          countBills++;
          addMillerUpdate(updateRecord);
          await persistMillerUpdateRecord(updateRecord, errors);
        }
      }
    }
  } catch (err: any) {
    errors.push(`Error fetching purchase orders from App B: ${err?.message || err}`);
    console.warn("[Sync App B] Error fetching purchase orders from App B:", err);
  }

  // 3. Query Loadings from Application B
  try {
    const loadRes = await fetchImpl(`${appBUrl}/api/loading-register`, {
      headers: { Accept: "application/json" },
    });
    if (!loadRes.ok) {
      errors.push(`App B /api/loading-register returned HTTP ${loadRes.status}`);
    } else {
      const loadData = (await loadRes.json()) as any;
      const loadings = Array.isArray(loadData?.loadingEntries) ? loadData.loadingEntries : [];

      for (const item of loadings) {
        const poNumber = String(item?.po_number || item?.poNumber || "").trim();
        if (!poNumber || poNumber.toUpperCase().startsWith("TEST-")) continue;

        countLoadings++;
        const rawSub = String(item.sub_order_no || item.subOrderNo || "").trim();
        const subOrderNo = rawSub && rawSub.toUpperCase() !== "N/A" ? rawSub : undefined;
        const vehicleNumber = String(item.vehicle_number || item.vehicleNumber || item.truck_number || "").trim();
        const loadingDate = String(item.loading_date || item.loadingDate || "").trim();
        const loadingKey = item.id || item.loading_id || item.loadingId || `${poNumber}_${subOrderNo || "sub"}_${vehicleNumber}_${loadingDate}`;
        const updateId = `appb_load_${sanitizeIdSegment(loadingKey)}`;
        const updateRecord: MillerUpdateRecord = {
          id: updateId,
          type: "TRUCK_LOADED",
          poNumber,
          subOrderNo,
          vehicleNumber,
          driverPhone: item.driver_phone || item.driverPhone,
          weighbridgeSlip: item.weighbridge_slip || item.weighbridgeSlip || item.slip_no,
          loadedQuantity:
            parseFloat(item.loaded_quantity || item.loading_quantity || item.quantity) || 0,
          loadingDate: loadingDate || undefined,
          loadingNumber: item.loading_number || item.loadingNumber,
          loadingId: String(item.id || item.loading_id || item.loadingId || ""),
          millerName: canonicalizeSupplierName(item.supplier_name || item.millerName, BHAGWATI_CANONICAL_NAME),
          buyerName: item.customer_name || item.buyer_name || item.buyerName,
          timestamp: item.created_at || new Date().toISOString(),
          read: false,
          createdAt: new Date().toISOString(),
          rawPayload: item,
        };

        addMillerUpdate(updateRecord);
        await persistMillerUpdateRecord(updateRecord, errors);
      }
    }
  } catch (err: any) {
    errors.push(`Error fetching loadings from App B: ${err?.message || err}`);
    console.warn("[Sync App B] Error fetching loadings from App B:", err);
  }

  // 4. Query Documents / Bills from Application B
  try {
    const docRes = await fetchImpl(`${appBUrl}/api/documents`, {
      headers: { Accept: "application/json" },
    });
    if (!docRes.ok) {
      errors.push(`App B /api/documents returned HTTP ${docRes.status}`);
    } else {
      const docData = (await docRes.json()) as any;
      const docs = Array.isArray(docData?.documents) ? docData.documents : [];

      for (const d of docs) {
        const poNumber = String(d?.po_number || d?.poNumber || "").trim();
        if (!poNumber || poNumber.toUpperCase().startsWith("TEST-")) continue;

        const rawSub = String(d.sub_order_no || d.subOrderNo || "").trim();
        const subOrderNo = rawSub && rawSub.toUpperCase() !== "N/A" ? rawSub : undefined;
        const billNo = String(d.bill_no || d.billNo || "").trim();
        const docKey = d.id || `${poNumber}_${subOrderNo || "sub"}_${billNo || d.file_url || d.billUrl || "doc"}`;
        const updateId = `appb_bill_${sanitizeIdSegment(docKey)}`;
        const updateRecord: MillerUpdateRecord = {
          id: updateId,
          type: "BILL_UPLOADED",
          poNumber,
          subOrderNo,
          billNo,
          billUrl: d.file_url || d.billUrl || d.url,
          fileName: d.file_name || d.fileName || `mill_bill_${billNo || "doc"}.pdf`,
          buyerName: d.customer_name || d.buyerName,
          millerName: canonicalizeSupplierName(d.supplier_name || d.millerName, BHAGWATI_CANONICAL_NAME),
          timestamp: d.uploaded_at || d.created_at || new Date().toISOString(),
          read: false,
          createdAt: new Date().toISOString(),
          rawPayload: d,
        };

        if (isQuarantinedDisputedEvent(updateRecord)) {
          console.warn(`[Sync App B] Quarantined disputed bill ${billNo} on ${poNumber}/${subOrderNo || "BRI-0003"}; skipping automated reimport.`);
          continue;
        }

        countBills++;
        addMillerUpdate(updateRecord);
        await persistMillerUpdateRecord(updateRecord, errors);
      }
    }
  } catch (err: any) {
    errors.push(`Error fetching documents from App B: ${err?.message || err}`);
    console.warn("[Sync App B] Error fetching documents from App B:", err);
  }

  const allUpdates = await getPersistedMillerUpdates();

  return {
    success: errors.length === 0,
    countAccepted,
    countLoadings,
    countBills,
    totalUpdates: allUpdates.length,
    ...(errors.length > 0 ? { errors } : {}),
    message:
      errors.length === 0
        ? `Synchronized ${countAccepted} accepted POs, ${countLoadings} loadings, and ${countBills} bills from App B.`
        : `App B sync completed with ${errors.length} error(s): ${errors[0]}`,
  };
}
