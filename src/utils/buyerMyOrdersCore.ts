import { getOrderPlacementSortKey } from "./orderChronology.js";
import { matchesBuyerOrder, type BuyerOrderStatus } from "./buyerOrderFilters.js";

/**
 * Pure server-side Buyer "My Orders" filtering and field projection.
 *
 * Security invariants:
 * - Never trusts client-supplied buyer IDs or buyer names.
 * - Authorizes access strictly via verified immutable UIDs or Firebase-verified external emails.
 * - Strips sibling buyers' names, phone numbers, rates, quantities, destinations, and grouped PO batch totals.
 * - Enforces bounded pagination and deterministic placement-chronology ordering (`newest` or `oldest`).
 */

export type OrderSortDirection = "newest" | "oldest";

export function normalizeSortDirection(val: unknown): OrderSortDirection {
  const s = String(val || "").trim().toLowerCase();
  return s === "oldest" || s === "asc" ? "oldest" : "newest";
}

export interface VerifiedBuyerCaller {
  uid: string;
  stakeholderId?: string;
  verifiedExternalEmail?: string;
}

export interface BuyerProjectedOrder {
  id: string;
  subOrderId?: string;
  poNumber?: string;
  subOrderNo?: string;
  supplierSubOrderNo?: string;
  buyerRequestNo?: string;
  parentOrderId?: string;
  isGroupedSubOrder: boolean;
  items: string;
  product: string;
  brand: string;
  qty: number;
  rate: number;
  total: number;
  buyer: string;
  supplier: string;
  origin: string;
  destination: string;
  loadingDays?: number;
  status: string;
  progress: number;
  arrivedQty?: number;
  billNo?: string;
  truckNo?: string;
  loadingDate?: string;
  date: string;
  createdAt: string;
}

export interface BuyerOrderPageEntry {
  id: string;
  placedMs: number;
  collection: 'placed_orders' | 'procurement_requests' | 'orders';
  docId: string;
}

export interface BuyerMyOrdersProjectionResult {
  orders: BuyerProjectedOrder[];
  totalCount: number;
  limit: number;
  cursor: number;
  nextAfter: string | null;
  nextCursor: number | null;
  hasMore: boolean;
  sortOrder: OrderSortDirection;
}

function normId(val: unknown): string {
  return String(val || "").trim();
}

function normEmail(val: unknown): string {
  const s = String(val || "").trim().toLowerCase();
  if (!s || s.endsWith("@tejasc.in") || s.endsWith("@example.com") || s.includes("placeholder")) {
    return "";
  }
  return s;
}

function getCallerVerifiedIds(caller: VerifiedBuyerCaller): Set<string> {
  const ids = new Set<string>();
  const u = normId(caller.uid);
  if (u) ids.add(u);
  const s = normId(caller.stakeholderId);
  if (s) ids.add(s);
  return ids;
}

/**
 * Checks whether a single-buyer record (sub-order, procurement_request, store order, or single-buyer PO)
 * belongs strictly to the verified caller via immutable ID or Firebase-verified external email.
 * Never uses buyer name or phone number as an authorization rule.
 */
export function recordBelongsToVerifiedBuyer(record: any, caller: VerifiedBuyerCaller): boolean {
  if (!record || typeof record !== "object") return false;
  const callerIds = getCallerVerifiedIds(caller);
  if (callerIds.size === 0) return false;

  const explicitUid = normId(record.buyerId || record.userId);
  if (explicitUid) {
    // Reject immediately if an explicit owner ID exists and does not belong to caller
    return callerIds.has(explicitUid);
  }

  const verifiedEmail = normEmail(caller.verifiedExternalEmail);
  if (verifiedEmail) {
    const recEmail = normEmail(record.buyerEmail || record.email);
    if (recEmail && recEmail === verifiedEmail) {
      return true;
    }
  }

  return false;
}

