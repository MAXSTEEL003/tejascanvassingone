import React, { useMemo, useState } from 'react';
import { AreaChart, Area, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Info, Search, X } from 'lucide-react';
import type { SupplierProfileSummary } from '../../analytics/types';
import { formatCompactINR, formatCurrencyINR, formatQtlValue } from '../../analytics/normalizers';

interface SupplierAnalyticsTabProps {
  suppliers: SupplierProfileSummary[];
  selectedSupplierName: string | null;
  onSelectSupplier: (name: string | null) => void;
}

export const SupplierAnalyticsTab: React.FC<SupplierAnalyticsTabProps> = ({
  suppliers,
  selectedSupplierName,
  onSelectSupplier,
}) => {
  const [search, setSearch] = useState('');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return suppliers;
    return suppliers.filter(
      s =>
        s.supplierName.toLowerCase().includes(q) ||
        s.mainVarieties.some(v => v.variety.toLowerCase().includes(q)) ||
        s.places.some(p => p.toLowerCase().includes(q))
    );
  }, [suppliers, search]);

  const activeSupplier = useMemo(
    () => suppliers.find(s => s.supplierName === selectedSupplierName) || suppliers[0] || null,
    [suppliers, selectedSupplierName]
  );

  return (
    <div className="space-y-5">
      <div className="bg-slate-50 dark:bg-zinc-900/60 border border-slate-200 dark:border-zinc-800 rounded-xl px-4 py-2.5 flex items-center gap-2 text-xs text-slate-600 dark:text-zinc-300">
        <Info className="w-4 h-4 text-[#1b2b48] dark:text-slate-300 shrink-0" />
        <span>
          Primary supplier supply metrics come from recorded <strong>Arrival Entries</strong>. Any portal PO columns are isolated and labeled <strong>PO Operations</strong>; arrivals without a portal PO are never flagged as supplier delays.
        </span>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Supplier Directory Table */}
        <div className="lg:col-span-7 bg-white dark:bg-[#111216] border border-slate-200 dark:border-zinc-800 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-[#1b2b48] dark:text-white">Supplier / Miller Performance</h3>
              <p className="text-xs text-slate-500 dark:text-zinc-400">Ranked by actual supplied rice QTL</p>
            </div>
            <div className="relative w-full sm:w-64">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="Search supplier, variety, origin..."
                className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 text-xs text-slate-900 dark:text-zinc-100"
              />
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-zinc-800 text-[11px] font-semibold uppercase text-slate-500 dark:text-zinc-400">
                  <th className="py-2 pr-2">#</th>
                  <th className="py-2 pr-3">Supplier / Miller</th>
                  <th className="py-2 pr-3 text-right">Supplied QTL</th>
                  <th className="py-2 pr-3 text-right">Trade Value</th>
                  <th className="py-2 pr-3 text-right">Bills</th>
                  <th className="py-2 pr-3 text-right">Avg Rate</th>
                  <th className="py-2 pr-3 text-right">Buyers</th>
                  <th className="py-2 text-right">PO Operations</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/80">
                {filtered.map((s, idx) => {
                  const isActive = activeSupplier?.supplierName === s.supplierName;
                  return (
                    <tr
                      key={s.supplierName}
                      onClick={() => onSelectSupplier(s.supplierName)}
                      className={
                        isActive
                          ? 'bg-slate-100 dark:bg-zinc-800/80 cursor-pointer'
                          : 'hover:bg-slate-50 dark:hover:bg-zinc-900/50 cursor-pointer'
                      }
                    >
                      <td className="py-2.5 pr-2 text-slate-500 tabular-nums">{idx + 1}</td>
                      <td className="py-2.5 pr-3 font-semibold text-[#1b2b48] dark:text-zinc-100 max-w-[190px] truncate">
                        {s.supplierName}
                      </td>
                      <td className="py-2.5 pr-3 text-right font-semibold tabular-nums text-[#1b2b48] dark:text-white">
                        {formatQtlValue(s.totalQty)}
                      </td>
                      <td className="py-2.5 pr-3 text-right tabular-nums text-slate-700 dark:text-zinc-300">
                        {formatCompactINR(s.totalTradeValue)}
                      </td>
                      <td className="py-2.5 pr-3 text-right tabular-nums text-slate-600 dark:text-zinc-400">
                        {s.transactionCount}
                      </td>
                      <td className="py-2.5 pr-3 text-right tabular-nums text-slate-700 dark:text-zinc-300">
                        {s.weightedAvgRate !== null ? formatCurrencyINR(Math.round(s.weightedAvgRate)) : '—'}
                      </td>
                      <td className="py-2.5 pr-3 text-right tabular-nums text-slate-600 dark:text-zinc-300">
                        {s.buyersServedCount}
                      </td>
                      <td className="py-2.5 text-right text-[11px] tabular-nums text-slate-500 dark:text-zinc-400">
                        {s.poOperations.poCount > 0
                          ? `${s.poOperations.poCount} PO (${formatQtlValue(s.poOperations.pendingQtl)} pend.)`
                          : 'No portal POs'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Supplier Drill-Down */}
        <div className="lg:col-span-5 bg-white dark:bg-[#111216] border border-slate-200 dark:border-zinc-800 rounded-xl p-5 space-y-4">
          {activeSupplier ? (
            <>
              <div className="flex items-start justify-between gap-2 pb-3 border-b border-slate-100 dark:border-zinc-800">
                <div>
                  <span className="text-[11px] font-semibold uppercase text-[#a8203e] dark:text-rose-400">
                    Supplier Intelligence Profile
                  </span>
                  <h3 className="text-base font-bold text-[#1b2b48] dark:text-white">{activeSupplier.supplierName}</h3>
                  <p className="text-xs text-slate-500 dark:text-zinc-400">
                    Last Supply: {activeSupplier.lastSupplyDate || 'Unspecified'}
                    {activeSupplier.places.length > 0 ? ` • ${activeSupplier.places.slice(0, 2).join(', ')}` : ''}
                  </p>
                </div>
                {selectedSupplierName && (
                  <button
                    type="button"
                    onClick={() => onSelectSupplier(null)}
                    className="p-1 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
                    aria-label="Clear supplier selection"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="p-3 rounded-lg bg-slate-50 dark:bg-zinc-900 border border-slate-200/70 dark:border-zinc-800">
                  <span className="text-slate-500 dark:text-zinc-400 block">Supplied Volume</span>
                  <strong className="text-base text-[#1b2b48] dark:text-white tabular-nums">
                    {formatQtlValue(activeSupplier.totalQty)} QTL
                  </strong>
                </div>
                <div className="p-3 rounded-lg bg-slate-50 dark:bg-zinc-900 border border-slate-200/70 dark:border-zinc-800">
                  <span className="text-slate-500 dark:text-zinc-400 block">Recorded Trade Value</span>
                  <strong className="text-base text-[#1b2b48] dark:text-white tabular-nums">
                    {formatCurrencyINR(activeSupplier.totalTradeValue)}
                  </strong>
                </div>
                <div className="p-3 rounded-lg bg-slate-50 dark:bg-zinc-900 border border-slate-200/70 dark:border-zinc-800">
                  <span className="text-slate-500 dark:text-zinc-400 block">Weighted Avg Rate</span>
                  <strong className="text-sm text-[#1b2b48] dark:text-white tabular-nums">
                    {activeSupplier.weightedAvgRate !== null ? `${formatCurrencyINR(Math.round(activeSupplier.weightedAvgRate))} / QTL` : '—'}
                  </strong>
                </div>
                <div className="p-3 rounded-lg bg-slate-50 dark:bg-zinc-900 border border-slate-200/70 dark:border-zinc-800">
                  <span className="text-slate-500 dark:text-zinc-400 block">PO Operations (Portal Only)</span>
                  <strong className="text-sm text-[#1b2b48] dark:text-white tabular-nums">
                    {activeSupplier.poOperations.poCount > 0
                      ? `${activeSupplier.poOperations.poCount} POs • ${formatQtlValue(activeSupplier.poOperations.poQtl)} QTL`
                      : 'No Portal POs'}
                  </strong>
                </div>
              </div>

              <div>
                <h4 className="text-xs font-bold text-[#1b2b48] dark:text-zinc-200 mb-2">Monthly Supply Trend (QTL)</h4>
                <div className="h-36 w-full min-w-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={activeSupplier.monthlyTrend}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} strokeOpacity={0.25} />
                      <XAxis dataKey="monthLabel" tick={{ fontSize: 10, fill: '#64748b' }} axisLine={false} tickLine={false} />
                      <YAxis tick={{ fontSize: 10, fill: '#64748b' }} axisLine={false} tickLine={false} />
                      <Tooltip formatter={(v: any) => [`${formatQtlValue(Number(v))} QTL`, 'Supplied']} />
                      <Area type="monotone" dataKey="qty" stroke="#a8203e" fill="#a8203e" fillOpacity={0.14} strokeWidth={2} isAnimationActive={false} />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div>
                  <h4 className="font-bold text-[#1b2b48] dark:text-zinc-200 mb-1.5">Main Rice Varieties</h4>
                  <ul className="space-y-1 text-slate-600 dark:text-zinc-300">
                    {activeSupplier.mainVarieties.slice(0, 4).map(v => (
                      <li key={v.variety} className="flex justify-between">
                        <span className="truncate pr-2">{v.variety}</span>
                        <span className="tabular-nums font-medium">{formatQtlValue(v.qty)} ({v.pct.toFixed(0)}%)</span>
                      </li>
                    ))}
                  </ul>
                </div>
                <div>
                  <h4 className="font-bold text-[#1b2b48] dark:text-zinc-200 mb-1.5">Buyers Served ({activeSupplier.buyersServedCount})</h4>
                  <ul className="space-y-1 text-slate-600 dark:text-zinc-300">
                    {activeSupplier.buyersServed.slice(0, 4).map(b => (
                      <li key={b.buyerName} className="flex justify-between">
                        <span className="truncate pr-2">{b.buyerName}</span>
                        <span className="tabular-nums font-medium">{formatQtlValue(b.qty)} QTL</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>

              <div>
                <h4 className="text-xs font-bold text-[#1b2b48] dark:text-zinc-200 mb-2">
                  Recent Supply Arrivals ({activeSupplier.transactions.length})
                </h4>
                <div className="max-h-52 overflow-y-auto border border-slate-200 dark:border-zinc-800 rounded-lg">
                  <table className="w-full text-left text-[11px] border-collapse">
                    <thead className="bg-slate-50 dark:bg-zinc-900 text-slate-500 sticky top-0">
                      <tr>
                        <th className="p-2">Date</th>
                        <th className="p-2">Buyer</th>
                        <th className="p-2">Variety</th>
                        <th className="p-2 text-right">QTL</th>
                        <th className="p-2 text-right">Rate</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-zinc-800">
                      {activeSupplier.transactions.slice(0, 40).map(t => (
                        <tr key={t.uid}>
                          <td className="p-2 whitespace-nowrap tabular-nums">{t.date || '—'}</td>
                          <td className="p-2 truncate max-w-[115px] font-medium">{t.buyerName}</td>
                          <td className="p-2 truncate max-w-[85px]">{t.variety}</td>
                          <td className="p-2 text-right tabular-nums">{formatQtlValue(t.qty)}</td>
                          <td className="p-2 text-right tabular-nums">{t.rate > 0 ? formatCurrencyINR(t.rate) : '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          ) : (
            <p className="text-xs text-slate-500">Select a supplier to view supply intelligence.</p>
          )}
        </div>
      </div>
    </div>
  );
};
