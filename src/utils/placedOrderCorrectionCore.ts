/**
 * Pure Placed Order Correction, Buyer Transfer & Audit Log Core
 *
 * Shared deterministic validation, Ledger-linkage resolution, and planning logic
 * used identically by the Express server (with Firebase Admin SDK transactions)
 * and the frontend confirmation preview UI.
 *
 * ZERO Firebase client/admin SDK or DOM dependencies.
 */

import { formatINR, sanitizeSupplierName } from './coreFormatters.js';
import {
  calculateGroupedPoTotalAmount,
  resolveUniqueSubOrderIndex,
} from './arrivalOrderMerge.js';
import { getSubOrderStableKey } from './orderNotificationMerge.js';
import { isPositionalSubOrderId } from './poLedgerLinkage.js';

export type OrderCorrectionActionType =
  | 'BUYER_NAME_CORRECTED'
  | 'BUYER_TRANSFERRED'
  | 'ORDER_DETAILS_EDITED';

export type AuditLogActionType =
  | OrderCorrectionActionType
  | 'LEDGER_LINK_REPAIRED';

export interface RegisteredBuyerOption {
  id?: string;
  name: string;
  phone?: string;
  email?: string;
  gstin?: string;
  road?: string;
  address?: string;
  mandi?: string;
  contact?: string;
  status?: string;
}

export interface SubOrderTargetSpec {
  targetKey?: string;
  id?: string;
  subOrderId?: string;
  supplierSubOrderNo?: string;
  subOrderNo?: string;
  buyerRequestNo?: string;
  orderNo?: string;
  itemRef?: string;
  compositeKey?: string;
}

export interface OrderFieldChange {
  field: string;
  label: string;
  oldValue: string | number | null;
  newValue: string | number | null;
}

export interface VerifiedEditorActor {
  uid: string;
  name: string;
  email: string;
  authMethod: 'firebase-google' | 'server-hmac' | 'test';
  firebaseUid?: string | null;
  firebaseEmail?: string | null;
  verifiedAt?: string;
}

export interface PlacedOrderEditLog {
  id: string;
  requestId: string;
  parentOrderId: string;
  poNumber: string;
  subOrderId: string | null;
  supplierSubOrderNo?: string | null;
  actionType: AuditLogActionType;
  changes: OrderFieldChange[];
  previousBuyer?: string | null;
  newBuyer?: string | null;
  previousBuyerId?: string | null;
  newBuyerId?: string | null;
  editorUid: string;
  editorName: string;
  editorEmail: string;
  editorAuthMethod?: string;
  timestamp: any;
  timestampIso?: string;
  reason: string;
  ledgerSyncOutcome: 'Synced' | 'Not Required';
  affectedLedgerDocIds: string[];
  expectedEditVersion: number;
  newEditVersion: number;
}

export interface SubOrderEditInput {
  actionType: OrderCorrectionActionType;
  subOrderTarget: SubOrderTargetSpec;
  buyerName?: string;
  transferDestinationBuyer?: RegisteredBuyerOption | null;
  brand?: string;
  qty?: number;
  rate?: number;
  remarks?: string;
  reason: string;
  expectedEditVersion?: number;
  requestId?: string;
}

export interface CorrectionPlan {
  parentOrderId: string;
  poNumber: string;
  supplier: string;
  subOrderId: string;
  supplierSubOrderNo: string | null;
  targetSubOrderIndex: number;
  isLegacySingleOrder: boolean;
  actionType: OrderCorrectionActionType;
  changes: OrderFieldChange[];
  updatedOrderUpdateFields: Record<string, any>;
  mergedOrderData: any;
  updatedLedgerDocs: any[];
  affectedLedgerDocIds: string[];
  supplierLedgerTotalsSnapshot: { count: number; totalQty: number; totalAmount: number };
  auditLog: PlacedOrderEditLog;
  wasAlreadyCommunicated: boolean;
}

export type PlanCorrectionResult =
  | { ok: true; plan: CorrectionPlan }
  | {
      ok: false;
      code:
        | 'VALIDATION_ERROR'
        | 'PROHIBITED_FIELD'
        | 'CONCURRENCY_CONFLICT'
        | 'AMBIGUOUS_SUBORDER'
        | 'UNSAFE_ACCOUNTING_STATE'
        | 'LEDGER_LINK_MISSING'
        | 'LEDGER_LINK_AMBIGUOUS'
        | 'NO_CHANGES'
        | 'DUPLICATE_REQUEST';
      error: string;
    };

export const PROHIBITED_CORRECTION_BODY_KEYS = [
  'poNumber',
  'purchaseOrderNo',
  'newPoNumber',
  'supplier',
  'seller',
  'origin',
  'createdAt',
  'placedAt',
  'purchaseOrderSent',
  'purchaseOrderSentAt',
  'poEmailStatus',
  'poEmailError',
  'gmailMessageId',
  'whatsappSent',
  'whatsappSentAt',
  'whatsappStatus',
  'whatsappMessageId',
  'whatsappError',
  'dispatchedBuyers',
  'supplierSubOrderNo',
  'subOrderNo',
  'arrivedQty',
  'isArrived',
  'paymentStatus',
  'paymentDetails',
  'deleteSubOrder',
  'deleteOrder',
  'replacementOrder',
  'originalOrders',
  'ledgers',
  'editorUid',
  'editorEmail',
  'editorName',
  'timestamp',
  'editVersion',
] as const;

