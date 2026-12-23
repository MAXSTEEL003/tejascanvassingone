import { getManualWhatsAppRecipient, isManualOrder } from './manualOrderWhatsApp.js';
import {
  dateKeyToUtcMidnightMs,
  formatDateKeyIST,
  formatDisplayDateIST,
  parseCalendarOnlyDayKey,
  resolveOrderOriginalPlacementDay,
  shiftDateKeyDays,
} from './orderChronology.js';
import {
  getPlacedOrderVolume,
  getValidDeduplicatedPlacedOrders,
  normalizePo,
} from './orderOperations.js';
import { getDeletedPlacedOrderIds } from '../lib/utils.js';

export interface DailyPlacedIndividualOrder {
  id: string;
  subOrderNo?: string;
  poId: string;
  buyer: string;
  buyerInitials?: string;
  phone?: string;
  isManual?: boolean;
  product: string;
  qty: number;
  rate: number;
  totalAmount: number;
  supplier: string;
  loadingDays: number;
  unloadingPoint: string;
  remarks: string;
  date: any;
  status: string;
}

export interface DailyPlacedHistoryGroup {
  dateKey: string;
  timestamp: number;
  displayDate: string;
  isToday: boolean;
  isAmbiguous?: boolean;
  totalQtls: number;
  totalAmount: number;
  ordersCount: number;
  posCount: number;
  individualOrders: DailyPlacedIndividualOrder[];
}

export interface DashboardChartPoint {
  name: string;
  fullDate: string;
  dateKey: string;
  value: number;
  ordersCount: number;
}

export interface ResolvedPoOrderedQtl {
  orderedQty: number;
  qtySource: 'ledger_buyer' | 'ledger_supplier' | 'ledger_untyped' | 'placed_order_fallback';
  matchedLedgerCount: number;
  dedupedLedgerCount: number;
}

export interface DashboardOrderMetrics {
  todayKeyIST: string;
  yesterdayKeyIST: string;
  totalApprovedQtls: number;
  totalApprovedCount: number;
  todayApprovedOrders: any[];
  todayPlacedOrders: any[];
  todayApprovedQtls: number;
  todayPlacedQtls: number;
  todayPlacedValue: number;
  todayApprovedAndPlacedQtls: number;
  yesterdayPlacedQtls: number;
  yesterdayPlacedCount: number;
  thisMonthOrderedQtl: number;
  lastMonthOrderedQtl: number;
  dailyPlacedHistory: DailyPlacedHistoryGroup[];
  chartData: DashboardChartPoint[];
  chartTotalQty: number;
  chartAvgDailyQty: number;
  ambiguousPlacedCount: number;
  missingLedgerPoCount: number;
  orphanLedgerPoCount: number;
}

const DAY_NAMES_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MONTH_NAMES_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

