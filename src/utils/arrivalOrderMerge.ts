/**
 * Concurrency-Safe Arrival Entry & Grouped PO Merging Utilities
 *
 * Ensures single-buyer or partial Arrival Entry updates inside grouped Purchase Orders:
 * - Match sub-orders strictly by stable unique identifiers (never array index or bare buyer name)
 * - Reject ambiguous matches rather than modifying the wrong buyer
 * - Preserve every other buyer and their original quantities, rates, brands, and identifiers
 * - Safely compute grouped PO totals without collapsing to ₹0 when sub-order quantities are missing
 */

import { getSubOrderStableKey, verifySubOrderUniqueness } from './orderNotificationMerge.js';

export interface SubOrderArrivalSpec {
  targetKey?: string;
  id?: string;
  subOrderId?: string;
  supplierSubOrderNo?: string;
  subOrderNo?: string;
  buyerRequestNo?: string;
  orderNo?: string;
  itemRef?: string;
  compositeKey?: string;
  arrivedQty?: number;
  settledRate?: number;
  billNo?: string;
  lhPerQtl?: number;
  lhAccepted?: boolean;
  arrivedAt?: string;
  vehicleNo?: string;
  accumulatePartial?: boolean;
}

export interface ApplyArrivalUpdateOptions {
  updates: SubOrderArrivalSpec[];
  lhRate?: number;
  lhAccepted?: boolean;
  fallbackOrderBillNo?: string;
  defaultArrivedAt?: string;
}

export interface ApplyArrivalUpdateResult {
  shouldAbort: boolean;
  abortReason?: string;
  updateFields?: Record<string, any>;
  data?: any;
  result?: {
    matchedSubKeys: string[];
    arrivedSubCount: number;
    totalSubCount: number;
    isFullyArrived: boolean;
  };
}

export interface ApplyArrivalRevertOptions {
  subOrderId?: string;
  supplierSubOrderNo?: string;
  subOrderNo?: string;
  compositeKey?: string;
  billNo?: string;
  partyName?: string;
}

function parseNumeric(val: any): number {
  if (typeof val === 'number') return isNaN(val) ? 0 : val;
  if (val === undefined || val === null || val === '') return 0;
  const cleaned = String(val).replace(/[^0-9.-]/g, '');
  const n = parseFloat(cleaned);
  return isNaN(n) ? 0 : n;
}

