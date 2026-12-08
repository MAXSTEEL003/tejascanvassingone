import React, { useMemo, useState } from 'react';
import { BarChart, Bar, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Download, Search, X } from 'lucide-react';
import type { BuyerProfileSummary } from '../../analytics/types';
import { formatCompactINR, formatCurrencyINR, formatQtlValue } from '../../analytics/normalizers';
import { exportSingleBuyerExcel } from '../../analytics/exports';

interface BuyerAnalyticsTabProps {
  buyers: BuyerProfileSummary[];
  selectedBuyerName: string | null;
  onSelectBuyer: (name: string | null) => void;
  periodLabel: string;
}

const PAGE_SIZE = 25;

export const BuyerAnalyticsTab: React.FC<BuyerAnalyticsTabProps> = ({
  buyers,
  selectedBuyerName,
  onSelectBuyer,
  periodLabel,
}) => {
  const [directorySearch, setDirectorySearch] = useState('');
  const [page, setPage] = useState(0);

  const filteredBuyers = useMemo(() => {
    const q = directorySearch.trim().toLowerCase();
    if (!q) return buyers;
    return buyers.filter(
      b =>
        b.buyerName.toLowerCase().includes(q) ||
        b.preferredVarieties.some(v => v.variety.toLowerCase().includes(q)) ||
        b.topSuppliers.some(s => s.supplierName.toLowerCase().includes(q))
    );
  }, [buyers, directorySearch]);

  const pageCount = Math.max(1, Math.ceil(filteredBuyers.length / PAGE_SIZE));
  const pagedBuyers = filteredBuyers.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

  const selectedProfile = useMemo(
    () => buyers.find(b => b.buyerName === selectedBuyerName) || buyers[0] || null,
    [buyers, selectedBuyerName]
  );

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Searchable Ranked Buyer Directory */}
        <div className="lg:col-span-7 bg-white dark:bg-[#111216] border border-slate-200 dark:border-zinc-800 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-[#1b2b48] dark:text-white">
                Buyer Directory &amp; Ranking (Arrival-Based)
              </h3>
              <p className="text-xs text-slate-500 dark:text-zinc-400">
                Includes all portal &amp; offline buyers with recorded Arrival Entries. Click any buyer to inspect details.
              </p>
            </div>
            <div className="relative w-full sm:w-64">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={directorySearch}
                onChange={e => {
                  setDirectorySearch(e.target.value);
                  setPage(0);
                }}
                placeholder="Search buyer, variety, supplier..."
                className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 text-xs text-slate-900 dark:text-zinc-100"
              />
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-zinc-800 text-[11px] font-semibold uppercase text-slate-500 dark:text-zinc-400">
                  <th className="py-2 pr-2">#</th>
                  <th className="py-2 pr-3">Buyer</th>
                  <th className="py-2 pr-3 text-right">QTL</th>
                  <th className="py-2 pr-3 text-right">Trade Value</th>
                  <th className="py-2 pr-3 text-right">Bills</th>
                  <th className="py-2 pr-3 text-right">Avg Rate</th>
                  <th className="py-2 pr-3">Top Variety</th>
                  <th className="py-2 text-right">Outstanding</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/80">
                {pagedBuyers.map((b, idx) => {
                  const isActive = selectedProfile?.buyerName === b.buyerName;
                  return (
                    <tr
                      key={b.buyerName}
                      onClick={() => onSelectBuyer(b.buyerName)}
                      className={
                        isActive
                          ? 'bg-slate-100 dark:bg-zinc-800/80 cursor-pointer'
                          : 'hover:bg-slate-50 dark:hover:bg-zinc-900/50 cursor-pointer'
                      }
                    >
                      <td className="py-2.5 pr-2 text-slate-500 tabular-nums">{page * PAGE_SIZE + idx + 1}</td>
                      <td className="py-2.5 pr-3 font-semibold text-[#1b2b48] dark:text-zinc-100 max-w-[180px] truncate">
                        {b.buyerName}
                      </td>
                      <td className="py-2.5 pr-3 text-right font-semibold tabular-nums text-[#1b2b48] dark:text-white">
                        {formatQtlValue(b.totalQty)}
                      </td>
                      <td className="py-2.5 pr-3 text-right tabular-nums text-slate-700 dark:text-zinc-300">
                        {formatCompactINR(b.totalTradeValue)}
                      </td>
                      <td className="py-2.5 pr-3 text-right tabular-nums text-slate-600 dark:text-zinc-400">
                        {b.transactionCount}
                      </td>
                      <td className="py-2.5 pr-3 text-right tabular-nums text-slate-700 dark:text-zinc-300">
                        {b.weightedAvgRate !== null ? formatCurrencyINR(Math.round(b.weightedAvgRate)) : '—'}
                      </td>
                      <td className="py-2.5 pr-3 text-slate-600 dark:text-zinc-300 max-w-[110px] truncate">
                        {b.preferredVarieties[0]?.variety || '—'}
                      </td>
                      <td className="py-2.5 text-right tabular-nums font-semibold text-[#a8203e] dark:text-rose-400">
                        {b.outstandingAmount > 0 ? formatCurrencyINR(b.outstandingAmount) : '₹0'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {pageCount > 1 && (
            <div className="flex items-center justify-between pt-2 border-t border-slate-100 dark:border-zinc-800 text-xs text-slate-500">
              <span>Showing {pagedBuyers.length} of {filteredBuyers.length} buyers</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={page === 0}
                  onClick={() => setPage(p => Math.max(0, p - 1))}
                  className="px-2.5 py-1 rounded border border-slate-200 dark:border-zinc-700 disabled:opacity-40 cursor-pointer"
                >
                  Prev
                </button>
                <span>Page {page + 1} / {pageCount}</span>
                <button
                  type="button"
                  disabled={page + 1 >= pageCount}
                  onClick={() => setPage(p => Math.min(pageCount - 1, p + 1))}
                  className="px-2.5 py-1 rounded border border-slate-200 dark:border-zinc-700 disabled:opacity-40 cursor-pointer"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Selected Buyer Detail Panel */}
        <div className="lg:col-span-5 bg-white dark:bg-[#111216] border border-slate-200 dark:border-zinc-800 rounded-xl p-5 space-y-4">
          {selectedProfile ? (
            <>
              <div className="flex items-start justify-between gap-2 pb-3 border-b border-slate-100 dark:border-zinc-800">
                <div>
                  <span className="text-[11px] font-semibold uppercase text-[#a8203e] dark:text-rose-400">
                    Buyer Profile (Arrival Ledger)
                  </span>
                  <h3 className="text-base font-bold text-[#1b2b48] dark:text-white">{selectedProfile.buyerName}</h3>
                  <p className="text-xs text-slate-500 dark:text-zinc-400">
                    Last Recorded: {selectedProfile.lastTransactionDate || 'Unspecified'}
                    {selectedProfile.areas.length > 0 ? ` • ${selectedProfile.areas.slice(0, 2).join(', ')}` : ''}
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => exportSingleBuyerExcel(selectedProfile, periodLabel)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-semibold bg-[#1b2b48] text-white hover:opacity-90 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" /> Export
                  </button>
                  {selectedBuyerName && (
                    <button
                      type="button"
                      onClick={() => onSelectBuyer(null)}
                      className="p-1 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
                      aria-label="Clear buyer selection"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="p-3 rounded-lg bg-slate-50 dark:bg-zinc-900 border border-slate-200/70 dark:border-zinc-800">
                  <span className="text-slate-500 dark:text-zinc-400 block">Total Arrival Volume</span>
                  <strong className="text-base text-[#1b2b48] dark:text-white tabular-nums">
                    {formatQtlValue(selectedProfile.totalQty)} QTL
                  </strong>
                </div>
                <div className="p-3 rounded-lg bg-slate-50 dark:bg-zinc-900 border border-slate-200/70 dark:border-zinc-800">
                  <span className="text-slate-500 dark:text-zinc-400 block">Actual Trade Value</span>
                  <strong className="text-base text-[#1b2b48] dark:text-white tabular-nums">
                    {formatCurrencyINR(selectedProfile.totalTradeValue)}
                  </strong>
                </div>
                <div className="p-3 rounded-lg bg-slate-50 dark:bg-zinc-900 border border-slate-200/70 dark:border-zinc-800">
                  <span className="text-slate-500 dark:text-zinc-400 block">Weighted Avg Rate</span>
                  <strong className="text-sm text-[#1b2b48] dark:text-white tabular-nums">
                    {selectedProfile.weightedAvgRate !== null ? `${formatCurrencyINR(Math.round(selectedProfile.weightedAvgRate))} / QTL` : '—'}
                  </strong>
                </div>
                <div className="p-3 rounded-lg bg-slate-50 dark:bg-zinc-900 border border-slate-200/70 dark:border-zinc-800">
                  <span className="text-slate-500 dark:text-zinc-400 block">Verified Outstanding</span>
                  <strong className="text-sm text-[#a8203e] dark:text-rose-400 tabular-nums">
                    {formatCurrencyINR(selectedProfile.outstandingAmount)}
                  </strong>
                </div>
              </div>

              {/* Monthly Purchase Volume Chart */}
              <div>
                <h4 className="text-xs font-bold text-[#1b2b48] dark:text-zinc-200 mb-2">Monthly Purchase Volume (QTL)</h4>
                <div className="h-36 w-full min-w-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={selectedProfile.monthlyTrend}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} strokeOpacity={0.25} />
                      <XAxis dataKey="monthLabel" tick={{ fontSize: 10, fill: '#64748b' }} axisLine={false} tickLine={false} />
                      <YAxis tick={{ fontSize: 10, fill: '#64748b' }} axisLine={false} tickLine={false} />
                      <Tooltip formatter={(v: any) => [`${formatQtlValue(Number(v))} QTL`, 'Volume']} />
                      <Bar dataKey="qty" fill="#1b2b48" radius={[4, 4, 0, 0]} isAnimationActive={false} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div>
                  <h4 className="font-bold text-[#1b2b48] dark:text-zinc-200 mb-1.5">Preferred Varieties</h4>
                  <ul className="space-y-1 text-slate-600 dark:text-zinc-300">
                    {selectedProfile.preferredVarieties.slice(0, 4).map(v => (
                      <li key={v.variety} className="flex justify-between">
                        <span className="truncate pr-2">{v.variety}</span>
                        <span className="tabular-nums font-medium">{formatQtlValue(v.qty)} ({v.pct.toFixed(0)}%)</span>
                      </li>
                    ))}
                  </ul>
                </div>
                <div>
                  <h4 className="font-bold text-[#1b2b48] dark:text-zinc-200 mb-1.5">Frequent Suppliers</h4>
                  <ul className="space-y-1 text-slate-600 dark:text-zinc-300">
                    {selectedProfile.topSuppliers.slice(0, 4).map(s => (
                      <li key={s.supplierName} className="flex justify-between">
                        <span className="truncate pr-2">{s.supplierName}</span>
                        <span className="tabular-nums font-medium">{s.count}x</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>

              {/* Recent Buyer Transaction History */}
              <div>
                <h4 className="text-xs font-bold text-[#1b2b48] dark:text-zinc-200 mb-2">
                  Arrival Transaction History ({selectedProfile.transactions.length})
                </h4>
                <div className="max-h-56 overflow-y-auto border border-slate-200 dark:border-zinc-800 rounded-lg">
                  <table className="w-full text-left text-[11px] border-collapse">
                    <thead className="bg-slate-50 dark:bg-zinc-900 text-slate-500 sticky top-0">
                      <tr>
                        <th className="p-2">Date</th>
                        <th className="p-2">Bill</th>
                        <th className="p-2">Variety</th>
                        <th className="p-2 text-right">QTL</th>
                        <th className="p-2 text-right">Rate</th>
                        <th className="p-2">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-zinc-800">
                      {selectedProfile.transactions.slice(0, 50).map(t => (
                        <tr key={t.uid}>
                          <td className="p-2 whitespace-nowrap tabular-nums">{t.date || '—'}</td>
                          <td className="p-2 font-medium">{t.billNo || '—'}</td>
                          <td className="p-2 truncate max-w-[90px]">{t.variety}</td>
                          <td className="p-2 text-right tabular-nums">{formatQtlValue(t.qty)}</td>
                          <td className="p-2 text-right tabular-nums">{t.rate > 0 ? formatCurrencyINR(t.rate) : '—'}</td>
                          <td className="p-2">
                            <span
                              className={
                                t.paymentStatus === 'Cleared'
                                  ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                                  : t.paymentStatus === 'Overdue'
                                    ? 'text-[#a8203e] dark:text-rose-400 font-semibold'
                                    : 'text-amber-700 dark:text-amber-400 font-semibold'
                              }
                            >
                              {t.paymentStatus}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          ) : (
            <p className="text-xs text-slate-500">Select a buyer to inspect their profile and history.</p>
          )}
        </div>
      </div>
    </div>
  );
};