export function getPlacedOrderAmount(p: any): number {
  if (!p || typeof p !== 'object') return 0;
  if (Array.isArray(p.originalOrders) && p.originalOrders.length > 0) {
    const subSum = p.originalOrders.reduce((sum: number, sub: any) => {
      const sQty = parseFloat(sub?.qty || sub?.quantity || sub?.totalQty || '0') || 0;
      const sRate = parseFloat(sub?.rate || sub?.pricePerUnit || p?.rate || '0') || 0;
      if (sQty > 0 && sRate > 0) return sum + sQty * sRate;
      const rawSubAmt = Number(sub?.totalAmount);
      return sum + (Number.isFinite(rawSubAmt) ? rawSubAmt : 0);
    }, 0);
    if (subSum > 0) return subSum;
  }
  const qty = getPlacedOrderVolume(p);
  const rate = parseFloat(p.rate || p.pricePerUnit || '0') || 0;
  if (qty > 0 && rate > 0) return qty * rate;
  if (typeof p.totalAmount === 'number' && Number.isFinite(p.totalAmount)) return p.totalAmount;
  if (typeof p.total === 'string') {
    const parsed = parseFloat(p.total.replace(/[^0-9.]/g, ''));
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function getLedgerEntryQty(entry: any, hasPendingSibling: boolean): number {
  if (!entry || typeof entry !== 'object') return 0;
  const status = String(entry.status || '').trim().toLowerCase();
  // Preserve explicit orderedQty if stored on a non-split arrived row; otherwise use canonical qty
  // (which preserves both partial-arrival `-pending-` splits summing to original order and manual ledger qty corrections).
  if (!hasPendingSibling && status === 'arrived') {
    const explicitOrdered = Number(entry.orderedQty ?? entry.originalQty);
    if (Number.isFinite(explicitOrdered) && explicitOrdered > 0) {
      return explicitOrdered;
    }
  }
  const rawQty = Number(entry.qty ?? entry.totalQty ?? entry.quantity);
  return Number.isFinite(rawQty) && rawQty > 0 ? rawQty : 0;
}

/**
 * Deduplicates raw Ledger entries (preferring non-'#' IDs and non-deleted records)
 * and indexes them by normalized Purchase Order number.
 */
export function indexLedgersByPo(ledgersList: any[]): Map<string, any[]> {
  const byId = new Map<string, any>();
  const deletedSet = getDeletedPlacedOrderIds();

  (Array.isArray(ledgersList) ? ledgersList : []).forEach((l: any) => {
    if (!l || typeof l !== 'object') return;
    if (l.isDeleted === true || l.deleted === true) return;
    const rawId = String(l.id || '').trim();
    const normId = rawId.replace(/^#/, '').toLowerCase();
    if (normId && deletedSet.has(normId)) return;

    const poKey = normalizePo(l.purchaseOrderNo || l.poNumber || l.poNo);
    if (poKey && deletedSet.has(poKey.toLowerCase())) return;

    const key = normId || `${poKey}|${String(l.partyType || '')}|${String(l.subOrderId || '')}|${String(l.partyName || '')}|${Number(l.qty) || 0}`;
    const prev = byId.get(key);
    if (!prev || (!rawId.startsWith('#') && String(prev.id || '').startsWith('#'))) {
      byId.set(key, l);
    }
  });

  const byPo = new Map<string, any[]>();
  byId.forEach((l) => {
    const poKey = normalizePo(l.purchaseOrderNo || l.poNumber || l.poNo);
    if (!poKey) return;
    const arr = byPo.get(poKey) || [];
    arr.push(l);
    byPo.set(poKey, arr);
  });

  return byPo;
}

function selectCanonicalLedgerRowsForPo(poRows: any[]): {
  rows: any[];
  qtySource: 'ledger_buyer' | 'ledger_supplier' | 'ledger_untyped';
} {
  const buyerRows = poRows.filter((l) => String(l.partyType || '').trim().toLowerCase() === 'buyer');
  const supplierRows = poRows.filter((l) => String(l.partyType || '').trim().toLowerCase() === 'supplier');

  const chosen =
    buyerRows.length > 0
      ? buyerRows
      : supplierRows.length > 0
      ? supplierRows
      : poRows;
  const qtySource =
    buyerRows.length > 0
      ? 'ledger_buyer'
      : supplierRows.length > 0
      ? 'ledger_supplier'
      : 'ledger_untyped';

  // Identify `-pending-` split children so partial arrivals sum cleanly without being treated as duplicates,
  // while collapsing accidental duplicate non-split rows sharing the same canonical subOrderId.
  const pendingSplitParentIds = new Set<string>();
  const pendingSplitSubOrderIds = new Set<string>();
  chosen.forEach((l) => {
    const idStr = String(l.id || '').trim().replace(/^#/, '');
    const splitMatch = idStr.match(/^(.*)-pending-\d+$/i);
    if (splitMatch) {
      pendingSplitParentIds.add(splitMatch[1].toLowerCase());
      const subId = String(l.subOrderId || '').trim().toLowerCase();
      if (subId) pendingSplitSubOrderIds.add(subId);
    }
  });

  const seenNonSplitSubIds = new Set<string>();
  const finalRows: any[] = [];

  for (const row of chosen) {
    const idStr = String(row.id || '').trim().replace(/^#/, '');
    const isPendingChild = /-pending-\d+$/i.test(idStr);
    const subId = String(row.subOrderId || '').trim().toLowerCase();

    if (!isPendingChild && subId) {
      if (seenNonSplitSubIds.has(subId)) {
        // Duplicate un-split representation of the exact same sub-order -> ignore to prevent double-counting
        continue;
      }
      seenNonSplitSubIds.add(subId);
    }
    finalRows.push({
      row,
      hasPendingSibling:
        isPendingChild ||
        (idStr ? pendingSplitParentIds.has(idStr.toLowerCase()) : false) ||
        (subId ? pendingSplitSubOrderIds.has(subId) : false),
    });
  }

  return { rows: finalRows, qtySource };
}

/**
 * Resolves the canonical Ordered QTL for a Purchase Order using Ledger records as primary truth.
 * The placed PO volume acts as a floor when matching ledger rows are incomplete, so a partial
 * ledger snapshot cannot make dashboard totals smaller than the originating purchase order.
 */
export function resolvePoOrderedQtl(
  po: any,
  ledgersByPo: Map<string, any[]>
): ResolvedPoOrderedQtl {
  const poCandidates = Array.from(
    new Set(
      [po?.poNumber, po?.purchaseOrderNo, po?.id]
        .map((v) => normalizePo(v))
        .filter(Boolean)
    )
  );

  const collectedMap = new Map<string, any>();
  for (const key of poCandidates) {
    const matches = ledgersByPo.get(key) || [];
    for (const m of matches) {
      const mKey = String(m?.id || `${key}-${Math.random()}`).replace(/^#/, '').toLowerCase();
      if (!collectedMap.has(mKey)) collectedMap.set(mKey, m);
    }
  }

  const matchedRows = Array.from(collectedMap.values());
  if (matchedRows.length === 0) {
    return {
      orderedQty: getPlacedOrderVolume(po),
      qtySource: 'placed_order_fallback',
      matchedLedgerCount: 0,
      dedupedLedgerCount: 0,
    };
  }

  const { rows, qtySource } = selectCanonicalLedgerRowsForPo(matchedRows);
  const sum = rows.reduce((acc, item) => acc + getLedgerEntryQty(item.row, item.hasPendingSibling), 0);
  const ledgerQty = Math.round(sum * 100) / 100;
  const placedQty = getPlacedOrderVolume(po);
  const orderedQty = Math.max(ledgerQty, placedQty);

  return {
    orderedQty,
    qtySource: ledgerQty >= placedQty && ledgerQty > 0 ? qtySource : 'placed_order_fallback',
    matchedLedgerCount: matchedRows.length,
    dedupedLedgerCount: rows.length,
  };
}

/**
 * Computes all Dashboard Total / Today / Yesterday / Daily History / Chart metrics using:
 * - Ordered QTL primarily from canonical Ledger records (preventing Buyer/Supplier & retry duplication)
 * - Dates strictly from immutable original PO placement timestamps in Asia/Kolkata
 *
 * Notification timestamps (`purchaseOrderSentAt`, `whatsappSentAt`, `lastEmailDispatchedAt`,
 * `updatedAt`, `lastModified`), Arrival dates, and Ledger edit dates NEVER shift PO placement dates.
 */
export function computeDashboardOrderMetrics(
  placedOrdersList: any[],
  currentOrders: any[] = [],
  options?: {
    ledgersList?: any[];
    chartRange?: '7d' | '14d' | '30d';
    referenceNow?: Date;
  }
): DashboardOrderMetrics {
  const referenceNow = options?.referenceNow || new Date();
  const chartRange = options?.chartRange || '7d';
  const todayKeyIST = formatDateKeyIST(referenceNow);
  const yesterdayKeyIST = shiftDateKeyDays(todayKeyIST, -1);
  const thisMonthKeyIST = todayKeyIST.slice(0, 7);
  const [istYr, istMo] = thisMonthKeyIST.split('-').map(Number);
  const prevMonthUtc = new Date(Date.UTC(istYr, istMo - 2, 1));
  const lastMonthKeyIST = `${prevMonthUtc.getUTCFullYear()}-${String(prevMonthUtc.getUTCMonth() + 1).padStart(2, '0')}`;

  const validPlaced = getValidDeduplicatedPlacedOrders(placedOrdersList);
  const ledgersByPo = indexLedgersByPo(options?.ledgersList || []);
  const seenPoNorms = new Set<string>();

  let totalApprovedQtls = 0;
  let totalApprovedCount = 0;
  const placedTodayList: any[] = [];
  let placedQtlsToday = 0;
  let placedValueToday = 0;
  let yesterdayPlacedQtls = 0;
  let yesterdayPlacedCount = 0;
  let thisMonthOrderedQtl = 0;
  let lastMonthOrderedQtl = 0;
  let ambiguousPlacedCount = 0;
  let missingLedgerPoCount = 0;
  let orphanLedgerPoCount = 0;
  const placedSubIds = new Set<string>();

  const groupsMap = new Map<string, DailyPlacedHistoryGroup>();
  const todayFormatted = formatDisplayDateIST(todayKeyIST);
  const todayUtcMs = dateKeyToUtcMidnightMs(todayKeyIST);

  groupsMap.set(todayKeyIST, {
    dateKey: todayKeyIST,
    timestamp: todayUtcMs,
    displayDate: `Today (${todayFormatted})`,
    isToday: true,
    totalQtls: 0,
    totalAmount: 0,
    ordersCount: 0,
    posCount: 0,
    individualOrders: [],
  });

  const numDays = chartRange === '30d' ? 30 : chartRange === '14d' ? 14 : 7;
  const dayBuckets: DashboardChartPoint[] = [];
  const chartBucketMap = new Map<string, DashboardChartPoint>();

  for (let i = numDays - 1; i >= 0; i--) {
    const key = shiftDateKeyDays(todayKeyIST, -i);
    const utcMs = dateKeyToUtcMidnightMs(key);
    const dt = new Date(utcMs);
    const dayName = DAY_NAMES_SHORT[dt.getUTCDay()];
    const monthName = MONTH_NAMES_SHORT[dt.getUTCMonth()];
    const dayNum = dt.getUTCDate();
    const displayName = numDays <= 7 ? dayName : `${dayNum} ${monthName}`;
    const fullDate = formatDisplayDateIST(key);

    const point: DashboardChartPoint = {
      name: displayName,
      fullDate,
      dateKey: key,
      value: 0,
      ordersCount: 0,
    };
    dayBuckets.push(point);
    chartBucketMap.set(key, point);
  }

  validPlaced.forEach((p: any) => {
    if (!p) return;
    [p.poNumber, p.purchaseOrderNo, p.id].forEach((c) => {
      const k = normalizePo(c);
      if (k) seenPoNorms.add(k);
    });

    const ledgerResolved = resolvePoOrderedQtl(p, ledgersByPo);
    if (ledgerResolved.qtySource === 'placed_order_fallback') {
      missingLedgerPoCount += 1;
    }
    const vol = ledgerResolved.orderedQty;
    const amount = getPlacedOrderAmount(p);
    const placementDay = resolveOrderOriginalPlacementDay(p);
    const dKey = placementDay.dayKey;

    totalApprovedQtls += vol;
    totalApprovedCount += 1;

    if (!dKey || placementDay.isAmbiguous) {
      ambiguousPlacedCount += 1;
    }

    if (dKey === todayKeyIST) {
      placedTodayList.push(p);
      placedQtlsToday += vol;
      placedValueToday += amount;
      if (Array.isArray(p.originalOrders) && p.originalOrders.length > 0) {
        p.originalOrders.forEach((sub: any, sIdx: number) => {
          const sId = String(sub.id || `sub-${p.id}-${sIdx}`).trim().toLowerCase().replace(/^#/, '');
          placedSubIds.add(sId);
        });
      } else {
        const pId = String(p.id || '').trim().toLowerCase().replace(/^#/, '');
        placedSubIds.add(pId);
      }
    } else if (dKey === yesterdayKeyIST) {
      yesterdayPlacedQtls += vol;
      yesterdayPlacedCount += 1;
    }

    if (dKey && dKey.startsWith(thisMonthKeyIST)) {
      thisMonthOrderedQtl += vol;
    } else if (dKey && dKey.startsWith(lastMonthKeyIST)) {
      lastMonthOrderedQtl += vol;
    }

    if (dKey && chartBucketMap.has(dKey) && vol > 0) {
      const bucket = chartBucketMap.get(dKey)!;
      bucket.value += vol;
      bucket.ordersCount += 1;
    }

    const bucketKey = dKey || 'UNSPECIFIED';
    const isToday = bucketKey === todayKeyIST;
    const isAmbiguous = !dKey;
    const bucketTs = dKey ? dateKeyToUtcMidnightMs(dKey) : 0;
    const dispDate = isToday
      ? `Today (${todayFormatted})`
      : isAmbiguous
      ? 'Unspecified Date (Historical)'
      : formatDisplayDateIST(bucketKey);

    if (!groupsMap.has(bucketKey)) {
      groupsMap.set(bucketKey, {
        dateKey: bucketKey,
        timestamp: bucketTs,
        displayDate: dispDate,
        isToday,
        isAmbiguous,
        totalQtls: 0,
        totalAmount: 0,
        ordersCount: 0,
        posCount: 0,
        individualOrders: [],
      });
    }

    const group = groupsMap.get(bucketKey)!;
    group.posCount += 1;
    group.totalQtls += vol;

    const orderDisplayDate = bucketTs > 0 ? new Date(bucketTs) : null;

    if (Array.isArray(p.originalOrders) && p.originalOrders.length > 0) {
      p.originalOrders.forEach((sub: any, sIdx: number) => {
        const sQty = parseFloat(sub?.qty || sub?.quantity || sub?.totalQty || '0') || 0;
        const sRate = parseFloat(sub?.rate || sub?.pricePerUnit || p?.rate || '0') || 0;
        const buyerName = sub?.buyer || p?.buyer || 'Authorized Merchant';
        const productName = sub?.product || sub?.brand || p?.product || p?.brand || 'Rice';
        const sId = sub?.id || sub?.orderNo || sub?.subOrderNo || `${p.id}-${sIdx + 1}`;
        const subOrderNo = sub?.orderNo || sub?.subOrderNo || (p.supplierSubOrderNo ? `${p.supplierSubOrderNo}-${sIdx + 1}` : undefined);
        const loadingDays = sub?.loadingDays !== undefined ? sub.loadingDays : (p.loadingDays !== undefined ? p.loadingDays : 0);
        const unloadingPoint = sub?.unloadingPoint || p?.unloadingPoint || 'shop';
        const remarks = sub?.remarks || p?.remarks || '';
        const isManual = isManualOrder(sub);
        const phone = isManual ? getManualWhatsAppRecipient(sub) : sub?.phone || p?.phone || '';
        const initials = sub?.initials || buyerName.slice(0, 2).toUpperCase();

        group.totalAmount += sQty * sRate;
        group.ordersCount += 1;
        group.individualOrders.push({
          id: String(sId),
          subOrderNo,
          poId: String(p.id),
          buyer: buyerName,
          buyerInitials: initials,
          phone,
          isManual,
          product: productName,
          qty: sQty,
          rate: sRate,
          totalAmount: sQty * sRate,
          supplier: p.supplier || 'Direct Mill',
          loadingDays,
          unloadingPoint,
          remarks,
          date: orderDisplayDate,
          status: p.status || 'Placed',
        });
      });
    } else {
      const pRate = parseFloat(p.rate || p.pricePerUnit || '0') || 0;
      const buyerName = p.buyer || 'Authorized Merchant';
      const productName = p.product || p.brand || p.items?.replace(/\(\d+.*$/, '').trim() || 'Rice';
      const initials = p.initials || buyerName.slice(0, 2).toUpperCase();

      group.totalAmount += vol * pRate;
      group.ordersCount += 1;
      group.individualOrders.push({
        id: String(p.id),
        subOrderNo: p.supplierSubOrderNo,
        poId: String(p.id),
        buyer: buyerName,
        buyerInitials: initials,
        phone: isManualOrder(p) ? getManualWhatsAppRecipient(p) : p.phone || '',
        isManual: isManualOrder(p),
        product: productName,
        qty: vol,
        rate: pRate,
        totalAmount: vol * pRate,
        supplier: p.supplier || 'Direct Mill',
        loadingDays: p.loadingDays !== undefined ? p.loadingDays : 0,
        unloadingPoint: p.unloadingPoint || 'shop',
        remarks: p.remarks || '',
        date: orderDisplayDate,
        status: p.status || 'Placed',
      });
    }
  });

  // Include orphan Ledger POs whose purchaseOrderNo is missing from placedOrdersList
  ledgersByPo.forEach((poRows, poKey) => {
    if (seenPoNorms.has(poKey)) return;
    const { rows } = selectCanonicalLedgerRowsForPo(poRows);
    const vol = Math.round(
      rows.reduce((acc, item) => acc + getLedgerEntryQty(item.row, item.hasPendingSibling), 0) * 100
    ) / 100;
    if (vol <= 0) return;

    const firstRow = rows[0]?.row || poRows[0];
    const dKey =
      parseCalendarOnlyDayKey(firstRow?.poPlacedAt) ||
      parseCalendarOnlyDayKey(firstRow?.officialPlacedAt) ||
      parseCalendarOnlyDayKey(firstRow?.date) ||
      parseCalendarOnlyDayKey(firstRow?.createdAt);

    totalApprovedQtls += vol;
    totalApprovedCount += 1;
    orphanLedgerPoCount += 1;
    if (!dKey) ambiguousPlacedCount += 1;

    if (dKey === todayKeyIST) {
      placedTodayList.push({ id: firstRow?.purchaseOrderNo || poKey, poNumber: firstRow?.purchaseOrderNo || poKey });
      placedQtlsToday += vol;
      placedValueToday += rows.reduce((s, item) => s + (Number(item.row?.amount) || 0), 0);
    } else if (dKey === yesterdayKeyIST) {
      yesterdayPlacedQtls += vol;
      yesterdayPlacedCount += 1;
    }

    if (dKey && dKey.startsWith(thisMonthKeyIST)) {
      thisMonthOrderedQtl += vol;
    } else if (dKey && dKey.startsWith(lastMonthKeyIST)) {
      lastMonthOrderedQtl += vol;
    }

    if (dKey && chartBucketMap.has(dKey)) {
      const bucket = chartBucketMap.get(dKey)!;
      bucket.value += vol;
      bucket.ordersCount += 1;
    }

    const bucketKey = dKey || 'UNSPECIFIED';
    const isToday = bucketKey === todayKeyIST;
    const isAmbiguous = !dKey;
    const bucketTs = dKey ? dateKeyToUtcMidnightMs(dKey) : 0;
    const dispDate = isToday
      ? `Today (${todayFormatted})`
      : isAmbiguous
      ? 'Unspecified Date (Historical)'
      : formatDisplayDateIST(bucketKey);

    if (!groupsMap.has(bucketKey)) {
      groupsMap.set(bucketKey, {
        dateKey: bucketKey,
        timestamp: bucketTs,
        displayDate: dispDate,
        isToday,
        isAmbiguous,
        totalQtls: 0,
        totalAmount: 0,
        ordersCount: 0,
        posCount: 0,
        individualOrders: [],
      });
    }
    const group = groupsMap.get(bucketKey)!;
    group.posCount += 1;
    group.totalQtls += vol;
    rows.forEach((item) => {
      const r = item.row;
      const rQty = getLedgerEntryQty(r, item.hasPendingSibling);
      const rAmt = Number(r?.amount) || 0;
      const rRate = rQty > 0 ? Math.round(rAmt / rQty) : Number(r?.rate) || 0;
      group.totalAmount += rAmt;
      group.ordersCount += 1;
      group.individualOrders.push({
        id: String(r?.id || `${poKey}-l`),
        poId: String(r?.purchaseOrderNo || poKey),
        buyer: String(r?.partyName || 'Authorized Merchant'),
        buyerInitials: String(r?.partyName || 'AM').slice(0, 2).toUpperCase(),
        product: String(r?.brand || r?.product || 'Rice'),
        qty: rQty,
        rate: rRate,
        totalAmount: rAmt,
        supplier: 'Direct Mill',
        loadingDays: 0,
        unloadingPoint: 'shop',
        remarks: '',
        date: bucketTs > 0 ? new Date(bucketTs) : null,
        status: String(r?.status || 'Placed'),
      });
    });
  });

  // 2. Approved procurement requests approved/created today (excluding those already moved to today's Placed Orders)
  const approvedTodayList: any[] = [];
  let approvedQtls = 0;

  (currentOrders || []).forEach((o: any) => {
    if (!o) return;
    const status = String(o.status || '').trim().toLowerCase();
    const isApproved = status === 'approved' || status === 'accepted' || status === 'awaiting grouping';
    if (!isApproved) return;

    const apprKey =
      parseCalendarOnlyDayKey(o.approvedAt) ||
      parseCalendarOnlyDayKey(o.createdAt) ||
      parseCalendarOnlyDayKey(o.date);

    if (apprKey === todayKeyIST) {
      const oId = String(o.id || '').trim().toLowerCase().replace(/^#/, '');
      if (!placedSubIds.has(oId)) {
        approvedTodayList.push(o);
        approvedQtls += Number(o.qty || o.quantity || o.totalQty || 0);
      }
    }
  });

  const formattedData = dayBuckets.map((b) => ({
    ...b,
    value: Math.round(b.value * 100) / 100,
  }));
  const totalChartQty = formattedData.reduce((sum, d) => sum + d.value, 0);
  const avgDailyQty = numDays > 0 ? totalChartQty / numDays : 0;

  return {
    todayKeyIST,
    yesterdayKeyIST,
    totalApprovedQtls: Math.round(totalApprovedQtls * 100) / 100,
    totalApprovedCount,
    todayApprovedOrders: approvedTodayList,
    todayPlacedOrders: placedTodayList,
    todayApprovedQtls: approvedQtls,
    todayPlacedQtls: Math.round(placedQtlsToday * 100) / 100,
    todayPlacedValue: placedValueToday,
    todayApprovedAndPlacedQtls: approvedQtls + Math.round(placedQtlsToday * 100) / 100,
    yesterdayPlacedQtls: Math.round(yesterdayPlacedQtls * 100) / 100,
    yesterdayPlacedCount,
    thisMonthOrderedQtl: Math.round(thisMonthOrderedQtl * 100) / 100,
    lastMonthOrderedQtl: Math.round(lastMonthOrderedQtl * 100) / 100,
    dailyPlacedHistory: Array.from(groupsMap.values()).sort((a, b) => b.timestamp - a.timestamp),
    chartData: formattedData,
    chartTotalQty: Math.round(totalChartQty * 100) / 100,
    chartAvgDailyQty: avgDailyQty,
    ambiguousPlacedCount,
    missingLedgerPoCount,
    orphanLedgerPoCount,
  };
}
