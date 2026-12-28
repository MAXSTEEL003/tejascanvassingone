import React, { useState, useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { 
  Search, 
  Filter, 
  Calendar, 
  FileText, 
  CheckCircle2, 
  Clock, 
  AlertTriangle, 
  Building2, 
  User, 
  Tag, 
  RefreshCw, 
  X, 
  ChevronRight,
  ChevronDown,
  Package,
  Layers,
  ArrowRight,
  ExternalLink,
  Phone,
  Printer
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { cn, formatINR } from '../lib/utils';
import { 
  OperationalPO, 
  fetchOperationalOrders, 
  formatQtl, 
  formatDifference,
  isDateBeforeNov3,
  purgeRecordsBeforeNov3
} from '../utils/orderOperations';
import PrintEntriesPdfModal, { getOperationalEntryDateKey } from '../components/PrintEntriesPdfModal';
import { formatDateKeyIST, shiftDateKeyDays } from '../utils/orderChronology';
import { perfMark, perfStart, perfEnd } from '../utils/perfMonitor';

export default function LedgerManagement() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [orders, setOrders] = useState<OperationalPO[]>(() => {
    try {
      const cached = localStorage.getItem('cached_operational_orders');
      if (cached) {
        const arr = JSON.parse(cached);
        if (Array.isArray(arr)) {
          return arr;
        }
      }
    } catch {}
    return [];
  });
  const [isLoading, setIsLoading] = useState<boolean>(() => {
    try {
      const cached = localStorage.getItem('cached_operational_orders');
      if (cached) {
        const arr = JSON.parse(cached);
        if (Array.isArray(arr) && arr.length > 0) return false;
      }
    } catch {}
    return true;
  });

  // Filters State
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [dateRange, setDateRange] = useState<'all' | 'today' | 'yesterday' | 'week' | 'month' | 'custom' | 'custom_range'>('all');
  const [customDate, setCustomDate] = useState<string>('');
  const [customDateEnd, setCustomDateEnd] = useState<string>('');
  const [selectedBuyer, setSelectedBuyer] = useState<string>(() => searchParams.get('buyer') || 'all');
  const [selectedSupplier, setSelectedSupplier] = useState<string>('all');
  const [selectedBrand, setSelectedBrand] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'arrived' | 'pending'>('all');

  // Modal & Expand States
  const [selectedBuyerForModal, setSelectedBuyerForModal] = useState<string | null>(null);
  const [selectedPoForModal, setSelectedPoForModal] = useState<OperationalPO | null>(null);
  const [expandedPoId, setExpandedPoId] = useState<string | null>(null);
  const [copiedPoNumber, setCopiedPoNumber] = useState<string | null>(null);
  const [isPdfModalOpen, setIsPdfModalOpen] = useState<boolean>(false);

  // Synchronize URL param for buyer if set externally
  useEffect(() => {
    const b = searchParams.get('buyer');
    if (b) {
      setSelectedBuyer(b);
    }
  }, [searchParams]);

  // Load orders on mount via SWR cache first (reusing Dashboard's live collectionCache when present);
  // forceFresh=true runs on explicit user refresh or order/ledger mutation events.
  const loadOrdersData = async (forceFresh: boolean | any = false) => {
    const startedAt = perfStart();
    perfMark('ledger:load_start');
    setIsLoading((prev) => (orders.length === 0 ? true : prev));
    try {
      const fresh = typeof forceFresh === 'boolean' ? forceFresh : false;
      const data = await fetchOperationalOrders(fresh);
      setOrders(data);
      perfMark('ledger:data_ready');
      perfEnd('ledger:load', startedAt, { rows: data.length });
    } catch (e) {
      console.error('Failed to load operational ledger orders:', e);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    perfMark('ledger:mounted');
    loadOrdersData(false);
  }, []);

  // Reactively reload when orders are placed or deleted from Placed Orders
  useEffect(() => {
    let timer: any = null;
    const handleUpdate = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        loadOrdersData(true);
      }, 300);
    };
    window.addEventListener('operational-orders-updated', handleUpdate);
    window.addEventListener('ledgers-updated', handleUpdate);
    window.addEventListener('storage', handleUpdate);
    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener('operational-orders-updated', handleUpdate);
      window.removeEventListener('ledgers-updated', handleUpdate);
      window.removeEventListener('storage', handleUpdate);
    };
  }, []);

  // Unique Lists for Dropdown Filters
  const uniqueBuyers = React.useMemo(() => {
    const set = new Set<string>();
    orders.forEach(o => { if (o?.buyer) set.add(o.buyer); });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [orders]);

  const uniqueSuppliers = React.useMemo(() => {
    const set = new Set<string>();
    orders.forEach(o => { if (o?.supplier) set.add(o.supplier); });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [orders]);

  const uniqueBrands = React.useMemo(() => {
    const set = new Set<string>();
    orders.forEach(o => { if (o?.brand) set.add(o.brand); });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [orders]);

  // Date boundary helpers in Asia/Kolkata for consistent Today / Yesterday filters
  const todayKey = formatDateKeyIST(new Date());
  const yesterdayKey = shiftDateKeyDays(todayKey, -1);
  const now = new Date();
  const weekStart = now.getTime() - 7 * 86400000;
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();

  // Pre-calculate today's orders count and available unique dates
  const todayOrdersCount = React.useMemo(() => {
    return orders.filter(po => {
      const dKey = getOperationalEntryDateKey(po);
      return dKey === todayKey || po.date === 'Today' || po.dateGroupKey === 'Today' || po.rawOrder?.placedAt === 'Today';
    }).length;
  }, [orders, todayKey]);

  const availableRecordedDates = React.useMemo(() => {
    const map = new Map<string, { key: string; label: string; count: number; timestamp: number }>();
    orders.forEach(po => {
      const dKey = getOperationalEntryDateKey(po);
      if (dKey) {
        if (!map.has(dKey)) {
          const parts = dKey.split('-');
          const y = parseInt(parts[0], 10);
          const m = parseInt(parts[1], 10) - 1;
          const d = parseInt(parts[2], 10);
          const monthShortNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
          const label = `${d} ${monthShortNames[m] || parts[1]} ${y}`;
          map.set(dKey, { key: dKey, label, count: 0, timestamp: new Date(y, m, d).getTime() });
        }
        map.get(dKey)!.count += 1;
      }
    });
    return Array.from(map.values()).sort((a, b) => b.timestamp - a.timestamp);
  }, [orders]);

  // Filtered Orders (runs 100% locally in-memory with zero Firestore reads)
  const filteredOrders = React.useMemo(() => {
    return orders.filter(po => {
      if (!po) return false;

      // 1. Search Query (across PO number, Buyer, Supplier/Miller, Brand, Bill number)
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const poNo = (po.poNumber || '').toLowerCase();
        const subId = (po.subOrderId || '').toLowerCase();
        const buyer = (po.buyer || '').toLowerCase();
        const sup = (po.supplier || '').toLowerCase();
        const brand = (po.brand || '').toLowerCase();
        const bill = (po.billNo || '').toLowerCase();

        const poNoMatch = poNo.includes(q) || subId.includes(q) ||
          String(po.rawOrder?.subOrderId || '').toLowerCase().includes(q);
        const buyerMatch = buyer.includes(q);
        const supMatch = sup.includes(q);
        const brandMatch = brand.includes(q);
        const billMatch = bill.includes(q);

        if (!poNoMatch && !buyerMatch && !supMatch && !brandMatch && !billMatch) {
          return false;
        }
      }

      // 2. Buyer Filter
      if (selectedBuyer !== 'all' && (po.buyer || '').toLowerCase() !== selectedBuyer.toLowerCase()) {
        return false;
      }

      // 3. Supplier Filter
      if (selectedSupplier !== 'all' && (po.supplier || '').toLowerCase() !== selectedSupplier.toLowerCase()) {
        return false;
      }

      // 4. Brand Filter
      if (selectedBrand !== 'all' && (po.brand || '').toLowerCase() !== selectedBrand.toLowerCase()) {
        return false;
      }

      // 5. Status / Pending Filter
      if (statusFilter === 'arrived' && po.status !== 'Arrived') {
        return false;
      }
      if (statusFilter === 'pending' && po.status !== 'Pending Loading' && po.status !== 'Partial Arrival') {
        return false;
      }

      // 6. Date Filter
      const dKey = getOperationalEntryDateKey(po);
      const isToday = dKey === todayKey || po.date === 'Today' || po.dateGroupKey === 'Today' || po.rawOrder?.placedAt === 'Today';

      if (dateRange === 'today') {
        if (!isToday) return false;
      } else if (dateRange === 'yesterday') {
        if (dKey !== yesterdayKey && po.date !== 'Yesterday') return false;
      } else if (dateRange === 'week') {
        const poTs = po.dateTimestamp || 0;
        if (poTs < weekStart) return false;
      } else if (dateRange === 'month') {
        const poTs = po.dateTimestamp || 0;
        if (poTs < monthStart) return false;
      } else if (dateRange === 'custom' && customDate) {
        if (dKey !== customDate) return false;
      } else if (dateRange === 'custom_range' && customDate) {
        if (customDateEnd) {
          if (dKey < customDate || dKey > customDateEnd) return false;
        } else {
          if (dKey !== customDate) return false;
        }
      }

      return true;
    });
  }, [
    orders, 
    searchQuery, 
    selectedBuyer, 
    selectedSupplier, 
    selectedBrand, 
    statusFilter, 
    dateRange, 
    customDate,
    customDateEnd,
    todayKey,
    yesterdayKey,
    weekStart,
    monthStart
  ]);

  // Daily Order Visual Grouping (Section 2)
  const groupedOrders = React.useMemo(() => {
    const groups: { [dateKey: string]: { dateKey: string; timestamp: number; items: OperationalPO[] } } = {};

    filteredOrders.forEach(po => {
      const key = po.dateGroupKey || po.date;
      if (!groups[key]) {
        groups[key] = {
          dateKey: key,
          timestamp: po.dateTimestamp,
          items: []
        };
      }
      groups[key].items.push(po);
    });

    // Sort groups chronologically (newest date first)
    return Object.values(groups).sort((a, b) => b.timestamp - a.timestamp);
  }, [filteredOrders]);

  // Incremental table row windowing so initial render stays fast on large datasets while subtotals remain full-dataset
  const [visibleRowLimit, setVisibleRowLimit] = useState(80);
  useEffect(() => {
    setVisibleRowLimit(80);
  }, [searchQuery, selectedBuyer, selectedSupplier, selectedBrand, statusFilter, dateRange, customDate, customDateEnd]);

  const displayedGroupedOrders = React.useMemo(() => {
    const out: Array<{
      dateKey: string;
      timestamp: number;
      items: OperationalPO[];
      totalCount: number;
      groupPoTotal: number;
      groupArrTotal: number;
    }> = [];
    let remaining = visibleRowLimit;
    for (const group of groupedOrders) {
      if (remaining <= 0) break;
      const groupPoTotal = group.items.reduce((s, it) => s + it.poQtl, 0);
      const groupArrTotal = group.items.reduce((s, it) => s + it.arrivalQtl, 0);
      const sliceItems = group.items.length <= remaining ? group.items : group.items.slice(0, remaining);
      remaining -= sliceItems.length;
      out.push({
        dateKey: group.dateKey,
        timestamp: group.timestamp,
        items: sliceItems,
        totalCount: group.items.length,
        groupPoTotal,
        groupArrTotal,
      });
    }
    return out;
  }, [groupedOrders, visibleRowLimit]);

  // Operational Summary Metrics (Section 9)
  const summary = React.useMemo(() => {
    let totalPoQtl = 0;
    let totalArrivalQtl = 0;
    let pendingLoadingsCount = 0;
    let pendingQtl = 0;

    filteredOrders.forEach(po => {
      totalPoQtl += po.poQtl;
      totalArrivalQtl += po.arrivalQtl;
      if (po.status === 'Pending Loading' || po.status === 'Partial Arrival') {
        pendingLoadingsCount += 1;
        pendingQtl += Math.max(0, po.poQtl - po.arrivalQtl);
      }
    });

    return {
      totalOrders: filteredOrders.length,
      totalPoQtl,
      totalArrivalQtl,
      pendingLoadings: pendingLoadingsCount,
      pendingQtl
    };
  }, [filteredOrders]);

  // Active filter count
  const activeFiltersCount = React.useMemo(() => {
    let count = 0;
    if (searchQuery.trim()) count++;
    if (dateRange !== 'all') count++;
    if (selectedBuyer !== 'all') count++;
    if (selectedSupplier !== 'all') count++;
    if (selectedBrand !== 'all') count++;
    if (statusFilter !== 'all') count++;
    return count;
  }, [searchQuery, dateRange, selectedBuyer, selectedSupplier, selectedBrand, statusFilter]);

  const handleClearFilters = () => {
    setSearchQuery('');
    setDateRange('all');
    setCustomDate('');
    setCustomDateEnd('');
    setSelectedBuyer('all');
    setSelectedSupplier('all');
    setSelectedBrand('all');
    setStatusFilter('all');
    if (searchParams.get('buyer')) {
      const nextParams = new URLSearchParams(searchParams);
      nextParams.delete('buyer');
      setSearchParams(nextParams);
    }
  };

  // Buyer Mini Profile Data (Section 7)
  const buyerProfileData = React.useMemo(() => {
    if (!selectedBuyerForModal) return null;
    const buyerName = selectedBuyerForModal.toLowerCase();
    const buyerOrders = orders.filter(o => (o?.buyer || '').toLowerCase() === buyerName);

    let totalPo = 0;
    let totalArrived = 0;
    let pending = 0;
    const suppliersSet = new Set<string>();

    buyerOrders.forEach(o => {
      const pQtl = Number(o.poQtl) || 0;
      const aQtl = Number(o.arrivalQtl) || 0;
      totalPo += pQtl;
      totalArrived += aQtl;
      pending += Math.max(0, pQtl - aQtl);
      if (o.supplier) suppliersSet.add(o.supplier);
    });

    const recentOrders = [...buyerOrders]
      .sort((a, b) => (b.dateTimestamp || 0) - (a.dateTimestamp || 0))
      .slice(0, 8);

    return {
      name: selectedBuyerForModal,
      totalOrders: buyerOrders.length,
      totalPoQtl: totalPo,
      totalArrivalQtl: totalArrived,
      pendingQtl: pending,
      suppliers: Array.from(suppliersSet),
      recentOrders
    };
  }, [selectedBuyerForModal, orders]);

  return (
    <div className="flex-1 flex flex-col min-h-screen bg-[#fafaf9] dark:bg-[#09090b] text-slate-900 dark:text-slate-100 font-sans antialiased">
      
      {/* 1. Header Workspace Bar */}
      <div className="bg-white/80 dark:bg-[#121214]/80 backdrop-blur-md border-b border-slate-200/80 dark:border-white/10 px-4 md:px-8 py-4 shrink-0 sticky top-0 z-20 transition-colors">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-center justify-center font-black">
                <FileText className="w-5 h-5" />
              </div>
              <div>
                <h1 className="text-xl font-black tracking-tight text-slate-900 dark:text-white flex items-center gap-2">
                  Purchase Order Ledger
                  <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-slate-100 dark:bg-neutral-800 text-slate-600 dark:text-slate-400 border border-slate-200/60 dark:border-white/10">
                    Operational View
                  </span>
                </h1>
                <p className="text-xs text-slate-500 dark:text-slate-400 font-medium mt-0.5">
                  Chronological Daily Ledger • One Row Per Purchase Order
                </p>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2.5 self-end md:self-auto">
            <button
              onClick={() => setIsPdfModalOpen(true)}
              className="px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer shadow-xs btn-tactile active:scale-95"
              title="Print purchase order ledger as PDF with buyer, supplier, and month filters"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Print PDF</span>
            </button>
            <button
              onClick={loadOrdersData}
              disabled={isLoading}
              className="px-3.5 py-2 rounded-xl bg-white dark:bg-neutral-900 border border-slate-200 dark:border-neutral-800 text-xs font-bold text-slate-700 dark:text-slate-200 hover:border-amber-500/40 hover:text-amber-600 transition-all flex items-center gap-1.5 cursor-pointer shadow-2xs disabled:opacity-50 btn-tactile"
              title="Refresh ledger data"
            >
              <RefreshCw className={cn("w-3.5 h-3.5", isLoading && "animate-spin text-amber-500")} />
              <span>Refresh</span>
            </button>
          </div>
        </div>
      </div>

      {/* Main Content Area */}
      <div className="flex-1 p-4 md:p-8 space-y-6 max-w-7xl w-full mx-auto">

        {/* 2. Top Operational Summary Cards (Section 9) */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          <motion.div 
            whileHover={{ y: -3, scale: 1.01 }}
            transition={{ duration: 0.2 }}
            className="floating-card p-4 rounded-2xl border border-slate-200/80 dark:border-white/10 shadow-2xs space-y-1 relative overflow-hidden"
          >
            <div className="absolute -right-4 -top-4 w-16 h-16 bg-slate-500/5 rounded-full blur-xl pointer-events-none" />
            <span className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wider block">
              Total Orders
            </span>
            <div className="flex items-baseline justify-between">
              <span className="text-2xl font-black text-slate-900 dark:text-white font-mono">
                {summary.totalOrders.toLocaleString()}
              </span>
              <Package className="w-4 h-4 text-slate-400 opacity-60" />
            </div>
            <span className="text-[10px] text-slate-500 font-medium">In selected view</span>
          </motion.div>

          <motion.div 
            whileHover={{ y: -3, scale: 1.01 }}
            transition={{ duration: 0.2 }}
            className="floating-card p-4 rounded-2xl border border-slate-200/80 dark:border-white/10 shadow-2xs space-y-1 relative overflow-hidden"
          >
            <div className="absolute -right-4 -top-4 w-16 h-16 bg-amber-500/10 rounded-full blur-xl pointer-events-none" />
            <span className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wider block">
              Total PO QTL
            </span>
            <div className="flex items-baseline justify-between">
              <span className="text-2xl font-black text-amber-700 dark:text-amber-400 font-mono">
                {summary.totalPoQtl.toLocaleString('en-IN', { maximumFractionDigits: 1 })}
              </span>
              <span className="text-[10px] font-bold text-amber-600 dark:text-amber-400">QTL</span>
            </div>
            <span className="text-[10px] text-slate-500 font-medium">Contracted Volume</span>
          </motion.div>

          <motion.div 
            whileHover={{ y: -3, scale: 1.01 }}
            transition={{ duration: 0.2 }}
            className="floating-card p-4 rounded-2xl border border-slate-200/80 dark:border-white/10 shadow-2xs space-y-1 relative overflow-hidden"
          >
            <div className="absolute -right-4 -top-4 w-16 h-16 bg-emerald-500/10 rounded-full blur-xl pointer-events-none" />
            <span className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wider block">
              Total Arrival QTL
            </span>
            <div className="flex items-baseline justify-between">
              <span className="text-2xl font-black text-emerald-700 dark:text-emerald-400 font-mono">
                {summary.totalArrivalQtl.toLocaleString('en-IN', { maximumFractionDigits: 1 })}
              </span>
              <CheckCircle2 className="w-4 h-4 text-emerald-500 opacity-60" />
            </div>
            <span className="text-[10px] text-slate-500 font-medium">Recorded at Mill/Shop</span>
          </motion.div>

          <motion.div 
            whileHover={{ y: -3, scale: 1.01 }}
            transition={{ duration: 0.2 }}
            className="floating-card p-4 rounded-2xl border border-slate-200/80 dark:border-white/10 shadow-2xs space-y-1 relative overflow-hidden"
          >
            <div className="absolute -right-4 -top-4 w-16 h-16 bg-rose-500/10 rounded-full blur-xl pointer-events-none" />
            <span className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wider block">
              Pending Loadings
            </span>
            <div className="flex items-baseline justify-between">
              <span className="text-2xl font-black text-rose-600 dark:text-rose-400 font-mono">
                {summary.pendingLoadings}
              </span>
              <Clock className="w-4 h-4 text-rose-500 opacity-60" />
            </div>
            <span className="text-[10px] text-slate-500 font-medium">Awaiting Arrival</span>
          </motion.div>

          <motion.div 
            whileHover={{ y: -3, scale: 1.01 }}
            transition={{ duration: 0.2 }}
            className="floating-card col-span-2 sm:col-span-1 p-4 rounded-2xl border border-slate-200/80 dark:border-white/10 shadow-2xs space-y-1 relative overflow-hidden"
          >
            <div className="absolute -right-4 -top-4 w-16 h-16 bg-rose-500/10 rounded-full blur-xl pointer-events-none" />
            <span className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wider block">
              Pending QTL
            </span>
            <div className="flex items-baseline justify-between">
              <span className="text-2xl font-black text-rose-700 dark:text-rose-400 font-mono">
                {summary.pendingQtl.toLocaleString('en-IN', { maximumFractionDigits: 1 })}
              </span>
              <span className="text-[10px] font-bold text-rose-600 dark:text-rose-400">QTL</span>
            </div>
            <span className="text-[10px] text-slate-500 font-medium">Volume in transit</span>
          </motion.div>
        </div>

        {/* 3. Operational Search & Filter Bar (Sections 3 & 4) */}
        <div className="floating-card p-4 rounded-2xl border border-slate-200/80 dark:border-white/10 shadow-2xs space-y-3">
          {/* Prominent Search Bar */}
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search orders by PO number, buyer, supplier/miller, brand, or bill number..."
              className="w-full pl-10 pr-9 py-2.5 bg-slate-50 dark:bg-neutral-900 border border-slate-200 dark:border-neutral-800 rounded-xl text-xs font-medium text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-amber-500/30 focus:border-amber-500 transition-all"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-0.5 cursor-pointer btn-tactile"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Quick Filters Row */}
          <div className="flex items-center gap-2 flex-wrap pt-1">
            <div className="flex items-center gap-1.5 text-xs text-slate-400 font-bold mr-1 shrink-0">
              <Filter className="w-3.5 h-3.5" />
              <span>Filters:</span>
            </div>

            {/* Date Range & Specific Date Filter */}
            <div className="flex min-w-0 max-w-full items-center gap-1.5 flex-wrap">
              <div className="flex min-w-0 max-w-full flex-wrap items-center bg-slate-100 dark:bg-neutral-900 rounded-xl p-0.5 border border-slate-200/60 dark:border-neutral-800 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setDateRange('all');
                    setCustomDate('');
                    setCustomDateEnd('');
                  }}
                  className={cn(
                    "px-2.5 py-1 rounded-lg font-bold capitalize transition-all cursor-pointer btn-tactile",
                    dateRange === 'all' 
                      ? "bg-white dark:bg-neutral-800 text-slate-900 dark:text-white shadow-2xs" 
                      : "text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                  )}
                >
                  All Dates
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDateRange('today');
                    setCustomDate('');
                    setCustomDateEnd('');
                  }}
                  className={cn(
                    "px-2.5 py-1 rounded-lg font-bold capitalize transition-all cursor-pointer btn-tactile flex items-center gap-1",
                    dateRange === 'today' 
                      ? "bg-emerald-600 text-white shadow-2xs" 
                      : "text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/30"
                  )}
                  title="Filter today's purchase orders"
                >
                  <span>Today</span>
                  <span className={cn(
                    "text-[9px] px-1 py-0.2 rounded-full font-mono font-bold",
                    dateRange === 'today' ? "bg-white/25 text-white" : "bg-emerald-100 dark:bg-emerald-900/60 text-emerald-800 dark:text-emerald-300"
                  )}>
                    {todayOrdersCount}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDateRange('yesterday');
                    setCustomDate('');
                    setCustomDateEnd('');
                  }}
                  className={cn(
                    "px-2.5 py-1 rounded-lg font-bold capitalize transition-all cursor-pointer btn-tactile",
                    dateRange === 'yesterday' 
                      ? "bg-white dark:bg-neutral-800 text-slate-900 dark:text-white shadow-2xs" 
                      : "text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                  )}
                >
                  Yesterday
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDateRange('week');
                    setCustomDate('');
                    setCustomDateEnd('');
                  }}
                  className={cn(
                    "px-2.5 py-1 rounded-lg font-bold capitalize transition-all cursor-pointer btn-tactile",
                    dateRange === 'week' 
                      ? "bg-white dark:bg-neutral-800 text-slate-900 dark:text-white shadow-2xs" 
                      : "text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                  )}
                >
                  7 Days
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDateRange('month');
                    setCustomDate('');
                    setCustomDateEnd('');
                  }}
                  className={cn(
                    "px-2.5 py-1 rounded-lg font-bold capitalize transition-all cursor-pointer btn-tactile",
                    dateRange === 'month' 
                      ? "bg-white dark:bg-neutral-800 text-slate-900 dark:text-white shadow-2xs" 
                      : "text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                  )}
                >
                  This Month
                </button>
              </div>

              {/* Any Date Picker & Clear Button */}
              <div className={cn(
                "flex items-center gap-1.5 px-2.5 py-1 rounded-xl border text-xs font-bold transition-all",
                dateRange === 'custom' || dateRange === 'custom_range'
                  ? "bg-amber-50 dark:bg-amber-950/40 border-amber-500/50 text-amber-900 dark:text-amber-300"
                  : "bg-slate-50 dark:bg-neutral-900 border-slate-200 dark:border-neutral-800 text-slate-700 dark:text-slate-300"
              )}>
                <Calendar className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Date:</span>
                <input
                  type="date"
                  value={customDate}
                  onChange={(e) => {
                    setCustomDate(e.target.value);
                    if (e.target.value) {
                      setDateRange('custom');
                    } else {
                      setDateRange('all');
                    }
                  }}
                  className="bg-transparent border-0 text-xs font-bold focus:outline-none cursor-pointer"
                  title="Pick any given date to filter ledger"
                />
                {customDate && (
                  <button
                    type="button"
                    onClick={() => {
                      setCustomDate('');
                      setCustomDateEnd('');
                      setDateRange('all');
                    }}
                    className="p-0.5 hover:text-rose-500 text-slate-400 cursor-pointer"
                    title="Clear date"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>

              {/* Dropdown of recorded dates to select any existing date */}
              {availableRecordedDates.length > 0 && (
                <select
                  value={dateRange === 'custom' ? customDate : ''}
                  onChange={(e) => {
                    if (e.target.value) {
                      setCustomDate(e.target.value);
                      setCustomDateEnd('');
                      setDateRange('custom');
                    } else {
                      setCustomDate('');
                      setDateRange('all');
                    }
                  }}
                  className={cn(
                    "px-2.5 py-1.5 rounded-xl border text-xs font-bold transition-all cursor-pointer focus:outline-none focus:ring-2 focus:ring-amber-500/20",
                    dateRange === 'custom' && customDate
                      ? "bg-amber-50 dark:bg-amber-950/40 border-amber-500/50 text-amber-900 dark:text-amber-300"
                      : "bg-slate-50 dark:bg-neutral-900 border-slate-200 dark:border-neutral-800 text-slate-700 dark:text-slate-300"
                  )}
                  title="Select any recorded date from the list"
                >
                  <option value="">Recorded Dates ({availableRecordedDates.length})</option>
                  {availableRecordedDates.map(d => (
                    <option key={d.key} value={d.key}>
                      {d.label} ({d.count} order{d.count !== 1 ? 's' : ''})
                    </option>
                  ))}
                </select>
              )}
            </div>

            {/* Buyer Dropdown */}
            <select
              value={selectedBuyer}
              onChange={(e) => setSelectedBuyer(e.target.value)}
              className={cn(
                "px-3 py-1.5 rounded-xl border text-xs font-bold transition-all cursor-pointer focus:outline-none focus:ring-2 focus:ring-amber-500/20",
                selectedBuyer !== 'all'
                  ? "bg-amber-50 dark:bg-amber-950/40 border-amber-500/50 text-amber-900 dark:text-amber-300"
                  : "bg-slate-50 dark:bg-neutral-900 border-slate-200 dark:border-neutral-800 text-slate-700 dark:text-slate-300"
              )}
            >
              <option value="all">All Buyers ({uniqueBuyers.length})</option>
              {uniqueBuyers.map(b => (
                <option key={b} value={b}>{b}</option>
              ))}
            </select>

            {/* Supplier / Miller Dropdown */}
            <select
              value={selectedSupplier}
              onChange={(e) => setSelectedSupplier(e.target.value)}
              className={cn(
                "px-3 py-1.5 rounded-xl border text-xs font-bold transition-all cursor-pointer focus:outline-none focus:ring-2 focus:ring-amber-500/20",
                selectedSupplier !== 'all'
                  ? "bg-amber-50 dark:bg-amber-950/40 border-amber-500/50 text-amber-900 dark:text-amber-300"
                  : "bg-slate-50 dark:bg-neutral-900 border-slate-200 dark:border-neutral-800 text-slate-700 dark:text-slate-300"
              )}
            >
              <option value="all">All Suppliers ({uniqueSuppliers.length})</option>
              {uniqueSuppliers.map(s => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>

            {/* Brand Dropdown */}
            <select
              value={selectedBrand}
              onChange={(e) => setSelectedBrand(e.target.value)}
              className={cn(
                "px-3 py-1.5 rounded-xl border text-xs font-bold transition-all cursor-pointer focus:outline-none focus:ring-2 focus:ring-amber-500/20",
                selectedBrand !== 'all'
                  ? "bg-amber-50 dark:bg-amber-950/40 border-amber-500/50 text-amber-900 dark:text-amber-300"
                  : "bg-slate-50 dark:bg-neutral-900 border-slate-200 dark:border-neutral-800 text-slate-700 dark:text-slate-300"
              )}
            >
              <option value="all">All Brands ({uniqueBrands.length})</option>
              {uniqueBrands.map(br => (
                <option key={br} value={br}>{br}</option>
              ))}
            </select>

            {/* Status / Pending Filter */}
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as any)}
              className={cn(
                "px-3 py-1.5 rounded-xl border text-xs font-bold transition-all cursor-pointer focus:outline-none focus:ring-2 focus:ring-amber-500/20",
                statusFilter !== 'all'
                  ? "bg-amber-50 dark:bg-amber-950/40 border-amber-500/50 text-amber-900 dark:text-amber-300"
                  : "bg-slate-50 dark:bg-neutral-900 border-slate-200 dark:border-neutral-800 text-slate-700 dark:text-slate-300"
              )}
            >
              <option value="all">All Statuses</option>
              <option value="arrived">Arrived Orders Only</option>
              <option value="pending">Pending Loading Only</option>
            </select>

            {/* Clear Filters Button */}
            {activeFiltersCount > 0 && (
              <button
                onClick={handleClearFilters}
                className="px-2.5 py-1.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 text-rose-700 dark:text-rose-300 text-xs font-bold hover:bg-rose-100 transition-all flex items-center gap-1 cursor-pointer btn-tactile"
              >
                <X className="w-3 h-3" />
                <span>Clear ({activeFiltersCount})</span>
              </button>
            )}
          </div>
        </div>

        {/* Active Filter Indicators */}
        {selectedBuyer !== 'all' && (
          <div className="flex items-center justify-between p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-xs">
            <div className="flex items-center gap-2">
              <User className="w-4 h-4 text-amber-600 dark:text-amber-400" />
              <span className="text-slate-800 dark:text-slate-200">
                Filtered to Buyer: <strong className="font-black text-amber-700 dark:text-amber-400 uppercase">{selectedBuyer}</strong>
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setSelectedBuyer('all');
                if (searchParams.get('buyer')) {
                  const nextParams = new URLSearchParams(searchParams);
                  nextParams.delete('buyer');
                  setSearchParams(nextParams);
                }
              }}
              className="px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs transition-all shadow-xs cursor-pointer btn-tactile"
            >
              Show All Buyers ({orders.length} Orders)
            </button>
          </div>
        )}

        {/* 4. Daily Order Organization (Section 1 & 2) */}
        {groupedOrders.length === 0 ? (
          <div className="p-12 text-center rounded-2xl bg-white dark:bg-[#121214] border border-slate-200/80 dark:border-white/10 shadow-2xs space-y-3">
            <div className="w-12 h-12 rounded-full bg-slate-100 dark:bg-neutral-800 flex items-center justify-center text-slate-400 mx-auto">
              <Search className="w-5 h-5 opacity-50" />
            </div>
            <h3 className="text-sm font-black text-slate-900 dark:text-white">No Matching Orders Found</h3>
            <p className="text-xs text-slate-500 max-w-sm mx-auto">
              No purchase orders match your active search or filter criteria. Try adjusting or clearing your filters.
            </p>
            {activeFiltersCount > 0 && (
              <button
                onClick={handleClearFilters}
                className="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs font-bold transition-all cursor-pointer shadow-sm btn-tactile"
              >
                Clear All Filters
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-6">
            {displayedGroupedOrders.map(group => {
              const { groupPoTotal, groupArrTotal, totalCount } = group;

              return (
                <div key={group.dateKey} className="space-y-2">
                  {/* Daily Date Header with Subtotals */}
                  <div className="flex items-center justify-between px-1">
                    <div className="flex items-center gap-2">
                      <div className="w-2 h-2 rounded-full bg-amber-500" />
                      <h2 className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white tracking-tight">
                        {group.dateKey}
                      </h2>
                      <span className="text-xs text-slate-500 font-medium">
                        ({totalCount} {totalCount === 1 ? 'Order' : 'Orders'})
                      </span>
                    </div>

                    <div className="flex items-center gap-3 text-xs font-mono font-medium">
                      <span className="text-slate-500">
                        PO: <strong className="text-slate-800 dark:text-slate-200 font-semibold">{groupPoTotal.toLocaleString()} QTL</strong>
                      </span>
                      <span className="text-slate-300 dark:text-neutral-700">•</span>
                      <span className="text-slate-500">
                        Arrival: <strong className="text-emerald-600 dark:text-emerald-400 font-semibold">{groupArrTotal.toLocaleString()} QTL</strong>
                      </span>
                    </div>
                  </div>

                  {/* Orders Table for this Date */}
                  <div className="overflow-x-auto rounded-2xl border border-slate-200/80 dark:border-white/10 bg-white dark:bg-[#121214] shadow-2xs">
                    <table className="w-full text-left text-xs border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200/80 dark:border-white/10 bg-slate-50/75 dark:bg-neutral-900/60 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                          <th className="w-9 py-3 px-2 text-center"></th>
                          <th className="py-3 px-3.5">Date</th>
                          <th className="py-3 px-3.5">PO No.</th>
                          <th className="py-3 px-3.5">Buyer</th>
                          <th className="py-3 px-3.5">Supplier / Miller</th>
                          <th className="py-3 px-3.5">Brand</th>
                          <th className="py-3 px-3.5 text-right">PO QTL</th>
                          <th className="py-3 px-3.5 text-right">Arrival QTL</th>
                          <th className="py-3 px-3.5 text-right">Rate / QTL</th>
                          <th className="py-3 px-3.5 text-right">Difference</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-white/5 font-medium">
                        {group.items.map(po => {
                          const diff = formatDifference(po.difference);
                          const isExpanded = expandedPoId === po.id;

                          return (
                            <React.Fragment key={po.id}>
                              <tr 
                                className={cn(
                                  "hover:bg-slate-50/60 dark:hover:bg-white/[0.02] transition-colors",
                                  isExpanded && "bg-amber-500/5 dark:bg-amber-500/10"
                                )}
                              >
                                {/* Dropdown Chevron Toggle */}
                                <td className="w-9 py-3 px-2 text-center">
                                  <button
                                    type="button"
                                    onClick={() => setExpandedPoId(isExpanded ? null : po.id)}
                                    className="p-1 rounded-lg hover:bg-slate-200/60 dark:hover:bg-white/10 text-slate-400 hover:text-slate-700 dark:hover:text-white transition-all btn-tactile cursor-pointer"
                                    title={isExpanded ? "Collapse row" : "Expand order breakdown"}
                                  >
                                    <ChevronDown className={cn("w-3.5 h-3.5 transition-transform duration-300", isExpanded && "rotate-180 text-amber-500")} />
                                  </button>
                                </td>

                                {/* Date */}
                                <td className="py-3 px-3.5 whitespace-nowrap text-slate-600 dark:text-slate-400 font-mono text-xs font-medium">
                                  {po.date}
                                </td>

                                {/* PO No (Clickable for PO Detail) */}
                                <td className="py-3 px-3.5 whitespace-nowrap">
                                  <button
                                    onClick={() => setSelectedPoForModal(po)}
                                    className="font-mono font-bold text-xs text-amber-600 dark:text-amber-400 hover:text-amber-700 dark:hover:text-amber-300 hover:underline inline-flex items-center gap-1 cursor-pointer btn-tactile"
                                    title="Click to view PO details"
                                  >
                                    <span>{po.poNumber}</span>
                                  </button>
                                </td>

                                {/* Buyer (Clickable for Buyer Mini Profile) */}
                                <td className="py-3 px-3.5">
                                  <button
                                    onClick={() => setSelectedBuyerForModal(po.buyer)}
                                    className="font-semibold text-xs text-slate-900 dark:text-slate-100 hover:text-amber-600 dark:hover:text-amber-400 hover:underline text-left cursor-pointer transition-colors btn-tactile"
                                    title={`View buyer profile for ${po.buyer}`}
                                  >
                                    {po.buyer}
                                  </button>
                                </td>

                                {/* Supplier / Miller */}
                                <td className="py-3 px-3.5 text-xs font-medium text-slate-700 dark:text-slate-300">
                                  {po.supplier}
                                </td>

                                {/* Brand */}
                                <td className="py-3 px-3.5">
                                  <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-slate-100 dark:bg-neutral-800 text-slate-700 dark:text-slate-200 text-xs font-medium border border-slate-200/60 dark:border-white/10">
                                    {po.brand}
                                  </span>
                                </td>

                                {/* PO QTL */}
                                <td className="py-3 px-3.5 text-right font-mono font-bold text-xs text-slate-900 dark:text-white whitespace-nowrap">
                                  {po.poQtl.toLocaleString('en-IN', { maximumFractionDigits: 1 })}
                                </td>

                                {/* Arrival QTL (Green if excess/fulfilled, Red if less) */}
                                <td className="py-3 px-3.5 text-right font-mono text-xs whitespace-nowrap">
                                  {po.arrivalQtl > po.poQtl ? (
                                    <span className="font-bold text-emerald-600 dark:text-emerald-400" title="Excess Quantity Arrived">
                                      {po.arrivalQtl.toLocaleString('en-IN', { maximumFractionDigits: 1 })}
                                    </span>
                                  ) : po.arrivalQtl < po.poQtl && po.arrivalQtl > 0 ? (
                                    <span className="font-bold text-rose-600 dark:text-rose-400" title="Less Quantity Arrived (Shortfall)">
                                      {po.arrivalQtl.toLocaleString('en-IN', { maximumFractionDigits: 1 })}
                                    </span>
                                  ) : po.arrivalQtl === 0 ? (
                                    <span className="font-bold text-rose-600 dark:text-rose-400" title="No Arrival Recorded">
                                      0
                                    </span>
                                  ) : (
                                    <span className="font-bold text-emerald-600 dark:text-emerald-400" title="Full Quantity Arrived">
                                      {po.arrivalQtl.toLocaleString('en-IN', { maximumFractionDigits: 1 })}
                                    </span>
                                  )}
                                </td>

                                {/* Rate / QTL */}
                                <td className="py-3 px-3.5 text-right font-mono font-semibold text-xs text-slate-700 dark:text-slate-300 whitespace-nowrap">
                                  {po.rate > 0 ? `₹ ${formatINR(po.rate)}` : '—'}
                                </td>

                                {/* Difference: Green if excess, Red if less */}
                                <td className="py-3 px-3.5 text-right whitespace-nowrap font-mono text-xs">
                                  {po.arrivalQtl === 0 ? (
                                    <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20">
                                      <Clock className="w-2.5 h-2.5" />
                                      <span>Pending Load (-{po.poQtl.toLocaleString('en-IN', { maximumFractionDigits: 1 })} QTL)</span>
                                    </span>
                                  ) : (
                                    <span className={cn(
                                      "text-xs font-bold px-2 py-0.5 rounded-md inline-block",
                                      po.difference > 0
                                        ? "text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 border border-emerald-500/20"
                                        : po.difference < 0
                                        ? "text-rose-600 dark:text-rose-400 bg-rose-500/10 border border-rose-500/20"
                                        : "text-slate-600 dark:text-slate-400 bg-slate-100 dark:bg-neutral-800"
                                    )}>
                                      {po.difference > 0
                                        ? `+${po.difference.toLocaleString('en-IN', { maximumFractionDigits: 1 })} QTL (Excess)`
                                        : po.difference < 0
                                        ? `${po.difference.toLocaleString('en-IN', { maximumFractionDigits: 1 })} QTL (Less)`
                                        : '0 QTL (Fulfilled)'}
                                    </span>
                                  )}
                                </td>
                              </tr>

                              {/* Expandable Table Dropdown Drawer */}
                              {isExpanded && (
                                <tr key={`${po.id}-drawer`} className="table-dropdown-drawer">
                                  <td colSpan={10} className="p-4 bg-slate-50/80 dark:bg-[#09090b]/90 border-b border-red-500/20">
                                    <motion.div
                                      initial={{ opacity: 0, height: 0 }}
                                      animate={{ opacity: 1, height: 'auto' }}
                                      exit={{ opacity: 0, height: 0 }}
                                      transition={{ duration: 0.25 }}
                                      className="space-y-4"
                                    >
                                      {/* 3-Bento Cards */}
                                      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                                        {/* Card 1: Fulfillment & Logistics */}
                                        <div className="p-3.5 rounded-xl bg-white/80 dark:bg-neutral-900/80 border border-slate-200/80 dark:border-white/10 space-y-2">
                                          <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                                            <Package className="w-3.5 h-3.5 text-amber-500" />
                                            Fulfillment Ratio
                                          </span>
                                          <div className="flex items-center justify-between">
                                            <span className="text-xs font-bold text-slate-700 dark:text-slate-300">
                                              {po.arrivalQtl > 0 ? `${Math.round((po.arrivalQtl / (po.poQtl || 1)) * 100)}% Fulfilled` : '0% Arrived'}
                                            </span>
                                            <span className="text-[11px] font-mono text-slate-500">
                                              {po.arrivalQtl} / {po.poQtl} QTL
                                            </span>
                                          </div>
                                          <div className="w-full h-2 bg-slate-200 dark:bg-neutral-800 rounded-full overflow-hidden">
                                            <div 
                                              className={cn(
                                                "h-full rounded-full transition-all duration-500",
                                                po.arrivalQtl >= po.poQtl ? "bg-emerald-500" : po.arrivalQtl > 0 ? "bg-amber-500" : "bg-rose-500"
                                              )}
                                              style={{ width: `${Math.min(100, Math.round((po.arrivalQtl / (po.poQtl || 1)) * 100))}%` }}
                                            />
                                          </div>
                                          <div className="text-[10px] text-slate-500 flex items-center justify-between pt-1">
                                            <span>Status: <strong className="text-slate-800 dark:text-slate-200">{po.status}</strong></span>
                                            <span>Diff: <strong className={diff.colorClass}>{diff.text}</strong></span>
                                          </div>
                                        </div>

                                        {/* Card 2: Valuation Estimate */}
                                        <div className="p-3.5 rounded-xl bg-white/80 dark:bg-neutral-900/80 border border-slate-200/80 dark:border-white/10 space-y-1.5">
                                          <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                                            <Building2 className="w-3.5 h-3.5 text-emerald-500" />
                                            Contract Valuation
                                          </span>
                                          <div className="flex justify-between items-baseline">
                                            <span className="text-[11px] text-slate-500 font-medium">Total Contract:</span>
                                            <span className="text-xs font-mono font-black text-slate-900 dark:text-white">
                                              ₹ {formatINR(po.poQtl * (po.rate || 0))}
                                            </span>
                                          </div>
                                          <div className="flex justify-between items-baseline">
                                            <span className="text-[11px] text-slate-500 font-medium">Recorded Arrival:</span>
                                            <span className="text-xs font-mono font-black text-emerald-600 dark:text-emerald-400">
                                              ₹ {formatINR(po.arrivalQtl * (po.rate || 0))}
                                            </span>
                                          </div>
                                          <div className="flex justify-between items-baseline border-t border-slate-100 dark:border-neutral-800 pt-1">
                                            <span className="text-[11px] text-slate-500 font-medium">Rate / QTL:</span>
                                            <span className="text-xs font-mono font-bold text-amber-600 dark:text-amber-400">
                                              ₹ {formatINR(po.rate || 0)}
                                            </span>
                                          </div>
                                        </div>

                                        {/* Card 3: Counterparties */}
                                        <div className="p-3.5 rounded-xl bg-white/80 dark:bg-neutral-900/80 border border-slate-200/80 dark:border-white/10 space-y-1.5">
                                          <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                                            <User className="w-3.5 h-3.5 text-indigo-500" />
                                            Parties & Logistics
                                          </span>
                                          <div className="text-[11px]">
                                            <span className="text-slate-400">Buyer: </span>
                                            <strong className="text-slate-800 dark:text-slate-200">{po.buyer}</strong>
                                          </div>
                                          <div className="text-[11px]">
                                            <span className="text-slate-400">Supplier: </span>
                                            <strong className="text-slate-800 dark:text-slate-200">{po.supplier || '—'}</strong>
                                          </div>
                                          <div className="text-[11px]">
                                            <span className="text-slate-400">Brand: </span>
                                            <strong className="text-slate-800 dark:text-slate-200">{po.brand}</strong>
                                          </div>
                                        </div>
                                      </div>

                                      {/* Quick Actions Drawer Toolbar */}
                                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-200/60 dark:border-white/10">
                                        <div className="flex items-center gap-2">
                                          <button
                                            type="button"
                                            onClick={() => setSelectedPoForModal(po)}
                                            className="px-3 py-1.5 rounded-lg bg-amber-500/10 hover:bg-amber-500/20 text-amber-600 dark:text-amber-400 text-xs font-bold transition-all btn-tactile cursor-pointer flex items-center gap-1.5"
                                          >
                                            <ExternalLink className="w-3.5 h-3.5" />
                                            <span>Open Full PO Modal</span>
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => setSelectedBuyerForModal(po.buyer)}
                                            className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-neutral-800 dark:hover:bg-neutral-700 text-slate-700 dark:text-slate-200 text-xs font-bold transition-all btn-tactile cursor-pointer flex items-center gap-1.5"
                                          >
                                            <User className="w-3.5 h-3.5" />
                                            <span>View {po.buyer} Ledger</span>
                                          </button>
                                        </div>

                                        <div className="flex items-center gap-2">
                                          <button
                                            type="button"
                                            onClick={() => {
                                              navigator.clipboard?.writeText(po.poNumber);
                                              setCopiedPoNumber(po.poNumber);
                                              setTimeout(() => setCopiedPoNumber(null), 2000);
                                            }}
                                            className="px-3 py-1.5 rounded-lg bg-white dark:bg-neutral-800 border border-slate-200 dark:border-neutral-700 text-xs font-mono font-bold text-slate-600 dark:text-slate-300 hover:border-amber-500/40 transition-all btn-tactile cursor-pointer"
                                          >
                                            {copiedPoNumber === po.poNumber ? '✓ Copied PO' : `Copy ${po.poNumber}`}
                                          </button>
                                          <a
                                            href={`https://wa.me/?text=${encodeURIComponent(`Purchase Order Update: ${po.poNumber} | Buyer: ${po.buyer} | Brand: ${po.brand} | PO Qty: ${po.poQtl} QTL | Arrived: ${po.arrivalQtl} QTL | Status: ${po.status}`)}`}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-all btn-tactile cursor-pointer flex items-center gap-1.5"
                                          >
                                            <Phone className="w-3.5 h-3.5" />
                                            <span>WhatsApp Summary</span>
                                          </a>
                                        </div>
                                      </div>
                                    </motion.div>
                                  </td>
                                </tr>
                              )}
                            </React.Fragment>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              );
            })}
            {filteredOrders.length > visibleRowLimit && (
              <div className="flex flex-col sm:flex-row items-center justify-between gap-3 p-4 rounded-2xl bg-white dark:bg-[#121214] border border-slate-200/80 dark:border-white/10 shadow-2xs">
                <span className="text-xs font-semibold text-slate-500">
                  Showing {Math.min(visibleRowLimit, filteredOrders.length)} of {filteredOrders.length} ledger rows (KPIs reflect all {filteredOrders.length} rows)
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setVisibleRowLimit((c) => c + 100)}
                    className="px-4 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold transition-all cursor-pointer"
                  >
                    Load +100 More
                  </button>
                  <button
                    type="button"
                    onClick={() => setVisibleRowLimit(filteredOrders.length)}
                    className="px-4 py-1.5 rounded-xl bg-slate-100 dark:bg-neutral-800 border border-slate-200 dark:border-neutral-700 text-xs font-bold text-slate-800 dark:text-slate-200 hover:bg-slate-200 transition-all cursor-pointer"
                  >
                    Show All ({filteredOrders.length})
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 5. Buyer Mini Profile Panel / Modal (Section 7) */}
      <AnimatePresence>
        {selectedBuyerForModal && buyerProfileData && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
            <motion.div
              initial={{ opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.96 }}
              className="bg-white dark:bg-[#121214] border border-slate-200/90 dark:border-white/10 rounded-3xl shadow-2xl p-6 w-full max-w-2xl text-slate-900 dark:text-white space-y-5"
            >
              {/* Header */}
              <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-white/10">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-2xl bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-center justify-center font-black">
                    <User className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-base font-black text-slate-900 dark:text-white">
                      {buyerProfileData.name}
                    </h3>
                    <p className="text-[11px] text-slate-500 font-medium">
                      Commercial Buyer Profile • Aggregate Operational History
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => setSelectedBuyerForModal(null)}
                  className="p-2 rounded-xl text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Metrics Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="p-3 rounded-2xl bg-slate-50 dark:bg-neutral-900 border border-slate-200/60 dark:border-neutral-800">
                  <span className="text-[10px] font-semibold text-slate-400 dark:text-slate-500 uppercase tracking-wider block">
                    Total Orders
                  </span>
                  <span className="text-lg font-bold font-mono text-slate-900 dark:text-white">
                    {buyerProfileData.totalOrders}
                  </span>
                </div>

                <div className="p-3 rounded-2xl bg-slate-50 dark:bg-neutral-900 border border-slate-200/60 dark:border-neutral-800">
                  <span className="text-[10px] font-semibold text-slate-400 dark:text-slate-500 uppercase tracking-wider block">
                    Total PO QTL
                  </span>
                  <span className="text-lg font-bold font-mono text-amber-700 dark:text-amber-400">
                    {buyerProfileData.totalPoQtl.toLocaleString()}
                  </span>
                </div>

                <div className="p-3 rounded-2xl bg-slate-50 dark:bg-neutral-900 border border-slate-200/60 dark:border-neutral-800">
                  <span className="text-[10px] font-semibold text-slate-400 dark:text-slate-500 uppercase tracking-wider block">
                    Total Arrived
                  </span>
                  <span className="text-lg font-bold font-mono text-emerald-600 dark:text-emerald-400">
                    {buyerProfileData.totalArrivalQtl.toLocaleString()}
                  </span>
                </div>

                <div className="p-3 rounded-2xl bg-slate-50 dark:bg-neutral-900 border border-slate-200/60 dark:border-neutral-800">
                  <span className="text-[10px] font-semibold text-slate-400 dark:text-slate-500 uppercase tracking-wider block">
                    Pending QTL
                  </span>
                  <span className="text-lg font-bold font-mono text-rose-600 dark:text-rose-400">
                    {buyerProfileData.pendingQtl.toLocaleString()}
                  </span>
                </div>
              </div>

              {/* Suppliers Ordered From */}
              <div>
                <span className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider block mb-1.5">
                  Suppliers & Millers Contracted With:
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {buyerProfileData.suppliers.map(s => (
                    <span 
                      key={s} 
                      className="px-2.5 py-1 rounded-xl text-xs font-semibold bg-slate-100 dark:bg-neutral-800 text-slate-800 dark:text-slate-200 border border-slate-200/60 dark:border-white/10"
                    >
                      {s}
                    </span>
                  ))}
                  {buyerProfileData.suppliers.length === 0 && (
                    <span className="text-xs text-slate-400 italic">No suppliers recorded.</span>
                  )}
                </div>
              </div>

              {/* Recent Orders Table */}
              <div>
                <span className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider block mb-1.5">
                  Recent Orders
                </span>
                <div className="overflow-x-auto rounded-xl border border-slate-200/80 dark:border-white/10 max-h-48 overflow-y-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200/80 dark:border-white/10 bg-slate-50 dark:bg-neutral-900 text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        <th className="py-2.5 px-3">Date</th>
                        <th className="py-2.5 px-3">PO</th>
                        <th className="py-2.5 px-3">Supplier</th>
                        <th className="py-2.5 px-3">Brand</th>
                        <th className="py-2.5 px-3 text-right">PO QTL</th>
                        <th className="py-2.5 px-3 text-right">Arrival</th>
                        <th className="py-2.5 px-3 text-right">Rate</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-white/5 font-mono text-xs">
                      {buyerProfileData.recentOrders.map(ro => (
                        <tr key={ro.id}>
                          <td className="py-2.5 px-3 whitespace-nowrap text-slate-600 dark:text-slate-400 font-medium">{ro.dateShort}</td>
                          <td className="py-2.5 px-3 font-bold text-amber-600 dark:text-amber-400 whitespace-nowrap">{ro.poNumber}</td>
                          <td className="py-2.5 px-3 font-sans font-medium text-slate-700 dark:text-slate-300 truncate max-w-[120px]">{ro.supplier}</td>
                          <td className="py-2.5 px-3 font-sans font-medium text-slate-600 dark:text-slate-400 truncate max-w-[100px]">{ro.brand}</td>
                          <td className="py-2.5 px-3 text-right font-bold text-slate-900 dark:text-white">{ro.poQtl}</td>
                          <td className="py-2.5 px-3 text-right font-bold text-emerald-600 dark:text-emerald-400">{ro.arrivalQtl}</td>
                          <td className="py-2.5 px-3 text-right font-medium text-slate-600 dark:text-slate-400">{ro.rate > 0 ? `₹${ro.rate}` : '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Modal Actions */}
              <div className="flex items-center justify-between pt-2 border-t border-slate-100 dark:border-white/10">
                <button
                  type="button"
                  onClick={() => setSelectedBuyerForModal(null)}
                  className="px-4 py-2 rounded-xl text-xs font-bold text-slate-500 hover:text-slate-800 dark:hover:text-white cursor-pointer"
                >
                  Close
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setSelectedBuyer(buyerProfileData.name);
                    setSelectedBuyerForModal(null);
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                  className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-black transition-all flex items-center gap-1.5 cursor-pointer shadow-sm"
                >
                  <span>View All Orders for {buyerProfileData.name}</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* 6. PO Detail Modal (Section 8) */}
      <AnimatePresence>
        {selectedPoForModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
            <motion.div
              initial={{ opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.96 }}
              className="bg-white dark:bg-[#121214] border border-slate-200/90 dark:border-white/10 rounded-3xl shadow-2xl p-6 w-full max-w-lg text-slate-900 dark:text-white space-y-5"
            >
              <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-white/10">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-2xl bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-center justify-center font-black">
                    <FileText className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-base font-black font-mono text-slate-900 dark:text-white">
                      {selectedPoForModal.poNumber}
                    </h3>
                    <p className="text-[11px] text-slate-500 font-medium">
                      Date: {selectedPoForModal.date}
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => setSelectedPoForModal(null)}
                  className="p-2 rounded-xl text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Status Badge */}
              <div className="flex items-center justify-between p-3 rounded-2xl bg-slate-50 dark:bg-neutral-900 border border-slate-200/60 dark:border-neutral-800">
                <span className="text-xs font-bold text-slate-500">Loading / Arrival Status:</span>
                <span className={cn(
                  "px-3 py-1 rounded-full text-xs font-black uppercase tracking-wider border",
                  selectedPoForModal.status === 'Arrived'
                    ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/30"
                    : selectedPoForModal.status === 'Partial Arrival'
                    ? "bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/30"
                    : "bg-rose-500/10 text-rose-700 dark:text-rose-400 border-rose-500/30"
                )}>
                  {selectedPoForModal.status}
                </span>
              </div>

              {/* Details Key-Value List */}
              <div className="space-y-2.5 text-xs divide-y divide-slate-100 dark:divide-white/5">
                <div className="flex items-center justify-between pt-2">
                  <span className="text-slate-500 font-medium">Buyer:</span>
                  <span className="font-bold text-slate-900 dark:text-white">{selectedPoForModal.buyer}</span>
                </div>

                <div className="flex items-center justify-between pt-2">
                  <span className="text-slate-500 font-medium">Supplier / Miller:</span>
                  <span className="font-bold text-slate-900 dark:text-white">{selectedPoForModal.supplier}</span>
                </div>

                <div className="flex items-center justify-between pt-2">
                  <span className="text-slate-500 font-medium">Brand:</span>
                  <span className="font-bold px-2 py-0.5 rounded bg-slate-100 dark:bg-neutral-800 text-slate-900 dark:text-white">
                    {selectedPoForModal.brand}
                  </span>
                </div>

                <div className="flex items-center justify-between pt-2 font-mono">
                  <span className="text-slate-500 font-sans font-medium">Original PO Quantity:</span>
                  <span className="font-black text-amber-700 dark:text-amber-400">
                    {formatQtl(selectedPoForModal.poQtl)}
                  </span>
                </div>

                <div className="flex items-center justify-between pt-2 font-mono">
                  <span className="text-slate-500 font-sans font-medium">Recorded Arrival Quantity:</span>
                  <span className={cn(
                    "font-black",
                    selectedPoForModal.arrivalQtl > selectedPoForModal.poQtl
                      ? "text-emerald-600 dark:text-emerald-400"
                      : selectedPoForModal.arrivalQtl < selectedPoForModal.poQtl
                      ? "text-rose-600 dark:text-rose-400"
                      : "text-emerald-600 dark:text-emerald-400"
                  )}>
                    {formatQtl(selectedPoForModal.arrivalQtl)}
                  </span>
                </div>

                <div className="flex items-center justify-between pt-2 font-mono">
                  <span className="text-slate-500 font-sans font-medium">Difference:</span>
                  <span className={cn(
                    "text-xs font-black px-2 py-0.5 rounded-md",
                    selectedPoForModal.difference > 0
                      ? "text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 border border-emerald-500/20"
                      : selectedPoForModal.difference < 0
                      ? "text-rose-600 dark:text-rose-400 bg-rose-500/10 border border-rose-500/20"
                      : "text-slate-600 dark:text-slate-400 bg-slate-100 dark:bg-neutral-800"
                  )}>
                    {selectedPoForModal.difference > 0
                      ? `+${selectedPoForModal.difference.toLocaleString('en-IN', { maximumFractionDigits: 1 })} QTL (Excess)`
                      : selectedPoForModal.difference < 0
                      ? `${selectedPoForModal.difference.toLocaleString('en-IN', { maximumFractionDigits: 1 })} QTL (Less)`
                      : '0 QTL (Fulfilled)'}
                  </span>
                </div>

                <div className="flex items-center justify-between pt-2 font-mono">
                  <span className="text-slate-500 font-sans font-medium">Historical Rate / QTL:</span>
                  <span className="font-bold text-slate-800 dark:text-slate-200">
                    {selectedPoForModal.rate > 0 ? `₹ ${formatINR(selectedPoForModal.rate)}` : '—'}
                  </span>
                </div>

                {selectedPoForModal.billNo && (
                  <div className="flex items-center justify-between pt-2">
                    <span className="text-slate-500 font-medium">Arrival Bill No:</span>
                    <span className="font-mono font-bold text-slate-900 dark:text-white">{selectedPoForModal.billNo}</span>
                  </div>
                )}
              </div>

              <div className="flex justify-end pt-3 border-t border-slate-100 dark:border-white/10">
                <button
                  type="button"
                  onClick={() => setSelectedPoForModal(null)}
                  className="px-4 py-2 bg-slate-100 dark:bg-neutral-800 hover:bg-slate-200 dark:hover:bg-neutral-700 text-slate-800 dark:text-white rounded-xl text-xs font-bold transition-all cursor-pointer"
                >
                  Close
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* PDF Export / Print Modal */}
      <PrintEntriesPdfModal
        isOpen={isPdfModalOpen}
        onClose={() => setIsPdfModalOpen(false)}
        reportType="po_ledger"
        title="Purchase Order Ledger"
        entries={orders}
        initialDateFilter={
          dateRange === 'today' ? 'today' :
          dateRange === 'yesterday' ? 'yesterday' :
          dateRange === 'week' ? 'week' :
          dateRange === 'month' ? 'month' :
          dateRange === 'custom' ? 'custom' :
          dateRange === 'custom_range' ? 'custom_range' : 'all'
        }
        initialCustomDate={customDate}
        initialCustomDateEnd={customDateEnd}
      />

    </div>
  );
}
