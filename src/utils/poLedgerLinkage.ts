/**
 * Pure PO Sub-Order ↔ Buyer/Supplier Ledger Permanent Linkage & Legacy Repair Core
 *
 * Shared deterministic engine used identically by:
 * - Backend Firebase Admin SDK transactions (/api/orders/:id/linkage-status, /api/orders/repair-ledger-links)
 * - Order creation & Ledger creation workflows (automatic permanent non-positional subOrderId)
 * - Frontend Admin Legacy Link Repair UI
 *
 * ZERO Firebase SDK, DOM, JSON import, or node:* dependencies so it runs natively
 * in both Browser (Vite) and Vercel Node.js ESM (/var/task).
 */

import { sanitizeSupplierName } from './coreFormatters.js';
import { getSubOrderCompositeKey, resolveUniqueSubOrderIndex } from './arrivalOrderMerge.js';
import { getSubOrderStableKey } from './orderNotificationMerge.js';
import type {
  OrderFieldChange,
  PlacedOrderEditLog,
  SubOrderTargetSpec,
  VerifiedEditorActor,
} from './placedOrderCorrectionCore.js';

export interface LinkageEvidenceItem {
  code: string;
  label: string;
  positive: boolean;
}

export interface SubOrderLinkSummary {
  index: number;
  targetKey: string;
  displayRef: string;
  existingSubOrderId: string | null;
  proposedSubOrderId: string;
  authoritativeIds: string[];
  buyer: string;
  brand: string;
  qty: number;
  rate: number;
  amount: number;
  status: string;
  buyerLinkState: 'LINKED' | 'UNLINKED' | 'POSITIONAL' | 'AMBIGUOUS' | 'CONFLICT';
  linkedBuyerLedgerIds: string[];
  linkedSupplierLedgerIds: string[];
}

export interface LedgerLinkSummary {
  id: string;
  purchaseOrderNo: string;
  partyType: 'Buyer' | 'Supplier' | string;
  partyName: string;
  brand: string;
  qty: number;
  amount: number;
  date: string;
  status: string;
  paymentStatus: string;
  currentSubOrderId: string | null;
  isPositional: boolean;
  linkState: 'LINKED' | 'UNLINKED' | 'POSITIONAL' | 'ORPHAN_LINK';
  linkedSubOrderIndex: number | null;
  linkedSubOrderKey: string | null;
}

export interface SuggestedLedgerMapping {
  ledgerId: string;
  partyType: 'Buyer' | 'Supplier';
  suggestedSubOrderIndex: number | null;
  suggestedSubOrderKey: string | null;
  confidence: 'UNIQUE_EVIDENCE' | 'AMBIGUOUS' | 'NONE';
  candidateSubOrderIndices: number[];
  evidenceBySubOrderIndex: Record<number, LinkageEvidenceItem[]>;
  explanation: string;
}

export interface PoLedgerLinkageReport {
  parentOrderId: string;
  poNumber: string;
  supplier: string;
  editVersion: number;
  isLegacySingleOrder: boolean;
  isMultiSubOrder: boolean;
  needsRepair: boolean;
  needsBuyerRepair: boolean;
  needsSupplierRepair: boolean;
  isFullyLinked: boolean;
  blockingReason: string | null;
  subOrders: SubOrderLinkSummary[];
  buyerLedgers: LedgerLinkSummary[];
  supplierLedgers: LedgerLinkSummary[];
  suggestedBuyerMappings: SuggestedLedgerMapping[];
  suggestedSupplierMappings: SuggestedLedgerMapping[];
}

export interface LegacyLedgerMappingEntry {
  ledgerId: string;
  subOrderTarget: SubOrderTargetSpec & { fallbackSubIndex?: number };
}

export interface LegacyLinkRepairInput {
  orderId: string;
  reason: string;
  buyerMappings: LegacyLedgerMappingEntry[];
  supplierMappings?: LegacyLedgerMappingEntry[];
  expectedEditVersion?: number;
  requestId?: string;
}

export interface LegacyLinkRepairPlan {
  parentOrderId: string;
  poNumber: string;
  supplier: string;
  isLegacySingleOrder: boolean;
  assignedSubOrderIds: Array<{
    subOrderIndex: number;
    subOrderRef: string;
    subOrderId: string;
    buyer: string;
    buyerLedgerId?: string;
    supplierLedgerId?: string;
  }>;
  updatedOrderUpdateFields: Record<string, any>;
  mergedOrderData: any;
  ledgerPatchUpdates: Array<{ ledgerId: string; patch: Record<string, any>; merged: any }>;
  affectedLedgerDocIds: string[];
  auditLog: PlacedOrderEditLog;
}

export type PlanLinkRepairResult =
  | { ok: true; plan: LegacyLinkRepairPlan }
  | {
      ok: false;
      code:
        | 'VALIDATION_ERROR'
        | 'CONCURRENCY_CONFLICT'
        | 'DUPLICATE_REQUEST'
        | 'CONFLICTING_EXISTING_LINK'
        | 'DUPLICATE_MAPPING'
        | 'INCOMPLETE_MAPPING'
        | 'AMBIGUOUS_SUBORDER'
        | 'NO_CHANGES';
      error: string;
    };