function normalizeIdToken(val: any): string {
  if (val === undefined || val === null) return '';
  return String(val).trim().replace(/^#/, '').toLowerCase();
}

export function getSubOrderCompositeKey(sub: any): string {
  if (!sub || typeof sub !== 'object') return '';
  const buyer = String(sub.buyer || sub.partyName || '').trim().toLowerCase();
  const brand = String(sub.brand || sub.product || '').trim().toLowerCase();
  const qty = String(sub.qty ?? sub.totalQty ?? '').trim();
  const rate = String(sub.rate ?? sub.price ?? '').trim();
  if (!buyer && !brand) return '';
  return `comp:${buyer}:${brand}:${qty}:${rate}`;
}

/**
 * Resolves a unique index in `subOrders` for a target spec, strictly without positional array index
 * or bare buyer-name fallback when multiple sub-orders could match.
 * Returns { index, error } where `index === -1` means no match or ambiguous match.
 */
export function resolveUniqueSubOrderIndex(
  subOrders: any[],
  spec: SubOrderArrivalSpec | string
): { index: number; error?: string } {
  if (!Array.isArray(subOrders) || subOrders.length === 0) {
    return { index: -1, error: 'No sub-orders available to match' };
  }

  const normalizedSpec: SubOrderArrivalSpec =
    typeof spec === 'string' ? { targetKey: spec } : spec;

  const uniqueness = verifySubOrderUniqueness(subOrders);
  const dupStableKeys = new Set(
    uniqueness.duplicateKeys.map((k) => normalizeIdToken(k))
  );

  const compositeCounts = new Map<string, number>();
  const idTokenCounts = new Map<string, number>();

  subOrders.forEach((sub) => {
    if (!sub || typeof sub !== 'object') return;
    const comp = getSubOrderCompositeKey(sub);
    if (comp) {
      compositeCounts.set(comp, (compositeCounts.get(comp) || 0) + 1);
    }
    const perSubTokens = new Set(
      [
        sub.supplierSubOrderNo,
        sub.subOrderNo,
        sub.id,
        sub.subOrderId,
        sub.buyerRequestNo,
        sub.orderNo,
        sub.itemRef,
      ]
        .map(normalizeIdToken)
        .filter(Boolean)
    );
    perSubTokens.forEach((tok) => {
      idTokenCounts.set(tok, (idTokenCounts.get(tok) || 0) + 1);
    });
  });

  // Candidate ID tokens sorted by strict priority (persistent -> explicit -> targetKey)
  const rawTokens = [
    normalizedSpec.subOrderId,
    normalizedSpec.supplierSubOrderNo,
    normalizedSpec.subOrderNo,
    normalizedSpec.id,
    normalizedSpec.buyerRequestNo,
    normalizedSpec.orderNo,
    normalizedSpec.itemRef,
    normalizedSpec.targetKey && !String(normalizedSpec.targetKey).startsWith('comp:')
      ? normalizedSpec.targetKey
      : undefined,
  ]
    .map(normalizeIdToken)
    .filter(Boolean);

  // Reject legacy positional fallback tokens like "sub-0" unless a sub-order explicitly owns that literal id
  const explicitTokenSet = Array.from(new Set(rawTokens));

  for (const token of explicitTokenSet) {
    if ((idTokenCounts.get(token) || 0) > 1 || dupStableKeys.has(token)) {
      return {
        index: -1,
        error: `Ambiguous sub-order identifier "${token}" matches multiple entries in originalOrders`,
      };
    }

    const matchingIndices: number[] = [];
    subOrders.forEach((sub, idx) => {
      if (!sub || typeof sub !== 'object') return;
      const subTokens = [
        sub.supplierSubOrderNo,
        sub.subOrderNo,
        sub.id,
        sub.subOrderId,
        sub.buyerRequestNo,
        sub.orderNo,
        sub.itemRef,
      ]
        .map(normalizeIdToken)
        .filter(Boolean);

      if (subTokens.includes(token)) {
        matchingIndices.push(idx);
      }
    });

    if (matchingIndices.length === 1) {
      return { index: matchingIndices[0] };
    }
    if (matchingIndices.length > 1) {
      return {
        index: -1,
        error: `Ambiguous sub-order identifier "${token}" matched ${matchingIndices.length} sub-orders`,
      };
    }
  }

  // Fallback to composite key ONLY if uniquely identifying a single sub-order
  const compCandidate =
    normalizedSpec.compositeKey ||
    (normalizedSpec.targetKey && String(normalizedSpec.targetKey).startsWith('comp:')
      ? normalizedSpec.targetKey
      : '');

  if (compCandidate) {
    const count = compositeCounts.get(compCandidate) || 0;
    if (count > 1) {
      return {
        index: -1,
        error: `Ambiguous composite sub-order key "${compCandidate}" matches ${count} entries`,
      };
    }
    if (count === 1) {
      const idx = subOrders.findIndex((sub) => getSubOrderCompositeKey(sub) === compCandidate);
      if (idx !== -1) return { index: idx };
    }
  }

  return {
    index: -1,
    error: `Sub-order identifier "${explicitTokenSet[0] || compCandidate || 'unknown'}" not found in grouped PO`,
  };
}

/**
 * Concurrency-safe update function for `runPlacedOrderTransaction` when recording
 * single-buyer or multi-buyer Arrival Entries on a placed_orders document.
 */
export function applySubOrderArrivalUpdate(
  currentDoc: any,
  options: ApplyArrivalUpdateOptions
): ApplyArrivalUpdateResult {
  if (!currentDoc || typeof currentDoc !== 'object') {
    return { shouldAbort: true, abortReason: 'Order document missing' };
  }

  const nowIso = options.defaultArrivedAt || new Date().toISOString();
  const lhRateToUse = Number(options.lhRate) || 0;
  const isLhAccepted = options.lhAccepted !== undefined ? Boolean(options.lhAccepted) : true;
  const updates = Array.isArray(options.updates) ? options.updates : [];

  const hasSubOrders =
    Array.isArray(currentDoc.originalOrders) && currentDoc.originalOrders.length > 0;

  // Single-order (non-grouped) PO path
  if (!hasSubOrders) {
    const spec = updates[0] || {};
    const origQty =
      parseNumeric(currentDoc.qty || currentDoc.totalQty) ||
      parseNumeric(String(currentDoc.items || '').match(/\d+(\.\d+)?/)?.[0]) ||
      0;
    const priorArrived = spec.accumulatePartial ? parseNumeric(currentDoc.arrivedQty) : 0;
    const incomingQty = spec.arrivedQty !== undefined ? parseNumeric(spec.arrivedQty) : origQty;
    const nextArrivedQty = spec.accumulatePartial ? priorArrived + incomingQty : incomingQty;
    const isFull = !spec.accumulatePartial || origQty <= 0 || nextArrivedQty >= origQty;
    const subLh = isLhAccepted ? Math.round(nextArrivedQty * lhRateToUse) : 0;
    const enteredBill = (spec.billNo || options.fallbackOrderBillNo || '').trim();
    const finalBill =
      enteredBill || String(currentDoc.actualSupplierBillNo || currentDoc.billNo || '').trim();

    const updateFields: Record<string, any> = {
      status: isFull ? 'Arrived' : 'Partial Arrival',
      isArrived: isFull,
      progress: isFull ? 100 : Math.max(50, Math.round((nextArrivedQty / (origQty || 1)) * 100)),
      arrivedQty: nextArrivedQty,
      settledRate:
        spec.settledRate !== undefined
          ? parseNumeric(spec.settledRate)
          : parseNumeric(currentDoc.settledRate || currentDoc.rate),
      billNo: finalBill,
      actualSupplierBillNo: finalBill,
      lhPerQtl: lhRateToUse,
      totalLh: subLh,
      lhAccepted: isLhAccepted,
      arrivedAt: spec.arrivedAt || currentDoc.arrivedAt || nowIso,
      ...(spec.vehicleNo ? { vehicleNo: spec.vehicleNo } : {}),
    };

    return {
      shouldAbort: false,
      updateFields,
      data: { ...currentDoc, ...updateFields },
      result: {
        matchedSubKeys: [String(currentDoc.id || '')],
        arrivedSubCount: isFull ? 1 : 0,
        totalSubCount: 1,
        isFullyArrived: isFull,
      },
    };
  }

  // Grouped PO path: resolve every targeted sub-order strictly by unique identity BEFORE mutating
  const latestSubs = currentDoc.originalOrders.map((s: any) => (s ? { ...s } : s));
  const resolvedTargets = new Map<number, SubOrderArrivalSpec>();
  const matchedSubKeys: string[] = [];

  if (updates.length === 0) {
    return { shouldAbort: true, abortReason: 'No sub-order arrival updates specified' };
  }

  for (const spec of updates) {
    const { index, error } = resolveUniqueSubOrderIndex(latestSubs, spec);
    if (index === -1) {
      return {
        shouldAbort: true,
        abortReason: error || 'Unable to uniquely resolve target sub-order',
      };
    }
    if (resolvedTargets.has(index)) {
      return {
        shouldAbort: true,
        abortReason: `Duplicate update targets resolved to the same sub-order index (${index})`,
      };
    }
    resolvedTargets.set(index, spec);
  }

  let totalVehicleLh = 0;
  let allSubOrdersArrived = true;
  const mergedBillNos: Record<string, string> = {
    ...(currentDoc.supplierBillNos || {}),
  };

  const updatedOriginalOrders = latestSubs.map((sub: any, idx: number) => {
    if (!sub || typeof sub !== 'object') return sub;
    const spec = resolvedTargets.get(idx);

    if (spec) {
      const origQty = parseNumeric(sub.qty || sub.totalQty);
      const priorArrived = spec.accumulatePartial ? parseNumeric(sub.arrivedQty) : 0;
      const incomingQty = spec.arrivedQty !== undefined ? parseNumeric(spec.arrivedQty) : origQty;
      const nextArrivedQty = spec.accumulatePartial ? priorArrived + incomingQty : incomingQty;
      const isFull = !spec.accumulatePartial || origQty <= 0 || nextArrivedQty >= origQty;

      const subLhRate = spec.lhPerQtl !== undefined ? Number(spec.lhPerQtl) : lhRateToUse;
      const subLhAccepted = spec.lhAccepted !== undefined ? Boolean(spec.lhAccepted) : isLhAccepted;
      const subLh = subLhAccepted ? Math.round(nextArrivedQty * subLhRate) : 0;
      totalVehicleLh += subLh;

      const enteredBill = (spec.billNo || '').trim();
      const subBill = enteredBill || String(sub.actualSupplierBillNo || sub.billNo || '').trim();

      const settledR =
        spec.settledRate !== undefined
          ? parseNumeric(spec.settledRate)
          : parseNumeric(sub.settledRate || sub.rate) || parseNumeric(currentDoc.rate) || 4200;

      const stableKey = getSubOrderStableKey(sub);
      if (stableKey) matchedSubKeys.push(stableKey);

      // Update bill mapping for this sub-order's persistent identifiers without erasing sibling entries
      if (subBill) {
        if (sub.id) mergedBillNos[String(sub.id)] = subBill;
        if (sub.supplierSubOrderNo) mergedBillNos[String(sub.supplierSubOrderNo)] = subBill;
        if (sub.subOrderNo) mergedBillNos[String(sub.subOrderNo)] = subBill;
      }

      if (!isFull) {
        allSubOrdersArrived = false;
      }

      return {
        ...sub,
        isArrived: isFull,
        status: isFull ? 'Arrived' : 'Partial Arrival',
        arrivedAt: spec.arrivedAt || nowIso,
        arrivedQty: nextArrivedQty,
        settledRate: settledR,
        actualSupplierBillNo: subBill,
        billNo: subBill,
        lhPerQtl: subLhRate,
        lh: subLh,
        lhAccepted: subLhAccepted,
        ...(spec.vehicleNo ? { vehicleNo: spec.vehicleNo } : {}),
      };
    }

    // Untargeted sibling sub-order: preserve 100% intact!
    const alreadyArrived = Boolean(sub.isArrived === true || sub.status === 'Arrived');
    if (!alreadyArrived) {
      allSubOrdersArrived = false;
    }
    if (sub.lh) {
      totalVehicleLh += Number(sub.lh) || 0;
    }
    return sub;
  });

  const arrivedSubCount = updatedOriginalOrders.filter(
    (s: any) => s && (s.isArrived === true || s.status === 'Arrived')
  ).length;
  const totalSubCount = updatedOriginalOrders.length;
  const isFullyArrived = totalSubCount > 0 && allSubOrdersArrived;
  const calculatedProgress = isFullyArrived
    ? 100
    : arrivedSubCount > 0
    ? Math.max(50, Math.round((arrivedSubCount / totalSubCount) * 100))
    : currentDoc.progress || 50;

  const anyArrived = updatedOriginalOrders.some(
    (s: any) => s && (s.isArrived === true || s.status === 'Arrived' || parseNumeric(s.arrivedQty) > 0)
  );
  const hasPartialSub = updatedOriginalOrders.some((s: any) => s && s.status === 'Partial Arrival');

  const firstSpecBill = updates.map((u) => (u.billNo || '').trim()).find(Boolean) || '';
  const fallbackBill = (options.fallbackOrderBillNo || '').trim();
  const primaryBillNo = firstSpecBill || fallbackBill || currentDoc.actualSupplierBillNo || currentDoc.billNo || '';

  const nextStatus = isFullyArrived
    ? 'Arrived'
    : hasPartialSub
    ? 'Partial Arrival'
    : arrivedSubCount > 0
    ? 'In Transit'
    : anyArrived
    ? 'Partial Arrival'
    : currentDoc.status || 'Approved';

  const updateFields: Record<string, any> = {
    status: nextStatus,
    progress: calculatedProgress,
    billNo: isFullyArrived ? primaryBillNo : currentDoc.billNo || primaryBillNo,
    actualSupplierBillNo: isFullyArrived
      ? primaryBillNo
      : currentDoc.actualSupplierBillNo || primaryBillNo,
    supplierBillNos: mergedBillNos,
    originalOrders: updatedOriginalOrders,
    lhPerQtl: lhRateToUse,
    totalLh: totalVehicleLh,
    lhAccepted: isLhAccepted,
    arrivedAt: isFullyArrived ? nowIso : currentDoc.arrivedAt || nowIso,
  };

  return {
    shouldAbort: false,
    updateFields,
    data: { ...currentDoc, ...updateFields },
    result: {
      matchedSubKeys,
      arrivedSubCount,
      totalSubCount,
      isFullyArrived,
    },
  };
}

/**
 * Concurrency-safe revert function for removing an arrival entry row or undoing
 * arrival for a single sub-order inside a grouped PO without touching sibling buyers.
 */
export function applySubOrderArrivalRevert(
  currentDoc: any,
  opts: ApplyArrivalRevertOptions
): ApplyArrivalUpdateResult {
  if (!currentDoc || typeof currentDoc !== 'object') {
    return { shouldAbort: true, abortReason: 'Order document missing' };
  }

  const hasSubOrders =
    Array.isArray(currentDoc.originalOrders) && currentDoc.originalOrders.length > 0;

  if (!hasSubOrders) {
    const {
      actualSupplierBillNo: _a,
      billNo: _b,
      arrivedAt: _c,
      arrivedQty: _d,
      ...rest
    } = currentDoc;
    const updateFields: Record<string, any> = {
      isArrived: false,
      status: 'Approved',
      progress: 50,
      actualSupplierBillNo: null,
      billNo: null,
      arrivedAt: null,
      arrivedQty: null,
    };
    return {
      shouldAbort: false,
      updateFields,
      data: { ...rest, ...updateFields },
    };
  }

  const latestSubs = currentDoc.originalOrders.map((s: any) => (s ? { ...s } : s));

  // Try strict unique ID resolution first
  let targetIdx = -1;
  if (opts.subOrderId || opts.supplierSubOrderNo || opts.subOrderNo || opts.compositeKey) {
    const res = resolveUniqueSubOrderIndex(latestSubs, {
      targetKey: opts.subOrderId,
      supplierSubOrderNo: opts.supplierSubOrderNo,
      subOrderNo: opts.subOrderNo,
      compositeKey: opts.compositeKey,
    });
    if (res.index !== -1) {
      targetIdx = res.index;
    } else if (res.error && res.error.startsWith('Ambiguous')) {
      return { shouldAbort: true, abortReason: res.error };
    }
  }

  // Secondary disambiguated match (only if unique!) via billNo and/or buyer name
  if (targetIdx === -1) {
    const normBill = (opts.billNo || '').trim().toLowerCase();
    const normParty = (opts.partyName || '').trim().toLowerCase();
    const candidateIndices: number[] = [];

    latestSubs.forEach((sub: any, idx: number) => {
      if (!sub || typeof sub !== 'object') return;
      const subBill = String(sub.actualSupplierBillNo || sub.billNo || '').trim().toLowerCase();
      const subParty = String(sub.buyer || sub.partyName || '').trim().toLowerCase();

      const billMatch = Boolean(normBill && subBill && subBill === normBill);
      const partyMatch = Boolean(normParty && subParty && subParty === normParty);

      if (normBill && normParty) {
        if (billMatch && partyMatch) candidateIndices.push(idx);
      } else if (billMatch) {
        candidateIndices.push(idx);
      } else if (partyMatch) {
        candidateIndices.push(idx);
      }
    });

    if (candidateIndices.length > 1) {
      return {
        shouldAbort: true,
        abortReason: `Ambiguous arrival revert matched ${candidateIndices.length} sub-orders`,
      };
    }
    if (candidateIndices.length === 1) {
      targetIdx = candidateIndices[0];
    }
  }

  if (targetIdx === -1) {
    return {
      shouldAbort: true,
      abortReason: 'No matching sub-order found to revert arrival status',
    };
  }

  const targetSub = latestSubs[targetIdx];
  const updatedOriginalOrders = latestSubs.map((sub: any, idx: number) => {
    if (idx !== targetIdx) return sub;
    const {
      actualSupplierBillNo: _a,
      billNo: _b,
      arrivedAt: _c,
      arrivedQty: _d,
      settledRate: _e,
      lh: _f,
      lhPerQtl: _g,
      lhAccepted: _h,
      ...rest
    } = sub;
    return {
      ...rest,
      isArrived: false,
      status: 'Approved',
    };
  });

  const remainingArrivedCount = updatedOriginalOrders.filter(
    (s: any) => s && (s.isArrived === true || s.status === 'Arrived')
  ).length;
  const totalCount = updatedOriginalOrders.length;
  const isFullyArrived = totalCount > 0 && remainingArrivedCount === totalCount;
  const calculatedProgress =
    remainingArrivedCount === 0 ? 50 : Math.round((remainingArrivedCount / totalCount) * 100);

  const remainingBills: Record<string, string> = { ...(currentDoc.supplierBillNos || {}) };
  [
    targetSub?.id,
    targetSub?.supplierSubOrderNo,
    targetSub?.subOrderNo,
    opts.subOrderId,
  ]
    .filter(Boolean)
    .forEach((k) => {
      delete remainingBills[String(k)];
    });

  if (opts.billNo) {
    const normB = opts.billNo.trim().toLowerCase();
    Object.keys(remainingBills).forEach((k) => {
      if (String(remainingBills[k] || '').trim().toLowerCase() === normB) {
        // Only clear keys belonging to the target sub-order or its buyer
        const kLower = k.toLowerCase();
        const tId = String(targetSub?.id || '').toLowerCase();
        const tSup = String(targetSub?.supplierSubOrderNo || '').toLowerCase();
        const tBuyer = String(targetSub?.buyer || '').toLowerCase();
        if (kLower === tId || kLower === tSup || kLower === tBuyer) {
          delete remainingBills[k];
        }
      }
    });
  }

  const updateFields: Record<string, any> = {
    status: isFullyArrived ? 'Arrived' : remainingArrivedCount > 0 ? 'In Transit' : 'Approved',
    progress: calculatedProgress,
    supplierBillNos: remainingBills,
    originalOrders: updatedOriginalOrders,
  };

  return {
    shouldAbort: false,
    updateFields,
    data: { ...currentDoc, ...updateFields },
  };
}

/**
 * Computes the grouped or single Purchase Order's financial total safely.
 * Sums originalOrders using sub-order quantities and rates (falling back to parent PO rate, never 0),
 * and falls back to parent PO's persisted total/totalAmount/(qty*rate) if sub-orders lack quantity data
 * (preventing bogus "₹0" displays when partial/stub records lack sub.qty).
 */
export function calculateGroupedPoTotalAmount(order: any): number {
  if (!order || typeof order !== 'object') return 0;

  const parentRate = parseNumeric(order.rate || order.price);

  if (Array.isArray(order.originalOrders) && order.originalOrders.length > 0) {
    const subSum = order.originalOrders.reduce((sum: number, sub: any) => {
      if (!sub || typeof sub !== 'object') return sum;
      const q = parseNumeric(sub.qty ?? sub.totalQty);
      if (q <= 0) return sum;
      const r = parseNumeric(sub.rate ?? sub.price) || parentRate || 4200;
      return sum + q * r;
    }, 0);

    if (subSum > 0) {
      return subSum;
    }
  }

  const explicitAmount = parseNumeric(order.totalAmount);
  if (explicitAmount > 0) return explicitAmount;

  const explicitTotal = parseNumeric(order.total);
  if (explicitTotal > 0) return explicitTotal;

  const rootQty =
    parseNumeric(order.qty || order.totalQty) ||
    parseNumeric(String(order.items || '').match(/\d+(\.\d+)?/)?.[0]);
  if (rootQty > 0 && parentRate > 0) {
    return rootQty * parentRate;
  }

  return 0;
}
