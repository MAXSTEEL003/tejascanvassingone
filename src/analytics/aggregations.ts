import type {
  AgeingBucket,
  AnalyticsFilterState,
  AnalyticsSnapshot,
  BuyerProfileSummary,
  DataQualityReport,
  MonthlyTradePoint,
  NormalizedArrivalRecord,
  NormalizedPoRecord,
  PoOperationsSummary,
  SupplierProfileSummary,
  VarietyMetric,
} from './types';
import { computeWeightedRate, resolveDatePresetBounds } from './normalizers';
import { formatDateKeyIST } from '../utils/orderChronology';

export function createDefaultFilterState(): AnalyticsFilterState {
  return {
    datePreset: 'all',
    customStart: '',
    customEnd: '',
    sheetId: 'all',
    buyer: 'all',
    supplier: 'all',
    variety: 'all',
    area: 'all',
    status: 'all',
    search: '',
  };
}

/**
 * Filters Arrival-based records using all applicable arrival filters.
 */
export function filterArrivalRecords(
  records: NormalizedArrivalRecord[],
  filters: AnalyticsFilterState,
  referenceNow: Date = new Date()
): NormalizedArrivalRecord[] {
  const { startMs, endMs } = resolveDatePresetBounds(
    filters.datePreset,
    filters.customStart,
    filters.customEnd,
    referenceNow
  );
  const query = filters.search.trim().toLowerCase();

  return records.filter(r => {
    if (filters.sheetId !== 'all' && r.sheetId !== filters.sheetId) return false;
    if (startMs !== null && (!r.hasValidDate || r.timestamp < startMs)) return false;
    if (endMs !== null && (!r.hasValidDate || r.timestamp > endMs)) return false;
    if (filters.buyer !== 'all' && r.buyerName !== filters.buyer) return false;
    if (filters.supplier !== 'all' && r.supplierName !== filters.supplier) return false;
    if (filters.variety !== 'all' && r.variety !== filters.variety) return false;
    if (filters.area !== 'all' && r.area !== filters.area) return false;

    // Only apply payment status filters to arrivals; ignore PO-only statuses
    if (filters.status === 'Cleared' || filters.status === 'Pending' || filters.status === 'Overdue') {
      if (r.paymentStatus !== filters.status) return false;
    }

    if (query) {
      const hay = `${r.buyerName} ${r.supplierName} ${r.variety} ${r.billNo} ${r.area} ${r.linkedPoNumber}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });
}

/**
 * Filters Purchase Order records independently using ONLY PO-compatible fields.
 * Never filters out POs based on Arrival-only fields such as sheetId, area, or payment status.
 */
export function filterPoRecords(
  records: NormalizedPoRecord[],
  filters: AnalyticsFilterState,
  referenceNow: Date = new Date()
): NormalizedPoRecord[] {
  const { startMs, endMs } = resolveDatePresetBounds(
    filters.datePreset,
    filters.customStart,
    filters.customEnd,
    referenceNow
  );
  const query = filters.search.trim().toLowerCase();

  return records.filter(po => {
    if (startMs !== null && (po.timestamp <= 0 || po.timestamp < startMs)) return false;
    if (endMs !== null && (po.timestamp <= 0 || po.timestamp > endMs)) return false;
    if (filters.buyer !== 'all' && po.buyer !== filters.buyer) return false;
    if (filters.supplier !== 'all' && po.supplier !== filters.supplier) return false;
    if (filters.variety !== 'all' && po.variety !== filters.variety) return false;

    if (filters.status === 'Arrived' || filters.status === 'Pending Loading' || filters.status === 'Partial Arrival') {
      if (po.status !== filters.status) return false;
    }

    if (query) {
      const hay = `${po.poNumber} ${po.subOrderId || ''} ${po.buyer} ${po.supplier} ${po.variety} ${po.billNo || ''}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });
}

function buildMonthlyPerformance(
  arrivals: NormalizedArrivalRecord[],
  referenceNow: Date
): MonthlyTradePoint[] {
  const currentMonthKey = formatDateKeyIST(referenceNow).slice(0, 7);
  const map = new Map<
    string,
    {
      monthKey: string;
      monthLabel: string;
      qty: number;
      tradeValue: number;
      transactionCount: number;
      rateRecords: Array<{ qty: number; rate: number }>;
      clearedAmount: number;
      pendingAmount: number;
      overdueAmount: number;
    }
  >();

  for (const r of arrivals) {
    if (!r.hasValidDate) continue;
    const entry = map.get(r.monthKey) || {
      monthKey: r.monthKey,
      monthLabel: r.monthLabel,
      qty: 0,
      tradeValue: 0,
      transactionCount: 0,
      rateRecords: [],
      clearedAmount: 0,
      pendingAmount: 0,
      overdueAmount: 0,
    };
    entry.qty += r.qty;
    entry.tradeValue += r.grossAmount;
    entry.transactionCount += 1;
    if (r.hasValidQty && r.hasValidRate) {
      entry.rateRecords.push({ qty: r.qty, rate: r.rate });
    }
    entry.clearedAmount += r.partialPaid ?? 0;
    if (r.paymentStatus === 'Cleared') entry.clearedAmount += r.netAmount;
    else if (r.paymentStatus === 'Overdue') entry.overdueAmount += r.netAmount - (r.partialPaid ?? 0);
    else entry.pendingAmount += r.netAmount - (r.partialPaid ?? 0);

    map.set(r.monthKey, entry);
  }

  const sorted = Array.from(map.values()).sort((a, b) => a.monthKey.localeCompare(b.monthKey));
  return sorted.map((m, idx) => {
    const prev = idx > 0 ? sorted[idx - 1] : null;
    const momValuePct = prev && prev.tradeValue > 0 ? ((m.tradeValue - prev.tradeValue) / prev.tradeValue) * 100 : null;
    const momQtyPct = prev && prev.qty > 0 ? ((m.qty - prev.qty) / prev.qty) * 100 : null;
    return {
      monthKey: m.monthKey,
      monthLabel: m.monthLabel,
      qty: Number(m.qty.toFixed(2)),
      tradeValue: m.tradeValue,
      transactionCount: m.transactionCount,
      weightedAvgRate: computeWeightedRate(m.rateRecords),
      momValuePct,
      momQtyPct,
      clearedAmount: m.clearedAmount,
      pendingAmount: m.pendingAmount,
      overdueAmount: m.overdueAmount,
      isCurrentMonth: m.monthKey === currentMonthKey,
    };
  });
}

function buildVarietyMetrics(arrivals: NormalizedArrivalRecord[], totalQty: number, totalValue: number): VarietyMetric[] {
  const map = new Map<
    string,
    {
      variety: string;
      rawNames: Set<string>;
      qty: number;
      tradeValue: number;
      transactionCount: number;
      rateRecords: Array<{ qty: number; rate: number }>;
      validRates: number[];
      buyers: Set<string>;
      suppliers: Set<string>;
    }
  >();

  for (const r of arrivals) {
    const entry = map.get(r.variety) || {
      variety: r.variety,
      rawNames: new Set(),
      qty: 0,
      tradeValue: 0,
      transactionCount: 0,
      rateRecords: [],
      validRates: [],
      buyers: new Set(),
      suppliers: new Set(),
    };
    if (r.rawVariety) entry.rawNames.add(r.rawVariety);
    entry.qty += r.qty;
    entry.tradeValue += r.grossAmount;
    entry.transactionCount += 1;
    if (r.hasValidRate) {
      entry.validRates.push(r.rate);
      if (r.hasValidQty) entry.rateRecords.push({ qty: r.qty, rate: r.rate });
    }
    entry.buyers.add(r.buyerName);
    entry.suppliers.add(r.supplierName);
    map.set(r.variety, entry);
  }

  return Array.from(map.values())
    .map(v => ({
      variety: v.variety,
      rawNames: Array.from(v.rawNames),
      qty: Number(v.qty.toFixed(2)),
      tradeValue: v.tradeValue,
      transactionCount: v.transactionCount,
      weightedAvgRate: computeWeightedRate(v.rateRecords),
      minRate: v.validRates.length > 0 ? Math.min(...v.validRates) : null,
      maxRate: v.validRates.length > 0 ? Math.max(...v.validRates) : null,
      pctOfVolume: totalQty > 0 ? (v.qty / totalQty) * 100 : 0,
      pctOfValue: totalValue > 0 ? (v.tradeValue / totalValue) * 100 : 0,
      buyerCount: v.buyers.size,
      supplierCount: v.suppliers.size,
    }))
    .sort((a, b) => b.qty - a.qty || b.tradeValue - a.tradeValue);
}

function buildBuyerProfiles(arrivals: NormalizedArrivalRecord[]): BuyerProfileSummary[] {
  const map = new Map<string, NormalizedArrivalRecord[]>();
  for (const r of arrivals) {
    const list = map.get(r.buyerName) || [];
    list.push(r);
    map.set(r.buyerName, list);
  }

  const profiles: BuyerProfileSummary[] = [];
  map.forEach((txns, buyerName) => {
    let totalQty = 0;
    let totalTradeValue = 0;
    let clearedAmount = 0;
    let pendingAmount = 0;
    let overdueAmount = 0;
    let lastDate = '';
    let lastTs = 0;
    let clearedDaysSum = 0;
    let clearedDaysCount = 0;

    const varietyQty = new Map<string, number>();
    const supplierStats = new Map<string, { qty: number; count: number }>();
    const areas = new Set<string>();
    const monthly = new Map<string, { monthKey: string; monthLabel: string; qty: number; tradeValue: number }>();

    for (const t of txns) {
      totalQty += t.qty;
      totalTradeValue += t.grossAmount;
      clearedAmount += t.partialPaid ?? 0;
      if (t.paymentStatus === 'Cleared') {
        clearedAmount += t.netAmount;
        if (t.daysPendingOrSettled !== null) {
          clearedDaysSum += t.daysPendingOrSettled;
          clearedDaysCount += 1;
        }
      } else if (t.paymentStatus === 'Overdue') {
        overdueAmount += t.netAmount - (t.partialPaid ?? 0);
      } else {
        pendingAmount += t.netAmount - (t.partialPaid ?? 0);
      }

      if (t.hasValidDate && t.timestamp >= lastTs) {
        lastTs = t.timestamp;
        lastDate = t.date;
      }
      if (t.area && t.area !== 'UNSPECIFIED') areas.add(t.area);

      varietyQty.set(t.variety, (varietyQty.get(t.variety) || 0) + t.qty);
      const sEntry = supplierStats.get(t.supplierName) || { qty: 0, count: 0 };
      sEntry.qty += t.qty;
      sEntry.count += 1;
      supplierStats.set(t.supplierName, sEntry);

      if (t.hasValidDate) {
        const mEntry = monthly.get(t.monthKey) || { monthKey: t.monthKey, monthLabel: t.monthLabel, qty: 0, tradeValue: 0 };
        mEntry.qty += t.qty;
        mEntry.tradeValue += t.grossAmount;
        monthly.set(t.monthKey, mEntry);
      }
    }

    const preferredVarieties = Array.from(varietyQty.entries())
      .map(([variety, qty]) => ({
        variety,
        qty: Number(qty.toFixed(2)),
        pct: totalQty > 0 ? (qty / totalQty) * 100 : 0,
      }))
      .sort((a, b) => b.qty - a.qty);

    const topSuppliers = Array.from(supplierStats.entries())
      .map(([supplierName, st]) => ({ supplierName, qty: Number(st.qty.toFixed(2)), count: st.count }))
      .sort((a, b) => b.qty - a.qty || b.count - a.count);

    profiles.push({
      buyerName,
      totalQty: Number(totalQty.toFixed(2)),
      totalTradeValue,
      transactionCount: txns.length,
      weightedAvgRate: computeWeightedRate(txns),
      preferredVarieties,
      topSuppliers,
      lastTransactionDate: lastDate,
      clearedAmount,
      pendingAmount,
      overdueAmount,
      outstandingAmount: pendingAmount + overdueAmount,
      avgDaysToPayment: clearedDaysCount > 0 ? Math.round(clearedDaysSum / clearedDaysCount) : null,
      areas: Array.from(areas),
      monthlyTrend: Array.from(monthly.values()).sort((a, b) => a.monthKey.localeCompare(b.monthKey)),
      transactions: [...txns].sort((a, b) => b.timestamp - a.timestamp),
    });
  });

  return profiles.sort((a, b) => b.totalQty - a.totalQty || b.totalTradeValue - a.totalTradeValue);
}

function buildSupplierProfiles(
  arrivals: NormalizedArrivalRecord[],
  poRecords: NormalizedPoRecord[]
): SupplierProfileSummary[] {
  const poBySupplier = new Map<string, { poCount: number; poQtl: number; arrivalQtl: number; pendingQtl: number }>();
  for (const po of poRecords) {
    const entry = poBySupplier.get(po.supplier) || { poCount: 0, poQtl: 0, arrivalQtl: 0, pendingQtl: 0 };
    entry.poCount += 1;
    entry.poQtl += po.poQtl;
    entry.arrivalQtl += po.arrivalQtl;
    entry.pendingQtl += po.pendingQtl;
    poBySupplier.set(po.supplier, entry);
  }

  const map = new Map<string, NormalizedArrivalRecord[]>();
  for (const r of arrivals) {
    const list = map.get(r.supplierName) || [];
    list.push(r);
    map.set(r.supplierName, list);
  }

  const profiles: SupplierProfileSummary[] = [];
  map.forEach((txns, supplierName) => {
    let totalQty = 0;
    let totalTradeValue = 0;
    let lastDate = '';
    let lastTs = 0;

    const varietyQty = new Map<string, number>();
    const buyerStats = new Map<string, { qty: number; count: number }>();
    const places = new Set<string>();
    const monthly = new Map<
      string,
      { monthKey: string; monthLabel: string; qty: number; tradeValue: number; rateRecords: Array<{ qty: number; rate: number }> }
    >();

    for (const t of txns) {
      totalQty += t.qty;
      totalTradeValue += t.grossAmount;
      if (t.hasValidDate && t.timestamp >= lastTs) {
        lastTs = t.timestamp;
        lastDate = t.date;
      }
      if (t.place) places.add(t.place);

      varietyQty.set(t.variety, (varietyQty.get(t.variety) || 0) + t.qty);
      const bEntry = buyerStats.get(t.buyerName) || { qty: 0, count: 0 };
      bEntry.qty += t.qty;
      bEntry.count += 1;
      buyerStats.set(t.buyerName, bEntry);

      if (t.hasValidDate) {
        const mEntry = monthly.get(t.monthKey) || {
          monthKey: t.monthKey,
          monthLabel: t.monthLabel,
          qty: 0,
          tradeValue: 0,
          rateRecords: [],
        };
        mEntry.qty += t.qty;
        mEntry.tradeValue += t.grossAmount;
        if (t.hasValidQty && t.hasValidRate) mEntry.rateRecords.push({ qty: t.qty, rate: t.rate });
        monthly.set(t.monthKey, mEntry);
      }
    }

    const poOp = poBySupplier.get(supplierName) || { poCount: 0, poQtl: 0, arrivalQtl: 0, pendingQtl: 0 };

    profiles.push({
      supplierName,
      totalQty: Number(totalQty.toFixed(2)),
      totalTradeValue,
      transactionCount: txns.length,
      weightedAvgRate: computeWeightedRate(txns),
      mainVarieties: Array.from(varietyQty.entries())
        .map(([variety, qty]) => ({
          variety,
          qty: Number(qty.toFixed(2)),
          pct: totalQty > 0 ? (qty / totalQty) * 100 : 0,
        }))
        .sort((a, b) => b.qty - a.qty),
      buyersServedCount: buyerStats.size,
      buyersServed: Array.from(buyerStats.entries())
        .map(([buyerName, st]) => ({ buyerName, qty: Number(st.qty.toFixed(2)), count: st.count }))
        .sort((a, b) => b.qty - a.qty),
      lastSupplyDate: lastDate,
      places: Array.from(places),
      monthlyTrend: Array.from(monthly.values())
        .sort((a, b) => a.monthKey.localeCompare(b.monthKey))
        .map(m => ({
          monthKey: m.monthKey,
          monthLabel: m.monthLabel,
          qty: Number(m.qty.toFixed(2)),
          tradeValue: m.tradeValue,
          weightedAvgRate: computeWeightedRate(m.rateRecords),
        })),
      transactions: [...txns].sort((a, b) => b.timestamp - a.timestamp),
      poOperations: {
        poCount: poOp.poCount,
        poQtl: Number(poOp.poQtl.toFixed(2)),
        arrivalQtl: Number(poOp.arrivalQtl.toFixed(2)),
        pendingQtl: Number(poOp.pendingQtl.toFixed(2)),
        completionPct: poOp.poQtl > 0 ? Math.min(100, (poOp.arrivalQtl / poOp.poQtl) * 100) : null,
      },
    });
  });

  return profiles.sort((a, b) => b.totalQty - a.totalQty || b.totalTradeValue - a.totalTradeValue);
}

function buildPaymentAgeingBuckets(arrivals: NormalizedArrivalRecord[]): AgeingBucket[] {
  const buckets: AgeingBucket[] = [
    { label: '0–14 days', count: 0, amount: 0, qty: 0 },
    { label: '15–28 days', count: 0, amount: 0, qty: 0 },
    { label: '29–45 days', count: 0, amount: 0, qty: 0 },
    { label: 'Over 45 days', count: 0, amount: 0, qty: 0 },
  ];

  for (const r of arrivals) {
    if (r.isCleared) continue;
    const days = r.daysPendingOrSettled;
    if (days === null) continue;
    const idx = days <= 14 ? 0 : days <= 28 ? 1 : days <= 45 ? 2 : 3;
    buckets[idx].count += 1;
    buckets[idx].amount += r.netAmount - (r.partialPaid ?? 0);
    buckets[idx].qty += r.qty;
  }

  return buckets;
}

function buildPoOperationsSummary(
  poRecords: NormalizedPoRecord[],
  arrivals: NormalizedArrivalRecord[]
): PoOperationsSummary {
  let totalPoQtl = 0;
  let totalPoValue = 0;
  let totalRecordedArrivalQtlOnPos = 0;
  let pendingLoadingQtl = 0;
  let awaitingLoadingCount = 0;
  let partiallyLoadedCount = 0;
  let completedCount = 0;

  const ageingBuckets: AgeingBucket[] = [
    { label: '0–7 days', count: 0, amount: 0, qty: 0 },
    { label: '8–14 days', count: 0, amount: 0, qty: 0 },
    { label: '15–30 days', count: 0, amount: 0, qty: 0 },
    { label: 'Over 30 days', count: 0, amount: 0, qty: 0 },
  ];

  const supplierMap = new Map<
    string,
    { supplier: string; poCount: number; poQtl: number; arrivalQtl: number; pendingQtl: number; poValue: number }
  >();
  const buyerMap = new Map<
    string,
    { buyer: string; openPoCount: number; poQtl: number; pendingQtl: number; pendingValue: number }
  >();

  for (const po of poRecords) {
    totalPoQtl += po.poQtl;
    totalPoValue += po.poValue;
    totalRecordedArrivalQtlOnPos += po.arrivalQtl;
    pendingLoadingQtl += po.pendingQtl;

    if (po.status === 'Arrived') completedCount += 1;
    else if (po.status === 'Partial Arrival') partiallyLoadedCount += 1;
    else awaitingLoadingCount += 1;

    if (po.pendingQtl > 0 && po.ageingDays !== null) {
      const idx = po.ageingDays <= 7 ? 0 : po.ageingDays <= 14 ? 1 : po.ageingDays <= 30 ? 2 : 3;
      ageingBuckets[idx].count += 1;
      ageingBuckets[idx].qty += po.pendingQtl;
      ageingBuckets[idx].amount += po.pendingQtl * po.rate;
    }

    const sEntry = supplierMap.get(po.supplier) || {
      supplier: po.supplier,
      poCount: 0,
      poQtl: 0,
      arrivalQtl: 0,
      pendingQtl: 0,
      poValue: 0,
    };
    sEntry.poCount += 1;
    sEntry.poQtl += po.poQtl;
    sEntry.arrivalQtl += po.arrivalQtl;
    sEntry.pendingQtl += po.pendingQtl;
    sEntry.poValue += po.poValue;
    supplierMap.set(po.supplier, sEntry);

    if (po.pendingQtl > 0) {
      const bEntry = buyerMap.get(po.buyer) || {
        buyer: po.buyer,
        openPoCount: 0,
        poQtl: 0,
        pendingQtl: 0,
        pendingValue: 0,
      };
      bEntry.openPoCount += 1;
      bEntry.poQtl += po.poQtl;
      bEntry.pendingQtl += po.pendingQtl;
      bEntry.pendingValue += po.pendingQtl * po.rate;
      buyerMap.set(po.buyer, bEntry);
    }
  }

  return {
    totalPlacedPos: poRecords.length,
    totalPoQtl: Number(totalPoQtl.toFixed(2)),
    totalPoValue,
    totalRecordedArrivalQtlOnPos: Number(totalRecordedArrivalQtlOnPos.toFixed(2)),
    pendingLoadingQtl: Number(pendingLoadingQtl.toFixed(2)),
    awaitingLoadingCount,
    partiallyLoadedCount,
    completedCount,
    completionRatePct: totalPoQtl > 0 ? Math.min(100, (totalRecordedArrivalQtlOnPos / totalPoQtl) * 100) : 0,
    ageingBuckets,
    supplierAllocation: Array.from(supplierMap.values())
      .map(s => ({
        ...s,
        poQtl: Number(s.poQtl.toFixed(2)),
        arrivalQtl: Number(s.arrivalQtl.toFixed(2)),
        pendingQtl: Number(s.pendingQtl.toFixed(2)),
        completionPct: s.poQtl > 0 ? Math.min(100, (s.arrivalQtl / s.poQtl) * 100) : 0,
      }))
      .sort((a, b) => b.poQtl - a.poQtl),
    buyersWithOutstanding: Array.from(buyerMap.values())
      .map(b => ({
        ...b,
        poQtl: Number(b.poQtl.toFixed(2)),
        pendingQtl: Number(b.pendingQtl.toFixed(2)),
      }))
      .sort((a, b) => b.pendingQtl - a.pendingQtl),
    explicitLinkedArrivalsCount: arrivals.filter(a => a.hasExplicitPoLink).length,
  };
}

/**
 * Computes the complete read-only AnalyticsSnapshot across Arrival Entries,
 * Portal Purchase Orders, and Verified Brokerage / Payment settlements.
 */
export function buildAnalyticsSnapshot(params: {
  allArrivals: NormalizedArrivalRecord[];
  allPurchaseOrders: NormalizedPoRecord[];
  baseQuality: DataQualityReport;
  filters: AnalyticsFilterState;
  referenceNow?: Date;
}): AnalyticsSnapshot {
  const refNow = params.referenceNow ?? new Date();
  const arrivals = filterArrivalRecords(params.allArrivals, params.filters, refNow);
  const purchaseOrders = filterPoRecords(params.allPurchaseOrders, params.filters, refNow);

  let actualTradeValue = 0;
  let actualRiceVolumeQtl = 0;
  let clearedPayments = 0;
  let clearedCount = 0;
  let pendingOnlyPayments = 0;
  let pendingCount = 0;
  let overdueOnlyPayments = 0;
  let overdueCount = 0;
  let brokerageEarned = 0;
  let brokerageCollected = 0;
  let brokerageOutstanding = 0;
  let verifiedBrokerageRecords = 0;
  let clearedDaysSum = 0;
  let clearedDaysCount = 0;

  const buyersSet = new Set<string>();
  const suppliersSet = new Set<string>();
  const varietiesSet = new Set<string>();

  for (const r of arrivals) {
    actualTradeValue += r.grossAmount;
    actualRiceVolumeQtl += r.qty;
    buyersSet.add(r.buyerName);
    suppliersSet.add(r.supplierName);
    varietiesSet.add(r.variety);

    clearedPayments += r.partialPaid ?? 0;
    if (r.paymentStatus === 'Cleared') {
      clearedPayments += r.netAmount;
      clearedCount += 1;
      if (r.daysPendingOrSettled !== null) {
        clearedDaysSum += r.daysPendingOrSettled;
        clearedDaysCount += 1;
      }
    } else if (r.paymentStatus === 'Overdue') {
      overdueOnlyPayments += r.netAmount - (r.partialPaid ?? 0);
      overdueCount += 1;
    } else {
      pendingOnlyPayments += r.netAmount - (r.partialPaid ?? 0);
      pendingCount += 1;
    }

    if (r.hasVerifiedBrokerage) {
      verifiedBrokerageRecords += 1;
      brokerageEarned += r.verifiedBrokerageAmount;
      if (r.isCleared) brokerageCollected += r.verifiedBrokerageAmount;
      else brokerageOutstanding += r.verifiedBrokerageAmount;
    }
  }

  const outstandingPayments = pendingOnlyPayments + overdueOnlyPayments;
  const totalSettlementValue = clearedPayments + outstandingPayments;
  const collectionEfficiencyPct =
    totalSettlementValue > 0 ? (clearedPayments / totalSettlementValue) * 100 : null;

  const monthlyPerformance = buildMonthlyPerformance(arrivals, refNow);
  const latestMonth = monthlyPerformance[monthlyPerformance.length - 1];
  const prevMonth = monthlyPerformance.length >= 2 ? monthlyPerformance[monthlyPerformance.length - 2] : null;
  const momValueGrowthPct =
    latestMonth && prevMonth && prevMonth.tradeValue > 0
      ? ((latestMonth.tradeValue - prevMonth.tradeValue) / prevMonth.tradeValue) * 100
      : null;
  const momVolumeGrowthPct =
    latestMonth && prevMonth && prevMonth.qty > 0
      ? ((latestMonth.qty - prevMonth.qty) / prevMonth.qty) * 100
      : null;
  const momPeriodLabel =
    latestMonth && prevMonth
      ? `${latestMonth.monthLabel}${latestMonth.isCurrentMonth ? ' (MTD)' : ''} vs ${prevMonth.monthLabel}`
      : 'Need 2+ months';

  const varieties = buildVarietyMetrics(arrivals, actualRiceVolumeQtl, actualTradeValue);
  const topVarietiesForTrend = varieties.slice(0, 5).map(v => v.variety);

  // Build monthly weighted-rate trends per top variety
  const monthVarietyMap = new Map<string, Map<string, Array<{ qty: number; rate: number }>>>();
  const monthLabelMap = new Map<string, string>();
  for (const r of arrivals) {
    if (!r.hasValidDate || !topVarietiesForTrend.includes(r.variety)) continue;
    monthLabelMap.set(r.monthKey, r.monthLabel);
    const inner = monthVarietyMap.get(r.monthKey) || new Map();
    const list = inner.get(r.variety) || [];
    if (r.hasValidQty && r.hasValidRate) list.push({ qty: r.qty, rate: r.rate });
    inner.set(r.variety, list);
    monthVarietyMap.set(r.monthKey, inner);
  }
  const varietyMonthlyTrends = Array.from(monthVarietyMap.keys())
    .sort()
    .map(mk => {
      const row: Record<string, string | number | null> = {
        monthKey: mk,
        monthLabel: monthLabelMap.get(mk) || mk,
      };
      const inner = monthVarietyMap.get(mk)!;
      for (const v of topVarietiesForTrend) {
        const w = computeWeightedRate(inner.get(v) || []);
        row[v] = w !== null ? Math.round(w) : null;
      }
      return row;
    });

  // Supplier-by-variety pricing matrix
  const supVarMap = new Map<
    string,
    { variety: string; supplierName: string; qty: number; tradeValue: number; count: number; rateRecs: Array<{ qty: number; rate: number }>; validRates: number[] }
  >();
  for (const r of arrivals) {
    const key = `${r.variety}::${r.supplierName}`;
    const entry = supVarMap.get(key) || {
      variety: r.variety,
      supplierName: r.supplierName,
      qty: 0,
      tradeValue: 0,
      count: 0,
      rateRecs: [],
      validRates: [],
    };
    entry.qty += r.qty;
    entry.tradeValue += r.grossAmount;
    entry.count += 1;
    if (r.hasValidRate) {
      entry.validRates.push(r.rate);
      if (r.hasValidQty) entry.rateRecs.push({ qty: r.qty, rate: r.rate });
    }
    supVarMap.set(key, entry);
  }
  const supplierVarietyMatrix = Array.from(supVarMap.values())
    .map(e => ({
      variety: e.variety,
      supplierName: e.supplierName,
      qty: Number(e.qty.toFixed(2)),
      weightedAvgRate: computeWeightedRate(e.rateRecs),
      minRate: e.validRates.length > 0 ? Math.min(...e.validRates) : null,
      maxRate: e.validRates.length > 0 ? Math.max(...e.validRates) : null,
      tradeValue: e.tradeValue,
      count: e.count,
    }))
    .sort((a, b) => b.qty - a.qty);

  const buyers = buildBuyerProfiles(arrivals);
  const suppliers = buildSupplierProfiles(arrivals, purchaseOrders);
  const ageingBuckets = buildPaymentAgeingBuckets(arrivals);
  const poOperations = buildPoOperationsSummary(purchaseOrders, arrivals);

  const quality: DataQualityReport = {
    ...params.baseQuality,
    validArrivalCount: arrivals.length,
    poRecordCount: purchaseOrders.length,
    verifiedBrokerageRecordCount: verifiedBrokerageRecords,
    hasVerifiedBrokerageData: verifiedBrokerageRecords > 0,
  };

  return {
    arrivals,
    purchaseOrders,
    dataQuality: quality,
    executive: {
      actualTradeValue,
      actualRiceVolumeQtl: Number(actualRiceVolumeQtl.toFixed(2)),
      transactionCount: arrivals.length,
      activeBuyers: buyersSet.size,
      activeSuppliers: suppliersSet.size,
      activeVarieties: varietiesSet.size,
      weightedAvgRate: computeWeightedRate(arrivals),
      brokerageEarned: verifiedBrokerageRecords > 0 ? brokerageEarned : null,
      brokerageCollected: verifiedBrokerageRecords > 0 ? brokerageCollected : null,
      brokerageOutstanding: verifiedBrokerageRecords > 0 ? brokerageOutstanding : null,
      hasVerifiedBrokerage: verifiedBrokerageRecords > 0,
      outstandingPayments,
      clearedPayments,
      pendingOnlyPayments,
      overdueOnlyPayments,
      collectionEfficiencyPct,
      momValueGrowthPct,
      momVolumeGrowthPct,
      momPeriodLabel,
    },
    monthlyPerformance,
    varieties,
    varietyMonthlyTrends,
    supplierVarietyMatrix,
    top5BuyersByQtl: buyers.slice(0, 5),
    top5SuppliersByQtl: suppliers.slice(0, 5),
    buyers,
    suppliers,
    payments: {
      totalSettlementValue,
      clearedAmount: clearedPayments,
      clearedCount,
      pendingAmount: pendingOnlyPayments,
      pendingCount,
      overdueAmount: overdueOnlyPayments,
      overdueCount,
      outstandingAmount: outstandingPayments,
      collectionEfficiencyPct,
      avgDaysToPayment: clearedDaysCount > 0 ? Math.round(clearedDaysSum / clearedDaysCount) : null,
      verifiedDaysSampleCount: clearedDaysCount,
      ageingBuckets,
      highestOutstandingBuyers: buyers
        .filter(b => b.outstandingAmount > 0)
        .sort((a, b) => b.outstandingAmount - a.outstandingAmount),
      monthlyCollectionTrend: monthlyPerformance.map(m => ({
        monthKey: m.monthKey,
        monthLabel: m.monthLabel,
        cleared: m.clearedAmount,
        pending: m.pendingAmount,
        overdue: m.overdueAmount,
      })),
    },
    poOperations,
  };
}
