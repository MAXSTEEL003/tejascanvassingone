import { isPreviewEnvironment } from '../src/utils/previewIsolation.js';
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
  MillerUpdateRecord,
  MillerUpdateType,
} from "./millerUpdatesStore.js";
import { resolveSubOrderNumber } from "./orderNumbering.js";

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
  const sharedSecret = (process.env.INTEGRATION_SHARED_SECRET || "").trim();
  if (!sharedSecret) {
    return { valid: false, code: 503, error: "Supplier webhook is not configured." };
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
    const epoch = Number(timestamp);
    const issued = epoch < 1e12 ? epoch * 1000 : epoch;
    if (!Number.isFinite(issued) || Math.abs(Date.now() - issued) > 15 * 60 * 1000) {
      return { valid: false, code: 401, error: "Invalid or stale supplier timestamp." };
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
  if (!timestamp && rawStr) {
    candidateBuffers.push(Buffer.from(rawStr, "utf8"));
  }
  if (!timestamp && bodyObj) {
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
    body.actor || eventPayload.millerName || "Bhagwathi Rice and Agro Industries"
  ).trim();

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

  const updateId = `upd_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
  const nowIso = new Date().toISOString();

  let updateRecord: MillerUpdateRecord;

  // 2. Map Event Types & Construct Miller Update Record
  if (rawEventType === "SUB_ORDER_BILL_UPLOADED" || rawEventType === "BILL_UPLOADED") {
    const billNo = String(eventPayload.billNo || "").trim();
    const billUrl = String(eventPayload.billUrl || "").trim();
    const subOrderNo = String(eventPayload.subOrderNo || "").trim();
    const buyerName = String(eventPayload.buyerName || "").trim();
    const fileName = String(eventPayload.fileName || `mill_bill_${billNo || "doc"}.pdf`).trim();
    const uploadedAt = eventPayload.uploadedAt || nowIso;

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
      loadingNumber: String(eventPayload.loadingNumber || "").trim(),
      loadingId: String(eventPayload.loadingId || "").trim(),
      millerName: actor,
      timestamp: nowIso,
      read: false,
      createdAt: nowIso,
      rawPayload: body,
    };
  } else if (rawEventType === "PO_ACCEPTED" || rawEventType === "ORDER_ACCEPTED") {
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
    // Generic supplier update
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

  // 3. Persist update in Memory/Disk store
  addMillerUpdate(updateRecord);

  // 4. Persist update in Firestore collection 'miller_updates' (skip during automated tests)
  if (process.env.NODE_ENV !== "test") {
    try {
      await withTimeout(
        setDoc(doc(db, "miller_updates", updateRecord.id), updateRecord, { merge: true }),
        1200
      );
    } catch (fsErr: any) {
      console.warn(`[Supplier Webhook] Non-critical error saving to firestore miller_updates:`, fsErr?.message || fsErr);
    }

    // 5. Update corresponding order in 'placed_orders'
    try {
      await withTimeout(
        updatePlacedOrderFromWebhook(poNumber, updateRecord, eventPayload),
        2500
      );
    } catch (poErr: any) {
      console.warn(`[Supplier Webhook] Non-critical error updating placed_orders document ${poNumber}:`, poErr?.message || poErr);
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
) {
  if (process.env.NODE_ENV === "test") {
    return;
  }

  const normPo = poNumber.trim();
  const cleanPo = normPo.replace(/^#/, "");

  let targetDocId: string | null = null;

  // 1. Try finding doc directly by standard IDs
  const idCandidates = [cleanPo, normPo, `#${cleanPo}`];
  for (const cId of idCandidates) {
    try {
      const snap = await withTimeout(getDoc(doc(db, "placed_orders", cId)), 1500);
      if (snap.exists()) {
        targetDocId = snap.id;
        break;
      }
    } catch {}
  }

  // 2. If not found by ID, query collection
  if (!targetDocId) {
    try {
      const allDocs = await withTimeout(getDocs(collection(db, "placed_orders")), 1800);
      allDocs.forEach((d) => {
        if (!targetDocId) {
          const data = d.data();
          const p = String(data.poNumber || data.id || d.id || "").replace(/^#/, "");
          if (p.toUpperCase() === cleanPo.toUpperCase()) {
            targetDocId = d.id;
          }
        }
      });
    } catch {}
  }

  // 3. Never fabricate an empty stub with originalOrders: [] if lookup failed or PO isn't in placed_orders
  if (!targetDocId) {
    console.warn(`[Supplier Webhook] Skipping placed_orders update for ${cleanPo}: existing document not found or lookup timed out.`);
    return;
  }

  const docRef = doc(db, "placed_orders", targetDocId);

  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(docRef);
      if (!snap.exists()) return;

      const orderData = snap.data() || {};
      const patchFields = buildWebhookPlacedOrderPatch(orderData, updateRecord);
      if (patchFields && Object.keys(patchFields).length > 0) {
        tx.set(docRef, patchFields, { merge: true });
      }
    });
    console.log(`[Supplier Webhook] Successfully updated placed_orders/${targetDocId} for event ${updateRecord.type}`);
  } catch (fsErr: any) {
    console.warn(`[Supplier Webhook] Non-critical notice writing placed_orders/${targetDocId}:`, fsErr?.message || fsErr);
  }
}

