import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Building2,
  ClipboardList,
  Coins,
  Database,
  Download,
  FileText,
  Landmark,
  Loader2,
  RefreshCw,
  Users,
} from 'lucide-react';
import { collection, getDocsFromServer } from 'firebase/firestore';
import { cn } from '../lib/utils';
import { db } from '../lib/firebase';
import type { ArrivalSheet } from '../utils/arrivalSheetsManager';
import { fetchOperationalOrders, invalidateOperationalOrdersCache } from '../utils/orderOperations';
import { getLocalRegistry, type PattiRecordItem } from '../utils/pattiBookManager';
import { PRELOADED_TRANSACTIONS } from '../lib/analyticsEngine';
import type {
  AnalyticsFilterState,
  AnalyticsTabId,
  DataQualityReport,
  NormalizedArrivalRecord,
  NormalizedPoRecord,
} from '../analytics/types';
import { buildArrivalDataset, buildPoOperationsDataset } from '../analytics/datasets';
import { buildAnalyticsSnapshot, createDefaultFilterState } from '../analytics/aggregations';
import { resolveDatePresetBounds } from '../analytics/normalizers';
import { fetchWithSyncOutcome, resolveAnalyticsSyncState, type SyncStatusState } from '../analytics/syncStatus';
import {
  exportArrivalAnalyticsExcel,
  exportExecutiveAnalyticsPdf,
  exportPoOperationsExcel,
  resolveHeaderExportState,
} from '../analytics/exports';
import { AnalyticsFilterToolbar } from '../components/analytics/AnalyticsFilterToolbar';
import { ExecutiveOverviewTab } from '../components/analytics/ExecutiveOverviewTab';
import { BuyerAnalyticsTab } from '../components/analytics/BuyerAnalyticsTab';
import { SupplierAnalyticsTab } from '../components/analytics/SupplierAnalyticsTab';
import { VarietyPricingTab } from '../components/analytics/VarietyPricingTab';
import { PaymentsCollectionsTab } from '../components/analytics/PaymentsCollectionsTab';
import { PurchaseOrdersTab } from '../components/analytics/PurchaseOrdersTab';

const TABS: Array<{ id: AnalyticsTabId; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'executive', label: 'Executive Overview', icon: BarChart3 },
  { id: 'buyers', label: 'Buyers', icon: Users },
  { id: 'suppliers', label: 'Suppliers / Millers', icon: Building2 },
  { id: 'pricing', label: 'Variety & Pricing', icon: Coins },
  { id: 'payments', label: 'Payments & Collections', icon: Landmark },
  { id: 'purchase_orders', label: 'Purchase Orders (Portal)', icon: ClipboardList },
];

function readLocalArrivalSheets(): ArrivalSheet[] {
  try {
    const raw = localStorage.getItem('arrival_entry_sheets_v4');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch {
    // ignore malformed localStorage cache
  }
  try {
    const legacy = localStorage.getItem('arrival_entry_data_v4');
    if (legacy) {
      const parsed = JSON.parse(legacy);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return [{ id: 'sheet-legacy', name: 'Arrival Ledger', data: parsed }];
      }
    }
  } catch {
    // ignore
  }
  return [];
}

function mapDemoRowsToSheets(): ArrivalSheet[] {
  const rows = PRELOADED_TRANSACTIONS.map(t => ({
    id: t.id,
    date: t.date,
    millerName: t.millerName,
    place: t.millerPlace || '',
    area: t.buyerArea || t.placeArea || '',
    brand: t.brand,
    partyName: t.buyerName,
    noOfDays: t.numberOfDays,
    noOfDayRec: t.paymentStatus === 'Cleared' ? 'Cleared' : 'Not Cleared',
    billNo: t.billNumber,
    qty: t.quantity,
    rate: t.rate,
    amount: t.amount,
    lh: t.loadingCharges,
    cc: t.commission,
    tds: t.tds,
    shortage: t.shortage,
    diffIn: t.difference,
    netAmt: t.netAmount,
    chqAm: t.chequeAmount,
    chqDt: t.paymentDate,
    bank: t.bank,
  }));
  return [{ id: 'demo-sheet', name: 'Demo Dataset Preview', data: rows }];
}

