import type express from "express";
import { getFirestore as getAdminFirestore, type Query } from "firebase-admin/firestore";
import { getAuth as getAdminAuth } from "firebase-admin/auth";
import { getFirebaseAdminApp } from "../../backend/firebaseTokenVerifier.js";
import { normalizeBuyerOrderSearch, normalizeBuyerOrderStatus } from "../utils/buyerOrderFilters.js";
import {
  normalizeSortDirection,
  projectBuyerMyOrders,
  type OrderSortDirection,
  type BuyerOrderPageEntry,
  type VerifiedBuyerCaller,
} from "../utils/buyerMyOrdersCore.js";

export interface BuyerMyOrdersDeps {
  verifyHmacToken: (token: string) => {
    sub?: string;
    role?: string;
    email?: string;
  } | null;
  verifyFirebaseBuyerToken?: (token: string) => Promise<{
    valid: boolean;
    disabledOrRevoked?: boolean;
    uid?: string;
    email?: string;
    emailVerified?: boolean;
    roleClaim?: string;
    error?: string;
  }>;
  fetchBuyerScopedRecords?: (
    caller: VerifiedBuyerCaller,
    fetchLimit: number
  ) => Promise<{
    placedOrders: any[];
    procurementRequests: any[];
    storeOrders: any[];
    arrivals: any[];
  }>;
  lookupStakeholderAndAuthStatus?: (params: {
    uid: string;
    verifiedExternalEmail?: string;
  }) => Promise<{
    disabled: boolean;
    roleMismatch: boolean;
    stakeholderId?: string;
  }>;
}

const DISABLED_STATUSES = new Set([
  "disabled",
  "suspended",
  "revoked",
  "inactive",
  "rejected",
  "blocked",
]);

function extractBearerToken(req: express.Request): string | null {
  const raw = req.headers.authorization || req.headers["x-auth-token"];
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.startsWith("Bearer ") ? trimmed.slice(7).trim() : trimmed;
}

function isExternalVerifiedEmail(email: unknown, emailVerified: unknown): string | undefined {
  if (emailVerified !== true) return undefined;
  const clean = String(email || "").trim().toLowerCase();
  if (!clean || clean.endsWith("@tejasc.in") || clean.endsWith("@example.com") || clean.includes("placeholder")) {
    return undefined;
  }
  return clean;
}

export async function readBuyerMatches(scopedQuery: Query, fetchLimit: number) {
  const query = scopedQuery.limit(fetchLimit);
  const rows: any[] = [];
  let snap = await query.get();
  while (!snap.empty) {
    for (const doc of snap.docs) rows.push({ id: doc.id, ...doc.data(), _buyerSourceDocId: doc.id });
    if (snap.size < fetchLimit) break;
    snap = await query.startAfter(snap.docs[snap.size - 1]).get();
  }
  return rows;
}

