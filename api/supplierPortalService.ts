import crypto from "crypto";
import { initializeApp, getApps, getApp } from "firebase/app";
import { getFirestore, doc, getDoc, getDocs, collection, setDoc, updateDoc } from "firebase/firestore";
import firebaseConfig from "./firebaseAppletConfig.js";
import {
  initSyncRecord,
  updateSyncRecord,
  getSyncRecord,
  getAllSyncRecords,
  setSyncRecord,
  SupplierPortalSyncRecord,
  PortalSyncStatus,
} from "./supplierPortalSyncStore.js";
import {
  resolveSubOrderNumber,
  resolveGroupedPoNumber,
  isBhagwatiSupplier,
  canonicalizeSupplierName,
} from "./orderNumbering.js";

// Initialize Firebase client for backend Firestore access
const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
const db = getFirestore(app);

/**
 * Standard date parser converting "9-Nov-2026", ISO dates, or Date objects to "YYYY-MM-DD"
 */
function toIsoDate(d: any): string {
  if (!d) return new Date().toISOString().split("T")[0];
  if (typeof d === "string") {
    // Already YYYY-MM-DD
    if (/^\d{4}-\d{2}-\d{2}$/.test(d.trim())) return d.trim();
    // Handles "9-Nov-2026" or "09-Nov-2026"
    const months: Record<string, string> = {
      Jan: "01", Feb: "02", Mar: "03", Apr: "04", May: "05", Jun: "06",
      Jul: "07", Aug: "08", Sep: "09", Oct: "10", Nov: "11", Dec: "12",
    };
    const parts = d.trim().split(/[-/ ]/);
    if (parts.length === 3) {
      const day = parts[0].padStart(2, "0");
      const monStr = parts[1].slice(0, 3);
      const mon = months[monStr] || (!isNaN(Number(monStr)) ? monStr.padStart(2, "0") : "11");
      const year = parts[2].length === 2 ? `20${parts[2]}` : parts[2];
      return `${year}-${mon}-${day}`;
    }
  }
  try {
    const dt = new Date(d);
    if (!isNaN(dt.getTime())) {
      return dt.toISOString().split("T")[0];
    }
  } catch {}
  return new Date().toISOString().split("T")[0];
}

/**
 * Maps Application A's Firestore placed_orders document to Application B's receiving contract
 */