export function normalizePoCore(po: string | undefined | null): string {
  if (!po) return '';
  return String(po).trim().toUpperCase().replace(/^#/, '');
}

export function normalizePartyStrictCore(name: string | undefined | null): string {
  if (!name) return '';
  return String(name).trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function normalizeIdToken(val: any): string {
  if (val === undefined || val === null) return '';
  return String(val).trim().replace(/^#/, '').toLowerCase();
}

function parseNumeric(val: any): number {
  if (typeof val === 'number') return isNaN(val) ? 0 : val;
  if (val === undefined || val === null || val === '') return 0;
  const cleaned = String(val).replace(/[^0-9.-]/g, '');
  const n = parseFloat(cleaned);
  return isNaN(n) ? 0 : n;
}

function roundTwoDecimals(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export function stripHashId(val: any): string {
  return String(val || '').trim().replace(/^#/, '');
}

/**
 * Generates a unique request/idempotency identifier for a single edit confirmation.
 */
export function createCorrectionRequestId(orderId: string): string {
  const cleanOrder = stripHashId(orderId) || 'ORD';
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 12)
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  return `EDLOG_${cleanOrder}_${rand}`;
}

/**
 * Checks whether the Purchase Order has already been communicated via email or WhatsApp.
 */
export function hasOrderBeenCommunicated(order: any, trackingRecord?: any): boolean {
  if (!order || typeof order !== 'object') return false;
  if (order.purchaseOrderSent === true || order.poEmailStatus === 'Sent') return true;
  if (
    order.whatsappSent === true ||
    order.whatsappStatus === 'Delivered' ||
    order.whatsappStatus === 'Accepted'
  ) {
    return true;
  }
  if (
    trackingRecord &&
    ['Sent', 'Delivered', 'Delivery unconfirmed', 'Opened', 'Acknowledged'].includes(
      String(trackingRecord.status || '')
    )
  ) {
    return true;
  }
  return false;
}

/**
 * Server-side request body sanitizer & validator.
 * Rejects attempts by modified clients to mutate immutable PO numbers, suppliers,
 * timestamps, notification states, editor attribution, or unrelated sub-orders.
 */
export function validateCorrectionRequestPayload(rawBody: any):
  | { ok: true; orderId: string; input: SubOrderEditInput }
  | { ok: false; code: 'VALIDATION_ERROR' | 'PROHIBITED_FIELD'; error: string } {
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      error: 'Invalid correction request payload.',
    };
  }

  for (const forbidden of PROHIBITED_CORRECTION_BODY_KEYS) {
    if (Object.prototype.hasOwnProperty.call(rawBody, forbidden) && rawBody[forbidden] !== undefined) {
      return {
        ok: false,
        code: 'PROHIBITED_FIELD',
        error: `Modification of protected field "${forbidden}" is prohibited.`,
      };
    }
  }

  const orderId = stripHashId(rawBody.orderId);
  if (!orderId) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      error: 'Purchase Order ID (orderId) is required.',
    };
  }

  const actionType = rawBody.actionType as OrderCorrectionActionType;
  if (
    actionType !== 'BUYER_NAME_CORRECTED' &&
    actionType !== 'BUYER_TRANSFERRED' &&
    actionType !== 'ORDER_DETAILS_EDITED'
  ) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      error: `Unsupported correction actionType: ${String(rawBody.actionType || '')}`,
    };
  }

  const subOrderTarget = rawBody.subOrderTarget;
  if (!subOrderTarget || typeof subOrderTarget !== 'object' || Array.isArray(subOrderTarget)) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      error: 'subOrderTarget identifier object is required.',
    };
  }

  const reason = String(rawBody.reason || '').trim();
  if (reason.length < 3) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      error: 'A clear Reason for Change (at least 3 characters) is required.',
    };
  }

  if (
    rawBody.expectedEditVersion !== undefined &&
    (!Number.isInteger(Number(rawBody.expectedEditVersion)) || Number(rawBody.expectedEditVersion) < 0)
  ) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      error: 'expectedEditVersion must be a non-negative integer.',
    };
  }

  const requestId = rawBody.requestId !== undefined ? String(rawBody.requestId).trim() : undefined;
  if (requestId !== undefined && (!requestId || !/^[A-Za-z0-9._:-]{6,120}$/.test(requestId))) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      error: 'Invalid requestId format.',
    };
  }

  const input: SubOrderEditInput = {
    actionType,
    subOrderTarget: {
      targetKey: subOrderTarget.targetKey ? String(subOrderTarget.targetKey).trim() : undefined,
      id: subOrderTarget.id ? String(subOrderTarget.id).trim() : undefined,
      subOrderId: subOrderTarget.subOrderId ? String(subOrderTarget.subOrderId).trim() : undefined,
      supplierSubOrderNo: subOrderTarget.supplierSubOrderNo
        ? String(subOrderTarget.supplierSubOrderNo).trim()
        : undefined,
      subOrderNo: subOrderTarget.subOrderNo ? String(subOrderTarget.subOrderNo).trim() : undefined,
      buyerRequestNo: subOrderTarget.buyerRequestNo
        ? String(subOrderTarget.buyerRequestNo).trim()
        : undefined,
      orderNo: subOrderTarget.orderNo ? String(subOrderTarget.orderNo).trim() : undefined,
      itemRef: subOrderTarget.itemRef ? String(subOrderTarget.itemRef).trim() : undefined,
      compositeKey: subOrderTarget.compositeKey
        ? String(subOrderTarget.compositeKey).trim()
        : undefined,
    },
    buyerName: rawBody.buyerName !== undefined ? String(rawBody.buyerName) : undefined,
    transferDestinationBuyer:
      rawBody.transferDestinationBuyer && typeof rawBody.transferDestinationBuyer === 'object'
        ? {
            id: rawBody.transferDestinationBuyer.id
              ? String(rawBody.transferDestinationBuyer.id).trim()
              : undefined,
            name: String(rawBody.transferDestinationBuyer.name || '').trim(),
            phone: rawBody.transferDestinationBuyer.phone
              ? String(rawBody.transferDestinationBuyer.phone).trim()
              : undefined,
          }
        : undefined,
    brand: rawBody.brand !== undefined ? String(rawBody.brand) : undefined,
    qty: rawBody.qty !== undefined ? Number(rawBody.qty) : undefined,
    rate: rawBody.rate !== undefined ? Number(rawBody.rate) : undefined,
    remarks: rawBody.remarks !== undefined ? String(rawBody.remarks) : undefined,
    reason,
    expectedEditVersion:
      rawBody.expectedEditVersion !== undefined ? Number(rawBody.expectedEditVersion) : undefined,
    requestId,
  };

  return { ok: true, orderId, input };
}