function normPo(po: any): string {
  return String(po || '').trim().toUpperCase().replace(/^#/, '');
}

function normParty(name: any): string {
  return String(name || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

function normToken(val: any): string {
  if (val === undefined || val === null) return '';
  return String(val).trim().replace(/^#/, '').toLowerCase();
}

function cleanIdString(val: any): string {
  if (val === undefined || val === null) return '';
  return String(val).trim().replace(/^#/, '');
}

function parseNum(val: any): number {
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  if (val === undefined || val === null || val === '') return 0;
  const parsed = parseFloat(String(val).replace(/[^0-9.-]/g, ''));
  return Number.isFinite(parsed) ? parsed : 0;
}

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

/**
 * Returns true when an identifier is positional (depends on array index/order)
 * and therefore unsafe across sorting, reordering, or legacy migrations.
 */
export function isPositionalSubOrderId(val: any): boolean {
  const token = normToken(val);
  if (!token) return false;
  return /^(?:sub|row|idx)[-_]?\d+$/i.test(token);
}

/**
 * Generates an immutable, globally unique, non-positional sub-order identifier (`SID-...`).
 */
export function generatePermanentSubOrderId(existingTokens?: Set<string>): string {
  const makeCandidate = (): string => {
    const gc = typeof globalThis !== 'undefined' ? (globalThis as any).crypto : undefined;
    if (gc && typeof gc.randomUUID === 'function') {
      return `SID-${gc.randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`;
    }
    const timePart = Date.now().toString(36).toUpperCase().slice(-5);
    const randA = Math.floor(Math.random() * 0xffffffff)
      .toString(16)
      .toUpperCase()
      .padStart(7, '0')
      .slice(0, 7);
    return `SID-${timePart}${randA}`;
  };

  for (let i = 0; i < 16; i++) {
    const candidate = makeCandidate();
    const norm = normToken(candidate);
    if (!existingTokens || !existingTokens.has(norm)) {
      existingTokens?.add(norm);
      return candidate;
    }
  }
  const fallback = `SID-${Date.now().toString(36).toUpperCase()}${Math.floor(Math.random() * 9999)}`;
  existingTokens?.add(normToken(fallback));
  return fallback;
}

/**
 * Computes a deterministic Ledger document ID from (partyType, poNo, subOrderId)
 * so repeated execution of order-creation Ledger sync never creates duplicate Ledger docs.
 */
export function buildDeterministicLedgerDocId(
  partyType: 'Buyer' | 'Supplier',
  poNumber: string,
  subOrderId: string
): string {
  const prefix = partyType === 'Supplier' ? 'LEDG-S' : 'LEDG-B';
  const input = `${normPo(poNumber)}|${normToken(subOrderId)}|${partyType.toUpperCase()}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= (ch + i * 17) & 0xff;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const part1 = (h1 >>> 0).toString(16).toUpperCase().padStart(8, '0');
  const part2 = (h2 >>> 0).toString(16).toUpperCase().padStart(4, '0').slice(0, 4);
  return `${prefix}-${part1}${part2}`;
}

/**
 * Extracts all valid non-positional identifier tokens owned by a sub-order.
 */
export function extractNonPositionalSubIds(sub: any): string[] {
  if (!sub || typeof sub !== 'object') return [];
  const raw = [
    sub.subOrderId,
    sub.id,
    sub.supplierSubOrderNo,
    sub.subOrderNo,
    sub.orderNo,
    sub.buyerRequestNo,
    sub.itemRef,
  ];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const val of raw) {
    const cleaned = cleanIdString(val);
    const tok = normToken(cleaned);
    if (!tok || isPositionalSubOrderId(tok) || seen.has(tok)) continue;
    seen.add(tok);
    out.push(cleaned);
  }
  return out;
}

/**
 * Ensures every sub-order inside an order has a permanent non-positional `subOrderId`.
 * Preserves existing non-positional identifiers (including historical IDs like MA-7800 or BRI-0001)
 * whenever unique across sibling sub-orders; generates `SUB-...` otherwise.
 * Never overwrites `id`, `supplierSubOrderNo`, `subOrderNo`, `poNumber`, or array order.
 */
export function ensureOrderHasPermanentSubOrderIds(order: any): {
  changed: boolean;
  order: any;
  assignedIds: string[];
} {
  if (!order || typeof order !== 'object') {
    return { changed: false, order, assignedIds: [] };
  }

  const parentPoNorm = normToken(order.poNumber || order.purchaseOrderNo || order.id);

  if (Array.isArray(order.originalOrders) && order.originalOrders.length > 0) {
    const subs = order.originalOrders;
    const isMulti = subs.length > 1;
    const claimedTokens = new Set<string>();
    const existingCandidateCounts = new Map<string, number>();

    subs.forEach((sub: any) => {
      if (!sub || typeof sub !== 'object') return;
      const tokensForSub = new Set<string>();
      [sub.subOrderId, sub.id, sub.supplierSubOrderNo, sub.subOrderNo, sub.buyerRequestNo, sub.orderNo].forEach(
        (v) => {
          const tok = normToken(v);
          if (tok && !isPositionalSubOrderId(tok) && (!isMulti || tok !== parentPoNorm)) {
            tokensForSub.add(tok);
          }
        }
      );
      tokensForSub.forEach((t) => {
        existingCandidateCounts.set(t, (existingCandidateCounts.get(t) || 0) + 1);
      });
    });

    // Pass 1: preserve existing explicit `subOrderId` values first if valid and unique
    subs.forEach((sub: any) => {
      const explicit = cleanIdString(sub?.subOrderId);
      const tok = normToken(explicit);
      if (
        tok &&
        !isPositionalSubOrderId(tok) &&
        (!isMulti || tok !== parentPoNorm) &&
        (existingCandidateCounts.get(tok) || 0) <= 1 &&
        !claimedTokens.has(tok)
      ) {
        claimedTokens.add(tok);
      }
    });

    let changed = false;
    const assignedIds: string[] = [];

    const nextSubs = subs.map((sub: any) => {
      const explicit = cleanIdString(sub?.subOrderId);
      const explicitTok = normToken(explicit);
      if (
        explicitTok &&
        !isPositionalSubOrderId(explicitTok) &&
        (!isMulti || explicitTok !== parentPoNorm) &&
        claimedTokens.has(explicitTok) &&
        (existingCandidateCounts.get(explicitTok) || 0) <= 1
      ) {
        assignedIds.push(explicit);
        return sub;
      }

      // Reuse an existing non-positional identifier on the sub-order if unique across siblings
      const preferredOrder = [
        sub?.id,
        sub?.supplierSubOrderNo,
        sub?.subOrderNo,
        sub?.buyerRequestNo,
        sub?.orderNo,
      ];
      let chosen = '';
      for (const cand of preferredOrder) {
        const cleaned = cleanIdString(cand);
        const tok = normToken(cleaned);
        if (
          tok &&
          !isPositionalSubOrderId(tok) &&
          (!isMulti || tok !== parentPoNorm) &&
          (existingCandidateCounts.get(tok) || 0) <= 1 &&
          !claimedTokens.has(tok)
        ) {
          chosen = cleaned;
          claimedTokens.add(tok);
          break;
        }
      }

      if (!chosen) {
        chosen = generatePermanentSubOrderId(claimedTokens);
      }

      changed = true;
      assignedIds.push(chosen);
      return {
        ...sub,
        subOrderId: chosen,
      };
    });

    return {
      changed,
      order: changed ? { ...order, originalOrders: nextSubs } : order,
      assignedIds,
    };
  }

  // Single order without originalOrders array
  const existingSubId = cleanIdString(order.subOrderId);
  const existingTok = normToken(existingSubId);
  if (existingTok && !isPositionalSubOrderId(existingTok)) {
    return { changed: false, order, assignedIds: [existingSubId] };
  }

  const fallback =
    cleanIdString(order.id || order.poNumber || order.purchaseOrderNo) ||
    generatePermanentSubOrderId();
  const safeId = isPositionalSubOrderId(fallback)
    ? generatePermanentSubOrderId()
    : fallback;

  return {
    changed: true,
    order: { ...order, subOrderId: safeId },
    assignedIds: [safeId],
  };
}

/**
 * Pure builder for future Placed Orders' Buyer & Supplier Ledger entries.
 * Guarantees:
 * - Every sub-order (and single-order fallback) carries an immutable non-positional subOrderId
 * - Every Buyer and Supplier Ledger record stores that exact subOrderId
 * - Deterministic Ledger IDs + existing-ledger dedupe prevent duplicate Buyer/Supplier entries
 */
export function buildAutoLinkedLedgerEntriesForOrder(
  groupedOrder: any,
  existingLedgers: any[] = [],
  defaultDate?: string
): { canonicalOrder: any; newEntries: any[] } {
  const { order: canonicalOrder } = ensureOrderHasPermanentSubOrderIds(groupedOrder);
  const poNo = cleanIdString(canonicalOrder?.id || canonicalOrder?.poNumber || canonicalOrder?.purchaseOrderNo);
  const poNorm = normPo(poNo);
  const date =
    canonicalOrder?.date ||
    defaultDate ||
    (() => {
      const d = new Date();
      const day = d.getDate();
      const monthNames = [
        'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
        'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
      ];
      return `${day}-${monthNames[d.getMonth()]}-${d.getFullYear()}`;
    })();

  const existingKeys = new Set<string>();
  const existingDocIds = new Set<string>();
  (Array.isArray(existingLedgers) ? existingLedgers : []).forEach((l) => {
    if (!l) return;
    if (l.id) existingDocIds.add(normToken(l.id));
    const lPo = normPo(l.purchaseOrderNo || l.poNumber);
    if (!lPo || lPo !== poNorm) return;
    const lPartyType = String(l.partyType || '').trim().toUpperCase();
    const lSub = normToken(l.subOrderId);
    if (lSub) {
      existingKeys.add(`${lPo}|${lSub}|${lPartyType}`);
    }
  });

  const newEntries: any[] = [];

  if (Array.isArray(canonicalOrder?.originalOrders) && canonicalOrder.originalOrders.length > 0) {
    canonicalOrder.originalOrders.forEach((sub: any) => {
      const qty = Number(sub.qty) || 10;
      const rate = Number(sub.rate) || 4200;
      const amount = Math.round(qty * rate);
      const subBrand =
        sub.brand ||
        sub.product ||
        sub.variety ||
        canonicalOrder.brand ||
        canonicalOrder.product ||
        'Standard Rice';
      const subId = cleanIdString(sub.subOrderId);

      const buyerKey = `${poNorm}|${normToken(subId)}|BUYER`;
      const buyerDocId = buildDeterministicLedgerDocId('Buyer', poNo, subId);
      if (!existingKeys.has(buyerKey) && !existingDocIds.has(normToken(buyerDocId))) {
        existingKeys.add(buyerKey);
        existingDocIds.add(normToken(buyerDocId));
        newEntries.push({
          id: buyerDocId,
          purchaseOrderNo: poNo,
          subOrderId: subId,
          ...(sub.supplierSubOrderNo ? { supplierSubOrderNo: sub.supplierSubOrderNo } : {}),
          ...(sub.buyerId ? { buyerId: sub.buyerId } : {}),
          date,
          partyName: sub.buyer || canonicalOrder.buyer || 'Standard Buyer',
          partyType: 'Buyer',
          brand: subBrand,
          product: subBrand,
          qty,
          amount,
          status: 'Placed',
        });
      }

      const supplierKey = `${poNorm}|${normToken(subId)}|SUPPLIER`;
      const supplierDocId = buildDeterministicLedgerDocId('Supplier', poNo, subId);
      if (!existingKeys.has(supplierKey) && !existingDocIds.has(normToken(supplierDocId))) {
        existingKeys.add(supplierKey);
        existingDocIds.add(normToken(supplierDocId));
        newEntries.push({
          id: supplierDocId,
          purchaseOrderNo: poNo,
          subOrderId: subId,
          ...(sub.supplierSubOrderNo ? { supplierSubOrderNo: sub.supplierSubOrderNo } : {}),
          date,
          partyName:
            sub.supplier || canonicalOrder.supplier || 'Amritsar Grain Export Ltd.',
          partyType: 'Supplier',
          brand: subBrand,
          product: subBrand,
          qty,
          amount,
          status: 'Placed',
        });
      }
    });
  } else {
    const totalQty = parseFloat(
      canonicalOrder?.items?.match(/\d+(\.\d+)?/)?.[0] ||
        canonicalOrder?.totalQty ||
        canonicalOrder?.qty ||
        '10'
    );
    const totalAmount = parseFloat(
      canonicalOrder?.total?.replace(/[^0-9]/g, '') ||
        String(totalQty * (canonicalOrder?.rate || 4200))
    );
    const brand =
      canonicalOrder?.brand || canonicalOrder?.product || 'Standard Rice';
    const rootSubId = cleanIdString(canonicalOrder?.subOrderId || poNo);

    const buyerKey = `${poNorm}|${normToken(rootSubId)}|BUYER`;
    const buyerDocId = buildDeterministicLedgerDocId('Buyer', poNo, rootSubId);
    if (!existingKeys.has(buyerKey) && !existingDocIds.has(normToken(buyerDocId))) {
      existingKeys.add(buyerKey);
      existingDocIds.add(normToken(buyerDocId));
      newEntries.push({
        id: buyerDocId,
        purchaseOrderNo: poNo,
        subOrderId: rootSubId,
        ...(canonicalOrder?.buyerId ? { buyerId: canonicalOrder.buyerId } : {}),
        date,
        partyName: canonicalOrder?.buyer || 'Standard Buyer',
        partyType: 'Buyer',
        brand,
        product: brand,
        qty: totalQty,
        amount: totalAmount,
        status: 'Placed',
      });
    }

    const supplierKey = `${poNorm}|${normToken(rootSubId)}|SUPPLIER`;
    const supplierDocId = buildDeterministicLedgerDocId('Supplier', poNo, rootSubId);
    if (!existingKeys.has(supplierKey) && !existingDocIds.has(normToken(supplierDocId))) {
      existingKeys.add(supplierKey);
      existingDocIds.add(normToken(supplierDocId));
      newEntries.push({
        id: supplierDocId,
        purchaseOrderNo: poNo,
        subOrderId: rootSubId,
        date,
        partyName:
          canonicalOrder?.supplier || 'Amritsar Grain Export Ltd.',
        partyType: 'Supplier',
        brand,
        product: brand,
        qty: totalQty,
        amount: totalAmount,
        status: 'Placed',
      });
    }
  }

  return { canonicalOrder, newEntries };
}

function buildSubDisplayRef(sub: any, order: any, idx: number): string {
  const candidates = [
    sub?.supplierSubOrderNo,
    sub?.subOrderNo,
    sub?.id,
    sub?.subOrderId,
    sub?.buyerRequestNo,
    sub?.orderNo,
  ];
  for (const c of candidates) {
    const s = cleanIdString(c);
    if (s && !isPositionalSubOrderId(s)) return s;
  }
  const fallbackParent = cleanIdString(order?.poNumber || order?.id);
  return fallbackParent ? `${fallbackParent}#${idx + 1}` : `Row ${idx + 1}`;
}

function buildTargetKeyForSub(sub: any, order: any, isLegacySingleOrder: boolean): string {
  if (isLegacySingleOrder) {
    return cleanIdString(order?.subOrderId || order?.id || order?.poNumber || 'SINGLE');
  }
  return (
    cleanIdString(sub?.subOrderId) ||
    cleanIdString(sub?.supplierSubOrderNo) ||
    cleanIdString(sub?.id) ||
    getSubOrderStableKey(sub) ||
    getSubOrderCompositeKey(sub)
  );
}

/**
 * Inspects a Placed Order and all its PO-matched Ledger documents to detect
 * missing, positional, duplicate, or conflicting subOrderId links and surface
 * supporting matching evidence without mutating anything.
 */
export function inspectPoLedgerLinkage(
  order: any,
  poLedgerDocs: any[]
): PoLedgerLinkageReport {
  const parentOrderId = cleanIdString(order?.id || order?.purchaseOrderNo || order?.poNumber);
  const poNumber = cleanIdString(order?.poNumber || order?.purchaseOrderNo || order?.id);
  const supplier = sanitizeSupplierName(order?.supplier || order?.seller, 'DIRECT MILL');
  const editVersion = Number(order?.editVersion ?? 0);

  const poSet = new Set(
    [order?.id, order?.poNumber, order?.purchaseOrderNo]
      .filter(Boolean)
      .map(normPo)
      .filter(Boolean)
  );

  const scopedLedgers = (Array.isArray(poLedgerDocs) ? poLedgerDocs : []).filter((l) => {
    if (!l || !l.id) return false;
    const lPo = normPo(l.purchaseOrderNo || l.poNumber);
    return Boolean(lPo && poSet.has(lPo));
  });

  const rawSubs =
    Array.isArray(order?.originalOrders) && order.originalOrders.length > 0
      ? order.originalOrders
      : [order];
  const isLegacySingleOrder = !(
    Array.isArray(order?.originalOrders) && order.originalOrders.length > 0
  );
  const isMultiSubOrder = !isLegacySingleOrder && rawSubs.length > 1;

  // Determine proposed non-positional subOrderIds for display & repair planning
  const { order: withProposed } = ensureOrderHasPermanentSubOrderIds(order);
  const proposedSubs = isLegacySingleOrder
    ? [withProposed]
    : Array.isArray(withProposed?.originalOrders)
    ? withProposed.originalOrders
    : rawSubs;

  const subMeta = rawSubs.map((sub: any, idx: number) => {
    const authIds: string[] = isLegacySingleOrder
      ? Array.from(
          new Set(
            [order?.subOrderId, order?.id, order?.poNumber, order?.purchaseOrderNo]
              .map(cleanIdString)
              .filter((v) => v && !isPositionalSubOrderId(v))
          )
        )
      : extractNonPositionalSubIds(sub);
    const authNormSet = new Set<string>(authIds.map(normToken));
    const existingSubOrderId =
      cleanIdString(sub?.subOrderId) && !isPositionalSubOrderId(sub?.subOrderId)
        ? cleanIdString(sub.subOrderId)
        : null;
    const proposedSubOrderId = cleanIdString(proposedSubs[idx]?.subOrderId);
    const qty = round2(
      parseNum(
        sub?.qty ??
          sub?.totalQty ??
          (isLegacySingleOrder ? String(order?.items || '').match(/\d+(\.\d+)?/)?.[0] : 0)
      )
    );
    const rate = round2(parseNum(sub?.rate ?? sub?.price ?? order?.rate ?? 0));
    const amount = Math.round(qty * rate);

    return {
      index: idx,
      sub,
      targetKey: buildTargetKeyForSub(sub, order, isLegacySingleOrder),
      displayRef: buildSubDisplayRef(sub, order, idx),
      existingSubOrderId,
      proposedSubOrderId,
      authIds,
      authNormSet,
      buyer: String(sub?.buyer || sub?.partyName || order?.buyer || '').trim(),
      brand: String(sub?.brand || sub?.product || sub?.variety || order?.brand || order?.product || '').trim(),
      qty,
      rate,
      amount,
      status: String(sub?.status || order?.status || 'Approved').trim(),
    };
  });

  // Detect any authoritative ID token shared across two sibling sub-orders
  const tokenToSubIndices = new Map<string, number[]>();
  subMeta.forEach((sm) => {
    sm.authNormSet.forEach((tok) => {
      const arr = tokenToSubIndices.get(tok) || [];
      arr.push(sm.index);
      tokenToSubIndices.set(tok, arr);
    });
  });

  const classifyLedgerList = (ledgers: any[]): LedgerLinkSummary[] => {
    return ledgers.map((l) => {
      const rawSubId = cleanIdString(l.subOrderId);
      const isPos = isPositionalSubOrderId(rawSubId);
      const lTokens = [l.subOrderId, l.subOrderNo, l.supplierSubOrderNo]
        .map(normToken)
        .filter((t) => t && !isPositionalSubOrderId(t));

      let linkedSubIdx: number | null = null;
      let hasAmbiguousOwner = false;

      if (lTokens.length > 0) {
        const matchedIndices = new Set<number>();
        subMeta.forEach((sm) => {
          if (lTokens.some((lt) => sm.authNormSet.has(lt))) {
            matchedIndices.add(sm.index);
          }
        });
        if (matchedIndices.size === 1) {
          linkedSubIdx = Array.from(matchedIndices)[0];
        } else if (matchedIndices.size > 1) {
          hasAmbiguousOwner = true;
        }
      } else if (!isMultiSubOrder && !isPos && !rawSubId && ledgers.length === 1 && subMeta.length === 1) {
        // Legacy single-sub PO with exactly one unlinked ledger: wait — mark UNLINKED if subOrderId is missing
        // so single-POs also explicitly confirm/get permanent subOrderId when repaired, while Edit Correction's
        // existing single-PO unlinked fallback continues to work cleanly.
        linkedSubIdx = null;
      }

      let linkState: LedgerLinkSummary['linkState'] = 'UNLINKED';
      if (isPos) {
        linkState = 'POSITIONAL';
      } else if (linkedSubIdx !== null && !hasAmbiguousOwner) {
        linkState = 'LINKED';
      } else if (lTokens.length > 0) {
        linkState = 'ORPHAN_LINK';
      }

      return {
        id: cleanIdString(l.id),
        purchaseOrderNo: cleanIdString(l.purchaseOrderNo || l.poNumber),
        partyType: String(l.partyType || '').trim(),
        partyName: String(l.partyName || '').trim(),
        brand: String(l.brand || l.product || '').trim(),
        qty: round2(parseNum(l.qty)),
        amount: Math.round(parseNum(l.amount)),
        date: String(l.date || '').trim(),
        status: String(l.status || '').trim(),
        paymentStatus: String(l.paymentStatus || '').trim(),
        currentSubOrderId: rawSubId || null,
        isPositional: isPos,
        linkState,
        linkedSubOrderIndex: linkedSubIdx,
        linkedSubOrderKey: linkedSubIdx !== null ? subMeta[linkedSubIdx].targetKey : null,
      };
    });
  };

  const rawBuyerLedgers = scopedLedgers.filter(
    (l) => String(l.partyType || '').trim() === 'Buyer'
  );
  const rawSupplierLedgers = scopedLedgers.filter(
    (l) => String(l.partyType || '').trim() === 'Supplier'
  );

  const buyerLedgers = classifyLedgerList(rawBuyerLedgers);
  const supplierLedgers = classifyLedgerList(rawSupplierLedgers);

  const subOrders: SubOrderLinkSummary[] = subMeta.map((sm) => {
    const linkedBuyers = buyerLedgers.filter((l) => l.linkedSubOrderIndex === sm.index);
    const linkedSuppliers = supplierLedgers.filter((l) => l.linkedSubOrderIndex === sm.index);

    const hasSharedToken = Array.from(sm.authNormSet as Set<string>).some(
      (tok) => (tokenToSubIndices.get(tok)?.length || 0) > 1
    );

    const unlinkedOrPosForSameBuyer = buyerLedgers.filter(
      (l) =>
        l.linkState !== 'LINKED' &&
        normParty(l.partyName) === normParty(sm.buyer)
    );

    let buyerLinkState: SubOrderLinkSummary['buyerLinkState'] = 'UNLINKED';
    if (hasSharedToken) {
      buyerLinkState = 'CONFLICT';
    } else if (linkedBuyers.length > 1) {
      buyerLinkState = 'AMBIGUOUS';
    } else if (linkedBuyers.length === 1) {
      buyerLinkState =
        isMultiSubOrder && unlinkedOrPosForSameBuyer.length > 0 ? 'AMBIGUOUS' : 'LINKED';
    } else if (
      buyerLedgers.some(
        (l) => l.linkState === 'POSITIONAL' && normParty(l.partyName) === normParty(sm.buyer)
      )
    ) {
      buyerLinkState = 'POSITIONAL';
    } else if (!isMultiSubOrder && buyerLedgers.length === 1 && unlinkedOrPosForSameBuyer.length === 1) {
      // Single-buyer PO with 1 unlinked ledger still needs a permanent link if repaired explicitly,
      // though order correction also allows single-PO unlinked fallback when not ambiguous.
      buyerLinkState = 'UNLINKED';
    }

    return {
      index: sm.index,
      targetKey: sm.targetKey,
      displayRef: sm.displayRef,
      existingSubOrderId: sm.existingSubOrderId,
      proposedSubOrderId: sm.proposedSubOrderId,
      authoritativeIds: sm.authIds,
      buyer: sm.buyer,
      brand: sm.brand,
      qty: sm.qty,
      rate: sm.rate,
      amount: sm.amount,
      status: sm.status,
      buyerLinkState,
      linkedBuyerLedgerIds: linkedBuyers.map((l) => l.id),
      linkedSupplierLedgerIds: linkedSuppliers.map((l) => l.id),
    };
  });

  // Build deterministic evidence suggestions WITHOUT using array position or fuzzy matching
  const buildSuggestions = (
    ledgers: LedgerLinkSummary[],
    partyKind: 'Buyer' | 'Supplier'
  ): SuggestedLedgerMapping[] => {
    const unlinked = ledgers.filter((l) => l.linkState !== 'LINKED');

    // First compute candidate indices & scores for each unlinked ledger
    const rawEval = unlinked.map((ledger) => {
      const evidenceBySubOrderIndex: Record<number, LinkageEvidenceItem[]> = {};
      const strongMatchedIndices: number[] = [];

      subMeta.forEach((sm) => {
        const items: LinkageEvidenceItem[] = [];
        const qtyMatch = round2(ledger.qty) === round2(sm.qty) && sm.qty > 0;
        const amtMatch = Math.round(ledger.amount) === sm.amount && sm.amount > 0;
        const brandMatch =
          normParty(ledger.brand) && normParty(ledger.brand) === normParty(sm.brand);

        if (partyKind === 'Buyer') {
          const buyerExact =
            Boolean(normParty(ledger.partyName)) &&
            normParty(ledger.partyName) === normParty(sm.buyer);
          items.push({
            code: 'BUYER_EXACT',
            label: buyerExact ? `Buyer matches "${sm.buyer}"` : `Buyer differs ("${ledger.partyName}" vs "${sm.buyer}")`,
            positive: buyerExact,
          });
          if (qtyMatch) items.push({ code: 'QTY_EXACT', label: `Qty matches (${sm.qty} QTL)`, positive: true });
          if (amtMatch) items.push({ code: 'AMT_EXACT', label: `Amount matches (₹${sm.amount})`, positive: true });
          if (brandMatch) items.push({ code: 'BRAND_EXACT', label: `Brand matches`, positive: true });

          // Strong candidate if Buyer exact + (Qty or Amount matches when known)
          const subAlreadyHasLinkedBuyer =
            subOrders[sm.index].linkedBuyerLedgerIds.length > 0;
          if (!subAlreadyHasLinkedBuyer && buyerExact && (qtyMatch || amtMatch || !isMultiSubOrder)) {
            strongMatchedIndices.push(sm.index);
          }
        } else {
          const supExact =
            Boolean(normParty(ledger.partyName)) &&
            normParty(sanitizeSupplierName(ledger.partyName)) === normParty(supplier);
          items.push({
            code: 'SUPPLIER_EXACT',
            label: supExact ? `Supplier matches` : `Supplier differs`,
            positive: supExact,
          });
          if (qtyMatch) items.push({ code: 'QTY_EXACT', label: `Qty matches (${sm.qty} QTL)`, positive: true });
          if (amtMatch) items.push({ code: 'AMT_EXACT', label: `Amount matches (₹${sm.amount})`, positive: true });
          if (brandMatch) items.push({ code: 'BRAND_EXACT', label: `Brand matches`, positive: true });

          const subAlreadyHasLinkedSupplier =
            subOrders[sm.index].linkedSupplierLedgerIds.length > 0;
          if (!subAlreadyHasLinkedSupplier && supExact && (qtyMatch || amtMatch || !isMultiSubOrder)) {
            strongMatchedIndices.push(sm.index);
          }
        }

        evidenceBySubOrderIndex[sm.index] = items;
      });

      return { ledger, evidenceBySubOrderIndex, strongMatchedIndices };
    });

    // Count how many unlinked ledgers claim each sub-order strongly so duplicate buyer/qty/rate
    // rows are strictly flagged AMBIGUOUS and NEVER auto-matched positionally
    const subClaimCounts = new Map<number, number>();
    rawEval.forEach((ev) => {
      ev.strongMatchedIndices.forEach((idx) => {
        subClaimCounts.set(idx, (subClaimCounts.get(idx) || 0) + 1);
      });
    });

    return rawEval.map((ev) => {
      if (ev.strongMatchedIndices.length === 1) {
        const targetIdx = ev.strongMatchedIndices[0];
        if ((subClaimCounts.get(targetIdx) || 0) === 1) {
          const sm = subMeta[targetIdx];
          const posLabels = (ev.evidenceBySubOrderIndex[targetIdx] || [])
            .filter((x) => x.positive)
            .map((x) => x.label);
          return {
            ledgerId: ev.ledger.id,
            partyType: partyKind,
            suggestedSubOrderIndex: targetIdx,
            suggestedSubOrderKey: sm.targetKey,
            confidence: 'UNIQUE_EVIDENCE',
            candidateSubOrderIndices: [targetIdx],
            evidenceBySubOrderIndex: ev.evidenceBySubOrderIndex,
            explanation: `Unique supporting evidence → ${sm.displayRef} (${posLabels.join(', ')}). Requires Admin confirmation.`,
          };
        }
      }

      if (ev.strongMatchedIndices.length >= 1) {
        return {
          ledgerId: ev.ledger.id,
          partyType: partyKind,
          suggestedSubOrderIndex: null,
          suggestedSubOrderKey: null,
          confidence: 'AMBIGUOUS',
          candidateSubOrderIndices: ev.strongMatchedIndices,
          evidenceBySubOrderIndex: ev.evidenceBySubOrderIndex,
          explanation:
            'Multiple sub-orders or ledgers share identical buyer/quantity/rate. Manual Admin verification is required.',
        };
      }

      return {
        ledgerId: ev.ledger.id,
        partyType: partyKind,
        suggestedSubOrderIndex: null,
        suggestedSubOrderKey: null,
        confidence: 'NONE',
        candidateSubOrderIndices: [],
        evidenceBySubOrderIndex: ev.evidenceBySubOrderIndex,
        explanation: 'No unique automatic evidence found. Select the matching sub-order explicitly.',
      };
    });
  };

  const suggestedBuyerMappings = buildSuggestions(buyerLedgers, 'Buyer');
  const suggestedSupplierMappings = buildSuggestions(supplierLedgers, 'Supplier');

  const unlinkedBuyerCount = buyerLedgers.filter((l) => l.linkState !== 'LINKED').length;
  const unlinkedSupplierCount = supplierLedgers.filter((l) => l.linkState !== 'LINKED').length;
  const subMissingLink = subOrders.some((s) => s.buyerLinkState !== 'LINKED');
  const anySubMissingExplicitPermanentId =
    !isLegacySingleOrder
      ? rawSubs.some((s: any) => !cleanIdString(s?.subOrderId) || isPositionalSubOrderId(s?.subOrderId))
      : !cleanIdString(order?.subOrderId) || isPositionalSubOrderId(order?.subOrderId);

  const needsBuyerRepair =
    isMultiSubOrder
      ? unlinkedBuyerCount > 0 || subMissingLink || anySubMissingExplicitPermanentId
      : unlinkedBuyerCount > 0 ||
        buyerLedgers.some((l) => l.isPositional) ||
        subOrders.some((s) => s.buyerLinkState === 'CONFLICT' || s.buyerLinkState === 'AMBIGUOUS');

  const needsSupplierRepair = unlinkedSupplierCount > 0;
  const needsRepair = needsBuyerRepair || needsSupplierRepair;
  const isFullyLinked = !needsRepair && unlinkedBuyerCount === 0 && unlinkedSupplierCount === 0;

  let blockingReason: string | null = null;
  if (needsBuyerRepair) {
    blockingReason = `${unlinkedBuyerCount} Buyer Ledger record(s) for PO ${poNumber} lack verified non-positional subOrderId links across ${subOrders.length} sub-order(s).`;
  } else if (needsSupplierRepair) {
    blockingReason = `${unlinkedSupplierCount} Supplier Ledger record(s) for PO ${poNumber} lack verified non-positional subOrderId links.`;
  }

  return {
    parentOrderId,
    poNumber,
    supplier,
    editVersion,
    isLegacySingleOrder,
    isMultiSubOrder,
    needsRepair,
    needsBuyerRepair,
    needsSupplierRepair,
    isFullyLinked,
    blockingReason,
    subOrders,
    buyerLedgers,
    supplierLedgers,
    suggestedBuyerMappings,
    suggestedSupplierMappings,
  };
}

function resolveRepairTargetSubIndex(
  order: any,
  targetSpec: SubOrderTargetSpec & { fallbackSubIndex?: number }
): { index: number; subOrder: any | null; isLegacySingleOrder: boolean; error?: string } {
  const subs = Array.isArray(order?.originalOrders) ? order.originalOrders : [];
  if (subs.length === 0) {
    return { index: 0, subOrder: order, isLegacySingleOrder: true };
  }

  const res = resolveUniqueSubOrderIndex(subs, targetSpec);
  if (res.index !== -1) {
    return { index: res.index, subOrder: subs[res.index], isLegacySingleOrder: false };
  }

  // Only for historical repair when two sub-orders on originalOrders themselves have no distinguishing
  // IDs or unique composite key, allow explicit verified index inside range (never guessing implicitly).
  if (
    typeof targetSpec.fallbackSubIndex === 'number' &&
    Number.isInteger(targetSpec.fallbackSubIndex) &&
    targetSpec.fallbackSubIndex >= 0 &&
    targetSpec.fallbackSubIndex < subs.length
  ) {
    return {
      index: targetSpec.fallbackSubIndex,
      subOrder: subs[targetSpec.fallbackSubIndex],
      isLegacySingleOrder: false,
    };
  }

  return {
    index: -1,
    subOrder: null,
    isLegacySingleOrder: false,
    error: res.error || 'Unable to identify target sub-order for link repair.',
  };
}

/**
 * Pure transactional planner for atomic Legacy Ledger Link Repair.
 * Enforces:
 * - Strict one-to-one mapping (no duplicates, no overwriting conflicting existing links)
 * - Completeness for all unlinked Buyer Ledgers on grouped POs
 * - Permanent non-positional subOrderId preservation/generation
 * - ZERO modification to buyer names, suppliers, quantities, rates, amounts, payments, or notifications
 * - Append-only audit log entry (`LEDGER_LINK_REPAIRED`)
 */
export function planLegacyLedgerLinkRepair(
  currentOrder: any,
  poLedgerDocs: any[],
  input: LegacyLinkRepairInput,
  verifiedEditor: VerifiedEditorActor,
  options?: {
    timestampValue?: any;
    timestampIso?: string;
  }
): PlanLinkRepairResult {
  if (!currentOrder || typeof currentOrder !== 'object') {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      error: 'Placed Order does not exist in Firestore.',
    };
  }

  if (!verifiedEditor || !verifiedEditor.uid || !verifiedEditor.email) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      error: 'Verified administrator identity is required.',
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
      error: `Order was modified concurrently (expected v${input.expectedEditVersion}, current v${currentVersion}). Reload and try again.`,
    };
  }

  const reason = String(input.reason || '').trim();
  if (reason.length < 3) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      error: 'Audit reason (at least 3 characters) is required for legacy link repair.',
    };
  }

  const buyerMappings = Array.isArray(input.buyerMappings) ? input.buyerMappings : [];
  const supplierMappings = Array.isArray(input.supplierMappings) ? input.supplierMappings : [];

  if (buyerMappings.length === 0 && supplierMappings.length === 0) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      error: 'At least one sub-order to Ledger mapping is required.',
    };
  }

  const report = inspectPoLedgerLinkage(currentOrder, poLedgerDocs);
  const ledgerById = new Map<string, any>();
  (Array.isArray(poLedgerDocs) ? poLedgerDocs : []).forEach((l) => {
    if (l && l.id) ledgerById.set(cleanIdString(l.id), l);
  });

  const ledgerSummaryById = new Map<string, LedgerLinkSummary>();
  [...report.buyerLedgers, ...report.supplierLedgers].forEach((ls) => {
    ledgerSummaryById.set(ls.id, ls);
  });

  // Track claimed sub-order indices per partyType to guarantee 1-to-1 bijective mapping
  const validatePartyMappings = (
    mappings: LegacyLedgerMappingEntry[],
    partyKind: 'Buyer' | 'Supplier'
  ): { ok: true; pairs: Array<{ ledger: any; summary: LedgerLinkSummary; subIdx: number }> } | { ok: false; code: any; error: string } => {
    const seenLedgers = new Set<string>();
    const seenSubIndices = new Set<number>();
    const pairs: Array<{ ledger: any; summary: LedgerLinkSummary; subIdx: number }> = [];

    // Also include already validly linked ledgers on sub-orders so new mappings cannot steal them
    const alreadyLinkedSubIndices = new Map<number, string>();
    report.subOrders.forEach((so) => {
      const existingIds =
        partyKind === 'Buyer' ? so.linkedBuyerLedgerIds : so.linkedSupplierLedgerIds;
      if (existingIds.length > 0) {
        alreadyLinkedSubIndices.set(so.index, existingIds[0]);
      }
    });

    for (const entry of mappings) {
      const lId = cleanIdString(entry?.ledgerId);
      if (!lId) {
        return { ok: false, code: 'VALIDATION_ERROR', error: 'Mapping entry is missing ledgerId.' };
      }
      if (seenLedgers.has(lId)) {
        return {
          ok: false,
          code: 'DUPLICATE_MAPPING',
          error: `Ledger "${lId}" is mapped more than once.`,
        };
      }
      seenLedgers.add(lId);

      const ledgerDoc = ledgerById.get(lId);
      const ledgerSum = ledgerSummaryById.get(lId);
      if (!ledgerDoc || !ledgerSum) {
        return {
          ok: false,
          code: 'VALIDATION_ERROR',
          error: `Ledger record "${lId}" does not belong to PO ${report.poNumber} or was not found.`,
        };
      }
      if (ledgerSum.partyType !== partyKind) {
        return {
          ok: false,
          code: 'VALIDATION_ERROR',
          error: `Ledger "${lId}" has partyType "${ledgerSum.partyType}", expected "${partyKind}".`,
        };
      }

      const resolved = resolveRepairTargetSubIndex(currentOrder, entry.subOrderTarget || {});
      if (resolved.index === -1 || !resolved.subOrder) {
        return {
          ok: false,
          code: 'AMBIGUOUS_SUBORDER',
          error: resolved.error || `Could not locate target sub-order for Ledger "${lId}".`,
        };
      }

      if (seenSubIndices.has(resolved.index)) {
        const subDisp = report.subOrders[resolved.index]?.displayRef || `Row ${resolved.index + 1}`;
        return {
          ok: false,
          code: 'DUPLICATE_MAPPING',
          error: `Multiple ${partyKind} Ledgers were mapped to the same sub-order (${subDisp}). One-to-one mapping is required.`,
        };
      }
      seenSubIndices.add(resolved.index);

      // Conflict check 1: Ledger already has a valid non-positional subOrderId pointing elsewhere
      if (
        ledgerSum.linkState === 'LINKED' &&
        ledgerSum.linkedSubOrderIndex !== null &&
        ledgerSum.linkedSubOrderIndex !== resolved.index
      ) {
        return {
          ok: false,
          code: 'CONFLICTING_EXISTING_LINK',
          error: `Ledger "${lId}" is already permanently linked (${ledgerSum.currentSubOrderId}) to another sub-order.`,
        };
      }

      // Conflict check 2: Target sub-order already has a different linked ledger of the same partyType
      const existingOwnerLedger = alreadyLinkedSubIndices.get(resolved.index);
      if (existingOwnerLedger && existingOwnerLedger !== lId) {
        const subDisp = report.subOrders[resolved.index]?.displayRef || `Row ${resolved.index + 1}`;
        return {
          ok: false,
          code: 'CONFLICTING_EXISTING_LINK',
          error: `Sub-order ${subDisp} already has a verified ${partyKind} Ledger link (${existingOwnerLedger}). Cannot overwrite with "${lId}".`,
        };
      }

      pairs.push({ ledger: ledgerDoc, summary: ledgerSum, subIdx: resolved.index });
    }

    return { ok: true, pairs };
  };

  const buyerCheck = validatePartyMappings(buyerMappings, 'Buyer');
  if (buyerCheck.ok === false) {
    return { ok: false, code: buyerCheck.code, error: buyerCheck.error };
  }

  const supplierCheck = validatePartyMappings(supplierMappings, 'Supplier');
  if (supplierCheck.ok === false) {
    return { ok: false, code: supplierCheck.code, error: supplierCheck.error };
  }

  // Enforce completeness: all unlinked/positional Buyer Ledgers on this PO must be covered
  const mappedBuyerIds = new Set(buyerCheck.pairs.map((p) => p.summary.id));
  const missingBuyerLedgers = report.buyerLedgers.filter(
    (l) => l.linkState !== 'LINKED' && !mappedBuyerIds.has(l.id)
  );
  if (missingBuyerLedgers.length > 0) {
    return {
      ok: false,
      code: 'INCOMPLETE_MAPPING',
      error: `All unlinked Buyer Ledger records on PO ${report.poNumber} must be mapped together (${missingBuyerLedgers
        .map((l) => l.id)
        .join(', ')} remaining).`,
    };
  }

  // Compute canonical permanent non-positional subOrderIds for all sub-orders on this PO
  const { order: orderWithPermanentIds } = ensureOrderHasPermanentSubOrderIds(currentOrder);
  const nextSubsSource = report.isLegacySingleOrder
    ? [orderWithPermanentIds]
    : orderWithPermanentIds.originalOrders;

  const timestampIso = options?.timestampIso || new Date().toISOString();
  const cleanOrderId = report.parentOrderId;
  const requestId =
    cleanIdString(input.requestId) ||
    `REPAIR_${cleanOrderId}_${Date.now().toString(36).toUpperCase()}`;

  const changes: OrderFieldChange[] = [];
  const ledgerPatchUpdates: Array<{ ledgerId: string; patch: Record<string, any>; merged: any }> = [];
  const assignedMap = new Map<
    number,
    {
      subOrderIndex: number;
      subOrderRef: string;
      subOrderId: string;
      buyer: string;
      buyerLedgerId?: string;
      supplierLedgerId?: string;
    }
  >();

  const getCanonicalSubId = (idx: number): string => {
    const s = nextSubsSource[idx];
    return cleanIdString(s?.subOrderId);
  };

  const applyLedgerPairs = (
    pairs: Array<{ ledger: any; summary: LedgerLinkSummary; subIdx: number }>,
    kind: 'Buyer' | 'Supplier'
  ) => {
    for (const pair of pairs) {
      const targetSubId = getCanonicalSubId(pair.subIdx);
      const subMeta = report.subOrders[pair.subIdx];
      const existingRec = assignedMap.get(pair.subIdx) || {
        subOrderIndex: pair.subIdx,
        subOrderRef: subMeta.displayRef,
        subOrderId: targetSubId,
        buyer: subMeta.buyer,
      };
      if (kind === 'Buyer') existingRec.buyerLedgerId = pair.summary.id;
      else existingRec.supplierLedgerId = pair.summary.id;
      assignedMap.set(pair.subIdx, existingRec);

      const oldLedgerSubId = pair.summary.currentSubOrderId || '(missing)';
      if (normToken(pair.summary.currentSubOrderId) !== normToken(targetSubId)) {
        const patch = {
          subOrderId: targetSubId,
          lastLinkRepairedAt: timestampIso,
          _lastLinkRepairLogId: requestId,
        };
        ledgerPatchUpdates.push({
          ledgerId: pair.summary.id,
          patch,
          merged: { ...pair.ledger, ...patch },
        });
        changes.push({
          field: `ledger.${pair.summary.id}.subOrderId`,
          label: `${kind} Ledger ${pair.summary.id} → ${subMeta.displayRef} (${subMeta.buyer})`,
          oldValue: oldLedgerSubId,
          newValue: targetSubId,
        });
      }
    }
  };

  applyLedgerPairs(buyerCheck.pairs, 'Buyer');
  applyLedgerPairs(supplierCheck.pairs, 'Supplier');

  // Check if any sub-order on placed_orders itself needed `subOrderId` persisted
  let orderNeedsSubIdWrite = false;
  if (report.isLegacySingleOrder) {
    const prevRootSub = cleanIdString(currentOrder.subOrderId);
    const nextRootSub = cleanIdString(orderWithPermanentIds.subOrderId);
    if (normToken(prevRootSub) !== normToken(nextRootSub)) {
      orderNeedsSubIdWrite = true;
      changes.push({
        field: 'subOrderId',
        label: `Order ${report.poNumber} Permanent Sub-Order ID`,
        oldValue: prevRootSub || '(missing)',
        newValue: nextRootSub,
      });
    }
  } else {
    const origArr = Array.isArray(currentOrder.originalOrders) ? currentOrder.originalOrders : [];
    origArr.forEach((origSub: any, idx: number) => {
      const prevSub = cleanIdString(origSub?.subOrderId);
      const nextSub = cleanIdString(nextSubsSource[idx]?.subOrderId);
      if (normToken(prevSub) !== normToken(nextSub)) {
        orderNeedsSubIdWrite = true;
        changes.push({
          field: `originalOrders[${idx}].subOrderId`,
          label: `Sub-Order ${report.subOrders[idx]?.displayRef || idx + 1} (${report.subOrders[idx]?.buyer}) Permanent ID`,
          oldValue: prevSub || '(missing)',
          newValue: nextSub,
        });
      }
    });
  }

  if (ledgerPatchUpdates.length === 0 && !orderNeedsSubIdWrite) {
    return {
      ok: false,
      code: 'NO_CHANGES',
      error: 'All selected sub-orders and Ledger records already share valid permanent subOrderId links.',
    };
  }

  const nextEditVersion = currentVersion + 1;
  const updatedOrderUpdateFields: Record<string, any> = {
    editVersion: nextEditVersion,
    lastEditedAt: timestampIso,
    lastEditedBy: verifiedEditor.name || verifiedEditor.email,
    _lastCorrectionLogId: requestId,
  };

  if (report.isLegacySingleOrder) {
    updatedOrderUpdateFields.subOrderId = cleanIdString(orderWithPermanentIds.subOrderId);
  } else {
    updatedOrderUpdateFields.originalOrders = orderWithPermanentIds.originalOrders;
  }

  const mergedOrderData = {
    ...currentOrder,
    ...updatedOrderUpdateFields,
  };

  const affectedLedgerDocIds = ledgerPatchUpdates.map((u) => u.ledgerId);
  const firstAssigned = Array.from(assignedMap.values())[0];

  const auditLog: PlacedOrderEditLog = {
    id: requestId,
    requestId,
    parentOrderId: cleanOrderId,
    poNumber: report.poNumber,
    subOrderId: firstAssigned?.subOrderId || null,
    supplierSubOrderNo: firstAssigned?.subOrderRef || null,
    actionType: 'LEDGER_LINK_REPAIRED',
    changes,
    previousBuyer: null,
    newBuyer: null,
    previousBuyerId: null,
    newBuyerId: null,
    editorUid: verifiedEditor.firebaseUid || verifiedEditor.uid,
    editorName: verifiedEditor.name || verifiedEditor.email,
    editorEmail: (verifiedEditor.firebaseEmail || verifiedEditor.email).toLowerCase(),
    editorAuthMethod: verifiedEditor.authMethod,
    timestamp: options?.timestampValue !== undefined ? options.timestampValue : timestampIso,
    timestampIso,
    reason,
    ledgerSyncOutcome: 'Synced',
    affectedLedgerDocIds,
    expectedEditVersion: currentVersion,
    newEditVersion: nextEditVersion,
  };

  return {
    ok: true,
    plan: {
      parentOrderId: cleanOrderId,
      poNumber: report.poNumber,
      supplier: report.supplier,
      isLegacySingleOrder: report.isLegacySingleOrder,
      assignedSubOrderIds: Array.from(assignedMap.values()),
      updatedOrderUpdateFields,
      mergedOrderData,
      ledgerPatchUpdates,
      affectedLedgerDocIds,
      auditLog,
    },
  };
}