function createDefaultLookupAndFetch() {
  const adminApp = getFirebaseAdminApp();
  if (!adminApp) return null;
  const adminDb = getAdminFirestore(adminApp);
  const adminAuth = getAdminAuth(adminApp);

  const verifyFirebaseBuyerToken = async (token: string) => {
    try {
      const decoded = await adminAuth.verifyIdToken(token, true);
      return {
        valid: Boolean(decoded?.uid),
        uid: decoded.uid,
        email: decoded.email,
        emailVerified: decoded.email_verified === true,
        roleClaim: typeof decoded.role === "string" ? decoded.role : undefined,
      };
    } catch (err: any) {
      const code = String(err?.code || err?.message || "");
      const disabledOrRevoked =
        code.includes("user-disabled") ||
        code.includes("id-token-revoked") ||
        code.includes("USER_DISABLED");
      return {
        valid: false,
        disabledOrRevoked,
        error: err?.message || "Invalid Firebase token.",
      };
    }
  };

  const lookupStakeholderAndAuthStatus = async (params: {
    uid: string;
    verifiedExternalEmail?: string;
  }): Promise<{ disabled: boolean; roleMismatch: boolean; stakeholderId?: string }> => {
    // Check live Firebase Auth user record if present (catches disabled custom-token buyers too)
    try {
      const fbUser = await adminAuth.getUser(params.uid);
      if (fbUser?.disabled) {
        return { disabled: true, roleMismatch: false };
      }
    } catch {
      // User may only exist in stakeholders until custom token mint or test fixture
    }

    const directSnap = await adminDb.collection("stakeholders").doc(params.uid).get().catch(() => null);
    if (directSnap && directSnap.exists) {
      const d = directSnap.data() || {};
      const stType = String(d.type || "buyers").toLowerCase().trim();
      if (stType !== "buyers") {
        return { disabled: false, roleMismatch: true };
      }
      const stStatus = String(d.status || "").toLowerCase().trim();
      if (d.disabled === true || DISABLED_STATUSES.has(stStatus)) {
        return { disabled: true, roleMismatch: false };
      }
      return { disabled: false, roleMismatch: false, stakeholderId: String(d.id || directSnap.id) };
    }

    // Check by Firebase-verified external email ONLY when uniquely matching 1 active buyer stakeholder
    if (params.verifiedExternalEmail) {
      const emailSnap = await adminDb
        .collection("stakeholders")
        .where("type", "==", "buyers")
        .where("email", "==", params.verifiedExternalEmail)
        .limit(2)
        .get()
        .catch(() => null);

      if (emailSnap && emailSnap.size === 1) {
        const docSnap = emailSnap.docs[0];
        const d = docSnap.data() || {};
        const stStatus = String(d.status || "").toLowerCase().trim();
        if (d.disabled === true || DISABLED_STATUSES.has(stStatus)) {
          return { disabled: true, roleMismatch: false };
        }
        // Prevent UID impersonation: never bind a stakeholder already bound to another Firebase Auth UID
        const boundUid = String(d.firebaseUid || "").trim();
        if (boundUid && boundUid !== params.uid) {
          return { disabled: false, roleMismatch: false };
        }
        const stId = String(d.id || docSnap.id).trim();
        const looksLikeOtherAuthUid =
          stId.length >= 20 && !stId.startsWith("BUY-") && !stId.startsWith("usr-") && stId !== params.uid;
        if (looksLikeOtherAuthUid) {
          return { disabled: false, roleMismatch: false };
        }
        return { disabled: false, roleMismatch: false, stakeholderId: stId };
      }
    }

    return { disabled: false, roleMismatch: false };
  };

  const fetchBuyerScopedRecords = async (caller: VerifiedBuyerCaller, fetchLimit: number) => {
    const idCandidates = Array.from(
      new Set([caller.uid, caller.stakeholderId].filter((x): x is string => Boolean(x && x.trim())))
    );

    // Legacy orders have different date fields. Read every ownership match in
    // batches before merging sources, otherwise a newer PO can fall outside the cap.
    const runBoundedQuery = async (col: string, field: string, op: "==" | "array-contains", val: string) => {
      return readBuyerMatches(adminDb.collection(col).where(field, op, val), fetchLimit);
    };

    const placedPromises: Array<Promise<any[]>> = [];
    const procPromises: Array<Promise<any[]>> = [];
    const orderPromises: Array<Promise<any[]>> = [];

    for (const id of idCandidates) {
      placedPromises.push(
        runBoundedQuery("placed_orders", "buyerIds", "array-contains", id),
        runBoundedQuery("placed_orders", "buyerId", "==", id),
        runBoundedQuery("placed_orders", "userId", "==", id)
      );
      procPromises.push(
        runBoundedQuery("procurement_requests", "buyerId", "==", id),
        runBoundedQuery("procurement_requests", "userId", "==", id)
      );
      orderPromises.push(
        runBoundedQuery("orders", "buyerId", "==", id),
        runBoundedQuery("orders", "userId", "==", id)
      );
    }

    if (caller.verifiedExternalEmail) {
      placedPromises.push(runBoundedQuery("placed_orders", "buyerEmail", "==", caller.verifiedExternalEmail));
      procPromises.push(runBoundedQuery("procurement_requests", "buyerEmail", "==", caller.verifiedExternalEmail));
      orderPromises.push(runBoundedQuery("orders", "buyerEmail", "==", caller.verifiedExternalEmail));
    }

    const dedupe = (lists: any[][]) => {
      const m = new Map<string, any>();
      for (const list of lists) {
        for (const doc of list) {
          if (doc && doc.id && !m.has(doc.id)) m.set(doc.id, doc);
        }
      }
      return Array.from(m.values());
    };

    const [placedLists, procLists, orderLists] = await Promise.all([
      Promise.all(placedPromises),
      Promise.all(procPromises),
      Promise.all(orderPromises),
    ]);

    const placedOrders = dedupe(placedLists);
    const procurementRequests = dedupe(procLists);
    const storeOrders = dedupe(orderLists);

    return { placedOrders, procurementRequests, storeOrders, arrivals: [] };
  };

  const fetchPageArrivals = async (refs: string[]) => {
    const chunks = [];
    for (let i = 0; i < refs.length; i += 30) {
      chunks.push(adminDb.collection("arrival_entries")
        .where("purchaseOrderNo", "in", refs.slice(i, i + 30)).get());
    }
    return (await Promise.all(chunks)).flatMap(snap => snap.docs.map(doc => doc.data()));
  };

  // Store only source references and placement keys. Every hit reloads just
  // the page's live source documents and reruns the same authorization projection.
  const pagePlan = (caller: VerifiedBuyerCaller, sort: OrderSortDirection) =>
    adminDb.collection('buyer_order_page_plans').doc(`${encodeURIComponent(caller.uid)}_${sort}`);

  const buyerScope = (caller: VerifiedBuyerCaller) =>
    JSON.stringify([caller.stakeholderId ?? null, caller.verifiedExternalEmail ?? null]);

  const savePagePlan = async (caller: VerifiedBuyerCaller, sort: OrderSortDirection, entries: BuyerOrderPageEntry[]) => {
    const encoded = JSON.stringify(entries);
    if (Buffer.byteLength(encoded, 'utf8') > 700_000) return;
    await pagePlan(caller, sort).set({ scope: buyerScope(caller), expires: Date.now() + 120_000, entries: encoded });
  };

  const fetchPlannedPage = async (caller: VerifiedBuyerCaller, sortOrder: OrderSortDirection, after: [number, string], limit: number) => {
    const snapshot = await pagePlan(caller, sortOrder).get();
    const data = snapshot.data();
    if (!data || data.scope !== buyerScope(caller) || data.expires < Date.now()) return null;
    const entries = JSON.parse(data.entries) as BuyerOrderPageEntry[];
    const boundary = entries.findIndex(entry => entry.placedMs === after[0] && entry.id === after[1]);
    if (boundary < 0) return null;

    const cursor = boundary + 1;
    const page = entries.slice(cursor, cursor + limit);
    if (page.length === 0) return null;

    const refs = page.map(entry => adminDb.collection(entry.collection).doc(entry.docId));
    const uniqueRefs = Array.from(new Map(refs.map(ref => [ref.path, ref])).values());
    const docs = await adminDb.getAll(...uniqueRefs);
    const records = { placed_orders: [] as any[], procurement_requests: [] as any[], orders: [] as any[] };
    for (const doc of docs) {
      if (doc.exists) records[doc.ref.parent.id as keyof typeof records]?.push({ id: doc.id, ...doc.data() });
    }
    const params = { caller, sortOrder, limit: 50, placedOrders: records.placed_orders,
      procurementRequests: records.procurement_requests, storeOrders: records.orders };
    const project = (arrivals: any[] = []) => {
      const keys = new Map<string, number>();
      const projection = projectBuyerMyOrders({ ...params, arrivals, collectPageEntries: rows => {
        rows.forEach(row => keys.set(row.id, row.placedMs));
      } });
      // A parent PO can have more than one page worth of owned sub-orders. Ignore
      // siblings outside the page, and fall back if an indexed row moved or disappeared.
      const rows = new Map(projection.orders.map(row => [row.id, row]));
      if (page.some(entry => !rows.has(entry.id) || keys.get(entry.id) !== entry.placedMs)) return null;
      return page.map(entry => rows.get(entry.id)!);
    };

    let orders = project();
    if (!orders) return null;
    const arrivalRefs = pageArrivalRefs(orders);
    if (arrivalRefs.length) orders = project(await fetchPageArrivals(arrivalRefs));
    if (!orders) return null;
    const last = page[page.length - 1];
    const hasMore = cursor + page.length < entries.length;
    return { orders, totalCount: entries.length, limit, cursor, hasMore, sortOrder,
      nextAfter: hasMore ? JSON.stringify([last.placedMs, last.id]) : null,
      nextCursor: hasMore ? cursor + page.length : null };
  };

  return { verifyFirebaseBuyerToken, lookupStakeholderAndAuthStatus, fetchBuyerScopedRecords, fetchPageArrivals, savePagePlan, fetchPlannedPage };
}