/**
 * Extracts all authoritative non-positional identifier tokens for a sub-order.
 */
export function collectSubOrderAuthoritativeIds(sub: any): string[] {
  if (!sub || typeof sub !== 'object') return [];
  const raw = [
    sub.id,
    sub.subOrderId,
    sub.supplierSubOrderNo,
    sub.subOrderNo,
    sub.orderNo,
    sub.buyerRequestNo,
    sub.itemRef,
  ];
  const seen = new Set<string>();
  const out: string[] = [];
  raw.forEach((v) => {
    const norm = normalizeIdToken(v);
    if (norm && !isPositionalSubOrderId(norm) && !seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
    }
  });
  return out;
}

/**
 * Returns candidate PO number strings for querying Firestore `ledgers`.
 */
export function buildPoQueryCandidates(order: any): string[] {
  const rawVals = [order?.id, order?.poNumber, order?.purchaseOrderNo]
    .filter(Boolean)
    .map((v) => String(v).trim());
  const set = new Set<string>();
  rawVals.forEach((v) => {
    const plain = stripHashId(v);
    if (!plain) return;
    set.add(plain);
    set.add(`#${plain}`);
    set.add(plain.toUpperCase());
    set.add(`#${plain.toUpperCase()}`);
  });
  return Array.from(set).slice(0, 10);
}

/**
 * Resolves the exact sub-order inside `order` using deterministic stable identifiers.
 */
export function resolveTargetSubOrderInOrder(
  order: any,
  targetSpec: SubOrderTargetSpec
): {
  index: number;
  subOrder: any | null;
  isLegacySingleOrder: boolean;
  error?: string;
} {
  if (!order || typeof order !== 'object') {
    return {
      index: -1,
      subOrder: null,
      isLegacySingleOrder: false,
      error: 'Placed order record is missing.',
    };
  }

  const subs = Array.isArray(order.originalOrders) ? order.originalOrders : [];
  if (subs.length > 0) {
    const resolution = resolveUniqueSubOrderIndex(subs, targetSpec);
    if (resolution.index === -1) {
      return {
        index: -1,
        subOrder: null,
        isLegacySingleOrder: false,
        error:
          resolution.error ||
          'Unable to uniquely identify the target sub-order within this grouped PO.',
      };
    }
    return {
      index: resolution.index,
      subOrder: subs[resolution.index],
      isLegacySingleOrder: false,
    };
  }

  // Legacy single-PO order without originalOrders array
  const parentToken = normalizeIdToken(order.id || order.purchaseOrderNo || order.poNumber);
  const targetTokens = [
    targetSpec.targetKey,
    targetSpec.id,
    targetSpec.subOrderNo,
    targetSpec.supplierSubOrderNo,
    targetSpec.orderNo,
    targetSpec.buyerRequestNo,
  ]
    .map(normalizeIdToken)
    .filter(Boolean);

  if (
    targetTokens.length > 0 &&
    parentToken &&
    !targetTokens.includes(parentToken)
  ) {
    return {
      index: -1,
      subOrder: null,
      isLegacySingleOrder: true,
      error: 'Target sub-order ID does not match this Purchase Order.',
    };
  }

  return {
    index: 0,
    subOrder: order,
    isLegacySingleOrder: true,
  };
}

/**
 * Inspects whether a sub-order or its linked Ledger records are already Arrived or Settled.
 */
export function inspectSubOrderAccountingState(
  subOrder: any,
  linkedLedgers: any[]
): {
  isArrived: boolean;
  isSettled: boolean;
  isLifted: boolean;
  arrivedQty: number;
  reasons: string[];
} {
  const arrivedQty = parseNumeric(subOrder?.arrivedQty);
  const subStatus = String(subOrder?.status || '').trim();
  const payStatus = String(subOrder?.paymentStatus || '').trim();

  const ledgerArrived = linkedLedgers.some(
    (l) => String(l?.status || '').trim() === 'Arrived'
  );
  const ledgerSettled = linkedLedgers.some((l) => {
    const st = String(l?.status || '').trim();
    const ps = String(l?.paymentStatus || '').trim();
    return st === 'Settled' || ps === 'Received' || ps === 'Cleared';
  });
  const ledgerLifted = linkedLedgers.some((l) => l?.isLifted === true);

  const isArrived = Boolean(
    subOrder?.isArrived === true ||
      subStatus === 'Arrived' ||
      arrivedQty > 0 ||
      ledgerArrived
  );
  const isSettled = Boolean(
    subStatus === 'Settled' ||
      payStatus === 'Received' ||
      payStatus === 'Cleared' ||
      ledgerSettled
  );
  const isLifted = Boolean(subOrder?.isLifted === true || ledgerLifted);

  const reasons: string[] = [];
  if (isSettled) reasons.push('payment/order is marked Settled or Received');
  if (isArrived) reasons.push('delivery is marked Arrived');
  if (isLifted) reasons.push('load has been Lifted / redirected');

  return { isArrived, isSettled, isLifted, arrivedQty, reasons };
}