function isExcludedOrderRecord(o: any): boolean {
  if (!o || !o.id) return true;
  const id = String(o.id);
  if (id === "ORD-TC-1024" || id.startsWith("#ORD-99") || id.startsWith("TC-0000")) return true;
  const status = String(o.status || "").trim();
  return status === "Draft Order" || status === "Rejected";
}

function isApprovedOrderStatus(s: unknown): boolean {
  const norm = String(s || "").trim().toLowerCase();
  return [
    "approved",
    "accepted",
    "awaiting settlement",
    "confirmed",
    "in transit",
    "dispatched",
    "arrived",
    "unloaded",
    "delivered",
    "completed",
  ].includes(norm);
}

export function projectBuyerMyOrders(params: {
  caller: VerifiedBuyerCaller;
  placedOrders: any[];
  procurementRequests: any[];
  storeOrders?: any[];
  arrivals?: any[];
  limit?: number;
  cursor?: number;
  after?: [number, string];
  sortOrder?: OrderSortDirection;
  search?: string;
  status?: BuyerOrderStatus;
  collectArrivalCandidates?: (rows: BuyerProjectedOrder[]) => void;
  collectPageEntries?: (entries: BuyerOrderPageEntry[]) => void;
}): BuyerMyOrdersProjectionResult {
  const caller = params.caller;
  const limit = Math.min(Math.max(Math.floor(Number(params.limit) || 25), 1), 50);
  const offset = Math.max(Math.floor(Number(params.cursor) || 0), 0);
  const sortOrder = normalizeSortDirection(params.sortOrder);

  const validPlaced = (params.placedOrders || []).filter((o) => !isExcludedOrderRecord(o));
  const validProc = (params.procurementRequests || []).filter((o) => !isExcludedOrderRecord(o));
  const validStore = (params.storeOrders || []).filter((o) => !isExcludedOrderRecord(o));

  const arrivalByOrderOrPo = new Map<string, any>();
  for (const row of params.arrivals || []) {
    if (!row || !row.purchaseOrderNo) continue;
    const key = String(row.purchaseOrderNo).trim().toLowerCase().replace(/^#/, "");
    if (key && !arrivalByOrderOrPo.has(key)) arrivalByOrderOrPo.set(key, row);
  }

  // Map ONLY verified sub-orders belonging to caller from placed_orders (never sibling buyers)
  const verifiedSubByKey = new Map<string, { placed: any; sub: any }>();
  const directSinglePlaced: any[] = [];

  for (const placed of validPlaced) {
    const subs = Array.isArray(placed.originalOrders) ? placed.originalOrders : [];
    const isGrouped =
      subs.length > 1 ||
      Boolean(placed.isGroupedBatch) ||
      String(placed.items || "").toLowerCase().includes("grouped orders");

    if (subs.length > 0) {
      for (const sub of subs) {
        if (!sub || !sub.id) continue;
        // Strict ownership: grouped POs must match on the sub-order itself; single-sub POs may inherit single-buyer root ownership if sub lacks buyerId
        const subMatches =
          recordBelongsToVerifiedBuyer(sub, caller) ||
          (!isGrouped && !sub.buyerId && !sub.userId && recordBelongsToVerifiedBuyer(placed, caller));

        if (!subMatches) continue;
        const subKey = String(sub.id).trim().toLowerCase().replace(/^#/, "");
        if (subKey && !verifiedSubByKey.has(subKey)) {
          verifiedSubByKey.set(subKey, { placed, sub });
        }
      }
    } else if (!isGrouped && recordBelongsToVerifiedBuyer(placed, caller)) {
      directSinglePlaced.push(placed);
    }
  }

  let projected: BuyerProjectedOrder[] = [];
  // Keep original placement metadata server-side, before the privacy projection strips it.
  const placement = new Map<string, number>();
  const sources = new Map<string, Pick<BuyerOrderPageEntry, 'collection' | 'docId'>>();
  const rememberSource = (id: string, collection: BuyerOrderPageEntry['collection'], doc: any) => {
    if (params.collectPageEntries) sources.set(id, { collection, docId: String(doc._buyerSourceDocId || doc.id) });
  };
  const addedKeys = new Set<string>();

  const projectSubOrderEntry = (placed: any, sub: any): BuyerProjectedOrder => {
    const subId = String(sub.id || "").trim();
    placement.set(subId, getOrderPlacementSortKey(placed) || getOrderPlacementSortKey(sub));
    rememberSource(subId, 'placed_orders', placed);
    const poNumber = String(placed.poNumber || placed.purchaseOrderNo || placed.id || "").trim();
    const subRef = String(sub.supplierSubOrderNo || sub.subOrderNo || sub.orderNo || subId).trim();
    const qty = Number(sub.qty || 0);
    const rate = Number(sub.rate || sub.price || 0);
    const total = Number(sub.total) || (qty > 0 && rate > 0 ? Math.round(qty * rate) : 0);
    const product = String(sub.product || sub.name || placed.product || "Rice Grain").trim();
    const brand = String(sub.brand || placed.brand || product).trim();

    const lookupKeys = [
      subId.toLowerCase().replace(/^#/, ""),
      poNumber.toLowerCase().replace(/^#/, ""),
    ].filter(Boolean);
    const matchingArrival = lookupKeys.map((k) => arrivalByOrderOrPo.get(k)).find(Boolean);

    const arrStatus = String(matchingArrival?.status || "").toLowerCase();
    const isSubArrived =
      Boolean(sub.isArrived) ||
      String(sub.status || "").toLowerCase() === "arrived" ||
      arrStatus === "arrived" ||
      arrStatus === "unloaded" ||
      Boolean(matchingArrival?.dateOfArrival);

    const status = isSubArrived
      ? "Arrived"
      : String(sub.status || placed.status || "Approved");
    const progress = isSubArrived ? 100 : Number(placed.progress || 35);
    const billNo = sub.actualSupplierBillNo || sub.billNo || matchingArrival?.billNo || undefined;

    return {
      id: subId,
      subOrderId: sub.subOrderId ? String(sub.subOrderId) : subId,
      poNumber,
      subOrderNo: subRef,
      supplierSubOrderNo: sub.supplierSubOrderNo ? String(sub.supplierSubOrderNo) : subRef,
      buyerRequestNo: String(sub.buyerRequestNo || sub.orderNo || subId),
      parentOrderId: String(placed.id || ""),
      isGroupedSubOrder: Array.isArray(placed.originalOrders) && placed.originalOrders.length > 1,
      items: String(sub.items || `${product} (${qty} QTLS)`),
      product,
      brand,
      qty,
      rate,
      total,
      buyer: String(sub.buyer || "").trim(),
      supplier: String(placed.supplier || sub.supplier || "Direct Mill").trim(),
      origin: String(placed.origin || "Mill Dispatch Hub").trim(),
      destination: String(sub.destination || sub.unloadingPoint || (!Array.isArray(placed.originalOrders) || placed.originalOrders.length <= 1 ? placed.destination || "" : "") || "APMC Yard, Bangalore").trim(),
      loadingDays: sub.loadingDays !== undefined ? Number(sub.loadingDays) : (placed.loadingDays !== undefined ? Number(placed.loadingDays) : undefined),
      status,
      progress,
      ...(sub.arrivedQty !== undefined ? { arrivedQty: Number(sub.arrivedQty) } : {}),
      ...(billNo ? { billNo: String(billNo) } : {}),
      ...(sub.truckNo || sub.vehicleNo || sub.vehicleNumber ? { truckNo: String(sub.truckNo || sub.vehicleNo || sub.vehicleNumber) } : {}),
      ...(sub.loadingDate ? { loadingDate: String(sub.loadingDate) } : {}),
      date: String(sub.date || placed.date || placed.createdAt || ""),
      createdAt: String(sub.createdAt || placed.createdAt || placed.placedAt || ""),
    };
  };

  // 1. Owned procurement requests merged with verified sub-order tracking (no sibling leak)
  for (const proc of validProc) {
    if (!recordBelongsToVerifiedBuyer(proc, caller)) continue;
    const key = String(proc.id).trim().toLowerCase().replace(/^#/, "");
    if (!key || addedKeys.has(key)) continue;

    const batchMatch = verifiedSubByKey.get(key);
    if (batchMatch) {
      projected.push(projectSubOrderEntry(batchMatch.placed, batchMatch.sub));
      addedKeys.add(key);
      continue;
    }

    const qty = Number(proc.qty || 0);
    const rate = Number(proc.rate || 0);
    const rawTotal = typeof proc.total === "number" ? proc.total : Number(String(proc.total || "").replace(/[^0-9.]/g, ""));
    const total = rawTotal || (qty > 0 && rate > 0 ? Math.round(qty * rate) : 0);
    const isApproved = isApprovedOrderStatus(proc.status);

    placement.set(String(proc.id), getOrderPlacementSortKey(proc));
    rememberSource(String(proc.id), 'procurement_requests', proc);
    projected.push({
      id: String(proc.id),
      subOrderId: String(proc.id),
      poNumber: proc.poNumber ? String(proc.poNumber) : undefined,
      subOrderNo: String(proc.subOrderNo || proc.orderNo || proc.id),
      supplierSubOrderNo: proc.supplierSubOrderNo ? String(proc.supplierSubOrderNo) : undefined,
      buyerRequestNo: String(proc.buyerRequestNo || proc.orderNo || proc.id),
      isGroupedSubOrder: false,
      items: String(proc.product || proc.items || `${proc.brand || "Rice"} (${qty} QTLS)`),
      product: String(proc.product || proc.brand || "Rice Grain"),
      brand: String(proc.brand || proc.product || "Standard"),
      qty,
      rate,
      total,
      buyer: String(proc.buyer || "").trim(),
      supplier: String(proc.supplier || "Direct Mill").trim(),
      origin: String(proc.origin || "Mill Dispatch Hub").trim(),
      destination: String(proc.destination || proc.unloadingPoint || proc.address || "APMC Yard, Bangalore").trim(),
      loadingDays: proc.loadingDays !== undefined ? Number(proc.loadingDays) : undefined,
      status: String(proc.status || (isApproved ? "Approved" : "Pending Approval")),
      progress: isApproved ? 35 : 15,
      date: String(proc.date || proc.createdAt || ""),
      createdAt: String(proc.createdAt || proc.placedAt || ""),
    });
    addedKeys.add(key);
  }

  // 2. Remaining verified placed_orders sub-orders belonging directly to caller
  for (const [subKey, { placed, sub }] of verifiedSubByKey.entries()) {
    if (addedKeys.has(subKey)) continue;
    projected.push(projectSubOrderEntry(placed, sub));
    addedKeys.add(subKey);
  }

  // 3. Direct non-grouped single-buyer placed_orders
  for (const po of directSinglePlaced) {
    const key = String(po.id).trim().toLowerCase().replace(/^#/, "");
    if (!key || addedKeys.has(key)) continue;
    const qty = Number(po.qty || po.totalQty || 0);
    const rate = Number(po.rate || 0);
    const total = Number(po.totalAmount) || Number(String(po.total || "").replace(/[^0-9.]/g, "")) || (qty * rate);
    placement.set(String(po.id), getOrderPlacementSortKey(po));
    rememberSource(String(po.id), 'placed_orders', po);
    projected.push({
      id: String(po.id),
      poNumber: String(po.poNumber || po.purchaseOrderNo || po.id),
      subOrderNo: String(po.subOrderNo || po.id),
      isGroupedSubOrder: false,
      items: String(po.items || `${po.product || "Rice"} (${qty} QTLS)`),
      product: String(po.product || po.brand || "Rice Grain"),
      brand: String(po.brand || po.product || "Standard"),
      qty,
      rate,
      total,
      buyer: String(po.buyer || "").trim(),
      supplier: String(po.supplier || "Direct Mill").trim(),
      origin: String(po.origin || "Mill Dispatch Hub").trim(),
      destination: String(po.destination || po.address || "APMC Yard, Bangalore").trim(),
      loadingDays: po.loadingDays !== undefined ? Number(po.loadingDays) : undefined,
      status: String(po.status || "Placed"),
      progress: Number(po.progress || 35),
      ...(po.billNo ? { billNo: String(po.billNo) } : {}),
      ...(po.truckNo || po.vehicleNo ? { truckNo: String(po.truckNo || po.vehicleNo) } : {}),
      date: String(po.date || po.createdAt || ""),
      createdAt: String(po.createdAt || po.placedAt || ""),
    });
    addedKeys.add(key);
  }

  // 4. Direct store bag `orders` belonging to caller
  for (const ord of validStore) {
    if (!recordBelongsToVerifiedBuyer(ord, caller)) continue;
    const key = String(ord.id).trim().toLowerCase().replace(/^#/, "");
    if (!key || addedKeys.has(key)) continue;
    const qty = Number(ord.qty || 0);
    const rate = Number(ord.rate || 0);
    placement.set(String(ord.id), getOrderPlacementSortKey(ord));
    rememberSource(String(ord.id), 'orders', ord);
    projected.push({
      id: String(ord.id),
      buyerRequestNo: String(ord.id),
      isGroupedSubOrder: false,
      items: String(ord.productName || ord.variety || ord.brand || "Rice Lot"),
      product: String(ord.productName || ord.variety || "Rice Grain"),
      brand: String(ord.brand || "Standard"),
      qty,
      rate,
      total: Number(ord.total) || qty * rate,
      buyer: String(ord.buyerName || ord.buyer || "").trim(),
      supplier: String(ord.supplier || "Direct Mill").trim(),
      origin: "Mill Dispatch Hub",
      destination: String(ord.destination || ord.deliveryLocationName || "APMC Yard, Bangalore").trim(),
      loadingDays: ord.loadingDays !== undefined ? Number(ord.loadingDays) : undefined,
      status: String(ord.status || "Pending Approval"),
      progress: 15,
      date: String(ord.createdAt || ""),
      createdAt: String(ord.createdAt || ""),
    });
    addedKeys.add(key);
  }

  // Arrivals can supply both delivery status and a supplier bill number.
  params.collectArrivalCandidates?.(projected);
  if (params.search || (params.status && params.status !== 'ALL')) {
    projected = projected.filter(row => matchesBuyerOrder(row, params.search ?? '', params.status ?? 'ALL'));
  }

  const time = (row: BuyerProjectedOrder) => placement.get(row.id) ?? 0;
  const dir = sortOrder === "oldest" ? 1 : -1;
  // Compare row against boundary (ms, id) in the active sort direction without mutating source records.
  const compare = (row: BuyerProjectedOrder, ms: number, id: string) => {
    const dt = time(row) - ms;
    if (dt !== 0) return dt * dir;
    if (row.id === id) return 0;
    return (row.id > id ? 1 : -1) * dir;
  };
  projected.sort((a, b) => compare(a, time(b), b.id));
  if (params.collectPageEntries) {
    params.collectPageEntries(projected.map(row => ({
      ...sources.get(row.id)!,
      id: row.id,
      placedMs: time(row),
    })));
  }
  // New clients resume by placement and ID even if rows above the boundary change.
  const after = params.after;
  const start = after ? projected.findIndex(row => compare(row, ...after) > 0) : offset;
  const cursor = start < 0 ? projected.length : start;
  const paged = projected.slice(cursor, cursor + limit);
  const nextCursor = cursor + paged.length < projected.length ? cursor + paged.length : null;

  return {
    orders: paged,
    totalCount: projected.length,
    limit,
    cursor,
    nextAfter: nextCursor === null ? null : JSON.stringify([time(paged[paged.length - 1]), paged[paged.length - 1].id]),
    nextCursor,
    hasMore: nextCursor !== null,
    sortOrder,
  };
}
