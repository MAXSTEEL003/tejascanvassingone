import { invoiceBalance, invoiceRows } from '../lib/invoiceBalance';
import { organizeArrivalSheetsByMonth, isMeaningfulRow, type ArrivalSheet } from '../utils/arrivalSheetsManager';
import { getDeletedArrivalIds, getDeletedSheetIds } from '../lib/utils';
import { type OperationalPO } from '../utils/orderOperations';
import {
  dateKeyToUtcMidnightMs,
  formatDateKeyIST,
  parseCalendarOnlyDayKey,
  resolveOrderOriginalPlacementDay,
} from '../utils/orderChronology';
import type { PattiRecordItem } from '../utils/pattiBookManager';
import type {
  DataQualityReport,
  NormalizedArrivalRecord,
  NormalizedPoRecord,
  PaymentClassification,
} from './types';
import {
  normalizeAreaName,
  normalizeEntityName,
  normalizeVarietyName,
  parseCanonicalDate,
  parseCreditDays,
  toFiniteNumber,
} from './normalizers';

function extractArrivalChequeDate(row: any): string {
  const keys = [
    'chqDt', 'CHQ DT', 'Chq Dt', 'chq_dt', 'CHQ_DT',
    'chequeDate', 'cheque_date', 'Cheque Date', 'CHEQUE DATE', 'chqDate',
    'paymentDate', 'payment_date', 'Payment Date', 'clearedDate', 'clearDate', 'clDate', 'cl_dt',
  ];
  for (const k of keys) {
    if (row?.[k] !== undefined && row?.[k] !== null && String(row[k]).trim() !== '') {
      const parsed = parseCanonicalDate(row[k]);
      if (parsed.hasValidDate) return parsed.iso;
    }
  }
  return '';
}

function extractArrivalChequeNumber(row: any): string {
  const keys = ['chqNo', 'CHQ NO', 'Ch/DD No.', 'chq_no', 'CHQ_NO', 'cheque_no', 'chequeNo', 'refNo', 'utr'];
  for (const k of keys) {
    if (row?.[k] !== undefined && row?.[k] !== null && String(row[k]).trim() !== '') {
      return String(row[k]).trim();
    }
  }
  return '';
}

function extractArrivalChequeAmount(row: any): number {
  const keys = ['chqAm', 'CHQ AM', 'chq_am', 'CHQ_AM', 'chequeAmount', 'cheque_amount'];
  for (const k of keys) {
    const num = toFiniteNumber(row?.[k]);
    if (num > 0) return num;
  }
  return 0;
}

function extractArrivalBank(row: any): string {
  const keys = ['bank', 'BANK', 'bank_name', 'bankName'];
  for (const k of keys) {
    if (row?.[k] !== undefined && row?.[k] !== null && String(row[k]).trim() !== '') {
      return String(row[k]).trim();
    }
  }
  return '';
}