/**
 * Authoritatively resolves linked Buyer (and optionally Supplier) Ledger records
 * for the target sub-order. Strictly blocks missing, duplicate, or ambiguous links
 * rather than manufacturing synthetic Ledger records or guessing across sibling buyers.
 */
export function resolveLinkedLedgerDocsForSubOrder(
  parentOrder: any,
  targetSubOrder: any,
  targetSubIndex: number,
  allLedgerDocs: any[],
  options: { requireSupplierLedgerSync: boolean }
):
  | {
      ok: true;
      buyerLedgers: any[];
      supplierLedgers: any[];
      supplierTotalsSnapshot: { count: number; totalQty: number; totalAmount: number };
    }
  | {
      ok: false;
      code: 'LEDGER_LINK_MISSING' | 'LEDGER_LINK_AMBIGUOUS';
      error: string;
    } {
  const poCandidatesNorm = new Set(
    [parentOrder?.id, parentOrder?.poNumber, parentOrder?.purchaseOrderNo]
      .filter(Boolean)
      .map((v) => normalizePoCore(String(v)))
      .filter(Boolean)
  );
  const subs = Array.isArray(parentOrder?.originalOrders)
    ? parentOrder.originalOrders
    : [];
  const isGroupedMultiSub = subs.length > 1;

  const poLedgers = (Array.isArray(allLedgerDocs) ? allLedgerDocs : []).filter((l) => {
    if (!l || !l.id) return false;
    const lPo = normalizePoCore(l.purchaseOrderNo || l.poNumber || '');
    return Boolean(lPo && poCandidatesNorm.has(lPo));
  });

  const allSupplierLedgersForPo = poLedgers.filter(
    (l) => String(l.partyType || '').trim() === 'Supplier'
  );
  const supplierTotalsSnapshot = {
    count: allSupplierLedgersForPo.length,
    totalQty: roundTwoDecimals(
      allSupplierLedgersForPo.reduce((sum, l) => sum + (Number(l.qty) || 0), 0)
    ),
    totalAmount: Math.round(
      allSupplierLedgersForPo.reduce((sum, l) => sum + (Number(l.amount) || 0), 0)
    ),
  };

  const targetAuthIds = new Set(collectSubOrderAuthoritativeIds(targetSubOrder));
  const otherAuthIds = new Set<string>();
  subs.forEach((sib: any, idx: number) => {
    if (idx === targetSubIndex) return;
    collectSubOrderAuthoritativeIds(sib).forEach((idTok) => otherAuthIds.add(idTok));
  });

  for (const idTok of targetAuthIds) {
    if (otherAuthIds.has(idTok)) {
      return {
        ok: false,
        code: 'LEDGER_LINK_AMBIGUOUS',
        error: `Sub-order identifier "${idTok}" is shared with another sub-order on this PO. Automatic correction blocked.`,
      };
    }
  }

  const buyerLedgersForPo = poLedgers.filter(
    (l) => String(l.partyType || '').trim() === 'Buyer'
  );

  const subDisplayRef =
    targetSubOrder?.supplierSubOrderNo ||
    targetSubOrder?.subOrderNo ||
    targetSubOrder?.id ||
    parentOrder?.id ||
    'unknown';
  const currentBuyerNorm = normalizePartyStrictCore(
    targetSubOrder?.buyer || targetSubOrder?.partyName || parentOrder?.buyer
  );

  const matchByAuthoritativeId = (ledger: any): boolean => {
    const ledgerSubTokens = [
      ledger.subOrderId,
      ledger.subOrderNo,
      ledger.supplierSubOrderNo,
    ]
      .map(normalizeIdToken)
      .filter(Boolean);
    return ledgerSubTokens.some((tok) => targetAuthIds.has(tok));
  };

  let matchedBuyerLedgers = buyerLedgersForPo.filter(matchByAuthoritativeId);

  if (matchedBuyerLedgers.length === 0) {
    if (!isGroupedMultiSub) {
      const unlinkedSingleCandidates = buyerLedgersForPo.filter(
        (l) =>
          !normalizeIdToken(l.subOrderId) &&
          !normalizeIdToken(l.subOrderNo) &&
          normalizePartyStrictCore(l.partyName) === currentBuyerNorm
      );
      if (unlinkedSingleCandidates.length === 1) {
        matchedBuyerLedgers = unlinkedSingleCandidates;
      } else if (unlinkedSingleCandidates.length > 1) {
        return {
          ok: false,
          code: 'LEDGER_LINK_AMBIGUOUS',
          error: `Duplicate unlinked Buyer Ledger records (${unlinkedSingleCandidates.length}) found for PO ${stripHashId(
            parentOrder?.id
          )}. Automatic update blocked.`,
        };
      }
    } else {
      const unlinkedSameBuyerOrPositional = buyerLedgersForPo.filter((l) => {
        const sid = normalizeIdToken(l.subOrderId);
        return (
          (!sid || isPositionalSubOrderId(sid)) &&
          normalizePartyStrictCore(l.partyName) === currentBuyerNorm
        );
      });
      if (unlinkedSameBuyerOrPositional.length > 0) {
        return {
          ok: false,
          code: 'LEDGER_LINK_AMBIGUOUS',
          error: `Buyer Ledger records for PO ${stripHashId(
            parentOrder?.id
          )} (${subDisplayRef}) lack a stable non-positional subOrderId link across multiple buyers. Automatic update blocked.`,
        };
      }
    }
  }

  if (matchedBuyerLedgers.length === 0) {
    return {
      ok: false,
      code: 'LEDGER_LINK_MISSING',
      error: `Linked Buyer Ledger record is missing for PO ${stripHashId(
        parentOrder?.id
      )} (Sub-order ${subDisplayRef}). Automatic update blocked rather than creating a synthetic Ledger entry.`,
    };
  }

  if (matchedBuyerLedgers.length > 1) {
    return {
      ok: false,
      code: 'LEDGER_LINK_AMBIGUOUS',
      error: `Ambiguous / duplicate Buyer Ledger records (${matchedBuyerLedgers.length} docs: ${matchedBuyerLedgers
        .map((l) => l.id)
        .join(', ')}) found for Sub-order ${subDisplayRef}. Automatic update blocked.`,
    };
  }

  if (isGroupedMultiSub) {
    const ambiguousUnlinked = buyerLedgersForPo.filter(
      (l) =>
        l.id !== matchedBuyerLedgers[0].id &&
        (!normalizeIdToken(l.subOrderId) || isPositionalSubOrderId(l.subOrderId)) &&
        normalizePartyStrictCore(l.partyName) === currentBuyerNorm
    );
    if (ambiguousUnlinked.length > 0) {
      return {
        ok: false,
        code: 'LEDGER_LINK_AMBIGUOUS',
        error: `Found ambiguous unlinked Buyer Ledger record (${ambiguousUnlinked[0].id}) matching "${targetSubOrder?.buyer}" on grouped PO ${stripHashId(
          parentOrder?.id
        )}.`,
      };
    }
  }

  let matchedSupplierLedgers: any[] = [];
  if (options.requireSupplierLedgerSync) {
    matchedSupplierLedgers = allSupplierLedgersForPo.filter(matchByAuthoritativeId);
    if (matchedSupplierLedgers.length === 0 && !isGroupedMultiSub && allSupplierLedgersForPo.length === 1) {
      const sSid = normalizeIdToken(allSupplierLedgersForPo[0].subOrderId);
      if (!sSid || isPositionalSubOrderId(sSid)) {
        matchedSupplierLedgers = [allSupplierLedgersForPo[0]];
      }
    }
    if (matchedSupplierLedgers.length === 0) {
      return {
        ok: false,
        code: 'LEDGER_LINK_MISSING',
        error: `Linked Supplier Ledger record is missing for Sub-order ${subDisplayRef} when modifying commodity quantity, rate, or brand.`,
      };
    }
    if (matchedSupplierLedgers.length > 1) {
      return {
        ok: false,
        code: 'LEDGER_LINK_AMBIGUOUS',
        error: `Ambiguous Supplier Ledger records (${matchedSupplierLedgers.length}) found for Sub-order ${subDisplayRef}.`,
      };
    }
  }

  return {
    ok: true,
    buyerLedgers: matchedBuyerLedgers,
    supplierLedgers: matchedSupplierLedgers,
    supplierTotalsSnapshot,
  };
}