function pageArrivalRefs(orders: Array<{ id: string; subOrderId?: string; poNumber?: string }>): string[] {
  return Array.from(new Set(orders.flatMap(row => row.subOrderId && row.poNumber ? [row.id, row.poNumber] : [])));
}

export async function handleBuyerMyOrdersRequest(
  req: express.Request,
  res: express.Response,
  deps: BuyerMyOrdersDeps
): Promise<express.Response> {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");
  res.setHeader("Vary", "Authorization");

  // Never trust or allow client-supplied buyer identifiers
  if (req.query.buyerId || req.query.userId || req.headers["x-buyer-id"]) {
    return res.status(400).json({
      success: false,
      code: "CLIENT_BUYER_ID_FORBIDDEN",
      error: "Client-supplied buyer identifiers are not accepted. Identity is derived from your verified session.",
    });
  }

  const token = extractBearerToken(req);
  if (!token) {
    return res.status(401).json({
      success: false,
      code: "UNAUTHORIZED",
      error: "Authentication required to view My Orders.",
    });
  }

  const defaults = (!deps.verifyFirebaseBuyerToken || !deps.fetchBuyerScopedRecords || !deps.lookupStakeholderAndAuthStatus)
    ? createDefaultLookupAndFetch()
    : null;

  const verifyFb = deps.verifyFirebaseBuyerToken || defaults?.verifyFirebaseBuyerToken;
  const lookupStatus = deps.lookupStakeholderAndAuthStatus || defaults?.lookupStakeholderAndAuthStatus;
  const fetchRecords = deps.fetchBuyerScopedRecords || defaults?.fetchBuyerScopedRecords;

  if (!verifyFb || !lookupStatus || !fetchRecords) {
    return res.status(503).json({
      success: false,
      code: "AUTH_BACKEND_UNAVAILABLE",
      error: "Buyer order projection service is temporarily unavailable.",
    });
  }

  let verifiedUid = "";
  let verifiedExternalEmail: string | undefined;

  const hmacPayload = deps.verifyHmacToken(token);
  if (hmacPayload) {
    if (hmacPayload.role !== "merchant" || !hmacPayload.sub || !String(hmacPayload.sub).trim()) {
      return res.status(403).json({
        success: false,
        code: "FORBIDDEN",
        error: "Buyer session required for /api/buyer/my-orders.",
      });
    }
    verifiedUid = String(hmacPayload.sub).trim();
    // Password HMAC sessions verify identity by immutable UID (stakeholder sub); never trust unverified email alone
    verifiedExternalEmail = undefined;
  } else {
    const fbRes = await verifyFb(token);
    if (!fbRes.valid || !fbRes.uid) {
      return res.status(fbRes.disabledOrRevoked ? 403 : 401).json({
        success: false,
        code: fbRes.disabledOrRevoked ? "ACCOUNT_DISABLED" : "UNAUTHORIZED",
        error: fbRes.error || "Invalid or expired authentication token.",
      });
    }
    if (fbRes.roleClaim && fbRes.roleClaim !== "merchant") {
      return res.status(403).json({
        success: false,
        code: "FORBIDDEN",
        error: "Account role is not authorized for Buyer My Orders.",
      });
    }
    verifiedUid = String(fbRes.uid).trim();
    verifiedExternalEmail = isExternalVerifiedEmail(fbRes.email, fbRes.emailVerified);
  }

  const statusResult = await lookupStatus({
    uid: verifiedUid,
    verifiedExternalEmail,
  });

  if (statusResult.disabled) {
    return res.status(403).json({
      success: false,
      code: "ACCOUNT_DISABLED",
      error: "Buyer account is disabled or suspended. Access Denied.",
    });
  }

  if (statusResult.roleMismatch) {
    return res.status(403).json({
      success: false,
      code: "FORBIDDEN",
      error: "Account is not a Buyer account.",
    });
  }

  const caller: VerifiedBuyerCaller = {
    uid: verifiedUid,
    stakeholderId: statusResult.stakeholderId,
    verifiedExternalEmail,
  };

  const limit = Math.min(Math.max(Math.floor(Number(req.query.limit) || 25), 1), 50);
  const cursor = Math.max(Math.floor(Number(req.query.cursor) || 0), 0);
  const sortOrder: OrderSortDirection = normalizeSortDirection(req.query.sortOrder ?? req.query.sort);
  const search = normalizeBuyerOrderSearch(req.query.q);
  const status = normalizeBuyerOrderStatus(req.query.status);
  const isFiltered = search !== '' || status !== 'ALL';
  let after: [number, string] | undefined;
  if (req.query.after !== undefined) {
    try {
      const raw = req.query.after;
      if (typeof raw !== "string" || raw.length > 4096) throw new Error();
      const pair = JSON.parse(raw);
      if (!Array.isArray(pair) || pair.length !== 2 || !Number.isFinite(pair[0]) ||
          typeof pair[1] !== "string" || !pair[1]) throw new Error();
      after = [pair[0], pair[1]];
    } catch {
      return res.status(400).json({ success: false, code: "INVALID_CURSOR" });
    }
  }

  try {
    const useLiveArrivals = defaults && !deps.fetchBuyerScopedRecords;
    const usePagePlan = useLiveArrivals && !isFiltered;
    if (usePagePlan && after) {
      const fastPage = await defaults.fetchPlannedPage(caller, sortOrder, after, limit).catch(() => null);
      if (fastPage) return res.json({ success: true, ...fastPage });
    }

    let entries: BuyerOrderPageEntry[] = [];
    const records = await fetchRecords(caller, 250);
    const params = { caller, ...records, limit, cursor, after, sortOrder, search, status };
    let arrivalCandidates: string[] = [];
    let projection = projectBuyerMyOrders({
      ...params,
      collectPageEntries: usePagePlan ? rows => { entries = rows; } : undefined,
      collectArrivalCandidates: useLiveArrivals && isFiltered
        ? rows => { arrivalCandidates = pageArrivalRefs(rows); }
        : undefined,
    });
    if (useLiveArrivals) {
      const refs = isFiltered ? arrivalCandidates : pageArrivalRefs(projection.orders);
      if (refs.length) {
        const arrivals = await defaults.fetchPageArrivals(refs);
        if (arrivals.length) projection = projectBuyerMyOrders({ ...params, arrivals });
      }
      if (usePagePlan && projection.hasMore) await defaults.savePagePlan(caller, sortOrder, entries).catch(() => {});
    }
    return res.json({ success: true, ...projection });
  } catch {
    return res.status(503).json({ success: false, code: "ORDERS_UNAVAILABLE" });
  }
}
