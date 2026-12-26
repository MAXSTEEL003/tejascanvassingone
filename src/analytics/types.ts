/**
 * Canonical TypeScript contracts for Tejas Canvassing Enterprise Analytics.
 * Strictly separates Arrival-Based Trade Analytics, Purchase Order Operations,
 * and Verified Brokerage & Payment Analytics.
 */

export type AnalyticsTabId =
  | 'executive'
  | 'buyers'
  | 'suppliers'
  | 'pricing'
  | 'payments'
  | 'purchase_orders';

export type DatePreset =
  | 'all'
  | 'today'
  | 'yesterday'
  | 'last7'
  | 'last30'
  | 'thisMonth'
  | 'lastMonth'
  | 'custom';

export type AnalyticsSyncStatus =
  | 'syncing'
  | 'live_synced'
  | 'demo'
  | 'cached_offline'
  | 'cached_timeout'
  | 'cached_error';

export type PaymentClassification = 'Cleared' | 'Pending' | 'Overdue';

export interface AnalyticsFilterState {
  datePreset: DatePreset;
  customStart: string; // YYYY-MM-DD
  customEnd: string; // YYYY-MM-DD
  sheetId: string; // 'all' or specific sheet id
  buyer: string; // 'all' or normalized buyer name
  supplier: string; // 'all' or normalized supplier name
  variety: string; // 'all' or normalized variety label
  area: string; // 'all' or normalized area/location
  status: 'all' | 'Cleared' | 'Pending' | 'Overdue' | 'Arrived' | 'Pending Loading' | 'Partial Arrival';
  search: string;
}

export interface NormalizedArrivalRecord {
  uid: string;
  id: string;
  billNo: string;
  date: string; // YYYY-MM-DD or '' if missing
  timestamp: number; // UTC midnight ms or 0 if invalid date
  monthKey: string; // YYYY-MM or 'UNSPECIFIED'
  monthLabel: string; // e.g. 'Dec 2026' or 'Unspecified Date'
  sheetId: string;
  sheetName: string;
  buyerName: string;
  supplierName: string;
  rawVariety: string;
  variety: string; // Normalized display variety
  area: string;
  place: string;
  qty: number; // Valid QTL (>= 0)
  rate: number; // Rate per QTL (>= 0)
  grossAmount: number; // Valid trade value (qty * rate or explicit amount)
  loadingCharges: number; // L.H.
  canvassingCommission: number; // Validated C.C. (excluding legacy TDS-copy artifact)
  sellerCommission: number; // Explicit sellerCom if recorded
  tds: number;
  shortage: number;
  diffIn: number;
  netAmount: number; // Reconciled net payable/settlement value
  partialPaid?: number;
  chequeAmount: number;
  chequeNo: string;
  chequeDate: string; // YYYY-MM-DD or ''
  bank: string;
  creditTermsDays: number | null; // Explicit numeric noOfDays if valid
  paymentStatus: PaymentClassification; // Cleared | Pending | Overdue
  daysPendingOrSettled: number | null; // Verified days count (null when uncomputable)
  hasValidQty: boolean;
  hasValidRate: boolean;
  hasValidDate: boolean;
  hasExplicitPoLink: boolean;
  linkedPoNumber: string; // Explicit purchaseOrderNo only, never inferred
  verifiedBrokerageAmount: number; // Explicit commission from verified source only
  hasVerifiedBrokerage: boolean;
  isCleared: boolean;
  isOverdue: boolean;
}

export interface NormalizedPoRecord {
  id: string;
  poNumber: string;
  subOrderId?: string;
  date: string; // Display date
  dateIso: string; // YYYY-MM-DD or ''
  timestamp: number;
  monthKey: string;
  monthLabel: string;
  buyer: string;
  supplier: string;
  variety: string;
  rawVariety: string;
  poQtl: number;
  arrivalQtl: number;
  pendingQtl: number;
  poValue: number;
  rate: number;
  status: 'Arrived' | 'Pending Loading' | 'Partial Arrival';
  billNo?: string;
  ageingDays: number | null;
}

export interface DataQualityReport {
  rawArrivalRowsScanned: number;
  validArrivalCount: number;
  deduplicatedCount: number;
  deletedFilteredCount: number;
  missingQtyCount: number;
  missingRateCount: number;
  missingDateCount: number;
  unlinkedArrivalCount: number;
  poLinkedArrivalCount: number;
  poRecordCount: number;
  verifiedBrokerageRecordCount: number;
  hasVerifiedBrokerageData: boolean;
  isDemoDataActive: boolean;
}

export interface MonthlyTradePoint {
  monthKey: string;
  monthLabel: string;
  qty: number;
  tradeValue: number;
  transactionCount: number;
  weightedAvgRate: number | null;
  momValuePct: number | null;
  momQtyPct: number | null;
  clearedAmount: number;
  pendingAmount: number;
  overdueAmount: number;
  isCurrentMonth: boolean;
}

