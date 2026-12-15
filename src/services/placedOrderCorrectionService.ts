/**
 * Placed Order Correction, Buyer Transfer & Audit Log Client Service
 *
 * Delegates all Placed Order mutations, linked Ledger synchronization, and
 * append-only Audit Log creation to the server-authoritative backend endpoint
 * (`POST /api/orders/correct`), supporting both Google Admin Firebase ID tokens
 * and Username/Password HMAC Admin tokens without requiring a separate browser
 * Firebase Auth session.
 *
 * LocalStorage and operational caches are updated ONLY after server/Firestore
 * commit confirmation. Never triggers Gmail or WhatsApp dispatches.
 */

import {
  collection,
  getDocs,
  query,
  where,
} from 'firebase/firestore';
import { auth, db, invalidateCollectionCache } from '../lib/firebase';
import { getValidAuthToken } from '../lib/auth';
import { getRegisteredBuyers } from '../lib/utils';
import { invalidateOperationalOrdersCache } from '../utils/orderOperations';
import {
  stripHashId,
  validateCorrectionRequestPayload,
  type CorrectionPlan,
  type OrderCorrectionActionType,
  type OrderFieldChange,
  type PlacedOrderEditLog,
  type PlanCorrectionResult,
  type RegisteredBuyerOption,
  type SubOrderEditInput,
  type SubOrderTargetSpec,
  type VerifiedEditorActor,
} from '../utils/placedOrderCorrectionCore';
import type {
  LegacyLinkRepairInput,
  LegacyLinkRepairPlan,
  PoLedgerLinkageReport,
} from '../utils/poLedgerLinkage';

export * from '../utils/placedOrderCorrectionCore';
export * from '../utils/poLedgerLinkage';

export interface OrderCorrectionExecutionResult {
  success: boolean;
  plan?: CorrectionPlan;
  order?: any;
  auditLog?: PlacedOrderEditLog;
  error?: string;
  code?: string;
}

export interface OrderCorrectionTransport {
  getAuthToken: () => Promise<string | null>;
  postCorrection: (
    payload: any,
    token: string
  ) => Promise<{
    ok: boolean;
    status: number;
    data: any;
  }>;
  afterCommit?: (plan: CorrectionPlan) => void;
}

/**
 * Updates local caches and notifies React views strictly AFTER backend Firestore transaction commits.
 */
export function syncLocalCachesAfterOrderCorrection(plan: {
  parentOrderId: string;
  mergedOrderData: any;
  updatedLedgerDocs?: any[];
}): void {
  if (typeof window === 'undefined') return;

  try {
    const rawPlaced = localStorage.getItem('placed_orders');
    if (rawPlaced) {
      const list = JSON.parse(rawPlaced);
      if (Array.isArray(list)) {
        const nextList = list.map((o: any) =>
          o && stripHashId(o.id) === plan.parentOrderId ? plan.mergedOrderData : o
        );
        localStorage.setItem('placed_orders', JSON.stringify(nextList));
      }
    }
  } catch {}

  if (Array.isArray(plan.updatedLedgerDocs) && plan.updatedLedgerDocs.length > 0) {
    try {
      const rawLedgers = localStorage.getItem('ledgers');
      if (rawLedgers) {
        const list = JSON.parse(rawLedgers);
        if (Array.isArray(list)) {
          const updatedMap = new Map(
            plan.updatedLedgerDocs.map((l) => [String(l.id), l])
          );
          const nextLedgers = list.map((l: any) =>
            l && updatedMap.has(String(l.id)) ? updatedMap.get(String(l.id)) : l
          );
          localStorage.setItem('ledgers', JSON.stringify(nextLedgers));
        }
      }
    } catch {}
  }

  try {
    localStorage.removeItem('cached_operational_orders');
  } catch {}
  invalidateCollectionCache('placed_orders');
  invalidateCollectionCache('ledgers');
  invalidateOperationalOrdersCache();

  window.dispatchEvent(new CustomEvent('placed-orders-updated'));
  window.dispatchEvent(new CustomEvent('ledgers-updated'));
  window.dispatchEvent(new CustomEvent('operational-orders-updated'));
  window.dispatchEvent(new Event('storage'));
}

