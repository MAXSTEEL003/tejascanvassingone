import React, { useMemo, useState } from 'react';
import { BarChart, Bar, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { AlertCircle, Download, Search } from 'lucide-react';
import type { AnalyticsSnapshot } from '../../analytics/types';
import { formatCompactINR, formatCurrencyINR, formatQtlValue } from '../../analytics/normalizers';
import { exportPoOperationsExcel } from '../../analytics/exports';

interface PurchaseOrdersTabProps {
  snapshot: AnalyticsSnapshot;
  periodLabel: string;
}

export const PurchaseOrdersTab: React.FC<PurchaseOrdersTabProps> = ({
  snapshot,
  periodLabel,
}) => {
  const { purchaseOrders, poOperations } = snapshot;
  const [tableSearch, setTableSearch] = useState('');

  const visibleOrders = useMemo(() => {
    const q = tableSearch.trim().toLowerCase();
    if (!q) return purchaseOrders;
    return purchaseOrders.filter(
      po =>
        po.poNumber.toLowerCase().includes(q) ||
        po.buyer.toLowerCase().includes(q) ||
        po.supplier.toLowerCase().includes(q) ||
        po.variety.toLowerCase().includes(q) ||
        (po.billNo || '').toLowerCase().includes(q)
    );
  }, [purchaseOrders, tableSearch]);

  return (
    <div className="space-y-5">
      {/* Clear Boundary Banner */}
      <div className="bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900/50 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-2.5 text-xs text-amber-950 dark:text-amber-200">
          <AlertCircle className="w-4 h-4 text-[#a8203e] dark:text-amber-400 shrink-0 mt-0.5" />
          <div>
            <strong className="uppercase tracking-wide">Purchase Order Operations &mdash; Portal Records Only</strong>
            <p className="text-[11px] opacity-90">
              Reflects portal Purchase Orders (Placed Orders &amp; Pending Loadings source) independently of Arrival-based trade totals. WhatsApp, phone, and verbal arrivals without a portal PO are tracked in tabs 1&ndash;5 and are never double-counted here.
            </p>
          </div>
        </div>

        <button
          type="button"
          disabled={purchaseOrders.length === 0}
          onClick={() => exportPoOperationsExcel(snapshot, periodLabel)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#1b2b48] text-white hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer shrink-0"
        >
          <Download className="w-3.5 h-3.5" /> Export PO Operations
        </button>
      </div>

      {/* PO Operational KPIs */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <div className="bg-white dark:bg-[#111216] border border-slate-200 dark:border-zinc-800 rounded-xl p-4 space-y-1">
          <span className="text-[11px] font-semibold text-slate-500 dark:text-zinc-400">Total Placed POs</span>
          <div className="text-xl font-bold text-[#1b2b48] dark:text-white tabular-nums">{poOperations.totalPlacedPos}</div>
        </div>
        <div className="bg-white dark:bg-[#111216] border border-slate-200 dark:border-zinc-800 rounded-xl p-4 space-y-1">
          <span className="text-[11px] font-semibold text-slate-500 dark:text-zinc-400">Total PO QTL</span>
          <div className="text-xl font-bold text-[#1b2b48] dark:text-white tabular-nums">{formatQtlValue(poOperations.totalPoQtl)}</div>
        </div>
        <div className="bg-white dark:bg-[#111216] border border-slate-200 dark:border-zinc-800 rounded-xl p-4 space-y-1">
          <span className="text-[11px] font-semibold text-slate-500 dark:text-zinc-400">Pending Loading QTL</span>
          <div className="text-xl font-bold text-[#a8203e] dark:text-rose-400 tabular-nums">{formatQtlValue(poOperations.pendingLoadingQtl)}</div>
        </div>
        <div className="bg-white dark:bg-[#111216] border border-slate-200 dark:border-zinc-800 rounded-xl p-4 space-y-1">
          <span className="text-[11px] font-semibold text-slate-500 dark:text-zinc-400">Awaiting / Partial</span>
          <div className="text-xl font-bold text-[#1b2b48] dark:text-white tabular-nums">
            {poOperations.awaitingLoadingCount} / {poOperations.partiallyLoadedCount}
          </div>
        </div>
        <div className="bg-white dark:bg-[#111216] border border-slate-200 dark:border-zinc-800 rounded-xl p-4 space-y-1">
          <span className="text-[11px] font-semibold text-slate-500 dark:text-zinc-400">Completed Orders</span>
          <div className="text-xl font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
            {poOperations.completedCount} ({poOperations.completionRatePct.toFixed(1)}%)
          </div>
        </div>
        <div className="bg-white dark:bg-[#111216] border border-slate-200 dark:border-zinc-800 rounded-xl p-4 space-y-1">
          <span className="text-[11px] font-semibold text-slate-500 dark:text-zinc-400">PO Trade Value</span>
          <div className="text-xl font-bold text-[#1b2b48] dark:text-white tabular-nums">
            {poOperations.totalPoValue > 0 ? formatCompactINR(poOperations.totalPoValue) : '—'}
          </div>
        </div>
      </div>

      {/* PO Ageing & Supplier Loading Allocation */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-5 bg-white dark:bg-[#111216] border border-slate-200 dark:border-zinc-800 rounded-xl p-5 space-y-4">
          <div>
            <h3 className="text-sm font-bold text-[#1b2b48] dark:text-white">Pending Loading Ageing</h3>
            <p className="text-xs text-slate-500 dark:text-zinc-400">Outstanding portal PO QTL by order age</p>
          </div>
          <div className="h-52 w-full min-w-0">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={poOperations.ageingBuckets}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} strokeOpacity={0.25} />
                <XAxis dataKey="label" tick={{ fontSize: 10, fill: '#64748b' }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 10, fill: '#64748b' }} axisLine={false} tickLine={false} />
                <Tooltip formatter={(v: any) => [`${formatQtlValue(Number(v))} QTL`, 'Pending QTL']} />
                <Bar dataKey="qty" fill="#1b2b48" radius={[4, 4, 0, 0]} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <div className="grid grid-cols-2 gap-2 text-xs">
            {poOperations.ageingBuckets.map(b => (
              <div key={b.label} className="p-2.5 rounded-lg bg-slate-50 dark:bg-zinc-900 border border-slate-200/70 dark:border-zinc-800 flex justify-between">
                <span>{b.label} ({b.count})</span>
                <strong className="tabular-nums">{formatQtlValue(b.qty)} QTL</strong>
              </div>
            ))}
          </div>
        </div>

        <div className="lg:col-span-7 bg-white dark:bg-[#111216] border border-slate-200 dark:border-zinc-800 rounded-xl p-5 space-y-3">
          <div>
            <h3 className="text-sm font-bold text-[#1b2b48] dark:text-white">Supplier Loading Performance (Portal POs)</h3>
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              Verified fulfilment only across explicitly linked portal POs
            </p>
          </div>
          <div className="overflow-x-auto max-h-72">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 bg-white dark:bg-[#111216]">
                <tr className="border-b border-slate-200 dark:border-zinc-800 text-[11px] font-semibold uppercase text-slate-500 dark:text-zinc-400">
                  <th className="py-2 pr-3">Supplier</th>
                  <th className="py-2 pr-3 text-right">POs</th>
                  <th className="py-2 pr-3 text-right">PO QTL</th>
                  <th className="py-2 pr-3 text-right">Arrived QTL</th>
                  <th className="py-2 pr-3 text-right">Pending QTL</th>
                  <th className="py-2 text-right">Completion</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/80">
                {poOperations.supplierAllocation.map(s => (
                  <tr key={s.supplier}>
                    <td className="py-2 pr-3 font-semibold text-[#1b2b48] dark:text-white max-w-[180px] truncate">{s.supplier}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{s.poCount}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{formatQtlValue(s.poQtl)}</td>
                    <td className="py-2 pr-3 text-right tabular-nums text-emerald-700 dark:text-emerald-400">{formatQtlValue(s.arrivalQtl)}</td>
                    <td className="py-2 pr-3 text-right tabular-nums text-[#a8203e] dark:text-rose-400 font-semibold">{formatQtlValue(s.pendingQtl)}</td>
                    <td className="py-2 text-right tabular-nums font-semibold">{s.completionPct.toFixed(0)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Buyers with Outstanding Orders + Portal PO Register */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-4 bg-white dark:bg-[#111216] border border-slate-200 dark:border-zinc-800 rounded-xl p-5 space-y-3">
          <h3 className="text-sm font-bold text-[#1b2b48] dark:text-white">Buyers With Outstanding POs</h3>
          <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-zinc-800 text-xs">
            {poOperations.buyersWithOutstanding.length === 0 ? (
              <p className="text-slate-500 py-4">No buyers with pending portal loadings.</p>
            ) : (
              poOperations.buyersWithOutstanding.map(b => (
                <div key={b.buyer} className="py-2 flex items-center justify-between">
                  <div className="min-w-0 pr-2">
                    <div className="font-semibold text-[#1b2b48] dark:text-white truncate">{b.buyer}</div>
                    <div className="text-[11px] text-slate-500">{b.openPoCount} open PO(s)</div>
                  </div>
                  <span className="font-bold tabular-nums text-[#a8203e] dark:text-rose-400 shrink-0">
                    {formatQtlValue(b.pendingQtl)} QTL
                  </span>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="lg:col-span-8 bg-white dark:bg-[#111216] border border-slate-200 dark:border-zinc-800 rounded-xl p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-[#1b2b48] dark:text-white">Portal Purchase Orders ({visibleOrders.length})</h3>
            <div className="relative w-56">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={tableSearch}
                onChange={e => setTableSearch(e.target.value)}
                placeholder="Search PO, buyer, bill..."
                className="w-full pl-8 pr-3 py-1 rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 text-xs"
              />
            </div>
          </div>
          <div className="overflow-x-auto max-h-72">
            <table className="w-full text-left border-collapse text-[11px]">
              <thead className="sticky top-0 bg-white dark:bg-[#111216]">
                <tr className="border-b border-slate-200 dark:border-zinc-800 font-semibold uppercase text-slate-500 dark:text-zinc-400">
                  <th className="p-2">PO Number</th>
                  <th className="p-2">Date</th>
                  <th className="p-2">Buyer</th>
                  <th className="p-2">Supplier</th>
                  <th className="p-2">Variety</th>
                  <th className="p-2 text-right">PO QTL</th>
                  <th className="p-2 text-right">Arrived</th>
                  <th className="p-2 text-right">Pending</th>
                  <th className="p-2">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-zinc-800">
                {visibleOrders.slice(0, 60).map(po => (
                  <tr key={po.id} className="hover:bg-slate-50 dark:hover:bg-zinc-900/50">
                    <td className="p-2 font-semibold text-[#1b2b48] dark:text-white whitespace-nowrap">{po.poNumber}</td>
                    <td className="p-2 whitespace-nowrap tabular-nums">{po.date}</td>
                    <td className="p-2 truncate max-w-[125px]">{po.buyer}</td>
                    <td className="p-2 truncate max-w-[125px]">{po.supplier}</td>
                    <td className="p-2 truncate max-w-[85px]">{po.variety}</td>
                    <td className="p-2 text-right tabular-nums">{formatQtlValue(po.poQtl)}</td>
                    <td className="p-2 text-right tabular-nums text-emerald-700 dark:text-emerald-400">{formatQtlValue(po.arrivalQtl)}</td>
                    <td className="p-2 text-right tabular-nums text-[#a8203e] dark:text-rose-400 font-semibold">{formatQtlValue(po.pendingQtl)}</td>
                    <td className="p-2 whitespace-nowrap">{po.status}{po.billNo ? ` (#${po.billNo})` : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
};