/**
 * Pure, deterministic planner for validating a placed order correction / buyer transfer,
 * computing recalculated parent & sub-order fields, computing Ledger updates, and building
 * the append-only audit log event.
 */
export function planPlacedOrderCorrection(
  currentOrder: any,
  poLedgerDocs: any[],
  input: SubOrderEditInput,
  verifiedEditor: VerifiedEditorActor,
  options?: {
    timestampValue?: any;
    timestampIso?: string;
    trackingRecord?: any;
  }
): PlanCorrectionResult {
  if (!currentOrder || typeof currentOrder !== 'object') {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      error: 'Placed Order does not exist.',
    };
  }

  if (!verifiedEditor || !verifiedEditor.uid || !verifiedEditor.email) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      error: 'Verified administrator identity is required to record changes.',
    };
  }

  const currentVersion = Number(currentOrder.editVersion ?? 0);
  if (
    input.expectedEditVersion !== undefined &&
    input.expectedEditVersion !== currentVersion
  ) {
    return {
      ok: false,
      code: 'CONCURRENCY_CONFLICT',
      error: `This order has been modified concurrently (expected v${input.expectedEditVersion}, current v${currentVersion}). Reload the latest order before saving.`,
    };
  }

  const reason = String(input.reason || '').trim();
  if (reason.length < 3) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      error: 'A clear Reason for Change (at least 3 characters) is required for the audit log.',
    };
  }

  const resolvedTarget = resolveTargetSubOrderInOrder(
    currentOrder,
    input.subOrderTarget
  );
  if (!resolvedTarget.subOrder || resolvedTarget.index === -1) {
    return {
      ok: false,
      code: 'AMBIGUOUS_SUBORDER',
      error: resolvedTarget.error || 'Unable to locate target sub-order.',
    };
  }

  const { index: targetIdx, subOrder: currentSub, isLegacySingleOrder } = resolvedTarget;
  const parentOrderId = stripHashId(currentOrder.id || currentOrder.purchaseOrderNo || currentOrder.poNumber);
  const poNumber = stripHashId(
    currentOrder.poNumber || currentOrder.purchaseOrderNo || currentOrder.id
  );
  const supplier = sanitizeSupplierName(
    currentSub.supplier || currentSub.seller || currentOrder.supplier || currentOrder.seller,
    'DIRECT MILL'
  );
  const resolvedSubId =
    getSubOrderStableKey(currentSub) ||
    stripHashId(currentSub.id || parentOrderId);
  const supplierSubOrderNo = currentSub.supplierSubOrderNo || currentSub.subOrderNo || null;

  const currentBuyerName = String(
    currentSub.buyer || currentSub.partyName || currentOrder.buyer || ''
  ).trim();
  const currentBuyerId = currentSub.buyerId || (!isLegacySingleOrder ? null : currentOrder.buyerId || null);
  const currentBrand = String(
    currentSub.brand ||
      currentSub.product ||
      currentSub.variety ||
      currentOrder.brand ||
      currentOrder.product ||
      ''
  ).trim();
  const currentQty = roundTwoDecimals(
    parseNumeric(
      currentSub.qty ??
        currentSub.totalQty ??
        (isLegacySingleOrder
          ? currentOrder.qty || currentOrder.totalQty || String(currentOrder.items || '').match(/\d+(\.\d+)?/)?.[0]
          : 0)
    )
  );
  const currentRate = roundTwoDecimals(
    parseNumeric(currentSub.rate ?? currentSub.price ?? currentOrder.rate ?? 0)
  );
  const currentAmount = Math.round(currentQty * currentRate);
  const currentRemarks = String(
    currentSub.remarks ?? (isLegacySingleOrder ? currentOrder.remarks : '') ?? ''
  ).trim();

  let nextBuyerName = currentBuyerName;
  let nextBuyerId: string | null = currentBuyerId || null;
  let nextBrand = currentBrand;
  let nextQty = currentQty;
  let nextRate = currentRate;
  let nextRemarks = currentRemarks;

  if (input.actionType === 'BUYER_NAME_CORRECTED') {
    const candidateName = String(input.buyerName || '').trim();
    if (!candidateName) {
      return {
        ok: false,
        code: 'VALIDATION_ERROR',
        error: 'Corrected buyer name cannot be empty.',
      };
    }
    nextBuyerName = candidateName;
    nextBuyerId = currentBuyerId || null;
  } else if (input.actionType === 'BUYER_TRANSFERRED') {
    const dest = input.transferDestinationBuyer;
    if (!dest || !String(dest.name || '').trim()) {
      return {
        ok: false,
        code: 'VALIDATION_ERROR',
        error: 'Please select an existing registered destination buyer from the Buyers directory.',
      };
    }
    nextBuyerName = String(dest.name).trim();
    nextBuyerId = dest.id ? String(dest.id).trim() : null;

    if (
      normalizePartyStrictCore(nextBuyerName) === normalizePartyStrictCore(currentBuyerName) &&
      (!nextBuyerId || !currentBuyerId || nextBuyerId === currentBuyerId)
    ) {
      return {
        ok: false,
        code: 'NO_CHANGES',
        error:
          'Selected destination buyer is the same as the current buyer. Use "Correct Buyer Name" for spelling/formatting fixes.',
      };
    }
  } else if (input.actionType === 'ORDER_DETAILS_EDITED') {
    if (input.brand !== undefined) {
      const cleanBrand = String(input.brand).trim();
      if (!cleanBrand) {
        return {
          ok: false,
          code: 'VALIDATION_ERROR',
          error: 'Brand / Variety cannot be empty.',
        };
      }
      nextBrand = cleanBrand;
    }
    if (input.qty !== undefined) {
      const q = roundTwoDecimals(Number(input.qty));
      if (!Number.isFinite(q) || q <= 0) {
        return {
          ok: false,
          code: 'VALIDATION_ERROR',
          error: 'Quantity (QTL) must be a positive number greater than 0.',
        };
      }
      nextQty = q;
    }
    if (input.rate !== undefined) {
      const r = roundTwoDecimals(Number(input.rate));
      if (!Number.isFinite(r) || r <= 0) {
        return {
          ok: false,
          code: 'VALIDATION_ERROR',
          error: 'Rate (Rs/QTL) must be a positive number greater than 0.',
        };
      }
      nextRate = r;
    }
    if (input.remarks !== undefined) {
      nextRemarks = String(input.remarks).trim();
    }
  } else {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      error: `Unsupported correction action: ${String(input.actionType)}`,
    };
  }

  const changes: OrderFieldChange[] = [];
  if (nextBuyerName !== currentBuyerName) {
    changes.push({
      field: 'buyer',
      label:
        input.actionType === 'BUYER_TRANSFERRED'
          ? 'Buyer (Transferred)'
          : 'Buyer Name (Spelling Corrected)',
      oldValue: currentBuyerName || null,
      newValue: nextBuyerName,
    });
  }
  if (
    input.actionType === 'BUYER_TRANSFERRED' &&
    nextBuyerId !== (currentBuyerId || null)
  ) {
    changes.push({
      field: 'buyerId',
      label: 'Buyer Directory ID',
      oldValue: currentBuyerId || null,
      newValue: nextBuyerId,
    });
  }
  if (nextBrand !== currentBrand) {
    changes.push({
      field: 'brand',
      label: 'Brand / Variety',
      oldValue: currentBrand || null,
      newValue: nextBrand,
    });
  }
  if (nextQty !== currentQty) {
    changes.push({
      field: 'qty',
      label: 'Quantity (QTL)',
      oldValue: currentQty,
      newValue: nextQty,
    });
  }
  if (nextRate !== currentRate) {
    changes.push({
      field: 'rate',
      label: 'Rate (Rs/QTL)',
      oldValue: currentRate,
      newValue: nextRate,
    });
  }
  const nextAmount = Math.round(nextQty * nextRate);
  if (nextQty !== currentQty || nextRate !== currentRate) {
    changes.push({
      field: 'amount',
      label: 'Sub-Order Amount (Rs)',
      oldValue: currentAmount,
      newValue: nextAmount,
    });
  }
  if (nextRemarks !== currentRemarks) {
    changes.push({
      field: 'remarks',
      label: 'Remarks',
      oldValue: currentRemarks || '(None)',
      newValue: nextRemarks || '(None)',
    });
  }

  if (changes.length === 0) {
    return {
      ok: false,
      code: 'NO_CHANGES',
      error: 'No changes detected compared to existing order values.',
    };
  }

  const buyerChanged = nextBuyerName !== currentBuyerName || nextBuyerId !== (currentBuyerId || null);
  const commodityOrValueChanged =
    nextBrand !== currentBrand || nextQty !== currentQty || nextRate !== currentRate;
  const qtyOrRateChanged = nextQty !== currentQty || nextRate !== currentRate;

  const requiresLedgerSync = buyerChanged || commodityOrValueChanged;
  let buyerLedgersToUpdate: any[] = [];
  let supplierLedgersToUpdate: any[] = [];
  let supplierTotalsSnapshot = { count: 0, totalQty: 0, totalAmount: 0 };

  if (requiresLedgerSync) {
    const ledgerResolution = resolveLinkedLedgerDocsForSubOrder(
      currentOrder,
      currentSub,
      targetIdx,
      poLedgerDocs,
      { requireSupplierLedgerSync: commodityOrValueChanged }
    );
    if (ledgerResolution.ok === false) {
      return {
        ok: false,
        code: ledgerResolution.code,
        error: ledgerResolution.error,
      };
    }
    buyerLedgersToUpdate = ledgerResolution.buyerLedgers;
    supplierLedgersToUpdate = ledgerResolution.supplierLedgers;
    supplierTotalsSnapshot = ledgerResolution.supplierTotalsSnapshot;
  }

  const linkedAll = [...buyerLedgersToUpdate, ...supplierLedgersToUpdate];
  const acctState = inspectSubOrderAccountingState(currentSub, linkedAll);

  if (qtyOrRateChanged && (acctState.isArrived || acctState.isSettled || acctState.isLifted)) {
    return {
      ok: false,
      code: 'UNSAFE_ACCOUNTING_STATE',
      error: `Cannot edit Quantity or Rate because ${acctState.reasons.join(
        ' and '
      )}. Historical arrived or settled accounting records are protected.`,
    };
  }

  if (
    input.actionType === 'BUYER_TRANSFERRED' &&
    (acctState.isSettled || acctState.isLifted)
  ) {
    return {
      ok: false,
      code: 'UNSAFE_ACCOUNTING_STATE',
      error: `Cannot transfer Buyer because ${acctState.reasons.join(
        ' and '
      )}. Only buyer spelling corrections or pre-settlement transfers are permitted.`,
    };
  }

  const nextSub: any = {
    ...currentSub,
    buyer: nextBuyerName,
    ...(nextBuyerId !== null ? { buyerId: nextBuyerId } : {}),
    ...(currentSub.subOrderId ? { subOrderId: currentSub.subOrderId } : {}),
    ...(currentSub.partyName !== undefined ? { partyName: nextBuyerName } : {}),
    brand: nextBrand,
    product: nextBrand,
    ...(currentSub.variety !== undefined ? { variety: nextBrand } : {}),
    qty: nextQty,
    ...(currentSub.totalQty !== undefined ? { totalQty: nextQty } : {}),
    rate: nextRate,
    ...(currentSub.price !== undefined ? { price: nextRate } : {}),
    total: `₹ ${formatINR(nextAmount)}`,
    remarks: nextRemarks,
  };

  if (input.actionType === 'BUYER_TRANSFERRED') {
    if (!nextSub.originalBuyerBeforeTransfer) {
      nextSub.originalBuyerBeforeTransfer = currentBuyerName;
    }
    if (input.transferDestinationBuyer?.phone && nextSub.phone !== undefined) {
      nextSub.buyerPhone = input.transferDestinationBuyer.phone;
    }
  }

  const nextEditVersion = currentVersion + 1;
  const timestampIso = options?.timestampIso || new Date().toISOString();
  const requestId =
    String(input.requestId || '').trim() || createCorrectionRequestId(parentOrderId);

  const updatedOrderUpdateFields: Record<string, any> = {
    editVersion: nextEditVersion,
    lastEditedAt: timestampIso,
    lastEditedBy: verifiedEditor.name || verifiedEditor.email,
    _lastCorrectionLogId: requestId,
  };

  let mergedOrderData: any;
  if (!isLegacySingleOrder && Array.isArray(currentOrder.originalOrders)) {
    const nextOriginalOrders = currentOrder.originalOrders.map((sub: any, idx: number) =>
      idx === targetIdx ? nextSub : sub
    );
    const totalQty = roundTwoDecimals(
      nextOriginalOrders.reduce(
        (sum: number, s: any) => sum + (parseNumeric(s.qty ?? s.totalQty) || 0),
        0
      )
    );
    const totalAmt = calculateGroupedPoTotalAmount({
      ...currentOrder,
      originalOrders: nextOriginalOrders,
    });
    const uniqueBuyers = Array.from(
      new Set(
        nextOriginalOrders
          .map((s: any) => String(s.buyer || s.partyName || '').trim())
          .filter(Boolean)
      )
    );
    const buyerSummary =
      uniqueBuyers.length <= 1
        ? uniqueBuyers[0] || currentOrder.buyer || 'General Merchant'
        : `${uniqueBuyers[0]} & ${uniqueBuyers.length - 1} other${
            uniqueBuyers.length > 2 ? 's' : ''
          }`;

    updatedOrderUpdateFields.originalOrders = nextOriginalOrders;
    updatedOrderUpdateFields.buyer = buyerSummary;
    updatedOrderUpdateFields.qty = totalQty;
    if (currentOrder.totalQty !== undefined) {
      updatedOrderUpdateFields.totalQty = totalQty;
    }
    updatedOrderUpdateFields.items = `${totalQty.toFixed(2)} QTLS`;
    updatedOrderUpdateFields.totalAmount = totalAmt;
    updatedOrderUpdateFields.total = `₹ ${formatINR(totalAmt)}`;
    updatedOrderUpdateFields.rate =
      totalQty > 0 ? roundTwoDecimals(totalAmt / totalQty) : currentOrder.rate;
    if (nextOriginalOrders.length === 1) {
      updatedOrderUpdateFields.brand = nextBrand;
      updatedOrderUpdateFields.product = nextBrand;
      updatedOrderUpdateFields.remarks = nextRemarks;
    }

    mergedOrderData = {
      ...currentOrder,
      ...updatedOrderUpdateFields,
    };
  } else {
    updatedOrderUpdateFields.buyer = nextBuyerName;
    if (nextBuyerId !== null) {
      updatedOrderUpdateFields.buyerId = nextBuyerId;
    }
    if (currentOrder.partyName !== undefined) {
      updatedOrderUpdateFields.partyName = nextBuyerName;
    }
    updatedOrderUpdateFields.brand = nextBrand;
    updatedOrderUpdateFields.product = nextBrand;
    if (currentOrder.variety !== undefined) {
      updatedOrderUpdateFields.variety = nextBrand;
    }
    updatedOrderUpdateFields.qty = nextQty;
    if (currentOrder.totalQty !== undefined) {
      updatedOrderUpdateFields.totalQty = nextQty;
    }
    updatedOrderUpdateFields.items = `${nextQty.toFixed(2)} QTLS`;
    updatedOrderUpdateFields.rate = nextRate;
    if (currentOrder.price !== undefined) {
      updatedOrderUpdateFields.price = nextRate;
    }
    updatedOrderUpdateFields.totalAmount = nextAmount;
    updatedOrderUpdateFields.total = `₹ ${formatINR(nextAmount)}`;
    updatedOrderUpdateFields.remarks = nextRemarks;

    mergedOrderData = {
      ...currentOrder,
      ...updatedOrderUpdateFields,
    };
  }

  const updatedLedgerDocs: any[] = [];
  if (requiresLedgerSync) {
    buyerLedgersToUpdate.forEach((l) => {
      const updatedBuyerLedger: any = {
        ...l,
        partyName: nextBuyerName,
        ...(nextBuyerId !== null ? { buyerId: nextBuyerId } : {}),
        ...(input.actionType === 'BUYER_TRANSFERRED' && !l.originalPartyName
          ? { originalPartyName: currentBuyerName }
          : {}),
        brand: nextBrand,
        product: nextBrand,
        qty: qtyOrRateChanged ? nextQty : l.qty,
        amount: qtyOrRateChanged ? nextAmount : l.amount,
        lastCorrectedAt: timestampIso,
      };
      updatedLedgerDocs.push(updatedBuyerLedger);
    });

    if (commodityOrValueChanged) {
      supplierLedgersToUpdate.forEach((l) => {
        const updatedSupplierLedger: any = {
          ...l,
          brand: nextBrand,
          product: nextBrand,
          qty: qtyOrRateChanged ? nextQty : l.qty,
          amount: qtyOrRateChanged ? nextAmount : l.amount,
          lastCorrectedAt: timestampIso,
        };
        updatedLedgerDocs.push(updatedSupplierLedger);
      });
    }
  }

  const affectedLedgerDocIds = updatedLedgerDocs.map((l) => String(l.id));

  const auditLog: PlacedOrderEditLog = {
    id: requestId,
    requestId,
    parentOrderId,
    poNumber,
    subOrderId: resolvedSubId || null,
    supplierSubOrderNo,
    actionType: input.actionType,
    changes,
    previousBuyer: buyerChanged ? currentBuyerName : null,
    newBuyer: buyerChanged ? nextBuyerName : null,
    previousBuyerId: buyerChanged ? currentBuyerId || null : null,
    newBuyerId: buyerChanged ? nextBuyerId : null,
    editorUid: verifiedEditor.firebaseUid || verifiedEditor.uid,
    editorName: verifiedEditor.name || verifiedEditor.email,
    editorEmail: (verifiedEditor.firebaseEmail || verifiedEditor.email).toLowerCase(),
    editorAuthMethod: verifiedEditor.authMethod,
    timestamp: options?.timestampValue !== undefined ? options.timestampValue : timestampIso,
    timestampIso,
    reason,
    ledgerSyncOutcome: requiresLedgerSync ? 'Synced' : 'Not Required',
    affectedLedgerDocIds,
    expectedEditVersion: currentVersion,
    newEditVersion: nextEditVersion,
  };

  return {
    ok: true,
    plan: {
      parentOrderId,
      poNumber,
      supplier,
      subOrderId: resolvedSubId,
      supplierSubOrderNo,
      targetSubOrderIndex: targetIdx,
      isLegacySingleOrder,
      actionType: input.actionType,
      changes,
      updatedOrderUpdateFields,
      mergedOrderData,
      updatedLedgerDocs,
      affectedLedgerDocIds,
      supplierLedgerTotalsSnapshot: supplierTotalsSnapshot,
      auditLog,
      wasAlreadyCommunicated: hasOrderBeenCommunicated(
        currentOrder,
        options?.trackingRecord
      ),
    },
  };
}