function createDefaultCorrectionTransport(): OrderCorrectionTransport {
  return {
    getAuthToken: () => getValidAuthToken(true),
    postCorrection: async (payload: any, token: string) => {
      const res = await fetch('/api/orders/correct', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      return {
        ok: res.ok,
        status: res.status,
        data,
      };
    },
    afterCommit: syncLocalCachesAfterOrderCorrection,
  };
}

/**
 * Executes an authenticated, concurrency-safe, server-authoritative Placed Order correction.
 * Supports both Google Admin Firebase ID tokens and Username/Password HMAC Admin tokens.
 */
export async function executePlacedOrderCorrection(
  order: any,
  input: SubOrderEditInput,
  options?: {
    transport?: OrderCorrectionTransport;
    trackingRecord?: any;
  }
): Promise<OrderCorrectionExecutionResult> {
  const transport = options?.transport || createDefaultCorrectionTransport();
  const cleanOrderId = stripHashId(order?.id || order?.purchaseOrderNo);
  if (!cleanOrderId) {
    return {
      success: false,
      code: 'VALIDATION_ERROR',
      error: 'Missing Purchase Order identifier.',
    };
  }

  const rawPayload: Record<string, any> = {
    orderId: cleanOrderId,
    actionType: input.actionType,
    subOrderTarget: input.subOrderTarget,
    reason: input.reason,
    expectedEditVersion:
      input.expectedEditVersion !== undefined
        ? input.expectedEditVersion
        : Number(order?.editVersion ?? 0),
    ...(input.requestId ? { requestId: input.requestId } : {}),
    ...(input.buyerName !== undefined ? { buyerName: input.buyerName } : {}),
    ...(input.transferDestinationBuyer !== undefined
      ? { transferDestinationBuyer: input.transferDestinationBuyer }
      : {}),
    ...(input.brand !== undefined ? { brand: input.brand } : {}),
    ...(input.qty !== undefined ? { qty: input.qty } : {}),
    ...(input.rate !== undefined ? { rate: input.rate } : {}),
    ...(input.remarks !== undefined ? { remarks: input.remarks } : {}),
  };

  // Pre-validate locally for fast UX feedback before network call (also enforced server-side)
  const localValidation = validateCorrectionRequestPayload(rawPayload);
  if (localValidation.ok === false) {
    return {
      success: false,
      code: localValidation.code,
      error: localValidation.error,
    };
  }

  const token = await transport.getAuthToken();
  if (!token) {
    return {
      success: false,
      code: 'UNAUTHORIZED',
      error:
        'Administrator authentication session has expired or is unavailable. Please sign in again.',
    };
  }

  try {
    const response = await transport.postCorrection(rawPayload, token);
    if (!response.ok || !response.data?.success || !response.data?.plan) {
      return {
        success: false,
        code:
          response.data?.code ||
          (response.status === 401
            ? 'UNAUTHORIZED'
            : response.status === 403
            ? 'FORBIDDEN'
            : 'SERVER_ERROR'),
        error:
          response.data?.error ||
          `Order correction failed (HTTP ${response.status}).`,
      };
    }

    const plan = response.data.plan as CorrectionPlan;
    if (transport.afterCommit) {
      transport.afterCommit(plan);
    }

    return {
      success: true,
      plan,
      order: response.data.order || plan.mergedOrderData,
      auditLog: response.data.auditLog || plan.auditLog,
    };
  } catch (err: any) {
    return {
      success: false,
      code: 'NETWORK_ERROR',
      error:
        err?.message ||
        'Network error communicating with Order Correction server. No changes were saved.',
    };
  }
}

/**
 * Fetches chronological read-only audit logs for a Placed Order via authenticated backend endpoint
 * (supporting both Google Admin and Username/Password Admin), falling back to read-only Firestore
 * query only if Admin SDK is unconfigured on the backend while Firebase Auth is active in browser.
 */
export async function fetchPlacedOrderEditLogs(
  orderId: string,
  poNumber?: string
): Promise<PlacedOrderEditLog[]> {
  const cleanId = stripHashId(orderId);
  const cleanPo = stripHashId(poNumber || orderId);
  if (!cleanId && !cleanPo) return [];

  const token = await getValidAuthToken(true).catch(() => null);
  if (token) {
    try {
      const qs = cleanPo ? `?poNumber=${encodeURIComponent(cleanPo)}` : '';
      const res = await fetch(
        `/api/orders/${encodeURIComponent(cleanId)}/edit-logs${qs}`,
        {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
          },
        }
      );
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.success && Array.isArray(data.logs)) {
        return data.logs;
      }
      if (res.status !== 503 && data?.code !== 'FIREBASE_ADMIN_UNCONFIGURED') {
        throw new Error(data?.error || `Failed to load edit logs (HTTP ${res.status}).`);
      }
      // If 503 FIREBASE_ADMIN_UNCONFIGURED and no client Firebase user, surface clear error
      if (!auth.currentUser) {
        throw new Error(
          data?.error ||
            'Server Firebase Admin credentials are required to load audit logs without a browser Firebase session.'
        );
      }
    } catch (err: any) {
      if (!auth.currentUser) {
        throw err;
      }
    }
  }

  // Read-only fallback when browser Firebase Auth is active and server Admin SDK is not yet configured
  const queries = [
    getDocs(
      query(
        collection(db, 'placed_order_edit_logs'),
        where('parentOrderId', '==', cleanId)
      )
    ),
  ];

  if (cleanPo && cleanPo !== cleanId) {
    queries.push(
      getDocs(
        query(
          collection(db, 'placed_order_edit_logs'),
          where('poNumber', '==', cleanPo)
        )
      )
    );
  }

  const snapshots = await Promise.all(queries);
  const map = new Map<string, PlacedOrderEditLog>();

  snapshots.forEach((snap) => {
    snap.docs.forEach((d) => {
      const data = d.data() as any;
      const tsMillis =
        typeof data?.timestamp?.toMillis === 'function'
          ? data.timestamp.toMillis()
          : Date.parse(data?.timestampIso || data?.timestamp || '') || 0;
      map.set(d.id, {
        ...data,
        id: d.id,
        timestampIso:
          tsMillis > 0
            ? new Date(tsMillis).toISOString()
            : data?.timestampIso || '',
      });
    });
  });

  return Array.from(map.values()).sort((a, b) => {
    const tA = Date.parse(a.timestampIso || '') || 0;
    const tB = Date.parse(b.timestampIso || '') || 0;
    return tB - tA;
  });
}

