import React from 'react';
import { Calendar, Filter, RotateCcw, Search, X } from 'lucide-react';
import type { AnalyticsFilterState, AnalyticsTabId, DatePreset } from '../../analytics/types';
import { resolveDatePresetBounds } from '../../analytics/normalizers';

interface AnalyticsFilterToolbarProps {
  filters: AnalyticsFilterState;
  activeTab: AnalyticsTabId;
  onChange: (next: AnalyticsFilterState) => void;
  onReset: () => void;
  options: {
    sheets: Array<{ id: string; name: string; count: number }>;
    buyers: string[];
    suppliers: string[];
    varieties: string[];
    areas: string[];
  };
  onClearSelection?: () => void;
  hasDrilldownSelection?: boolean;
}

const DATE_PRESETS: Array<{ value: DatePreset; label: string }> = [
  { value: 'all', label: 'All Time' },
  { value: 'today', label: 'Today' },
  { value: 'yesterday', label: 'Yesterday' },
  { value: 'last7', label: 'Last 7 Days' },
  { value: 'last30', label: 'Last 30 Days' },
  { value: 'thisMonth', label: 'This Month' },
  { value: 'lastMonth', label: 'Last Month' },
  { value: 'custom', label: 'Custom Range' },
];

export const AnalyticsFilterToolbar: React.FC<AnalyticsFilterToolbarProps> = ({
  filters,
  activeTab,
  onChange,
  onReset,
  options,
  onClearSelection,
  hasDrilldownSelection,
}) => {
  const isPoTab = activeTab === 'purchase_orders';
  const periodMeta = resolveDatePresetBounds(filters.datePreset, filters.customStart, filters.customEnd);

  const activeFilterCount = [
    filters.datePreset !== 'all',
    !isPoTab && filters.sheetId !== 'all',
    filters.buyer !== 'all',
    filters.supplier !== 'all',
    filters.variety !== 'all',
    !isPoTab && filters.area !== 'all',
    filters.status !== 'all',
    filters.search.trim().length > 0,
  ].filter(Boolean).length;

  const setField = <K extends keyof AnalyticsFilterState>(key: K, value: AnalyticsFilterState[K]) => {
    onChange({ ...filters, [key]: value });
  };

  return (
    <div className="bg-white dark:bg-[#111216] border border-slate-200 dark:border-zinc-800 rounded-xl p-4 space-y-3 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#1b2b48] dark:text-slate-200 mr-1">
            <Calendar className="w-3.5 h-3.5 text-[#a8203e] dark:text-rose-400" />
            Period:
          </span>
          {DATE_PRESETS.map(p => {
            const active = filters.datePreset === p.value;
            return (
              <button
                key={p.value}
                type="button"
                onClick={() => setField('datePreset', p.value)}
                className={
                  active
                    ? 'px-2.5 py-1 rounded-md text-xs font-semibold bg-[#1b2b48] text-white dark:bg-rose-600 dark:text-white transition-colors cursor-pointer'
                    : 'px-2.5 py-1 rounded-md text-xs font-medium text-slate-600 dark:text-zinc-300 bg-slate-100 dark:bg-zinc-900 hover:bg-slate-200 dark:hover:bg-zinc-800 transition-colors cursor-pointer'
                }
              >
                {p.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          <span className="text-xs font-medium px-2.5 py-1 rounded-md bg-slate-100 dark:bg-zinc-900 text-slate-700 dark:text-zinc-300 border border-slate-200 dark:border-zinc-800">
            Reporting: <strong className="text-[#1b2b48] dark:text-white">{periodMeta.label}</strong>
          </span>
          {hasDrilldownSelection && onClearSelection && (
            <button
              type="button"
              onClick={onClearSelection}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-semibold text-slate-700 dark:text-zinc-200 bg-slate-100 dark:bg-zinc-800 hover:bg-slate-200 dark:hover:bg-zinc-700 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
              Clear Selection
            </button>
          )}
          {activeFilterCount > 0 && (
            <button
              type="button"
              onClick={onReset}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-semibold text-[#a8203e] dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 border border-rose-200 dark:border-rose-900/50 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset ({activeFilterCount})
            </button>
          )}
        </div>
      </div>

      {filters.datePreset === 'custom' && (
        <div className="flex flex-wrap items-center gap-3 pt-1">
          <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-zinc-400">
            <span className="font-medium">From</span>
            <input
              type="date"
              value={filters.customStart}
              onChange={e => setField('customStart', e.target.value)}
              className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs text-slate-900 dark:text-zinc-100"
            />
          </label>
          <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-zinc-400">
            <span className="font-medium">To</span>
            <input
              type="date"
              value={filters.customEnd}
              onChange={e => setField('customEnd', e.target.value)}
              className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs text-slate-900 dark:text-zinc-100"
            />
          </label>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-2.5 pt-2 border-t border-slate-100 dark:border-zinc-800/80">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={filters.search}
            onChange={e => setField('search', e.target.value)}
            placeholder={isPoTab ? 'Search PO, buyer, supplier...' : 'Search buyer, supplier, bill...'}
            className="w-full pl-8 pr-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 text-xs text-slate-900 dark:text-zinc-100 focus:outline-none focus:border-[#1b2b48] dark:focus:border-rose-500"
          />
        </div>

        <select
          aria-label="Filter Buyer"
          value={filters.buyer}
          onChange={e => setField('buyer', e.target.value)}
          className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 text-xs text-slate-900 dark:text-zinc-100"
        >
          <option value="all">All Buyers ({options.buyers.length})</option>
          {options.buyers.map(b => (
            <option key={b} value={b}>{b}</option>
          ))}
        </select>

        <select
          aria-label="Filter Supplier"
          value={filters.supplier}
          onChange={e => setField('supplier', e.target.value)}
          className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 text-xs text-slate-900 dark:text-zinc-100"
        >
          <option value="all">All Suppliers ({options.suppliers.length})</option>
          {options.suppliers.map(s => (
            <option key={s} value={s}>{s}</option>
          ))}
        </select>

        <select
          aria-label="Filter Rice Variety"
          value={filters.variety}
          onChange={e => setField('variety', e.target.value)}
          className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 text-xs text-slate-900 dark:text-zinc-100"
        >
          <option value="all">All Varieties ({options.varieties.length})</option>
          {options.varieties.map(v => (
            <option key={v} value={v}>{v}</option>
          ))}
        </select>

        {!isPoTab ? (
          <select
            aria-label="Filter Area or Location"
            value={filters.area}
            onChange={e => setField('area', e.target.value)}
            className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 text-xs text-slate-900 dark:text-zinc-100"
          >
            <option value="all">All Areas / Locations</option>
            {options.areas.map(a => (
              <option key={a} value={a}>{a}</option>
            ))}
          </select>
        ) : (
          <div className="px-2.5 py-1.5 rounded-lg border border-dashed border-slate-200 dark:border-zinc-800 text-[11px] text-slate-400 dark:text-zinc-500 flex items-center gap-1.5">
            <Filter className="w-3 h-3 shrink-0" />
            Arrival area ignored on PO tab
          </div>
        )}

        <div className="flex gap-2">
          {!isPoTab ? (
            <>
              <select
                aria-label="Filter Payment Status"
                value={filters.status === 'Arrived' || filters.status === 'Pending Loading' || filters.status === 'Partial Arrival' ? 'all' : filters.status}
                onChange={e => setField('status', e.target.value as AnalyticsFilterState['status'])}
                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 text-xs text-slate-900 dark:text-zinc-100"
              >
                <option value="all">All Payment Statuses</option>
                <option value="Cleared">Cleared</option>
                <option value="Pending">Pending (&le;45d)</option>
                <option value="Overdue">Overdue (&gt;45d)</option>
              </select>
              {options.sheets.length > 1 && (
                <select
                  aria-label="Filter Arrival Sheet"
                  value={filters.sheetId}
                  onChange={e => setField('sheetId', e.target.value)}
                  className="w-full px-2 py-1.5 rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 text-xs text-slate-900 dark:text-zinc-100"
                >
                  <option value="all">All Sheets</option>
                  {options.sheets.map(s => (
                    <option key={s.id} value={s.id}>{s.name} ({s.count})</option>
                  ))}
                </select>
              )}
            </>
          ) : (
            <select
              aria-label="Filter PO Status"
              value={filters.status === 'Cleared' || filters.status === 'Pending' || filters.status === 'Overdue' ? 'all' : filters.status}
              onChange={e => setField('status', e.target.value as AnalyticsFilterState['status'])}
              className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 text-xs text-slate-900 dark:text-zinc-100"
            >
              <option value="all">All PO Statuses</option>
              <option value="Pending Loading">Awaiting Loading</option>
              <option value="Partial Arrival">Partially Loaded</option>
              <option value="Arrived">Completed</option>
            </select>
          )}
        </div>
      </div>
    </div>
  );
};