function isRowDeleted(row: any, deletedIds: Set<string>): boolean {
  if (!row || typeof row !== 'object') return true;
  const rId = row.id ? String(row.id).trim().toLowerCase().replace(/^#/, '') : '';
  const rBill = row.billNo ? String(row.billNo).trim().toLowerCase().replace(/^(bill[-.\s]*|bil[-.\s]*|tc[-.\s]*)/i, '') : '';
  const rPo = String(row.purchaseOrderNo || row.mainPoNo || '').trim().toLowerCase().replace(/^#/, '');
  const rParty = String(row.partyName || row.buyer || '').trim().toLowerCase();
  const rSub = String(row.subOrderId || '').trim().toLowerCase();

  if (rId && deletedIds.has(rId)) return true;
  if (rBill && deletedIds.has(rBill)) return true;
  if (rSub && deletedIds.has(rSub)) return true;
  if (rPo && rBill && deletedIds.has(`${rPo}_${rBill}`)) return true;
  if (rPo && rParty && deletedIds.has(`${rPo}_${rParty}`)) return true;
  if (rPo && rSub && deletedIds.has(`${rPo}_${rSub}`)) return true;
  if (rBill && rSub && deletedIds.has(`${rBill}_${rSub}`)) return true;
  return false;
}

function normalizeBillToken(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .replace(/^(bill[-.\s]*|bil[-.\s]*|invoice[-.\s]*)/i, '')
    .trim();
}

function hasBusinessContent(row: any): boolean {
  if (!row || typeof row !== 'object' || !isMeaningfulRow(row)) return false;
  const qtyRaw = toFiniteNumber(row.qty ?? row.quantity);
  const explicitAmount = toFiniteNumber(row.amount);
  const explicitNet = toFiniteNumber(row.netAmt);
  const hasBuyerText = Boolean(String(row.partyName || row.buyerName || row.party || row.buyer || '').trim());
  const hasSupplierText = Boolean(String(row.millerName || row.millName || row.supplier || '').trim());
  const billNo = normalizeBillToken(row.billNo ?? row.billNumber);
  return hasBuyerText || hasSupplierText || Boolean(billNo) || qtyRaw > 0 || explicitAmount > 0 || explicitNet > 0;
}

const OVERDUE_THRESHOLD_DAYS = 45;

function isSyntheticArrivalId(rawId: unknown): boolean {
  const id = String(rawId ?? '').trim().replace(/^#/, '');
  if (!id) return true;
  return /^(row-|cloud-|legacy-)/i.test(id);
}

interface PattiRegistryLookup {
  bySheetAndSourceId: Map<string, Partial<PattiRecordItem>>;
  bySourceId: Map<string, Partial<PattiRecordItem>>;
  byComposite: Map<string, Partial<PattiRecordItem>>;
}

function extractPattiBills(entry: Partial<PattiRecordItem>): string[] {
  const tokens = new Set<string>();
  const addRaw = (val: unknown) => {
    const clean = normalizeBillToken(val).toLowerCase();
    if (clean) tokens.add(clean);
  };
  if (entry.rawBillNo) {
    String(entry.rawBillNo)
      .split(/[, ]+/)
      .forEach(addRaw);
  }
  if (Array.isArray(entry.billNo)) {
    entry.billNo.forEach(addRaw);
  } else if (entry.billNo) {
    addRaw(entry.billNo);
  }
  return Array.from(tokens);
}

function buildPattiRegistryLookup(
  localRegistry: Record<string, Partial<PattiRecordItem>> = {},
  cloudEntries: Array<Partial<PattiRecordItem>> = []
): PattiRegistryLookup {
  const merged = new Map<string, Partial<PattiRecordItem>>();
  const ingest = (entry: Partial<PattiRecordItem> | undefined, fallbackKey?: string) => {
    if (!entry || typeof entry !== 'object') return;
    const key = String(entry.id || fallbackKey || '').trim();
    if (!key) return;
    const prev = merged.get(key);
    if (!prev || (entry.clearedAt || 0) >= (prev.clearedAt || 0)) {
      merged.set(key, { ...prev, ...entry });
    }
  };

  Object.entries(localRegistry || {}).forEach(([k, v]) => ingest(v, k));
  (cloudEntries || []).forEach(c => ingest(c));

  const bySheetAndSourceId = new Map<string, Partial<PattiRecordItem>>();
  const bySourceId = new Map<string, Partial<PattiRecordItem>>();
  const byComposite = new Map<string, Partial<PattiRecordItem>>();

  merged.forEach(entry => {
    if (entry.sourceType === 'placed_order') return;
    const sid = String(entry.sourceId || '').trim().replace(/^#/, '');
    const sheetId = String(entry.sheetId || '').trim();
    if (sid && !isSyntheticArrivalId(sid)) {
      if (sheetId) bySheetAndSourceId.set(`${sheetId}::${sid}`, entry);
      if (!bySourceId.has(sid)) bySourceId.set(sid, entry);
    }

    // Require buyer + supplier + bill together; never index by ambiguous bill number alone
    const buyerNorm = normalizeEntityName(entry.partyName, '');
    const supplierNorm = normalizeEntityName(entry.millerName, '');
    const bills = extractPattiBills(entry);
    if (buyerNorm && supplierNorm && bills.length > 0) {
      for (const b of bills) {
        if (sheetId) {
          byComposite.set(`${sheetId}::${b}::${buyerNorm}::${supplierNorm}`, entry);
        }
        const compositeKey = `${b}::${buyerNorm}::${supplierNorm}`;
        if (!byComposite.has(compositeKey)) {
          byComposite.set(compositeKey, entry);
        }
      }
    }
  });

  return { bySheetAndSourceId, bySourceId, byComposite };
}

function resolvePattiRegistryEntry(
  lookup: PattiRegistryLookup,
  params: {
    stableId: string;
    sheetId: string;
    billNo: string;
    buyerName: string;
    supplierName: string;
    dateIso: string;
  }
): Partial<PattiRecordItem> | undefined {
  if (params.stableId) {
    if (params.sheetId) {
      const exact = lookup.bySheetAndSourceId.get(`${params.sheetId}::${params.stableId}`);
      if (exact) return exact;
    }
    const byId = lookup.bySourceId.get(params.stableId);
    if (byId) return byId;
  }

  const billNorm = normalizeBillToken(params.billNo).toLowerCase();
  if (!billNorm || !params.buyerName || !params.supplierName) return undefined;
  if (params.buyerName === 'UNSPECIFIED BUYER' || params.supplierName === 'UNSPECIFIED SUPPLIER') {
    return undefined;
  }

  const candidate =
    (params.sheetId
      ? lookup.byComposite.get(`${params.sheetId}::${billNorm}::${params.buyerName}::${params.supplierName}`)
      : undefined) ||
    lookup.byComposite.get(`${billNorm}::${params.buyerName}::${params.supplierName}`);

  if (!candidate) return undefined;

  // Guard cross-date mismatches when candidate belongs to a different date and sheet
  const candDate = parseCanonicalDate(candidate.arrivalDt || candidate.date);
  if (
    params.dateIso &&
    candDate.hasValidDate &&
    candDate.iso !== params.dateIso &&
    candidate.sheetId &&
    params.sheetId &&
    candidate.sheetId !== params.sheetId
  ) {
    return undefined;
  }
  return candidate;
}

export interface BuildArrivalDatasetInput {
  localSheets: ArrivalSheet[];
  cloudArrivals: any[];
  serverVerified?: boolean;
  cloudSheetsMeta?: Array<{ id: string; name: string }>;
  pattiRegistry?: Record<string, Partial<PattiRecordItem>>;
  cloudPattiEntries?: Array<Partial<PattiRecordItem>>;
  deletedArrivalIds?: Set<string>;
  deletedSheetIds?: Set<string>;
  referenceNow?: Date;
}

export interface ArrivalDatasetResult {
  records: NormalizedArrivalRecord[];
  sheets: Array<{ id: string; name: string; count: number }>;
  quality: DataQualityReport;
}

/**
 * Normalizes and conservatively deduplicates Arrival Entry records from local sheets
 * and Firestore without requiring any portal PO link.
 */
export function buildArrivalDataset(input: BuildArrivalDatasetInput): ArrivalDatasetResult {
  const refNow = input.referenceNow ?? new Date();
  const todayUtc = Date.UTC(refNow.getFullYear(), refNow.getMonth(), refNow.getDate());
  const dayMs = 86400000;

  const deletedIds = input.deletedArrivalIds ?? getDeletedArrivalIds();
  const deletedSheetIds = input.deletedSheetIds ?? getDeletedSheetIds();

  const pattiLookup = buildPattiRegistryLookup(input.pattiRegistry ?? {}, input.cloudPattiEntries ?? []);

  const isSheetBlocked = (id?: string, name?: string) => {
    const cleanId = String(id || '').trim().toLowerCase();
    const cleanName = String(name || '').trim().toLowerCase();
    return Boolean((cleanId && deletedSheetIds.has(cleanId)) || (cleanName && deletedSheetIds.has(cleanName)));
  };

  let activeInputCount = 0;
  const taggedLocalSheets: ArrivalSheet[] = (input.localSheets || []).map(s => {
    if (!s || isSheetBlocked(s.id, s.name) || !Array.isArray(s.data)) return s;
    const taggedData = s.data.map(r => {
      if (!r || typeof r !== 'object') return r;
      if (!isRowDeleted(r, deletedIds) && hasBusinessContent(r)) activeInputCount++;
      return {
        ...r,
        _analyticsOrigin: 'local',
        _hasSyntheticId: isSyntheticArrivalId(r.id),
      };
    });
    return { ...s, data: taggedData };
  });

  const cloud = invoiceRows(input.cloudArrivals || []);
  activeInputCount += (input.cloudArrivals || []).filter(hasBusinessContent).length - cloud.filter(hasBusinessContent).length;
  const taggedCloudArrivals = cloud.map(c => {
    if (!c || typeof c !== 'object') return c;
    if (!isRowDeleted(c, deletedIds) && hasBusinessContent(c)) activeInputCount++;
    return {
      ...c,
      _analyticsOrigin: 'cloud',
      _hasSyntheticId: isSyntheticArrivalId(c.id),
    };
  });

  // Use the canonical month/year organizer to align local sheets & cloud rows safely
  const organized = organizeArrivalSheetsByMonth(
    taggedLocalSheets,
    taggedCloudArrivals,
    0,
    undefined,
    input.cloudSheetsMeta || []
  );

  let rawRowsScanned = 0;
  let deduplicatedCount = 0;
  let deletedFilteredCount = 0;
  let missingQtyCount = 0;
  let missingRateCount = 0;
  let missingDateCount = 0;
  let poLinkedArrivalCount = 0;
  let verifiedBrokerageRecordCount = 0;

  const seenIdentityKeys = new Set<string>();
  const originOccurrenceMap = new Map<string, number>();
  const records: NormalizedArrivalRecord[] = [];
  const buyerIds = new Map<string, Set<string>>();
  const owners = new Map<string, string>();
  const sheetCounts = new Map<string, { id: string; name: string; count: number }>();

  for (const sheet of organized.sheets) {
    if (!sheet || isSheetBlocked(sheet.id, sheet.name)) continue;
    const rows = Array.isArray(sheet.data) ? sheet.data : [];

    for (let idx = 0; idx < rows.length; idx++) {
      const row = rows[idx];
      if (!row || typeof row !== 'object') continue;
      rawRowsScanned++;

      if (isRowDeleted(row, deletedIds)) {
        deletedFilteredCount++;
        continue;
      }

      if (!isMeaningfulRow(row)) continue;

      const qtyRaw = toFiniteNumber(row.qty ?? row.quantity);
      const rateRaw = toFiniteNumber(row.rate);
      const explicitAmount = toFiniteNumber(row.amount);
      const explicitNet = toFiniteNumber(row.netAmt);

      const hasBuyerText = Boolean(String(row.partyName || row.buyerName || row.party || row.buyer || '').trim());
      const hasSupplierText = Boolean(String(row.millerName || row.millName || row.supplier || '').trim());
      const billNo = normalizeBillToken(row.billNo ?? row.billNumber);

      // Skip blank template rows that only contain a pre-filled date
      if (!hasBuyerText && !hasSupplierText && !billNo && qtyRaw <= 0 && explicitAmount <= 0 && explicitNet <= 0) {
        continue;
      }

      const qty = qtyRaw > 0 ? qtyRaw : 0;
      const rate = rateRaw > 0 ? rateRaw : 0;
      const hasValidQty = qty > 0;
      const hasValidRate = rate > 0;

      const dateMeta = parseCanonicalDate(row.date || row.arrivalDt || row.arrival_date);
      if (!hasValidQty) missingQtyCount++;
      if (!hasValidRate) missingRateCount++;
      if (!dateMeta.hasValidDate) missingDateCount++;

      const buyerName = normalizeEntityName(
        row.partyName ?? row.buyerName ?? row.party ?? row.buyer,
        'UNSPECIFIED BUYER'
      );
      const supplierName = normalizeEntityName(
        row.millerName ?? row.millName ?? row.supplier,
        'UNSPECIFIED SUPPLIER'
      );

      // Conservative deduplication key:
      // Synthetic organizer IDs (row-, cloud-, legacy-) fall back to composite content identity
      // with per-origin ordinal tracking so local/cloud mirrors dedupe while distinct unnumbered deals stay separate.
      const rawRowId = String(row.id ?? '').trim().replace(/^#/, '');
      const hasPersistedStableId =
        rawRowId !== '' && ((input.serverVerified && row._analyticsOrigin === 'cloud') || (!row._hasSyntheticId && !isSyntheticArrivalId(rawRowId)));
      const stableId = hasPersistedStableId ? rawRowId : '';

      let dedupeKey = '';
      if (stableId) {
        dedupeKey = `ID:${stableId}`;
      } else if (billNo) {
        dedupeKey = `SYN:BILL:${sheet.id}:${billNo.toLowerCase()}:${buyerName}:${supplierName}:${dateMeta.iso}:${qty}`;
      } else {
        const origin = row._analyticsOrigin === 'cloud' ? 'cloud' : 'local';
        const baseComposite = `ROW:${sheet.id}:${buyerName}:${supplierName}:${dateMeta.iso}:${qty}:${rate}`;
        const occKey = `${origin}::${baseComposite}`;
        const occ = originOccurrenceMap.get(occKey) ?? 0;
        originOccurrenceMap.set(occKey, occ + 1);
        dedupeKey = `SYN:${baseComposite}:${occ}`;
      }

      if (seenIdentityKeys.has(dedupeKey)) {
        deduplicatedCount++;
        continue;
      }
      seenIdentityKeys.add(dedupeKey);

      const grossAmount = explicitAmount > 0 ? explicitAmount : qty * rate;
      const lh = toFiniteNumber(row.lh ?? row.lH ?? row.loadingCharges);
      const tds = toFiniteNumber(row.tds);
      const shortage = toFiniteNumber(row.shortage);
      const diffIn = toFiniteNumber(row.diffIn ?? row.difference);

      const chequeDate = extractArrivalChequeDate(row);
      const chequeNo = extractArrivalChequeNumber(row);
      const chequeAmount = extractArrivalChequeAmount(row);
      const bank = extractArrivalBank(row);
      const rawDaysText = String(row.noOfDays ?? '').trim();
      const { cleared: isCleared, paid, net: netAmount } = invoiceBalance(row);

      // Guard against legacy records where payment discount was accidentally copied into cc
      const rawCc = toFiniteNumber(row.cc ?? row.cC ?? row.commission);
      const isLegacyTdsCopyArtifact =
        tds > 0 && rawCc > 0 && Math.abs(rawCc - tds) < 0.01;
      const canvassingCommission = isLegacyTdsCopyArtifact ? 0 : rawCc;

      const pattiEntry = resolvePattiRegistryEntry(pattiLookup, {
        stableId,
        sheetId: sheet.id,
        billNo,
        buyerName,
        supplierName,
        dateIso: dateMeta.iso,
      });
      const explicitSellerCom = toFiniteNumber(
        row.sellerCom ?? row.sellerCommission ?? row.seller_com ?? row.brokerageAmount ?? pattiEntry?.sellerCom
      );

      let daysPendingOrSettled: number | null = null;
      if (isCleared) {
        if (dateMeta.hasValidDate && chequeDate) {
          const chqMeta = parseCanonicalDate(chequeDate);
          if (chqMeta.hasValidDate) {
            daysPendingOrSettled = Math.max(0, Math.floor((chqMeta.timestamp - dateMeta.timestamp) / dayMs));
          }
        }
        if (daysPendingOrSettled === null) {
          const explicitClearedDays = parseCreditDays(rawDaysText);
          if (explicitClearedDays !== null) {
            daysPendingOrSettled = explicitClearedDays;
          }
        }
      } else if (dateMeta.hasValidDate) {
        daysPendingOrSettled = Math.max(0, Math.floor((todayUtc - dateMeta.timestamp) / dayMs));
      }

      const creditTermsDays = parseCreditDays(rawDaysText);
      // Enforce consistent 45-day overdue classification aligned with Overdue (>45d) UI & ageing bucket;
      // never treat elapsed noOfDays values as contractual credit terms.
      const isOverdue = !isCleared && daysPendingOrSettled !== null && daysPendingOrSettled > OVERDUE_THRESHOLD_DAYS;
      const paymentStatus: PaymentClassification = isCleared
        ? 'Cleared'
        : isOverdue
          ? 'Overdue'
          : 'Pending';

      const linkedPoNumber = String(row.purchaseOrderNo || row.mainPoNo || '').trim();
      const hasExplicitPoLink = linkedPoNumber.length > 0;
      if (hasExplicitPoLink) poLinkedArrivalCount++;

      // Verified brokerage income: strictly explicit brokerage/commission records (never infer from gross value or bill cc deductions)
      const verifiedBrokerageAmount = explicitSellerCom > 0 ? explicitSellerCom : 0;
      const hasVerifiedBrokerage = verifiedBrokerageAmount > 0;
      if (hasVerifiedBrokerage) verifiedBrokerageRecordCount++;

      const rawVariety = String(row.variety ?? row.brand ?? row.item ?? '').trim();
      const variety = normalizeVarietyName(rawVariety);
      const area = normalizeAreaName(row.area ?? row.buyerArea ?? row.placeArea ?? row.place);
      const place = String(row.place ?? row.millerPlace ?? '').trim();

      const sheetEntry = sheetCounts.get(sheet.id) || { id: sheet.id, name: sheet.name, count: 0 };
      sheetEntry.count++;
      sheetCounts.set(sheet.id, sheetEntry);

      const owner = String(row.buyerId ?? '').trim();
      owners.set(dedupeKey, owner);
      if (owner) {
        if (!buyerIds.has(buyerName)) buyerIds.set(buyerName, new Set());
        buyerIds.get(buyerName)!.add(owner);
      }
      records.push({
        uid: dedupeKey,
        id: stableId || `ARR-${sheet.id}-${idx}`,
        billNo,
        date: dateMeta.iso,
        timestamp: dateMeta.timestamp,
        monthKey: dateMeta.monthKey,
        monthLabel: dateMeta.monthLabel,
        sheetId: sheet.id,
        sheetName: sheet.name,
        buyerName,
        supplierName,
        rawVariety: rawVariety || 'UNSPECIFIED',
        variety,
        area,
        place,
        qty,
        rate,
        grossAmount,
        loadingCharges: lh,
        canvassingCommission,
        sellerCommission: explicitSellerCom,
        tds,
        shortage,
        diffIn,
        netAmount,
        partialPaid: isCleared ? 0 : paid,
        chequeAmount: isCleared && chequeAmount <= 0 ? netAmount : chequeAmount,
        chequeNo,
        chequeDate,
        bank,
        creditTermsDays,
        paymentStatus,
        daysPendingOrSettled,
        hasValidQty,
        hasValidRate,
        hasValidDate: dateMeta.hasValidDate,
        hasExplicitPoLink,
        linkedPoNumber,
        verifiedBrokerageAmount,
        hasVerifiedBrokerage,
        isCleared,
        isOverdue,
      });
    }
  }

  // Analytics groups by display label. Separate names shared by different accounts
  // before filtering, without disclosing raw account IDs in reports.
  const labels = new Map<string, Map<string, number>>();
  for (const [name, ids] of buyerIds) {
    if (ids.size > 1) labels.set(name, new Map([...ids].sort().map((id, i) => [id, i + 1])));
  }
  for (const row of records) {
    const group = labels.get(row.buyerName);
    if (!group) continue;
    const index = group.get(owners.get(row.uid) ?? '');
    row.buyerName += index ? ' (account ' + index + ')' : ' (unverified)';
  }

  const totalDeduplicated = Math.max(deduplicatedCount, Math.max(0, activeInputCount - records.length));

  return {
    records,
    sheets: Array.from(sheetCounts.values()),
    quality: {
      rawArrivalRowsScanned: rawRowsScanned,
      validArrivalCount: records.length,
      deduplicatedCount: totalDeduplicated,
      deletedFilteredCount,
      missingQtyCount,
      missingRateCount,
      missingDateCount,
      unlinkedArrivalCount: records.length - poLinkedArrivalCount,
      poLinkedArrivalCount,
      poRecordCount: 0,
      verifiedBrokerageRecordCount,
      hasVerifiedBrokerageData: verifiedBrokerageRecordCount > 0,
      isDemoDataActive: false,
    },
  };
}

/**
 * Normalizes canonical OperationalPO records cleanly for the independent
 * Purchase Order Operations dataset without mutating Pending Loadings logic.
 */
export function buildPoOperationsDataset(
  operationalOrders: OperationalPO[],
  referenceNow: Date = new Date()
): NormalizedPoRecord[] {
  if (!Array.isArray(operationalOrders)) return [];
  const todayKeyIST = formatDateKeyIST(referenceNow);
  const todayUtc = dateKeyToUtcMidnightMs(todayKeyIST) || Date.UTC(referenceNow.getFullYear(), referenceNow.getMonth(), referenceNow.getDate());
  const dayMs = 86400000;

  return operationalOrders
    .filter((po): po is OperationalPO => Boolean(po))
    .map(po => {
      const poQtl = toFiniteNumber(po.poQtl);
      const arrivalQtl = toFiniteNumber(po.arrivalQtl);
      const pendingQtl = Math.max(0, poQtl - arrivalQtl);
      const rate = toFiniteNumber(po.rate);
      const poValue = poQtl > 0 && rate > 0 ? poQtl * rate : 0;

      // Resolve PO placement date strictly from immutable placement sources (Asia/Kolkata).
      // Never use Gmail/WhatsApp retry timestamps or fabricate today's date for ambiguous POs.
      const rawPlacement = po.rawOrder ? resolveOrderOriginalPlacementDay(po.rawOrder) : null;
      const derivedKey =
        (rawPlacement && !rawPlacement.isAmbiguous && rawPlacement.dayKey) ||
        parseCalendarOnlyDayKey(po.date) ||
        (typeof po.dateTimestamp === 'number' && po.dateTimestamp > 0 ? formatDateKeyIST(po.dateTimestamp) : null);

      const canonical = derivedKey ? parseCanonicalDate(derivedKey) : parseCanonicalDate('');
      const ts = canonical.hasValidDate ? canonical.timestamp : 0;
      const monthKey = canonical.monthKey;
      const monthLabel = canonical.monthLabel;
      const dateIso = canonical.iso;

      const ageingDays = ts > 0 ? Math.max(0, Math.floor((todayUtc - ts) / dayMs)) : null;

      return {
        id: po.id,
        poNumber: po.poNumber || 'PO',
        subOrderId: po.subOrderId,
        date: po.date || dateIso || '—',
        dateIso,
        timestamp: ts,
        monthKey,
        monthLabel,
        buyer: normalizeEntityName(po.buyer, 'UNSPECIFIED BUYER'),
        supplier: normalizeEntityName(po.supplier, 'UNSPECIFIED SUPPLIER'),
        rawVariety: String(po.brand || 'UNSPECIFIED').trim(),
        variety: normalizeVarietyName(po.brand),
        poQtl,
        arrivalQtl,
        pendingQtl,
        poValue,
        rate,
        status: po.status,
        billNo: po.billNo,
        ageingDays,
      };
    });
}