/**
 * Lists registered buyers from the existing Buyers directory (never auto-creating records).
 */
export function getRegisteredBuyerDirectoryOptions(): RegisteredBuyerOption[] {
  try {
    const buyers = getRegisteredBuyers();
    return buyers
      .filter((b) => b && b.name)
      .map((b) => ({
        id: b.id,
        name: String(b.name).trim(),
        phone: b.phone || '',
        email: b.email || '',
        gstin: b.gstin || '',
        road: b.road || '',
        address: b.address || '',
        mandi: b.mandi || '',
        contact: b.contact || '',
        status: b.status || '',
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

export function createRepairRequestId(orderId: string): string {
  const cleanOrder = stripHashId(orderId) || 'ORD';
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 12)
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  return `REPAIR_${cleanOrder}_${rand}`;
}

export async function fetchPoLedgerLinkageReport(
  orderId: string
): Promise<{ success: boolean; report?: PoLedgerLinkageReport; error?: string; code?: string }> {
  const cleanId = stripHashId(orderId);
  if (!cleanId) {
    return { success: false, code: 'VALIDATION_ERROR', error: 'Missing orderId.' };
  }

  const token = await getValidAuthToken(true).catch(() => null);
  if (!token) {
    return {
      success: false,
      code: 'UNAUTHORIZED',
      error: 'Administrator authentication is required to inspect PO-Ledger links.',
    };
  }

  try {
    const res = await fetch(
      `/api/orders/${encodeURIComponent(cleanId)}/linkage-status`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
      }
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.success || !data?.report) {
      return {
        success: false,
        code: data?.code || `HTTP_${res.status}`,
        error: data?.error || `Failed to inspect PO Ledger linkage (HTTP ${res.status}).`,
      };
    }
    return { success: true, report: data.report as PoLedgerLinkageReport };
  } catch (err: any) {
    return {
      success: false,
      code: 'NETWORK_ERROR',
      error: err?.message || 'Network error inspecting PO Ledger links.',
    };
  }
}

export async function executeLegacyLedgerLinkRepair(
  input: LegacyLinkRepairInput
): Promise<{
  success: boolean;
  plan?: LegacyLinkRepairPlan;
  order?: any;
  updatedLedgers?: any[];
  auditLog?: PlacedOrderEditLog;
  error?: string;
  code?: string;
}> {
  const token = await getValidAuthToken(true).catch(() => null);
  if (!token) {
    return {
      success: false,
      code: 'UNAUTHORIZED',
      error: 'Administrator authentication session expired or unavailable. Please sign in again.',
    };
  }

  try {
    const res = await fetch('/api/orders/repair-ledger-links', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(input),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.success || !data?.plan) {
      return {
        success: false,
        code: data?.code || `HTTP_${res.status}`,
        error: data?.error || `Legacy Ledger link repair failed (HTTP ${res.status}).`,
      };
    }

    const updatedLedgers = Array.isArray(data.updatedLedgers)
      ? data.updatedLedgers
      : [];
    syncLocalCachesAfterOrderCorrection({
      parentOrderId: data.plan.parentOrderId,
      mergedOrderData: data.order || data.plan.mergedOrderData,
      updatedLedgerDocs: updatedLedgers,
    });

    return {
      success: true,
      plan: data.plan as LegacyLinkRepairPlan,
      order: data.order || data.plan.mergedOrderData,
      updatedLedgers,
      auditLog: data.auditLog || data.plan.auditLog,
    };
  } catch (err: any) {
    return {
      success: false,
      code: 'NETWORK_ERROR',
      error:
        err?.message ||
        'Network error communicating with Legacy Link Repair server. No changes were saved.',
    };
  }
}

export type {
  CorrectionPlan,
  LegacyLinkRepairInput,
  LegacyLinkRepairPlan,
  OrderCorrectionActionType,
  OrderFieldChange,
  PlacedOrderEditLog,
  PlanCorrectionResult,
  PoLedgerLinkageReport,
  RegisteredBuyerOption,
  SubOrderEditInput,
  SubOrderTargetSpec,
  VerifiedEditorActor,
};