export function buildSupplierPortalPayload(order: any): {
  payload: any;
  poNumber: string;
  idempotencyKey: string;
} {
  const poNumber = resolveGroupedPoNumber(order);
  const idempotencyKey = `SYNC_PO_${poNumber}_V1`;

  const rawSubOrders = Array.isArray(order.originalOrders) && order.originalOrders.length > 0
    ? order.originalOrders
    : [order];

  const subSupplierFallback = rawSubOrders
    .map((s: any) => String(s?.supplier || s?.seller || "").trim())
    .find(Boolean);
  const rawSupplierName = String(
    order.supplier || subSupplierFallback || (order.origin && order.origin !== "Consolidated Hub" ? order.origin : "") || ""
  ).trim();
  const supplierName = canonicalizeSupplierName(rawSupplierName, "Unknown Supplier");

  // 1. Map individual sub-orders
  const mappedSubOrders = rawSubOrders.map((so: any, idx: number) => {
    const qty = parseFloat(so.qty) || 0;
    const rate = parseFloat(so.rate) || 0;
    const amount = parseFloat(so.amount) || Math.round(qty * rate);
    const subOrderNo = resolveSubOrderNumber(so, idx, supplierName);

    return {
      subOrderNo,
      buyerName: String(so.buyer || order.buyer || "Authorized Buyer").trim(),
      productName: String(so.product || so.items?.replace(/\(\d+.*$/, "").trim() || order.product || "KESHAR KALI").trim().toUpperCase(),
      orderedQuantity: qty,
      rate,
      amount,
      deliveryLocation: String(so.unloadingPoint || so.destination || order.destination || "shop").trim(),
      status: so.status || "Approved",
      billNo: so.billNo || null,
    };
  });

  // 2. Aggregate distinct product varieties
  const productAggMap = new Map<string, { qty: number; totalAmt: number; rateSum: number; count: number }>();
  for (const so of mappedSubOrders) {
    const pName = so.productName;
    const existing = productAggMap.get(pName) || { qty: 0, totalAmt: 0, rateSum: 0, count: 0 };
    existing.qty += so.orderedQuantity;
    existing.totalAmt += so.amount;
    existing.rateSum += so.rate;
    existing.count += 1;
    productAggMap.set(pName, existing);
  }

  const products = Array.from(productAggMap.entries()).map(([name, data]) => ({
    name,
    quantity: Math.round(data.qty * 100) / 100,
    rate: data.qty > 0 ? Math.round(data.totalAmt / data.qty) : Math.round(data.rateSum / data.count),
    unit: "QTL",
    totalAmount: Math.round(data.totalAmt),
  }));

  const totalOrderedQuantity = mappedSubOrders.reduce((sum, s) => sum + s.orderedQuantity, 0);
  const totalOrderValue = mappedSubOrders.reduce((sum, s) => sum + s.amount, 0);

  // 3. Agreed rate calculation (only populate single agreedRate if accurate)
  const allSameRate = mappedSubOrders.length > 0 && mappedSubOrders.every(s => s.rate === mappedSubOrders[0].rate);
  const agreedRate = allSameRate ? mappedSubOrders[0].rate : (totalOrderedQuantity > 0 ? Math.round(totalOrderValue / totalOrderedQuantity) : 0);

  // 4. Customer Contact resolution
  let customerContact = "";
  if (Array.isArray(order.dispatchedBuyers) && order.dispatchedBuyers[0]?.phone) {
    customerContact = String(order.dispatchedBuyers[0].phone).trim();
  } else if (order.phone) {
    customerContact = String(order.phone).trim();
  } else if (rawSubOrders[0]?.phone) {
    customerContact = String(rawSubOrders[0].phone).trim();
  }
  if (customerContact && !customerContact.startsWith("+") && !customerContact.startsWith("91") && customerContact.length === 10) {
    customerContact = `+91${customerContact}`;
  } else if (customerContact && customerContact.startsWith("91") && !customerContact.startsWith("+")) {
    customerContact = `+${customerContact}`;
  }

  // 5. Expected Loading Date calculation (from loadingDays)
  let expectedLoadingDate: string | null = null;
  const maxLoadingDays = Math.max(0, ...rawSubOrders.map((so: any) => Number(so.loadingDays) || 0));
  if (maxLoadingDays > 0) {
    const baseDate = new Date(toIsoDate(order.date));
    baseDate.setDate(baseDate.getDate() + maxLoadingDays);
    expectedLoadingDate = baseDate.toISOString().split("T")[0];
  }

  // 6. Remarks / special instructions
  const remarksList = Array.from(new Set(
    rawSubOrders.map((so: any) => (so.remarks || "").trim()).filter(Boolean)
  ));
  if (order.remarks && String(order.remarks).trim() && !remarksList.includes(String(order.remarks).trim())) {
    remarksList.push(String(order.remarks).trim());
  }

  const payload = {
    poNumber,
    originalOrderId: poNumber,
    idempotencyKey,
    supplierName,
    customerName: String(order.buyer || (mappedSubOrders.length === 1 ? mappedSubOrders[0].buyerName : "Consolidated Merchants")).trim(),
    customerContact: customerContact || "+919448023088",
    deliveryLocation: String(order.destination || (mappedSubOrders.length === 1 ? mappedSubOrders[0].deliveryLocation : "Multiple Destinations")).trim(),
    totalOrderedQuantity: Math.round(totalOrderedQuantity * 100) / 100,
    agreedRate,
    totalOrderValue: Math.round(totalOrderValue),
    orderAcceptanceDate: toIsoDate(order.date),
    expectedLoadingDate,
    deliveryRequirements: "",
    specialInstructions: remarksList.join(" | ") || "",
    status: "New",
    products,
    subOrders: mappedSubOrders,
  };

  return { payload, poNumber, idempotencyKey };
}

/**
 * Reads a PO's sync record from in-memory store or Firestore (recovering cleanly across Vercel cold starts).
 */
export async function getPersistedSyncRecord(poNumber: string): Promise<SupplierPortalSyncRecord | undefined> {
  const normPo = String(poNumber || "").trim().replace(/^#/, "").toUpperCase();
  if (!normPo) return undefined;

  const local = getSyncRecord(normPo);
  if (process.env.NODE_ENV === "test") {
    return local;
  }

  try {
    const snap = await getDoc(doc(db, "supplier_portal_sync", normPo));
    if (snap.exists()) {
      const cloud = snap.data() as SupplierPortalSyncRecord;
      const cloudTs = new Date(cloud.lastUpdated || cloud.syncedAt || 0).getTime();
      const localTs = local ? new Date(local.lastUpdated || local.syncedAt || 0).getTime() : -1;
      if (!local || cloudTs >= localTs) {
        return setSyncRecord({ ...cloud, poNumber: normPo });
      }
    }
  } catch (err: any) {
    console.warn(`[Supplier Portal Sync] Firestore getSyncRecord notice for ${normPo}:`, err?.message || err);
  }
  return local;
}

/**
 * Lists all sync records merged across Firestore and local store.
 */
export async function getAllPersistedSyncRecords(): Promise<SupplierPortalSyncRecord[]> {
  const localRecords = getAllSyncRecords();
  if (process.env.NODE_ENV === "test") {
    return localRecords;
  }

  const merged = new Map<string, SupplierPortalSyncRecord>();
  for (const r of localRecords) {
    if (r?.poNumber) merged.set(r.poNumber.toUpperCase(), r);
  }

  try {
    const snap = await getDocs(collection(db, "supplier_portal_sync"));
    snap.forEach((d) => {
      const cloud = d.data() as SupplierPortalSyncRecord;
      const key = String(cloud?.poNumber || d.id || "").trim().toUpperCase();
      if (!key) return;
      const prev = merged.get(key);
      const cloudTs = new Date(cloud.lastUpdated || cloud.syncedAt || 0).getTime();
      const prevTs = prev ? new Date(prev.lastUpdated || prev.syncedAt || 0).getTime() : -1;
      if (!prev || cloudTs >= prevTs) {
        const normalized = setSyncRecord({ ...cloud, poNumber: key });
        merged.set(key, normalized);
      }
    });
  } catch (err: any) {
    console.warn("[Supplier Portal Sync] Firestore list sync records notice:", err?.message || err);
  }

  return Array.from(merged.values()).sort(
    (a, b) => new Date(b.lastUpdated || 0).getTime() - new Date(a.lastUpdated || 0).getTime()
  );
}

async function persistSyncOutcomeToFirestore(
  normPo: string,
  record: SupplierPortalSyncRecord,
  placedOrderPatch?: Record<string, any>
): Promise<string | null> {
  if (process.env.NODE_ENV === "test") return null;

  const errors: string[] = [];
  try {
    await setDoc(doc(db, "supplier_portal_sync", normPo), record, { merge: true });
  } catch (err: any) {
    errors.push(`supplier_portal_sync write failed: ${err?.message || err}`);
  }

  if (placedOrderPatch) {
    try {
      await updateDoc(doc(db, "placed_orders", normPo), placedOrderPatch);
    } catch (err: any) {
      errors.push(`placed_orders metadata write failed: ${err?.message || err}`);
    }
  }

  return errors.length > 0 ? errors.join("; ") : null;
}

/**
 * Outbound integration executor transmitting PO to Application B with HMAC-SHA256 authentication
 */
export async function syncPoToSupplierPortal(
  poNumber: string,
  options?: {
    isManualRetry?: boolean;
    orderDataOverride?: any;
    fetchFn?: typeof fetch;
  }
): Promise<{
  success: boolean;
  status: PortalSyncStatus;
  poNumber: string;
  portalPoId?: number | string | null;
  message?: string;
  error?: string;
  record?: SupplierPortalSyncRecord;
}> {
  const normPo = String(poNumber || "").trim().replace(/^#/, "").toUpperCase();
  if (!normPo) {
    return { success: false, status: "Rejected", poNumber: "", error: "Missing PO number" };
  }

  // 1. Check idempotency across memory + Firestore: if already synced and not a manual retry, return existing record
  const existingRecord = await getPersistedSyncRecord(normPo);
  if (existingRecord && existingRecord.status === "Synced" && !options?.isManualRetry) {
    return {
      success: true,
      status: "Synced",
      poNumber: normPo,
      portalPoId: existingRecord.portalPoId,
      message: "Order is already successfully synchronized with Keshar Kali Supplier Portal.",
      record: existingRecord,
    };
  }

  // 2. Load authentic persisted grouped PO from Firestore (Never trust unverified browser payload)
  let orderData: any = options?.orderDataOverride || null;
  let dbReadError: string | null = null;
  if (!orderData) {
    try {
      const snap = await getDoc(doc(db, "placed_orders", normPo));
      if (snap.exists()) {
        orderData = snap.data();
      } else {
        const allPlaced = await getDocs(collection(db, "placed_orders"));
        allPlaced.forEach((d) => {
          if (orderData) return;
          const dNorm = String(d.id || d.data()?.poNumber || "").trim().replace(/^#/, "").toUpperCase();
          if (dNorm === normPo) {
            orderData = d.data();
          }
        });
      }
    } catch (dbErr: any) {
      dbReadError = dbErr?.message || String(dbErr);
      console.error(`[Supplier Portal Sync] Error fetching Firestore placed_orders/${normPo}:`, dbErr);
    }
  }

  if (!orderData) {
    const errMsg = dbReadError
      ? `Failed to load grouped PO ${normPo} from Firestore placed_orders: ${dbReadError}`
      : `Grouped PO ${normPo} not found in Firestore placed_orders. Ensure order is placed first.`;
    const record = updateSyncRecord(normPo, {
      status: "Failed",
      lastError: errMsg,
      lastAttemptAt: new Date().toISOString(),
    }, {
      title: dbReadError ? "Sync Failed: Firestore Read Error" : "Sync Aborted: Order Not Found",
      details: errMsg,
      source: "app_a",
    });
    await persistSyncOutcomeToFirestore(normPo, record);
    return { success: false, status: "Failed", poNumber: normPo, error: errMsg, record };
  }

  // 3. Enforce strict Bhagwati supplier identity check before transmitting to Keshar Kali portal
  const rawSubs = Array.isArray(orderData.originalOrders) ? orderData.originalOrders : [];
  const rawSupplierName = String(
    orderData.supplier ||
      rawSubs.map((s: any) => String(s?.supplier || s?.seller || "").trim()).find(Boolean) ||
      (orderData.origin && orderData.origin !== "Consolidated Hub" ? orderData.origin : "") ||
      ""
  ).trim();
  const hasNonBhagwatiSub = rawSubs.some((s: any) => {
    const subSup = String(s?.supplier || s?.seller || "").trim();
    return Boolean(subSup) && !isBhagwatiSupplier(subSup);
  });

  if (!isBhagwatiSupplier(rawSupplierName) || hasNonBhagwatiSub) {
    const offendingSupplier = rawSupplierName || "Unknown Supplier";
    const errMsg = `Rejected: Supplier Portal (Keshar Kali) only accepts orders for BHAGWATI RICE AND AGRO INDUSTRIES (found: "${offendingSupplier}").`;
    const record = updateSyncRecord(normPo, {
      status: "Rejected",
      supplierName: offendingSupplier,
      lastError: errMsg,
      lastAttemptAt: new Date().toISOString(),
    }, {
      title: "Sync Rejected: Supplier Mismatch",
      details: errMsg,
      source: "app_a",
    });
    await persistSyncOutcomeToFirestore(normPo, record, {
      supplierPortalSynced: false,
      supplierPortalSyncStatus: "Rejected",
      supplierPortalSyncError: errMsg,
    });
    return { success: false, status: "Rejected", poNumber: normPo, error: errMsg, record };
  }

  // 4. Construct receiving API payload
  const { payload, idempotencyKey } = buildSupplierPortalPayload(orderData);
  const supplierName = payload.supplierName;

  // Initialize or update tracking record
  let currentRecord = initSyncRecord(normPo, supplierName);
  currentRecord = updateSyncRecord(normPo, {
    attempts: currentRecord.attempts + 1,
    lastAttemptAt: new Date().toISOString(),
    supplierName,
  });

  // 5. Configuration validation (Fail safely if secret missing; never expose or hardcode)
  const appBUrl = (process.env.APP_B_URL || "https://kesharkali.vercel.app").replace(/\/$/, "");
  const sharedSecret = (process.env.INTEGRATION_SHARED_SECRET || "").trim();

  if (!sharedSecret) {
    const errMsg = "INTEGRATION_SHARED_SECRET is not configured in server environment. Transmission halted for security.";
    console.error(`[Supplier Portal Sync Config Error]: ${errMsg}`);
    const record = updateSyncRecord(normPo, {
      status: "Failed",
      lastError: errMsg,
    }, {
      title: "Configuration Error",
      details: errMsg,
      source: "app_a",
    });
    await persistSyncOutcomeToFirestore(normPo, record, {
      supplierPortalSynced: false,
      supplierPortalSyncStatus: "Failed",
      supplierPortalSyncError: errMsg,
    });
    return { success: false, status: "Failed", poNumber: normPo, error: errMsg, record };
  }

  // 6. Send POST request with per-attempt fresh timestamp + HMAC-SHA256 signature
  const bodyString = JSON.stringify(payload);
  const targetEndpoint = `${appBUrl}/api/integration/receive-po`;
  const fetchImpl = options?.fetchFn || fetch;
  console.log(`[Supplier Portal Sync] Transmitting ${normPo} to ${targetEndpoint} (Key: ${idempotencyKey})...`);

  let attempt = 0;
  const maxAttempts = 2;
  let lastErrorMsg = "";
  let resJson: any = null;
  let responseOk = false;
  let wasRejected = false;

  while (attempt < maxAttempts) {
    attempt++;
    const timestamp = Date.now().toString();
    const signature = crypto
      .createHmac("sha256", sharedSecret)
      .update(`${timestamp}.${bodyString}`)
      .digest("hex");

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetchImpl(targetEndpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-integration-signature": signature,
          "x-integration-timestamp": timestamp,
          "x-idempotency-key": idempotencyKey,
        },
        body: bodyString,
        signal: controller.signal,
      });

      const responseText = await response.text();
      try {
        resJson = JSON.parse(responseText);
      } catch {
        resJson = { raw: responseText };
      }

      if (response.ok && resJson?.success !== false && !resJson?.rejected) {
        responseOk = true;
        break;
      } else {
        lastErrorMsg = `HTTP ${response.status}: ${resJson?.error || resJson?.message || responseText || "Unknown portal error"}`;
        if (
          response.status === 400 ||
          response.status === 401 ||
          response.status === 403 ||
          response.status === 422 ||
          resJson?.rejected === true ||
          resJson?.success === false
        ) {
          if (response.status === 400 || response.status === 422 || resJson?.rejected === true || resJson?.success === false) {
            wasRejected = true;
          }
          break;
        }
      }
    } catch (networkErr: any) {
      lastErrorMsg =
        networkErr?.name === "AbortError"
          ? "Request timed out after 10000ms contacting Application B"
          : (networkErr?.message || "Network connection failure to Application B");
    } finally {
      clearTimeout(timer);
    }

    if (attempt < maxAttempts) {
      await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }

  // 7. Process response & reliably persist integration result
  if (responseOk && resJson) {
    const portalPoId = resJson.poId || resJson.id || null;
    const isDuplicate = Boolean(resJson.duplicate);
    const successMsg = isDuplicate
      ? `Already synchronized with Application B (Idempotent duplicate acknowledged, PO ID: ${portalPoId || "N/A"})`
      : `Successfully synchronized with Application B (Supplier Portal PO ID: ${portalPoId || "N/A"})`;

    const record = updateSyncRecord(normPo, {
      status: "Synced",
      syncedAt: new Date().toISOString(),
      portalPoId,
      lastError: null,
      lastResponse: resJson,
    }, {
      title: isDuplicate ? "Idempotent Re-sync Acknowledged" : "PO Transmitted & Accepted",
      details: successMsg,
      source: "app_a",
    });

    const persistErr = await persistSyncOutcomeToFirestore(normPo, record, {
      supplierPortalSynced: true,
      supplierPortalSyncedAt: record.syncedAt,
      supplierPortalPoId: portalPoId,
      supplierPortalSyncStatus: "Synced",
      supplierPortalSyncError: null,
    });
    if (persistErr) {
      console.error(`[Supplier Portal Sync Persistence Error] ${normPo}: ${persistErr}`);
      return {
        success: false,
        status: "Failed",
        poNumber: normPo,
        portalPoId,
        error: `PO accepted by Application B (PO ID: ${portalPoId || "N/A"}), but failed to persist tracking status in Firestore: ${persistErr}`,
        record,
      };
    }

    console.log(`[Supplier Portal Sync Success] ${normPo} -> Portal PO ID: ${portalPoId}`);
    return {
      success: true,
      status: "Synced",
      poNumber: normPo,
      portalPoId,
      message: successMsg,
      record,
    };
  } else {
    const finalStatus: PortalSyncStatus = wasRejected ? "Rejected" : "Failed";
    console.error(`[Supplier Portal Sync ${finalStatus}] ${normPo}: ${lastErrorMsg}`);

    const record = updateSyncRecord(normPo, {
      status: finalStatus,
      lastError: lastErrorMsg,
      lastResponse: resJson,
    }, {
      title: wasRejected ? "Portal Rejected Transmission" : "Transmission Failed",
      details: `Failed after ${attempt} attempt(s): ${lastErrorMsg}`,
      source: "app_a",
    });

    await persistSyncOutcomeToFirestore(normPo, record, {
      supplierPortalSynced: false,
      supplierPortalSyncStatus: finalStatus,
      supplierPortalSyncError: lastErrorMsg,
    });

    return {
      success: false,
      status: finalStatus,
      poNumber: normPo,
      error: lastErrorMsg,
      record,
    };
  }
}