/**
 * Synchronizes accepted purchase orders, attached bills, and loadings from Application B (Supplier Portal)
 */
export async function syncAcceptedOrdersFromAppB(): Promise<{
  success: boolean;
  countAccepted: number;
  countLoadings: number;
  countBills: number;
  totalUpdates: number;
  message: string;
}> {
  if (isPreviewEnvironment()) return { success: false, countAccepted: 0, countLoadings: 0, countBills: 0, totalUpdates: 0, message: "Supplier sync disabled in Preview." };
  const appBUrl = (process.env.APP_B_URL || "https://kesharkali.vercel.app").replace(/\/$/, "");

  // 1. Remove any lingering test updates from the store
  removeTestUpdates();

  let countAccepted = 0;
  let countLoadings = 0;
  let countBills = 0;

  try {
    // 2. Query Purchase Orders from Application B
    const poRes = await fetch(`${appBUrl}/api/purchase-orders`, {
      headers: { Accept: "application/json" },
    });
    if (poRes.ok) {
      const poData = (await poRes.json()) as any;
      const pos = Array.isArray(poData?.purchaseOrders) ? poData.purchaseOrders : [];

      const syncPromises: Promise<any>[] = [];
      for (const po of pos) {
        const poNumber = String(po.po_number || "").trim();
        // Ignore test POs
        if (!poNumber || poNumber === "TC-5693" || poNumber.includes("5693")) continue;

        if (po.is_accepted === 1) {
          countAccepted++;
          const updateId = `appb_accept_${poNumber}`;
          const millerName =
            po.notes && po.notes.includes("Supplier:")
              ? po.notes.split("Supplier:")[1].trim()
              : "Bhagwathi Rice and Agro Industries";
          const buyerName = po.customer_name || po.customer_name_text || "Authorized Consignee";
          const subOrderNo = po.sub_order_no || undefined;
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

          // Persist update in Firestore collection 'miller_updates'
          setDoc(doc(db, "miller_updates", updateRecord.id), updateRecord, { merge: true }).catch(
            () => {}
          );

          // Update placed_orders in Firestore asynchronously
          syncPromises.push(
            withTimeout(updatePlacedOrderFromWebhook(poNumber, updateRecord, po), 800).catch(
              () => {}
            )
          );
        }
      }
      if (syncPromises.length > 0) {
        await Promise.allSettled(syncPromises);
      }
    }
  } catch (err) {
    console.warn("[Sync App B] Error fetching purchase orders from App B:", err);
  }

  // 3. Query Loadings from Application B
  try {
    const loadRes = await fetch(`${appBUrl}/api/loading-register`, {
      headers: { Accept: "application/json" },
    });
    if (loadRes.ok) {
      const loadData = (await loadRes.json()) as any;
      const loadings = Array.isArray(loadData?.loadingEntries) ? loadData.loadingEntries : [];

      for (const item of loadings) {
        const poNumber = String(item.po_number || item.poNumber || "").trim();
        if (!poNumber || poNumber === "TC-5693" || poNumber.includes("5693")) continue;

        countLoadings++;
        const updateId = `appb_load_${item.id || item.loading_id || item.loadingId || Date.now()}`;
        const updateRecord: MillerUpdateRecord = {
          id: updateId,
          type: "TRUCK_LOADED",
          poNumber,
          subOrderNo: item.sub_order_no || item.subOrderNo,
          vehicleNumber: item.vehicle_number || item.vehicleNumber || item.truck_number,
          driverPhone: item.driver_phone || item.driverPhone,
          weighbridgeSlip: item.weighbridge_slip || item.weighbridgeSlip || item.slip_no,
          loadedQuantity:
            parseFloat(item.loaded_quantity || item.loading_quantity || item.quantity) || 0,
          loadingDate: item.loading_date || item.loadingDate,
          loadingNumber: item.loading_number || item.loadingNumber,
          loadingId: String(item.id || item.loading_id || ""),
          millerName: item.supplier_name || "Bhagwathi Rice and Agro Industries",
          buyerName: item.customer_name || item.buyer_name,
          timestamp: item.created_at || new Date().toISOString(),
          read: false,
          createdAt: new Date().toISOString(),
          rawPayload: item,
        };

        addMillerUpdate(updateRecord);

        try {
          await withTimeout(updatePlacedOrderFromWebhook(poNumber, updateRecord, item), 1200);
        } catch {}
      }
    }
  } catch (err) {
    console.warn("[Sync App B] Error fetching loadings from App B:", err);
  }

  // 4. Query Documents / Bills from Application B
  try {
    const docRes = await fetch(`${appBUrl}/api/documents`, {
      headers: { Accept: "application/json" },
    });
    if (docRes.ok) {
      const docData = (await docRes.json()) as any;
      const docs = Array.isArray(docData?.documents) ? docData.documents : [];

      for (const d of docs) {
        const poNumber = String(d.po_number || d.poNumber || "").trim();
        if (!poNumber || poNumber === "TC-5693" || poNumber.includes("5693")) continue;

        countBills++;
        const updateId = `appb_bill_${d.id || d.bill_no || Date.now()}`;
        const updateRecord: MillerUpdateRecord = {
          id: updateId,
          type: "BILL_UPLOADED",
          poNumber,
          subOrderNo: d.sub_order_no || d.subOrderNo,
          billNo: d.bill_no || d.billNo,
          billUrl: d.file_url || d.billUrl || d.url,
          fileName: d.file_name || d.fileName || `mill_bill_${d.bill_no || "doc"}.pdf`,
          buyerName: d.customer_name || d.buyerName,
          millerName: d.supplier_name || "Bhagwathi Rice and Agro Industries",
          timestamp: d.uploaded_at || d.created_at || new Date().toISOString(),
          read: false,
          createdAt: new Date().toISOString(),
          rawPayload: d,
        };

        addMillerUpdate(updateRecord);

        try {
          await withTimeout(updatePlacedOrderFromWebhook(poNumber, updateRecord, d), 1200);
        } catch {}
      }
    }
  } catch (err) {
    console.warn("[Sync App B] Error fetching documents from App B:", err);
  }

  const allUpdates = getAllMillerUpdates();

  return {
    success: true,
    countAccepted,
    countLoadings,
    countBills,
    totalUpdates: allUpdates.length,
    message: `Synchronized ${countAccepted} accepted POs, ${countLoadings} loadings, and ${countBills} bills from App B.`,
  };
}
