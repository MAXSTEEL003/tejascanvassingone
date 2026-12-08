import React from 'react';
import {
  AreaChart,
  Area,
  BarChart,
  Bar,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  Legend,
} from 'recharts';
import { ShieldCheck } from 'lucide-react';
import type { AnalyticsSnapshot } from '../../analytics/types';
import { formatCompactINR, formatCurrencyINR, formatQtlValue } from '../../analytics/normalizers';

interface PaymentsCollectionsTabProps {
  snapshot: AnalyticsSnapshot;
  onSelectBuyer: (buyerName: string) => void;
}

export const PaymentsCollectionsTab: React.FC<PaymentsCollectionsTabProps> = ({
  snapshot,
  onSelectBuyer,
}) => {
  const { payments } = snapshot;

  return (
    <div className="space-y-5">
      <div className="bg-slate-50 dark:bg-zinc-900/60 border border-slate-200 dark:border-zinc-800 rounded-xl px-4 py-2.5 flex items-center gap-2 text-xs text-slate-600 dark:text-zinc-300">
        <ShieldCheck className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" />
        <span>
          Read-only financial monitoring using verified Arrival settlement fields (payment status, cheque amount, cheque no/date, and bank). An arrival alone is never marked cleared without verified settlement details.
        </span>
      </div>

      {/* Financial KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-[#111216] border border-slate-200 dark:border-zinc-800 rounded-xl p-4 space-y-1">
          <span className="text-xs font-semibold text-slate-500 dark:text-zinc-400">Total Outstanding Payments</span>
          <div className="text-2xl font-bold text-[#a8203e] dark:text-rose-400 tabular-nums">
            {formatCurrencyINR(payments.outstandingAmount)}
          </div>
          <p className="text-[11px] text-slate-500 dark:text-zinc-400">
            {payments.pendingCount + payments.overdueCount} unsettled arrival bills
          </p>
        </div>

        <div className="bg-white dark:bg-[#111216] border border-slate-200 dark:border-zinc-800 rounded-xl p-4 space-y-1">
          <span className="text-xs font-semibold text-slate-500 dark:text-zinc-400">Cleared Amount</span>
          <div className="text-2xl font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
            {formatCurrencyINR(payments.clearedAmount)}
          </div>
          <p className="text-[11px] text-slate-500 dark:text-zinc-400">
            {payments.clearedCount} verified cleared bills ({payments.collectionEfficiencyPct !== null ? `${payments.collectionEfficiencyPct.toFixed(1)}%` : '—'})
          </p>
        </div>

        <div className="bg-white dark:bg-[#111216] border border-slate-200 dark:border-zinc-800 rounded-xl p-4 space-y-1">
          <span className="text-xs font-semibold text-slate-500 dark:text-zinc-400">Pending vs Overdue</span>
          <div className="text-lg font-bold text-[#1b2b48] dark:text-white tabular-nums">
            {formatCompactINR(payments.pendingAmount)} / <span className="text-[#a8203e] dark:text-rose-400">{formatCompactINR(payments.overdueAmount)}</span>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-zinc-400">
            {payments.pendingCount} within 45d • {payments.overdueCount} over 45d
          </p>
        </div>

        <div className="bg-white dark:bg-[#111216] border border-slate-200 dark:border-zinc-800 rounded-xl p-4 space-y-1">
          <span className="text-xs font-semibold text-slate-500 dark:text-zinc-400">Avg Days to Payment</span>
          <div className="text-2xl font-bold text-[#1b2b48] dark:text-white tabular-nums">
            {payments.avgDaysToPayment !== null ? `${payments.avgDaysToPayment} days` : 'Data unavailable'}
          </div>
          <p className="text-[11px] text-slate-500 dark:text-zinc-400">
            {payments.verifiedDaysSampleCount > 0
              ? `Based on ${payments.verifiedDaysSampleCount} cleared bills with dates`
              : 'No cleared bills with recorded payment dates'}
          </p>
        </div>
      </div>

      {/* Ageing & Collection Trend */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-5 bg-white dark:bg-[#111216] border border-slate-200 dark:border-zinc-800 rounded-xl p-5 space-y-4">
          <div>
            <h3 className="text-sm font-bold text-[#1b2b48] dark:text-white">Payment Ageing Breakdown</h3>
            <p className="text-xs text-slate-500 dark:text-zinc-400">Unsettled bills grouped by days since arrival date</p>
          </div>
          <div className="h-52 w-full min-w-0">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={payments.ageingBuckets}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} strokeOpacity={0.25} />
                <XAxis dataKey="label" tick={{ fontSize: 10, fill: '#64748b' }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 10, fill: '#64748b' }} axisLine={false} tickLine={false} tickFormatter={v => formatCompactINR(Number(v))} />
                <Tooltip formatter={(v: any) => [formatCurrencyINR(Number(v)), 'Unsettled Value']} />
                <Bar dataKey="amount" fill="#a8203e" radius={[4, 4, 0, 0]} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <div className="grid grid-cols-2 gap-2 text-xs">
            {payments.ageingBuckets.map(b => (
              <div key={b.label} className="p-2.5 rounded-lg bg-slate-50 dark:bg-zinc-900 border border-slate-200/70 dark:border-zinc-800 flex justify-between">
                <span className="font-medium text-slate-600 dark:text-zinc-300">{b.label} ({b.count})</span>
                <strong className="tabular-nums text-[#1b2b48] dark:text-white">{formatCompactINR(b.amount)}</strong>
              </div>
            ))}
          </div>
        </div>

        <div className="lg:col-span-7 bg-white dark:bg-[#111216] border border-slate-200 dark:border-zinc-800 rounded-xl p-5 space-y-4">
          <div>
            <h3 className="text-sm font-bold text-[#1b2b48] dark:text-white">Monthly Collection Trend</h3>
            <p className="text-xs text-slate-500 dark:text-zinc-400">Cleared vs Pending vs Overdue settlement amounts by arrival month</p>
          </div>
          <div className="h-72 w-full min-w-0">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={payments.monthlyCollectionTrend}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} strokeOpacity={0.25} />
                <XAxis dataKey="monthLabel" tick={{ fontSize: 10, fill: '#64748b' }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 10, fill: '#64748b' }} axisLine={false} tickLine={false} tickFormatter={v => formatCompactINR(Number(v))} />
                <Tooltip formatter={(v: any, name: any) => [formatCurrencyINR(Number(v)), String(name)]} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Area type="monotone" dataKey="cleared" name="Cleared" stackId="1" stroke="#059669" fill="#059669" fillOpacity={0.22} isAnimationActive={false} />
                <Area type="monotone" dataKey="pending" name="Pending (<=45d)" stackId="1" stroke="#d97706" fill="#d97706" fillOpacity={0.22} isAnimationActive={false} />
                <Area type="monotone" dataKey="overdue" name="Overdue (>45d)" stackId="1" stroke="#a8203e" fill="#a8203e" fillOpacity={0.28} isAnimationActive={false} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Highest Outstanding Buyers Table */}
      <div className="bg-white dark:bg-[#111216] border border-slate-200 dark:border-zinc-800 rounded-xl p-5 space-y-3">
        <div>
          <h3 className="text-sm font-bold text-[#1b2b48] dark:text-white">Highest Outstanding Buyers</h3>
          <p className="text-xs text-slate-500 dark:text-zinc-400">Click any buyer to inspect their full arrival ledger</p>
        </div>
        {payments.highestOutstandingBuyers.length === 0 ? (
          <p className="text-xs text-slate-500 py-4">No outstanding arrival settlements under the current filter.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-zinc-800 text-[11px] font-semibold uppercase text-slate-500 dark:text-zinc-400">
                  <th className="py-2 pr-3">Buyer</th>
                  <th className="py-2 pr-3 text-right">Total QTL</th>
                  <th className="py-2 pr-3 text-right">Pending (&le;45d)</th>
                  <th className="py-2 pr-3 text-right">Overdue (&gt;45d)</th>
                  <th className="py-2 pr-3 text-right">Total Outstanding</th>
                  <th className="py-2 pr-3 text-right">Cleared</th>
                  <th className="py-2 text-right">Last Transaction</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/80">
                {payments.highestOutstandingBuyers.slice(0, 25).map(b => (
                  <tr
                    key={b.buyerName}
                    onClick={() => onSelectBuyer(b.buyerName)}
                    className="hover:bg-slate-50 dark:hover:bg-zinc-900/50 cursor-pointer"
                  >
                    <td className="py-2.5 pr-3 font-semibold text-[#1b2b48] dark:text-white">{b.buyerName}</td>
                    <td className="py-2.5 pr-3 text-right tabular-nums">{formatQtlValue(b.totalQty)}</td>
                    <td className="py-2.5 pr-3 text-right tabular-nums text-amber-700 dark:text-amber-400">
                      {formatCurrencyINR(b.pendingAmount)}
                    </td>
                    <td className="py-2.5 pr-3 text-right tabular-nums text-[#a8203e] dark:text-rose-400 font-semibold">
                      {formatCurrencyINR(b.overdueAmount)}
                    </td>
                    <td className="py-2.5 pr-3 text-right tabular-nums font-bold text-[#a8203e] dark:text-rose-400">
                      {formatCurrencyINR(b.outstandingAmount)}
                    </td>
                    <td className="py-2.5 pr-3 text-right tabular-nums text-emerald-700 dark:text-emerald-400">
                      {formatCurrencyINR(b.clearedAmount)}
                    </td>
                    <td className="py-2.5 text-right tabular-nums text-slate-500">{b.lastTransactionDate || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
