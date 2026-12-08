import React, { useState, useMemo, useEffect } from 'react';
import { 
  X, 
  Printer, 
  FileDown, 
  Calendar, 
  User, 
  Building2, 
  CheckCircle2, 
  Sparkles,
  AlertCircle,
  ArrowUpDown,
  Clock,
  RotateCcw
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { OperationalPO, parseOperationalDate } from '../utils/orderOperations';
import { buildPoLedgerPdfDocument, buildPendingLoadingsPdfDocument } from '../utils/poLedgerPdfGenerator';
import { cn, formatINR } from '../lib/utils';

export interface PrintEntriesPdfModalProps {
  isOpen: boolean;
  onClose: () => void;
  reportType: 'pending_loadings' | 'po_ledger';
  title: string;
  entries: OperationalPO[];
  initialDateFilter?: 'all' | 'today' | 'yesterday' | 'week' | 'month' | 'custom' | 'custom_range';
  initialCustomDate?: string;
  initialCustomDateEnd?: string;
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

const MONTH_NAMES_SHORT = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'
];

export function getOperationalEntryDateKey(e: OperationalPO | any): string {
  if (!e) return '';
  if (typeof e.dateTimestamp === 'number' && e.dateTimestamp > 0 && !isNaN(e.dateTimestamp)) {
    const d = new Date(e.dateTimestamp);
    if (!isNaN(d.getTime())) {
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${y}-${m}-${day}`;
    }
  }

  const rawDate = e.rawOrder?.placedAt || e.rawOrder?.purchaseOrderSentAt || e.rawOrder?.createdAt || e.date;
  if (typeof rawDate === 'string' && rawDate.trim().toLowerCase() === 'today') {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  const parsed = parseOperationalDate(rawDate || e.date);
  if (parsed && parsed.timestamp && !isNaN(parsed.timestamp)) {
    const d = new Date(parsed.timestamp);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  return '';
}

// Consistent Indian number formatting for quantities, rates, and amounts.
const numberFormatter = new Intl.NumberFormat('en-IN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function formatNumber(value: number | null | undefined): string {
  const numericValue = Number(value ?? 0);
  return Number.isFinite(numericValue) ? numberFormatter.format(numericValue) : '0.00';
}

function formatRupees(value: number | null | undefined): string {
  return `₹${formatNumber(value)}`;
}

export default function PrintEntriesPdfModal({
  isOpen,
  onClose,
  reportType,
  title,
  entries,
  initialDateFilter = 'all',
  initialCustomDate = '',
  initialCustomDateEnd = ''
}: PrintEntriesPdfModalProps) {
  const [selectedBuyer, setSelectedBuyer] = useState<string>('all');
  const [selectedSupplier, setSelectedSupplier] = useState<string>('all');
  const [selectedMonths, setSelectedMonths] = useState<string[]>([]);
  const [dateFilter, setDateFilter] = useState<'all' | 'today' | 'yesterday' | 'week' | 'month' | 'custom' | 'custom_range'>(initialDateFilter);
  const [customDate, setCustomDate] = useState<string>(initialCustomDate);
  const [customDateEnd, setCustomDateEnd] = useState<string>(initialCustomDateEnd);
  const [sortOrder, setSortOrder] = useState<'buyer_asc' | 'buyer_desc' | 'date_desc' | 'amount_desc' | 'qty_desc'>('buyer_asc');
  const [isGenerating, setIsGenerating] = useState<boolean>(false);
  const [successFeedback, setSuccessFeedback] = useState<string | null>(null);

  // Sync initial date filters when modal is opened
  useEffect(() => {
    if (isOpen) {
      if (initialDateFilter) setDateFilter(initialDateFilter);
      if (initialCustomDate) setCustomDate(initialCustomDate);
      if (initialCustomDateEnd) setCustomDateEnd(initialCustomDateEnd);
    }
  }, [isOpen, initialDateFilter, initialCustomDate, initialCustomDateEnd]);

  // Date boundary helpers
  const now = useMemo(() => new Date(), []);
  const todayKey = useMemo(() => {
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }, [now]);

  const yesterdayKey = useMemo(() => {
    const yDate = new Date(now.getTime() - 86400000);
    return `${yDate.getFullYear()}-${String(yDate.getMonth() + 1).padStart(2, '0')}-${String(yDate.getDate()).padStart(2, '0')}`;
  }, [now]);

  // Live order counts for quick date buttons
  const todayCount = useMemo(() => {
    return entries.filter(e => {
      const dKey = getOperationalEntryDateKey(e);
      return dKey === todayKey || e.date === 'Today' || e.dateGroupKey === 'Today' || e.rawOrder?.placedAt === 'Today';
    }).length;
  }, [entries, todayKey]);

  const yesterdayCount = useMemo(() => {
    return entries.filter(e => {
      const dKey = getOperationalEntryDateKey(e);
      return dKey === yesterdayKey || e.date === 'Yesterday';
    }).length;
  }, [entries, yesterdayKey]);

  const customDateCount = useMemo(() => {
    if (!customDate) return 0;
    return entries.filter(e => {
      const dKey = getOperationalEntryDateKey(e);
      if (customDateEnd) {
        return dKey >= customDate && dKey <= customDateEnd;
      }
      return dKey === customDate;
    }).length;
  }, [entries, customDate, customDateEnd]);

  // Extract unique recorded dates with counts for quick date dropdown
  const availableDates = useMemo(() => {
    const map = new Map<string, { key: string; label: string; count: number; timestamp: number }>();
    entries.forEach(e => {
      const dKey = getOperationalEntryDateKey(e);
      if (dKey) {
        if (!map.has(dKey)) {
          const parts = dKey.split('-');
          const y = parseInt(parts[0], 10);
          const m = parseInt(parts[1], 10) - 1;
          const d = parseInt(parts[2], 10);
          const label = `${d} ${MONTH_NAMES_SHORT[m] || parts[1]} ${y}`;
          map.set(dKey, { key: dKey, label, count: 0, timestamp: new Date(y, m, d).getTime() });
        }
        map.get(dKey)!.count += 1;
      }
    });
    return Array.from(map.values()).sort((a, b) => b.timestamp - a.timestamp);
  }, [entries]);

  // Extract unique buyers with count
  const buyerOptions = useMemo(() => {
    const counts: Record<string, number> = {};
    entries.forEach(e => {
      const b = (e.buyer || '').trim();
      if (b) counts[b] = (counts[b] || 0) + 1;
    });
    return Object.keys(counts)
      .sort((a, b) => a.localeCompare(b))
      .map(name => ({ name, count: counts[name] }));
  }, [entries]);

  // Extract unique suppliers with count
  const supplierOptions = useMemo(() => {
    const counts: Record<string, number> = {};
    entries.forEach(e => {
      const s = (e.supplier || '').trim();
      if (s) counts[s] = (counts[s] || 0) + 1;
    });
    return Object.keys(counts)
      .sort((a, b) => a.localeCompare(b))
      .map(name => ({ name, count: counts[name] }));
  }, [entries]);

  // Extract unique months from timestamps
  const monthOptions = useMemo(() => {
    const monthsMap: Record<string, { label: string; count: number; timestamp: number }> = {};
    entries.forEach(e => {
      if (e.dateTimestamp) {
        const d = new Date(e.dateTimestamp);
        const y = d.getFullYear();
        const m = d.getMonth();
        const key = `${y}-${String(m + 1).padStart(2, '0')}`;
        const label = `${MONTH_NAMES[m]} ${y}`;
        if (!monthsMap[key]) {
          monthsMap[key] = { label, count: 0, timestamp: new Date(y, m, 1).getTime() };
        }
        monthsMap[key].count += 1;
      }
    });
    return Object.entries(monthsMap)
      .sort((a, b) => b[1].timestamp - a[1].timestamp)
      .map(([key, val]) => ({ key, label: val.label, count: val.count }));
  }, [entries]);

  // Filtered rows based on modal selections
  const matchingEntries = useMemo(() => {
    return entries.filter(e => {
      // Buyer filter
      if (selectedBuyer !== 'all') {
        if ((e.buyer || '').trim().toLowerCase() !== selectedBuyer.trim().toLowerCase()) {
          return false;
        }
      }

      // Supplier filter
      if (selectedSupplier !== 'all') {
        if ((e.supplier || '').trim().toLowerCase() !== selectedSupplier.trim().toLowerCase()) {
          return false;
        }
      }

      // Date filter (Today, Yesterday, Specific Date, Date Range, Week, Month)
      const dKey = getOperationalEntryDateKey(e);
      const isToday = dKey === todayKey || e.date === 'Today' || e.dateGroupKey === 'Today' || e.rawOrder?.placedAt === 'Today';

      if (dateFilter === 'today') {
        if (!isToday) return false;
      } else if (dateFilter === 'yesterday') {
        if (dKey !== yesterdayKey && e.date !== 'Yesterday') return false;
      } else if (dateFilter === 'custom' && customDate) {
        if (dKey !== customDate) return false;
      } else if (dateFilter === 'custom_range' && customDate) {
        if (customDateEnd) {
          if (dKey < customDate || dKey > customDateEnd) return false;
        } else {
          if (dKey !== customDate) return false;
        }
      } else if (dateFilter === 'week') {
        const itemTs = e.dateTimestamp || parseOperationalDate(e.date)?.timestamp || 0;
        if (itemTs < now.getTime() - 7 * 86400000) return false;
      } else if (dateFilter === 'month') {
        const currentMonthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
        if (!dKey.startsWith(currentMonthKey)) return false;
      }

      // Month filter (multi-month or all) - applied when dateFilter is 'all' or 'month'
      if ((dateFilter === 'all' || dateFilter === 'month') && selectedMonths.length > 0) {
        if (dKey) {
          const itemMonthKey = dKey.slice(0, 7);
          if (!selectedMonths.includes(itemMonthKey)) return false;
        } else if (e.dateTimestamp) {
          const d = new Date(e.dateTimestamp);
          const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
          if (!selectedMonths.includes(key)) return false;
        } else {
          return false;
        }
      }

      return true;
    }).sort((a, b) => {
      if (sortOrder === 'buyer_asc') {
        const nameA = String(a.buyer || '').trim().toUpperCase();
        const nameB = String(b.buyer || '').trim().toUpperCase();
        if (nameA !== nameB) return nameA.localeCompare(nameB);
      } else if (sortOrder === 'buyer_desc') {
        const nameA = String(a.buyer || '').trim().toUpperCase();
        const nameB = String(b.buyer || '').trim().toUpperCase();
        if (nameA !== nameB) return nameB.localeCompare(nameA);
      } else if (sortOrder === 'amount_desc') {
        const valA = reportType === 'pending_loadings'
          ? Math.max(0, (a.poQtl || 0) - (a.arrivalQtl || 0)) * (a.rate || 0)
          : (a.poQtl || 0) * (a.rate || 0);
        const valB = reportType === 'pending_loadings'
          ? Math.max(0, (b.poQtl || 0) - (b.arrivalQtl || 0)) * (b.rate || 0)
          : (b.poQtl || 0) * (b.rate || 0);
        if (valB !== valA) return valB - valA;
      } else if (sortOrder === 'qty_desc') {
        const qA = a.poQtl || 0;
        const qB = b.poQtl || 0;
        if (qB !== qA) return qB - qA;
      }
      const aTime = Number.isFinite(new Date(a.dateTimestamp || 0).getTime())
        ? new Date(a.dateTimestamp || 0).getTime()
        : 0;
      const bTime = Number.isFinite(new Date(b.dateTimestamp || 0).getTime())
        ? new Date(b.dateTimestamp || 0).getTime()
        : 0;
      return bTime - aTime;
    });
  }, [entries, selectedBuyer, selectedSupplier, selectedMonths, sortOrder, reportType]);

  // Computed summary metrics
  const summaryMetrics = useMemo(() => {
    let totalPoQtl = 0;
    let totalArrivalQtl = 0;
    let totalPendingQtl = 0;
    let totalEstimatedValue = 0;

    matchingEntries.forEach(e => {
      const poQ = e.poQtl || 0;
      const arrQ = e.arrivalQtl || 0;
      const pendQ = Math.max(0, poQ - arrQ);
      const rate = e.rate || 0;

      totalPoQtl += poQ;
      totalArrivalQtl += arrQ;
      totalPendingQtl += pendQ;

      if (reportType === 'pending_loadings') {
        totalEstimatedValue += pendQ * rate;
      } else {
        totalEstimatedValue += poQ * rate;
      }
    });

    return {
      count: matchingEntries.length,
      totalPoQtl,
      totalArrivalQtl,
      totalPendingQtl,
      totalEstimatedValue
    };
  }, [matchingEntries, reportType]);

  // Generate and download/print the PDF
  const handleGeneratePdf = () => {
    if (matchingEntries.length === 0) return;
    setIsGenerating(true);

    try {
      const buyerLabel = selectedBuyer === 'all' ? 'All Buyers' : selectedBuyer;
      const supplierLabel = selectedSupplier === 'all' ? 'All Suppliers' : selectedSupplier;

      let dateFilterLabel = 'All Dates';
      if (dateFilter === 'today') {
        const todayFormatted = `${now.getDate()} ${MONTH_NAMES_SHORT[now.getMonth()]} ${now.getFullYear()}`;
        dateFilterLabel = `Today (${todayFormatted})`;
      } else if (dateFilter === 'yesterday') {
        const yDate = new Date(now.getTime() - 86400000);
        const yFormatted = `${yDate.getDate()} ${MONTH_NAMES_SHORT[yDate.getMonth()]} ${yDate.getFullYear()}`;
        dateFilterLabel = `Yesterday (${yFormatted})`;
      } else if (dateFilter === 'custom' && customDate) {
        const parts = customDate.split('-');
        if (parts.length === 3) {
          const mIdx = parseInt(parts[1], 10) - 1;
          dateFilterLabel = `${parseInt(parts[2], 10)} ${MONTH_NAMES_SHORT[mIdx] || parts[1]} ${parts[0]}`;
        } else {
          dateFilterLabel = customDate;
        }
      } else if (dateFilter === 'custom_range' && customDate) {
        dateFilterLabel = customDateEnd ? `${customDate} to ${customDateEnd}` : customDate;
      } else if (dateFilter === 'week') {
        dateFilterLabel = 'Past 7 Days';
      } else if (selectedMonths.length > 0) {
        dateFilterLabel = selectedMonths.length > 2
          ? `${selectedMonths.length} Months Selected`
          : selectedMonths.map(k => {
              const mObj = monthOptions.find(m => m.key === k);
              return mObj ? mObj.label : k;
            }).join(', ');
      }

      const sortLabel = sortOrder === 'buyer_asc'
        ? 'Buyer (A-Z)'
        : sortOrder === 'buyer_desc'
        ? 'Buyer (Z-A)'
        : sortOrder === 'amount_desc'
        ? 'Value (High-Low)'
        : sortOrder === 'qty_desc'
        ? 'Quantity (High-Low)'
        : 'Date (Newest)';

      const isPending = reportType === 'pending_loadings';
      const pdfOptions = {
        entries: matchingEntries,
        buyerLabel,
        supplierLabel,
        dateFilterLabel,
        sortLabel,
        summaryMetrics,
      };
      const doc = isPending
        ? buildPendingLoadingsPdfDocument(pdfOptions)
        : buildPoLedgerPdfDocument(pdfOptions);

      // 5. Output PDF (Save & Open Preview Window)
      const cleanBuyer = selectedBuyer === 'all' ? 'AllBuyers' : selectedBuyer.replace(/[^a-zA-Z0-9]/g, '_');
      let dateTag = 'AllDates';
      if (dateFilter === 'today') dateTag = `Today_${todayKey}`;
      else if (dateFilter === 'yesterday') dateTag = `Yesterday_${yesterdayKey}`;
      else if (dateFilter === 'custom' && customDate) dateTag = `Date_${customDate}`;
      else if (dateFilter === 'custom_range' && customDate) dateTag = `Range_${customDate}_${customDateEnd || ''}`;
      else if (dateFilter === 'week') dateTag = 'Past7Days';
      else if (selectedMonths.length > 0) dateTag = selectedMonths.join('_');

      const fileName = `${reportType === 'pending_loadings' ? 'Pending_Loadings' : 'PO_Ledger'}_${cleanBuyer}_${dateTag}.pdf`;

      // Trigger file download
      doc.save(fileName);

      setSuccessFeedback(`PDF successfully generated: ${fileName}`);
      setTimeout(() => {
        setSuccessFeedback(null);
      }, 4000);
    } catch (err: any) {
      console.error('Error generating PDF report:', err);
      alert(`Could not generate PDF: ${err?.message || 'Unknown error'}`);
    } finally {
      setIsGenerating(false);
    }
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
        <motion.div
          initial={{ opacity: 0, scale: 0.96, y: 8 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.96, y: 8 }}
          transition={{ duration: 0.18 }}
          className="bg-white dark:bg-[#141414] border border-slate-200 dark:border-neutral-800 rounded-3xl max-w-2xl w-full shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
        >
          {/* Header */}
          <div className="p-5 border-b border-slate-100 dark:border-neutral-800/80 flex items-center justify-between bg-slate-50/50 dark:bg-neutral-900/40">
            <div className="flex items-center gap-3">
              <div className={cn(
                "w-10 h-10 rounded-2xl flex items-center justify-center font-black",
                reportType === 'pending_loadings' 
                  ? "bg-rose-500/10 text-rose-600 dark:text-rose-400" 
                  : "bg-amber-500/10 text-amber-600 dark:text-amber-400"
              )}>
                <Printer className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-black text-slate-900 dark:text-white tracking-tight flex items-center gap-2">
                  Print {title} as PDF
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 font-medium">
                  Select criteria below to generate a formatted commercial PDF statement.
                </p>
              </div>
            </div>

            <button
              onClick={onClose}
              className="p-2 rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Body / Filter Configuration */}
          <div className="p-6 overflow-y-auto space-y-5 text-left">

            {/* Filter Controls Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">

              {/* 1. Buyer Selector */}
              <div className="space-y-1.5">
                <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                  <User className="w-3.5 h-3.5 text-slate-400" />
                  <span>Select Buyer</span>
                </label>
                <select
                  value={selectedBuyer}
                  onChange={(e) => setSelectedBuyer(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-neutral-900 border border-slate-200 dark:border-neutral-800 text-xs text-slate-900 dark:text-white font-medium outline-none focus:border-amber-500 transition-all cursor-pointer"
                >
                  <option value="all">All Buyers ({buyerOptions.length})</option>
                  {buyerOptions.map(b => (
                    <option key={b.name} value={b.name}>
                      {b.name} ({b.count} orders)
                    </option>
                  ))}
                </select>
              </div>

              {/* 2. Supplier Selector */}
              <div className="space-y-1.5">
                <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                  <Building2 className="w-3.5 h-3.5 text-slate-400" />
                  <span>Select Supplier</span>
                </label>
                <select
                  value={selectedSupplier}
                  onChange={(e) => setSelectedSupplier(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-neutral-900 border border-slate-200 dark:border-neutral-800 text-xs text-slate-900 dark:text-white font-medium outline-none focus:border-amber-500 transition-all cursor-pointer"
                >
                  <option value="all">All Suppliers ({supplierOptions.length})</option>
                  {supplierOptions.map(s => (
                    <option key={s.name} value={s.name}>
                      {s.name} ({s.count} orders)
                    </option>
                  ))}
                </select>
              </div>

              {/* 3. Dedicated Date Filter (Today / Specific Date / Range / Week / Month) */}
              <div className="space-y-2 sm:col-span-2">
                <div className="flex items-center justify-between">
                  <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                    <Calendar className="w-3.5 h-3.5 text-amber-500" />
                    <span>Filter by Date (Today / Any Specific Date)</span>
                  </label>
                  <span className="text-[10px] text-amber-600 dark:text-amber-400 font-bold">
                    {dateFilter === 'today' ? `Today's Date (${todayCount} orders)` :
                     dateFilter === 'yesterday' ? `Yesterday (${yesterdayCount} orders)` :
                     dateFilter === 'custom' && customDate ? `Date: ${customDate} (${customDateCount} orders)` :
                     dateFilter === 'custom_range' && customDate ? `Range: ${customDate} to ${customDateEnd || 'Today'} (${customDateCount} orders)` :
                     dateFilter === 'week' ? 'Past 7 Days' :
                     dateFilter === 'month' ? 'Current Month' :
                     'All Recorded Dates'}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 p-2 rounded-xl bg-slate-50 dark:bg-neutral-900 border border-slate-200 dark:border-neutral-800">
                  {/* All Dates */}
                  <button
                    type="button"
                    onClick={() => { setDateFilter('all'); setCustomDate(''); setCustomDateEnd(''); }}
                    className={cn(
                      "px-2.5 py-1 rounded-lg text-xs font-bold border transition-all cursor-pointer",
                      dateFilter === 'all'
                        ? "bg-amber-500 text-white border-amber-500 shadow-xs"
                        : "bg-white dark:bg-neutral-800 border-slate-200 dark:border-neutral-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100"
                    )}
                  >
                    All Dates
                  </button>

                  {/* Today Button with Live Count */}
                  <button
                    type="button"
                    onClick={() => { setDateFilter('today'); setCustomDate(''); setCustomDateEnd(''); setSelectedMonths([]); }}
                    className={cn(
                      "px-2.5 py-1 rounded-lg text-xs font-bold border transition-all cursor-pointer flex items-center gap-1.5",
                      dateFilter === 'today'
                        ? "bg-emerald-600 text-white border-emerald-600 shadow-xs"
                        : "bg-white dark:bg-neutral-800 border-emerald-500/40 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/30"
                    )}
                  >
                    <span>Today ({new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })})</span>
                    <span className={cn(
                      "text-[10px] px-1.5 py-0.2 rounded-full font-mono font-bold",
                      dateFilter === 'today' ? "bg-white/20 text-white" : "bg-emerald-100 dark:bg-emerald-900/60 text-emerald-800 dark:text-emerald-300"
                    )}>
                      {todayCount}
                    </span>
                  </button>

                  {/* Yesterday Button */}
                  <button
                    type="button"
                    onClick={() => { setDateFilter('yesterday'); setCustomDate(''); setCustomDateEnd(''); setSelectedMonths([]); }}
                    className={cn(
                      "px-2.5 py-1 rounded-lg text-xs font-bold border transition-all cursor-pointer flex items-center gap-1.5",
                      dateFilter === 'yesterday'
                        ? "bg-amber-500 text-white border-amber-500 shadow-xs"
                        : "bg-white dark:bg-neutral-800 border-slate-200 dark:border-neutral-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100"
                    )}
                  >
                    <span>Yesterday</span>
                    <span className="text-[10px] px-1.5 py-0.2 rounded-full font-mono bg-slate-100 dark:bg-neutral-700 text-slate-500 dark:text-slate-400">
                      {yesterdayCount}
                    </span>
                  </button>

                  {/* Past 7 Days */}
                  <button
                    type="button"
                    onClick={() => { setDateFilter('week'); setCustomDate(''); setCustomDateEnd(''); setSelectedMonths([]); }}
                    className={cn(
                      "px-2.5 py-1 rounded-lg text-xs font-bold border transition-all cursor-pointer",
                      dateFilter === 'week'
                        ? "bg-amber-500 text-white border-amber-500 shadow-xs"
                        : "bg-white dark:bg-neutral-800 border-slate-200 dark:border-neutral-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100"
                    )}
                  >
                    Past 7 Days
                  </button>

                  {/* Pick Any Specific Date input */}
                  <div className={cn(
                    "flex items-center gap-1.5 px-2.5 py-1 rounded-lg border transition-all",
                    dateFilter === 'custom' 
                      ? "bg-amber-500/15 border-amber-500 text-amber-900 dark:text-amber-200" 
                      : "bg-white dark:bg-neutral-800 border-slate-200 dark:border-neutral-700 text-slate-600 dark:text-slate-300"
                  )}>
                    <span className="text-[10.5px] font-bold shrink-0">Any Date:</span>
                    <input
                      type="date"
                      value={customDate}
                      onChange={(e) => {
                        setCustomDate(e.target.value);
                        if (e.target.value) {
                          setDateFilter('custom');
                          setSelectedMonths([]);
                        }
                      }}
                      className="text-[11px] font-bold bg-transparent border-0 focus:outline-none cursor-pointer"
                      title="Pick any specific date to print"
                    />
                    {customDate && (
                      <button
                        type="button"
                        onClick={() => { setCustomDate(''); setDateFilter('all'); }}
                        className="text-slate-400 hover:text-slate-600 p-0.5 cursor-pointer"
                        title="Clear date"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </div>

                  {/* Or select from recorded order dates */}
                  {availableDates.length > 0 && (
                    <select
                      value={dateFilter === 'custom' ? customDate : ''}
                      onChange={(e) => {
                        if (e.target.value) {
                          setCustomDate(e.target.value);
                          setCustomDateEnd('');
                          setDateFilter('custom');
                          setSelectedMonths([]);
                        } else {
                          setCustomDate('');
                          setDateFilter('all');
                        }
                      }}
                      className={cn(
                        "px-2.5 py-1 text-[11px] font-bold rounded-lg border transition-all cursor-pointer",
                        dateFilter === 'custom' && customDate
                          ? "bg-amber-500/15 border-amber-500 text-amber-900 dark:text-amber-200"
                          : "bg-white dark:bg-neutral-800 border-slate-200 dark:border-neutral-700 text-slate-600 dark:text-slate-300"
                      )}
                      title="Select from existing order dates"
                    >
                      <option value="">Recorded Dates ({availableDates.length})</option>
                      {availableDates.map(d => (
                        <option key={d.key} value={d.key}>
                          {d.label} ({d.count} order{d.count !== 1 ? 's' : ''})
                        </option>
                      ))}
                    </select>
                  )}

                  {/* Date Range Selector */}
                  <div className={cn(
                    "flex items-center gap-1.5 px-2.5 py-1 rounded-lg border transition-all",
                    dateFilter === 'custom_range' 
                      ? "bg-amber-500/15 border-amber-500 text-amber-900 dark:text-amber-200" 
                      : "bg-white dark:bg-neutral-800 border-slate-200 dark:border-neutral-700 text-slate-600 dark:text-slate-300"
                  )}>
                    <span className="text-[10.5px] font-bold shrink-0">Range:</span>
                    <input
                      type="date"
                      value={customDate}
                      onChange={(e) => {
                        setCustomDate(e.target.value);
                        setDateFilter('custom_range');
                        setSelectedMonths([]);
                      }}
                      className="text-[11px] font-bold bg-transparent border-0 focus:outline-none cursor-pointer"
                      title="From date"
                    />
                    <span className="text-[10px] text-slate-400">to</span>
                    <input
                      type="date"
                      value={customDateEnd}
                      onChange={(e) => {
                        setCustomDateEnd(e.target.value);
                        setDateFilter('custom_range');
                        setSelectedMonths([]);
                      }}
                      className="text-[11px] font-bold bg-transparent border-0 focus:outline-none cursor-pointer"
                      title="To date"
                    />
                    {(customDate || customDateEnd) && (
                      <button
                        type="button"
                        onClick={() => { setCustomDate(''); setCustomDateEnd(''); setDateFilter('all'); }}
                        className="text-slate-400 hover:text-slate-600 p-0.5 cursor-pointer"
                        title="Clear range"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* 4. Month Selector with multi-select capability */}
              <div className="space-y-1.5 sm:col-span-2">
                <div className="flex items-center justify-between">
                  <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                    <Calendar className="w-3.5 h-3.5 text-slate-400" />
                    <span>Select Month(s)</span>
                  </label>
                  <span className="text-[10px] text-slate-500 font-medium">
                    {selectedMonths.length === 0 ? 'All Months' : `${selectedMonths.length} Selected`}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5 p-2 rounded-xl bg-slate-50 dark:bg-neutral-900 border border-slate-200 dark:border-neutral-800">
                  <button
                    type="button"
                    onClick={() => setSelectedMonths([])}
                    className={cn(
                      "px-2.5 py-1 rounded-lg text-xs font-bold border transition-all cursor-pointer",
                      selectedMonths.length === 0
                        ? "bg-amber-500 text-white border-amber-500 shadow-xs"
                        : "bg-white dark:bg-neutral-800 border-slate-200 dark:border-neutral-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100"
                    )}
                  >
                    All Months
                  </button>
                  {monthOptions.map(m => {
                    const isSelected = selectedMonths.includes(m.key);
                    return (
                      <button
                        key={m.key}
                        type="button"
                        onClick={() => {
                          setSelectedMonths(prev => {
                            if (prev.includes(m.key)) {
                              return prev.filter(k => k !== m.key);
                            } else {
                              return [...prev, m.key];
                            }
                          });
                        }}
                        className={cn(
                          "px-2.5 py-1 rounded-lg text-xs font-semibold border transition-all cursor-pointer flex items-center gap-1.5",
                          isSelected
                            ? "bg-amber-500/15 border-amber-500 text-amber-800 dark:text-amber-300 font-bold shadow-xs"
                            : "bg-white dark:bg-neutral-800 border-slate-200 dark:border-neutral-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100"
                        )}
                      >
                        <span>{m.label}</span>
                        <span className={cn(
                          "text-[10px] px-1 py-0.2 rounded-full",
                          isSelected ? "bg-amber-500 text-white font-bold" : "bg-slate-100 dark:bg-neutral-700 text-slate-500 dark:text-slate-400"
                        )}>
                          {m.count}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 4. Sort Order Selector */}
              <div className="space-y-1.5 sm:col-span-3">
                <div className="flex items-center justify-between">
                  <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                    <ArrowUpDown className="w-3.5 h-3.5 text-slate-400" />
                    <span>Print Sort Order</span>
                  </label>
                  <span className="text-[10px] text-amber-600 dark:text-amber-400 font-bold">
                    {sortOrder === 'buyer_asc' ? 'Buyer Name (A to Z) [Ascending]' : sortOrder === 'buyer_desc' ? 'Buyer Name (Z to A)' : sortOrder === 'amount_desc' ? 'Trade Value (Highest)' : 'Date (Newest)'}
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <button
                    type="button"
                    onClick={() => setSortOrder('buyer_asc')}
                    className={cn(
                      "px-3 py-2 rounded-xl text-xs font-bold border transition-all cursor-pointer text-left flex items-center justify-between",
                      sortOrder === 'buyer_asc'
                        ? "bg-amber-500/15 border-amber-500 text-amber-800 dark:text-amber-300 shadow-xs"
                        : "bg-slate-50 dark:bg-neutral-900 border-slate-200 dark:border-neutral-800 text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-neutral-800"
                    )}
                  >
                    <span>🔤 Buyer (A to Z)</span>
                    {sortOrder === 'buyer_asc' && <span className="text-[10px] text-amber-600 font-black">✓</span>}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSortOrder('buyer_desc')}
                    className={cn(
                      "px-3 py-2 rounded-xl text-xs font-bold border transition-all cursor-pointer text-left flex items-center justify-between",
                      sortOrder === 'buyer_desc'
                        ? "bg-amber-500/15 border-amber-500 text-amber-800 dark:text-amber-300 shadow-xs"
                        : "bg-slate-50 dark:bg-neutral-900 border-slate-200 dark:border-neutral-800 text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-neutral-800"
                    )}
                  >
                    <span>🔤 Buyer (Z to A)</span>
                    {sortOrder === 'buyer_desc' && <span className="text-[10px] text-amber-600 font-black">✓</span>}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSortOrder('date_desc')}
                    className={cn(
                      "px-3 py-2 rounded-xl text-xs font-bold border transition-all cursor-pointer text-left flex items-center justify-between",
                      sortOrder === 'date_desc'
                        ? "bg-amber-500/15 border-amber-500 text-amber-800 dark:text-amber-300 shadow-xs"
                        : "bg-slate-50 dark:bg-neutral-900 border-slate-200 dark:border-neutral-800 text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-neutral-800"
                    )}
                  >
                    <span>📅 Date (Newest)</span>
                    {sortOrder === 'date_desc' && <span className="text-[10px] text-amber-600 font-black">✓</span>}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSortOrder('amount_desc')}
                    className={cn(
                      "px-3 py-2 rounded-xl text-xs font-bold border transition-all cursor-pointer text-left flex items-center justify-between",
                      sortOrder === 'amount_desc'
                        ? "bg-amber-500/15 border-amber-500 text-amber-800 dark:text-amber-300 shadow-xs"
                        : "bg-slate-50 dark:bg-neutral-900 border-slate-200 dark:border-neutral-800 text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-neutral-800"
                    )}
                  >
                    <span>💰 Value (Highest)</span>
                    {sortOrder === 'amount_desc' && <span className="text-[10px] text-amber-600 font-black">✓</span>}
                  </button>
                </div>
              </div>
            </div>

            {/* Live Filter Summary Card */}
            <div className="p-4 rounded-2xl bg-slate-50 dark:bg-neutral-900/60 border border-slate-200/80 dark:border-neutral-800 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-amber-500" />
                  Statement Summary Preview
                </span>
                <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-white dark:bg-neutral-800 text-slate-800 dark:text-slate-200 border border-slate-200/60 dark:border-white/10">
                  {summaryMetrics.count} Matching Orders
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
                <div className="p-2.5 bg-white dark:bg-neutral-800/80 rounded-xl border border-slate-100 dark:border-neutral-700/60">
                  <span className="text-[10px] text-slate-400 font-bold block uppercase">PO Quantity</span>
                  <span className="text-sm font-black text-slate-900 dark:text-white font-mono">
                    {formatNumber(summaryMetrics.totalPoQtl)} <span className="text-[10px] font-medium text-slate-400">QTL</span>
                  </span>
                </div>

                {reportType === 'po_ledger' ? (
                  <div className="p-2.5 bg-white dark:bg-neutral-800/80 rounded-xl border border-slate-100 dark:border-neutral-700/60">
                    <span className="text-[10px] text-slate-400 font-bold block uppercase">Arrived Qtl</span>
                    <span className="text-sm font-black text-emerald-600 dark:text-emerald-400 font-mono">
                      {formatNumber(summaryMetrics.totalArrivalQtl)} <span className="text-[10px] font-medium text-slate-400">QTL</span>
                    </span>
                  </div>
                ) : (
                  <div className="p-2.5 bg-white dark:bg-neutral-800/80 rounded-xl border border-slate-100 dark:border-neutral-700/60">
                    <span className="text-[10px] text-slate-400 font-bold block uppercase">Pending Qtl</span>
                    <span className="text-sm font-black text-rose-600 dark:text-rose-400 font-mono">
                      {formatNumber(summaryMetrics.totalPendingQtl)} <span className="text-[10px] font-medium text-slate-400">QTL</span>
                    </span>
                  </div>
                )}

                <div className="p-2.5 bg-white dark:bg-neutral-800/80 rounded-xl border border-slate-100 dark:border-neutral-700/60 sm:col-span-2">
                  <span className="text-[10px] text-slate-400 font-bold block uppercase">
                    {reportType === 'pending_loadings' ? 'Est. Pending Value' : 'Total Trade Value'}
                  </span>
                  <span className="text-sm font-black text-slate-900 dark:text-white font-mono">
                    ₹ {formatINR(summaryMetrics.totalEstimatedValue)}
                  </span>
                </div>
              </div>

              {/* Sample preview entries */}
              {matchingEntries.length > 0 ? (
                <div className="pt-2 border-t border-slate-200/60 dark:border-neutral-800/80">
                  <span className="text-[10.5px] font-semibold text-slate-500 block mb-1.5">
                    Sample entries included in this print:
                  </span>
                  <div className="space-y-1">
                    {matchingEntries.slice(0, 3).map((e, idx) => {
                      const rateNum = Number(e.rate || 0);
                      return (
                        <div key={e.id ? `${e.id}-${idx}` : `entry-${idx}`} className="text-xs text-slate-600 dark:text-slate-300 flex items-center justify-between font-mono bg-white dark:bg-neutral-800/40 p-1.5 rounded-lg border border-slate-100 dark:border-neutral-800">
                          <span className="font-bold text-slate-800 dark:text-slate-200">{e.poNumber || 'PO'} • {e.buyer || 'Direct'}</span>
                          <span>{formatNumber(e.poQtl)} QTL {rateNum > 0 ? `@ ${formatRupees(rateNum)}` : ''}</span>
                        </div>
                      );
                    })}
                    {matchingEntries.length > 3 && (
                      <span className="text-[10px] text-slate-400 italic block pt-0.5">
                        + {matchingEntries.length - 3} more entries will be printed in the tabular PDF.
                      </span>
                    )}
                  </div>
                </div>
              ) : (
                <div className="p-4 bg-amber-500/10 border border-amber-500/20 rounded-xl flex items-center gap-2 text-xs text-amber-700 dark:text-amber-400 font-medium">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>No entries match the selected buyer, supplier, date, or month criteria.</span>
                </div>
              )}
            </div>

            {/* Success Feedback banner */}
            {successFeedback && (
              <div className="p-3 bg-emerald-500/10 border border-emerald-500/20 rounded-xl flex items-center gap-2 text-xs text-emerald-700 dark:text-emerald-300 font-bold">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{successFeedback}</span>
              </div>
            )}
          </div>

          {/* Footer Actions */}
          <div className="p-4 bg-slate-50/80 dark:bg-neutral-900/80 border-t border-slate-100 dark:border-neutral-800/80 flex items-center justify-between">
            <button
              type="button"
              onClick={() => {
                setSelectedBuyer('all');
                setSelectedSupplier('all');
                setSelectedMonths([]);
                setDateFilter('all');
                setCustomDate('');
                setCustomDateEnd('');
                setSortOrder('buyer_asc');
              }}
              className="text-xs text-slate-500 hover:text-slate-800 dark:hover:text-slate-300 font-bold transition-colors cursor-pointer"
            >
              Reset Filters
            </button>

            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-xl bg-white dark:bg-neutral-800 border border-slate-200 dark:border-neutral-700 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-neutral-700 transition-all cursor-pointer"
              >
                Close
              </button>

              <button
                type="button"
                disabled={isGenerating || matchingEntries.length === 0}
                onClick={handleGeneratePdf}
                className={cn(
                  "px-5 py-2 rounded-xl text-white font-bold text-xs shadow-md transition-all flex items-center gap-2 cursor-pointer active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed",
                  reportType === 'pending_loadings'
                    ? "bg-rose-600 hover:bg-rose-700"
                    : "bg-slate-900 hover:bg-slate-800 dark:bg-amber-600 dark:hover:bg-amber-700"
                )}
              >
                {isGenerating ? (
                  <>
                    <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                    <span>Compiling PDF...</span>
                  </>
                ) : (
                  <>
                    <FileDown className="w-4 h-4" />
                    <span>Download & Print PDF ({matchingEntries.length})</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </motion.div>
      </div>
      )}
    </AnimatePresence>
  );
}