const EMPTY_QUALITY: DataQualityReport = {
  rawArrivalRowsScanned: 0,
  validArrivalCount: 0,
  deduplicatedCount: 0,
  deletedFilteredCount: 0,
  missingQtyCount: 0,
  missingRateCount: 0,
  missingDateCount: 0,
  unlinkedArrivalCount: 0,
  poLinkedArrivalCount: 0,
  poRecordCount: 0,
  verifiedBrokerageRecordCount: 0,
  hasVerifiedBrokerageData: false,
  isDemoDataActive: false,
};

function readCachedCollectionBackup(collectionName: string): any[] {
  try {
    const raw = localStorage.getItem(`firestore_cache_${collectionName}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // ignore malformed backup
  }
  return [];
}

async function fetchCollectionFromServerOnly(collectionName: string): Promise<any[]> {
  const snap = await getDocsFromServer(collection(db, collectionName));
  const map = new Map<string, any>();
  snap.forEach(docSnap => {
    const rawId = docSnap.id.replace(/^#/, '');
    const key = rawId.toLowerCase();
    const item = { id: rawId, ...docSnap.data() };
    if (!map.has(key) || !docSnap.id.startsWith('#')) {
      map.set(key, item);
    }
  });
  return Array.from(map.values());
}

export default function AnalyticsDashboard() {
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [activeTab, setActiveTab] = useState<AnalyticsTabId>('executive');
  const [demoMode, setDemoMode] = useState(false);
  const [syncState, setSyncState] = useState<SyncStatusState>({
    status: 'syncing',
    label: 'Syncing with cloud...',
    lastServerSyncAt: '',
    isStaleCache: true,
  });

  const [allArrivals, setAllArrivals] = useState<NormalizedArrivalRecord[]>([]);
  const [allPos, setAllPos] = useState<NormalizedPoRecord[]>([]);
  const [arrivalSheets, setArrivalSheets] = useState<Array<{ id: string; name: string; count: number }>>([]);
  const [baseQuality, setBaseQuality] = useState<DataQualityReport>(EMPTY_QUALITY);

  const [filters, setFilters] = useState<AnalyticsFilterState>(createDefaultFilterState);
  const [selectedBuyerName, setSelectedBuyerName] = useState<string | null>(null);
  const [selectedSupplierName, setSelectedSupplierName] = useState<string | null>(null);
  const [selectedVariety, setSelectedVariety] = useState<string | null>(null);

  const loadAnalyticsData = useCallback(
    async (forceCloudRefresh = false, useDemo = demoMode) => {
      if (forceCloudRefresh) {
        setRefreshing(true);
        invalidateOperationalOrdersCache();
      } else {
        setLoading(true);
      }

      try {
        if (useDemo) {
          const arrivalRes = buildArrivalDataset({
            localSheets: mapDemoRowsToSheets(),
            cloudArrivals: [],
          });
          setAllArrivals(arrivalRes.records);
          setArrivalSheets(arrivalRes.sheets);
          setAllPos([]);
          setBaseQuality({ ...arrivalRes.quality, isDemoDataActive: true });
          setSyncState(prev =>
            resolveAnalyticsSyncState({
              demoMode: true,
              outcomes: [],
              previousServerSyncAt: prev.lastServerSyncAt,
            })
          );
          return;
        }

        const localSheets = readLocalArrivalSheets();
        const pattiRegistry = getLocalRegistry();
        const fallbackArrivalsBackup = readCachedCollectionBackup('arrival_entries');
        const fallbackSheetsBackup = readCachedCollectionBackup('arrival_sheets');
        const fallbackPattiBackup = readCachedCollectionBackup('patti_cleared_registry') as Array<Partial<PattiRecordItem>>;

        let cachedPos: any[] = [];
        try {
          const rawCachedPos = localStorage.getItem('cached_operational_orders');
          if (rawCachedPos) {
            const parsed = JSON.parse(rawCachedPos);
            if (Array.isArray(parsed)) cachedPos = parsed;
          }
        } catch {
          // ignore
        }

        // Hydrate immediately from local cache while explicitly labeling as unconfirmed cache
        if (localSheets.length > 0 || fallbackArrivalsBackup.length > 0 || cachedPos.length > 0) {
          const immediateArrivals = buildArrivalDataset({
            localSheets,
            cloudArrivals: fallbackArrivalsBackup,
            cloudSheetsMeta: fallbackSheetsBackup,
            pattiRegistry,
            cloudPattiEntries: fallbackPattiBackup,
          });
          const immediatePos = buildPoOperationsDataset(cachedPos);
          setAllArrivals(immediateArrivals.records);
          setArrivalSheets(immediateArrivals.sheets);
          setAllPos(immediatePos);
          setBaseQuality({
            ...immediateArrivals.quality,
            poRecordCount: immediatePos.length,
            isDemoDataActive: false,
          });
          setSyncState(prev => ({
            status: 'syncing',
            label: typeof navigator !== 'undefined' && !navigator.onLine
              ? 'Cached Data Only — Offline'
              : 'Syncing cached view with cloud...',
            lastServerSyncAt: prev.lastServerSyncAt,
            isStaleCache: true,
          }));
          setLoading(false);
        }

        // Query live Firestore server explicitly so offline cache hits never masquerade as live sync
        const [arrivalsOutcome, sheetsOutcome, pattiOutcome, poServerPing, opOrdersOutcome] = await Promise.all([
          fetchWithSyncOutcome(fetchCollectionFromServerOnly('arrival_entries'), fallbackArrivalsBackup, 5000),
          fetchWithSyncOutcome(fetchCollectionFromServerOnly('arrival_sheets'), fallbackSheetsBackup, 5000),
          fetchWithSyncOutcome(fetchCollectionFromServerOnly('patti_cleared_registry'), fallbackPattiBackup, 5000),
          fetchWithSyncOutcome(fetchCollectionFromServerOnly('placed_orders'), [], 5000),
          fetchWithSyncOutcome(fetchOperationalOrders(forceCloudRefresh), cachedPos, 5000),
        ]);

        const arrivalRes = buildArrivalDataset({
          localSheets,
          cloudArrivals: Array.isArray(arrivalsOutcome.data) ? arrivalsOutcome.data : [],
          cloudSheetsMeta: Array.isArray(sheetsOutcome.data) ? sheetsOutcome.data : [],
          pattiRegistry,
          cloudPattiEntries: Array.isArray(pattiOutcome.data) ? pattiOutcome.data : [],
        });

        const normalizedPos = buildPoOperationsDataset(opOrdersOutcome.data);

        setAllArrivals(arrivalRes.records);
        setArrivalSheets(arrivalRes.sheets);
        setAllPos(normalizedPos);
        setBaseQuality({
          ...arrivalRes.quality,
          poRecordCount: normalizedPos.length,
          isDemoDataActive: false,
        });
        setSyncState(prev =>
          resolveAnalyticsSyncState({
            demoMode: false,
            outcomes: [arrivalsOutcome, sheetsOutcome, poServerPing, opOrdersOutcome],
            previousServerSyncAt: prev.lastServerSyncAt,
          })
        );
      } catch (err) {
        console.error('Failed loading Analytics BI datasets:', err);
        setSyncState(prev => ({
          status: 'cached_error',
          label: prev.lastServerSyncAt
            ? `Cached Data Only — Sync Failed (last server sync ${prev.lastServerSyncAt})`
            : 'Cached Data Only — Cloud Sync Unavailable',
          lastServerSyncAt: prev.lastServerSyncAt,
          isStaleCache: true,
        }));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [demoMode]
  );

  useEffect(() => {
    loadAnalyticsData(false, demoMode);
  }, [loadAnalyticsData, demoMode]);

  useEffect(() => {
    const handleExternalUpdate = () => {
      if (!demoMode) loadAnalyticsData(false, false);
    };
    window.addEventListener('arrival-entry-updated', handleExternalUpdate);
    window.addEventListener('operational-orders-updated', handleExternalUpdate);
    return () => {
      window.removeEventListener('arrival-entry-updated', handleExternalUpdate);
      window.removeEventListener('operational-orders-updated', handleExternalUpdate);
    };
  }, [demoMode, loadAnalyticsData]);

  const filterOptions = useMemo(() => {
    const buyers = new Set<string>();
    const suppliers = new Set<string>();
    const varieties = new Set<string>();
    const areas = new Set<string>();

    allArrivals.forEach(a => {
      if (a.buyerName) buyers.add(a.buyerName);
      if (a.supplierName) suppliers.add(a.supplierName);
      if (a.variety) varieties.add(a.variety);
      if (a.area && a.area !== 'UNSPECIFIED') areas.add(a.area);
    });
    allPos.forEach(po => {
      if (po.buyer) buyers.add(po.buyer);
      if (po.supplier) suppliers.add(po.supplier);
      if (po.variety) varieties.add(po.variety);
    });

    return {
      sheets: arrivalSheets,
      buyers: Array.from(buyers).sort(),
      suppliers: Array.from(suppliers).sort(),
      varieties: Array.from(varieties).sort(),
      areas: Array.from(areas).sort(),
    };
  }, [allArrivals, allPos, arrivalSheets]);

  const snapshot = useMemo(
    () =>
      buildAnalyticsSnapshot({
        allArrivals,
        allPurchaseOrders: allPos,
        baseQuality,
        filters,
      }),
    [allArrivals, allPos, baseQuality, filters]
  );

  const periodLabel = useMemo(
    () => resolveDatePresetBounds(filters.datePreset, filters.customStart, filters.customEnd).label,
    [filters.datePreset, filters.customStart, filters.customEnd]
  );

  const handleResetFilters = () => {
    setFilters(createDefaultFilterState());
  };

  const handleClearSelection = () => {
    setSelectedBuyerName(null);
    setSelectedSupplierName(null);
    setSelectedVariety(null);
  };

  const hasDrilldownSelection = Boolean(selectedBuyerName || selectedSupplierName || selectedVariety);
  const hasAnyData = allArrivals.length > 0 || allPos.length > 0;
  const activeTabHasData =
    activeTab === 'purchase_orders' ? snapshot.purchaseOrders.length > 0 : snapshot.arrivals.length > 0;
  const headerExportState = useMemo(
    () => resolveHeaderExportState(activeTab, snapshot.arrivals.length, snapshot.purchaseOrders.length),
    [activeTab, snapshot.arrivals.length, snapshot.purchaseOrders.length]
  );

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] gap-3">
        <Loader2 className="w-8 h-8 animate-spin text-[#1b2b48] dark:text-rose-400" />
        <p className="text-xs font-semibold text-slate-500 dark:text-zinc-400 uppercase tracking-wider">
          Loading Tejas Canvassing Analytics...
        </p>
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-5 max-w-7xl mx-auto text-slate-900 dark:text-zinc-100 bg-slate-50/70 dark:bg-[#09090b] min-h-screen">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-slate-200 dark:border-zinc-800">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#a8203e] dark:text-rose-400">
              Tejas Canvassing • Rice Brokerage BI
            </span>
            <span
              className={cn(
                'text-[11px] px-2 py-0.5 rounded-full border font-medium',
                syncState.status === 'live_synced'
                  ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
                  : syncState.status === 'syncing'
                    ? 'bg-slate-100 dark:bg-zinc-900 border-slate-200 dark:border-zinc-800 text-slate-600 dark:text-zinc-300'
                    : syncState.status === 'demo'
                      ? 'bg-amber-50 dark:bg-amber-950/50 border-amber-300 dark:border-amber-800 text-amber-800 dark:text-amber-300'
                      : 'bg-amber-50 dark:bg-amber-950/50 border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-300'
              )}
            >
              Read-Only • {syncState.label}
            </span>
            {demoMode && (
              <span className="text-[11px] px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 font-semibold border border-amber-300 dark:border-amber-800">
                Explicit Demo Mode Active
              </span>
            )}
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-[#1b2b48] dark:text-white">
            Business Intelligence &amp; Operations Dashboard
          </h1>
          <p className="text-xs text-slate-500 dark:text-zinc-400">
            Arrival Entries represent actual rice trade across portal, WhatsApp, phone, and direct deals. Portal Purchase Orders are tracked separately.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => loadAnalyticsData(true, demoMode)}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-[#111216] hover:bg-slate-50 dark:hover:bg-zinc-900 text-xs font-semibold text-[#1b2b48] dark:text-zinc-100 cursor-pointer"
          >
            <RefreshCw className={cn('w-3.5 h-3.5', refreshing && 'animate-spin')} />
            Refresh
          </button>

          <button
            type="button"
            onClick={() => setDemoMode(prev => !prev)}
            className={cn(
              'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer',
              demoMode
                ? 'border-amber-400 bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200'
                : 'border-slate-200 dark:border-zinc-800 bg-white dark:bg-[#111216] text-slate-600 dark:text-zinc-300 hover:bg-slate-50'
            )}
          >
            <Database className="w-3.5 h-3.5" />
            {demoMode ? 'Exit Demo Mode' : 'Demo Mode'}
          </button>

          <button
            type="button"
            disabled={headerExportState.pdfDisabled}
            title={headerExportState.pdfTitle}
            onClick={() => exportExecutiveAnalyticsPdf(snapshot, periodLabel)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#a8203e]/30 bg-rose-50/60 dark:bg-rose-950/30 text-[#a8203e] dark:text-rose-300 hover:bg-rose-100/70 text-xs font-semibold disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            <FileText className="w-3.5 h-3.5" />
            {headerExportState.pdfLabel}
          </button>

          <button
            type="button"
            disabled={headerExportState.excelDisabled}
            title={headerExportState.excelTitle}
            onClick={() =>
              headerExportState.excelMode === 'po_operations'
                ? exportPoOperationsExcel(snapshot, periodLabel)
                : exportArrivalAnalyticsExcel(snapshot, periodLabel)
            }
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1b2b48] dark:bg-rose-600 text-white hover:opacity-95 text-xs font-semibold disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            {headerExportState.excelLabel}
          </button>
        </div>
      </div>

      {/* Data Quality & Source Transparency Strip */}
      {hasAnyData && (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 px-4 py-2 rounded-lg bg-white dark:bg-[#111216] border border-slate-200 dark:border-zinc-800 text-[11px] text-slate-600 dark:text-zinc-400">
          <span>
            <strong className="text-[#1b2b48] dark:text-white">{snapshot.dataQuality.validArrivalCount}</strong> Arrival Bills
            {' '}({snapshot.dataQuality.poLinkedArrivalCount} PO-linked, {snapshot.dataQuality.unlinkedArrivalCount} direct/non-PO)
          </span>
          <span>
            <strong className="text-[#1b2b48] dark:text-white">{snapshot.dataQuality.poRecordCount}</strong> Portal POs
          </span>
          {snapshot.dataQuality.deduplicatedCount > 0 && (
            <span>{snapshot.dataQuality.deduplicatedCount} duplicate local/cloud rows safely merged</span>
          )}
          {snapshot.dataQuality.missingRateCount > 0 && (
            <span className="text-amber-700 dark:text-amber-400">
              {snapshot.dataQuality.missingRateCount} arrival rows missing rate (excluded from weighted rates)
            </span>
          )}
        </div>
      )}

      {/* Global Reusable Filter Toolbar */}
      <AnalyticsFilterToolbar
        filters={filters}
        activeTab={activeTab}
        onChange={setFilters}
        onReset={handleResetFilters}
        options={filterOptions}
        onClearSelection={handleClearSelection}
        hasDrilldownSelection={hasDrilldownSelection}
      />

      {/* 6 Section Navigation Tabs */}
      <div className="flex overflow-x-auto gap-1.5 bg-slate-200/70 dark:bg-zinc-900 p-1.5 rounded-xl border border-slate-200 dark:border-zinc-800">
        {TABS.map(tab => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={cn(
                'flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold whitespace-nowrap flex-1 transition-colors cursor-pointer',
                active
                  ? 'bg-white dark:bg-[#1b2b48] text-[#1b2b48] dark:text-white shadow-xs border-b-2 border-[#a8203e] dark:border-rose-400'
                  : 'text-slate-600 dark:text-zinc-400 hover:text-[#1b2b48] dark:hover:text-white hover:bg-white/60 dark:hover:bg-zinc-800/70'
              )}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Active Workspace */}
      {!hasAnyData ? (
        <div className="bg-white dark:bg-[#111216] border border-slate-200 dark:border-zinc-800 rounded-xl p-10 text-center space-y-3">
          <AlertTriangle className="w-8 h-8 text-amber-600 mx-auto" />
          <h3 className="text-base font-bold text-[#1b2b48] dark:text-white">No Business Records Found</h3>
          <p className="text-xs text-slate-500 dark:text-zinc-400 max-w-lg mx-auto">
            No Arrival Entries or Portal Purchase Orders are present yet in this environment. Add records in Arrival Entry or Placed Orders, or click Demo Mode above to preview with sample data.
          </p>
        </div>
      ) : !activeTabHasData ? (
        <div className="bg-white dark:bg-[#111216] border border-slate-200 dark:border-zinc-800 rounded-xl p-10 text-center space-y-3">
          <AlertTriangle className="w-7 h-7 text-amber-600 mx-auto" />
          <h3 className="text-sm font-bold text-[#1b2b48] dark:text-white">No Matching Records For Selected Filters</h3>
          <p className="text-xs text-slate-500 dark:text-zinc-400">
            Adjust or reset the date range or dropdown filters to view {TABS.find(t => t.id === activeTab)?.label}.
          </p>
          <button
            type="button"
            onClick={handleResetFilters}
            className="px-4 py-1.5 rounded-lg bg-[#1b2b48] text-white text-xs font-semibold cursor-pointer"
          >
            Reset Filters
          </button>
        </div>
      ) : (
        <>
          {activeTab === 'executive' && (
            <ExecutiveOverviewTab
              snapshot={snapshot}
              onNavigateTab={setActiveTab}
              onSelectBuyer={name => {
                setSelectedBuyerName(name);
                setActiveTab('buyers');
              }}
              onSelectSupplier={name => {
                setSelectedSupplierName(name);
                setActiveTab('suppliers');
              }}
              onSelectVariety={variety => {
                setSelectedVariety(variety);
                setActiveTab('pricing');
              }}
            />
          )}

          {activeTab === 'buyers' && (
            <BuyerAnalyticsTab
              buyers={snapshot.buyers}
              selectedBuyerName={selectedBuyerName}
              onSelectBuyer={setSelectedBuyerName}
              periodLabel={periodLabel}
            />
          )}

          {activeTab === 'suppliers' && (
            <SupplierAnalyticsTab
              suppliers={snapshot.suppliers}
              selectedSupplierName={selectedSupplierName}
              onSelectSupplier={setSelectedSupplierName}
            />
          )}

          {activeTab === 'pricing' && (
            <VarietyPricingTab
              varieties={snapshot.varieties}
              varietyMonthlyTrends={snapshot.varietyMonthlyTrends}
              supplierVarietyMatrix={snapshot.supplierVarietyMatrix}
              selectedVariety={selectedVariety}
              onSelectVariety={setSelectedVariety}
            />
          )}

          {activeTab === 'payments' && (
            <PaymentsCollectionsTab
              snapshot={snapshot}
              onSelectBuyer={name => {
                setSelectedBuyerName(name);
                setActiveTab('buyers');
              }}
            />
          )}

          {activeTab === 'purchase_orders' && (
            <PurchaseOrdersTab snapshot={snapshot} periodLabel={periodLabel} />
          )}
        </>
      )}
    </div>
  );
}