export interface VarietyMetric {
  variety: string;
  rawNames: string[];
  qty: number;
  tradeValue: number;
  transactionCount: number;
  weightedAvgRate: number | null;
  minRate: number | null;
  maxRate: number | null;
  pctOfVolume: number;
  pctOfValue: number;
  buyerCount: number;
  supplierCount: number;
}

export interface BuyerProfileSummary {
  buyerName: string;
  totalQty: number;
  totalTradeValue: number;
  transactionCount: number;
  weightedAvgRate: number | null;
  preferredVarieties: Array<{ variety: string; qty: number; pct: number }>;
  topSuppliers: Array<{ supplierName: string; qty: number; count: number }>;
  lastTransactionDate: string;
  clearedAmount: number;
  pendingAmount: number;
  overdueAmount: number;
  outstandingAmount: number;
  avgDaysToPayment: number | null;
  areas: string[];
  monthlyTrend: Array<{ monthKey: string; monthLabel: string; qty: number; tradeValue: number }>;
  transactions: NormalizedArrivalRecord[];
}

export interface SupplierProfileSummary {
  supplierName: string;
  totalQty: number;
  totalTradeValue: number;
  transactionCount: number;
  weightedAvgRate: number | null;
  mainVarieties: Array<{ variety: string; qty: number; pct: number }>;
  buyersServedCount: number;
  buyersServed: Array<{ buyerName: string; qty: number; count: number }>;
  lastSupplyDate: string;
  places: string[];
  monthlyTrend: Array<{ monthKey: string; monthLabel: string; qty: number; tradeValue: number; weightedAvgRate: number | null }>;
  transactions: NormalizedArrivalRecord[];
  // Strictly isolated Portal PO metrics (optional, clearly labeled)
  poOperations: {
    poCount: number;
    poQtl: number;
    arrivalQtl: number;
    pendingQtl: number;
    completionPct: number | null;
  };
}

export interface AgeingBucket {
  label: string;
  count: number;
  amount: number;
  qty: number;
}

export interface PoOperationsSummary {
  totalPlacedPos: number;
  totalPoQtl: number;
  totalPoValue: number;
  totalRecordedArrivalQtlOnPos: number;
  pendingLoadingQtl: number;
  awaitingLoadingCount: number;
  partiallyLoadedCount: number;
  completedCount: number;
  completionRatePct: number;
  ageingBuckets: AgeingBucket[];
  supplierAllocation: Array<{
    supplier: string;
    poCount: number;
    poQtl: number;
    arrivalQtl: number;
    pendingQtl: number;
    poValue: number;
    completionPct: number;
  }>;
  buyersWithOutstanding: Array<{
    buyer: string;
    openPoCount: number;
    poQtl: number;
    pendingQtl: number;
    pendingValue: number;
  }>;
  explicitLinkedArrivalsCount: number;
}

export interface AnalyticsSnapshot {
  arrivals: NormalizedArrivalRecord[];
  purchaseOrders: NormalizedPoRecord[];
  dataQuality: DataQualityReport;
  executive: {
    actualTradeValue: number;
    actualRiceVolumeQtl: number;
    transactionCount: number;
    activeBuyers: number;
    activeSuppliers: number;
    activeVarieties: number;
    weightedAvgRate: number | null;
    brokerageEarned: number | null;
    brokerageCollected: number | null;
    brokerageOutstanding: number | null;
    hasVerifiedBrokerage: boolean;
    outstandingPayments: number;
    clearedPayments: number;
    pendingOnlyPayments: number;
    overdueOnlyPayments: number;
    collectionEfficiencyPct: number | null;
    momValueGrowthPct: number | null;
    momVolumeGrowthPct: number | null;
    momPeriodLabel: string;
  };
  monthlyPerformance: MonthlyTradePoint[];
  varieties: VarietyMetric[];
  varietyMonthlyTrends: Array<Record<string, string | number | null>>;
  supplierVarietyMatrix: Array<{
    variety: string;
    supplierName: string;
    qty: number;
    weightedAvgRate: number | null;
    minRate: number | null;
    maxRate: number | null;
    tradeValue: number;
    count: number;
  }>;
  top5BuyersByQtl: BuyerProfileSummary[];
  top5SuppliersByQtl: SupplierProfileSummary[];
  buyers: BuyerProfileSummary[];
  suppliers: SupplierProfileSummary[];
  payments: {
    totalSettlementValue: number;
    clearedAmount: number;
    clearedCount: number;
    pendingAmount: number;
    pendingCount: number;
    overdueAmount: number;
    overdueCount: number;
    outstandingAmount: number;
    collectionEfficiencyPct: number | null;
    avgDaysToPayment: number | null;
    verifiedDaysSampleCount: number;
    ageingBuckets: AgeingBucket[];
    highestOutstandingBuyers: BuyerProfileSummary[];
    monthlyCollectionTrend: Array<{
      monthKey: string;
      monthLabel: string;
      cleared: number;
      pending: number;
      overdue: number;
    }>;
  };
  poOperations: PoOperationsSummary;
}
