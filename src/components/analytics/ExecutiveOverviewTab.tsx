import React from 'react';
import {
  AreaChart,
  Area,
  BarChart,
  Bar,
  CartesianGrid,
  Cell,
  PieChart,
  Pie,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ArrowRight, Banknote, Coins, Package, Scale, Users } from 'lucide-react';
import type { AnalyticsSnapshot, AnalyticsTabId } from '../../analytics/types';
import { formatCompactINR, formatCurrencyINR, formatQtlValue } from '../../analytics/normalizers';

interface ExecutiveOverviewTabProps {
  snapshot: AnalyticsSnapshot;
  onNavigateTab: (tab: AnalyticsTabId) => void;
  onSelectBuyer: (buyerName: string) => void;
  onSelectSupplier: (supplierName: string) => void;
  onSelectVariety: (variety: string) => void;
}

const CHART_PALETTE = ['#1b2b48', '#a8203e', '#2563eb', '#0d9488', '#d97706', '#64748b'];

export const ExecutiveOverviewTab: React.FC<ExecutiveOverviewTabProps> = ({
  snapshot,
  onNavigateTab,
  onSelectBuyer,
  onSelectSupplier,
  onSelectVariety,
}) => {
  const { executive, monthlyPerformance, varieties, top5BuyersByQtl, top5SuppliersByQtl, payments } = snapshot;

  const paymentSummarySlices = [
    { name: 'Cleared', value: payments.clearedAmount, count: payments.clearedCount, color: '#059669' },
    { name: 'Pending (<=45d)', value: payments.pendingAmount, count: payments.pendingCount, color: '#d97706' },
    { name: 'Overdue (>45d)', value: payments.overdueAmount, count: payments.overdueCount, color: '#a8203e' },
  ].filter(s => s.value > 0 || s.count > 0);

  return (
    <div className="space-y-5">
      {/* Primary 4 KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-[#111216] border border-slate-200 dark:border-zinc-800 rounded-xl p-4 space-y-2">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-500 dark:text-zinc-400">
            <span>Actual Trade Value</span>
            <Banknote className="w-4 h-4 text-[#1b2b48] dark:text-slate-300" />
          </div>
          <div className="text-2xl font-bold text-[#1b2b48] dark:text-white tabular-nums">
            {formatCurrencyINR(executive.actualTradeValue)}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-zinc-400 flex items-center justify-between">
            <span>From Arrival Entries</span>
            {executive.momValueGrowthPct !== null ? (
              <span className={executive.momValueGrowthPct >= 0 ? 'font-semibold text-emerald-700 dark:text-emerald-400' : 'font-semibold text-[#a8203e] dark:text-rose-400'}>
                {executive.momValueGrowthPct >= 0 ? '+' : ''}{executive.momValueGrowthPct.toFixed(1)}% MoM
              </span>
            ) : (
              <span>{executive.transactionCount} bills</span>
            )}
          </div>
        </div>

        <div className="bg-white dark:bg-[#111216] border border-slate-200 dark:border-zinc-800 rounded-xl p-4 space-y-2">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-500 dark:text-zinc-400">
            <span>Actual Rice Volume</span>
            <Package className="w-4 h-4 text-[#1b2b48] dark:text-slate-300" />
          </div>
          <div className="text-2xl font-bold text-[#1b2b48] dark:text-white tabular-nums">
            {formatQtlValue(executive.actualRiceVolumeQtl)} <span className="text-sm font-medium text-slate-500">QTL</span>
          </div>
          <div className="text-[11px] text-slate-500 dark:text-zinc-400 flex items-center justify-between">
            <span>Arrival dispatches (all origins)</span>
            {executive.momVolumeGrowthPct !== null && (
              <span className={executive.momVolumeGrowthPct >= 0 ? 'font-semibold text-emerald-700 dark:text-emerald-400' : 'font-semibold text-[#a8203e] dark:text-rose-400'}>
                {executive.momVolumeGrowthPct >= 0 ? '+' : ''}{executive.momVolumeGrowthPct.toFixed(1)}% MoM
              </span>
            )}
          </div>
        </div>

        <div className="bg-white dark:bg-[#111216] border border-slate-200 dark:border-zinc-800 rounded-xl p-4 space-y-2">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-500 dark:text-zinc-400">
            <span>Brokerage Income</span>
            <Coins className="w-4 h-4 text-[#a8203e] dark:text-rose-400" />
          </div>
          <div className="text-2xl font-bold text-[#1b2b48] dark:text-white tabular-nums">
            {executive.hasVerifiedBrokerage ? formatCurrencyINR(executive.brokerageEarned) : 'Not configured'}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-zinc-400">
            {executive.hasVerifiedBrokerage
              ? `Collected: ${formatCompactINR(executive.brokerageCollected)} • Pending: ${formatCompactINR(executive.brokerageOutstanding)}`
              : 'Verified commission entries unavailable (no estimates shown)'}
          </div>
        </div>

        <div className="bg-white dark:bg-[#111216] border border-slate-200 dark:border-zinc-800 rounded-xl p-4 space-y-2">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-500 dark:text-zinc-400">
            <span>Outstanding Payments</span>
            <Scale className="w-4 h-4 text-[#a8203e] dark:text-rose-400" />
          </div>
          <div className="text-2xl font-bold text-[#a8203e] dark:text-rose-400 tabular-nums">
            {formatCurrencyINR(executive.outstandingPayments)}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-zinc-400 flex items-center justify-between">
            <span>{payments.pendingCount + payments.overdueCount} unsettled arrival bills</span>
            <button
              type="button"
              onClick={() => onNavigateTab('payments')}
              className="font-semibold text-[#1b2b48] dark:text-slate-200 hover:underline cursor-pointer"
            >
              Details &rarr;
            </button>
          </div>
        </div>
      </div>

      {/* Secondary Indicators Bar */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 bg-white dark:bg-[#111216] border border-slate-200 dark:border-zinc-800 rounded-xl px-4 py-3 text-xs">
        <div>
          <span className="text-slate-500 dark:text-zinc-400 block">Active Buyers</span>
          <strong className="text-sm text-[#1b2b48] dark:text-white tabular-nums">{executive.activeBuyers}</strong>
        </div>
        <div>
          <span className="text-slate-500 dark:text-zinc-400 block">Active Suppliers</span>
          <strong className="text-sm text-[#1b2b48] dark:text-white tabular-nums">{executive.activeSuppliers}</strong>
        </div>
        <div>
          <span className="text-slate-500 dark:text-zinc-400 block">Weighted Avg Rate</span>
          <strong className="text-sm text-[#1b2b48] dark:text-white tabular-nums">
            {executive.weightedAvgRate !== null ? `${formatCurrencyINR(Math.round(executive.weightedAvgRate))} / QTL` : '—'}
          </strong>
        </div>
        <div>
          <span className="text-slate-500 dark:text-zinc-400 block">Arrival Transactions</span>
          <strong className="text-sm text-[#1b2b48] dark:text-white tabular-nums">{executive.transactionCount}</strong>
        </div>
        <div>
          <span className="text-slate-500 dark:text-zinc-400 block">Collection Efficiency</span>
          <strong className="text-sm text-emerald-700 dark:text-emerald-400 tabular-nums">
            {executive.collectionEfficiencyPct !== null ? `${executive.collectionEfficiencyPct.toFixed(1)}%` : '—'}
          </strong>
        </div>
      </div>

      {/* Main Charts Row */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Monthly Trade Performance */}
        <div className="lg:col-span-8 bg-white dark:bg-[#111216] border border-slate-200 dark:border-zinc-800 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-[#1b2b48] dark:text-white">Monthly Trade Performance</h3>
              <p className="text-xs text-slate-500 dark:text-zinc-400">
                Monthly arrival volume (QTL) and trade value ({executive.momPeriodLabel})
              </p>
            </div>
            <div className="flex items-center gap-3 text-[11px] font-medium text-slate-600 dark:text-zinc-300">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-[#1b2b48] dark:bg-blue-500" />
                Trade Value (INR)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-[#a8203e] dark:bg-rose-500" />
                Volume (QTL)
              </span>
            </div>
          </div>

          <div className="h-72 w-full min-w-0">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={monthlyPerformance}>
                <defs>
                  <linearGradient id="execTradeGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#1b2b48" stopOpacity={0.22} />
                    <stop offset="95%" stopColor="#1b2b48" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" strokeOpacity={0.35} />
                <XAxis dataKey="monthLabel" tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
                <YAxis
                  yAxisId="val"
                  tick={{ fontSize: 11, fill: '#64748b' }}
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={v => formatCompactINR(Number(v))}
                />
                <YAxis
                  yAxisId="qty"
                  orientation="right"
                  tick={{ fontSize: 11, fill: '#64748b' }}
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={v => `${formatQtlValue(Number(v))}`}
                />
                <Tooltip
                  content={({ active, payload, label }) => {
                    if (!active || !payload?.length) return null;
                    const row = payload[0].payload;
                    return (
                      <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 rounded-lg p-3 shadow-md text-xs space-y-1">
                        <div className="font-bold text-[#1b2b48] dark:text-white">
                          {label} {row.isCurrentMonth ? '(MTD — Incomplete Month)' : ''}
                        </div>
                        <div className="text-slate-600 dark:text-zinc-300">Trade Value: <strong>{formatCurrencyINR(row.tradeValue)}</strong></div>
                        <div className="text-slate-600 dark:text-zinc-300">Volume: <strong>{formatQtlValue(row.qty)} QTL</strong></div>
                        <div className="text-slate-600 dark:text-zinc-300">Bills: <strong>{row.transactionCount}</strong></div>
                        {row.momValuePct !== null && (
                          <div className={row.momValuePct >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-[#a8203e] dark:text-rose-400'}>
                            MoM Change: {row.momValuePct >= 0 ? '+' : ''}{row.momValuePct.toFixed(1)}% value
                          </div>
                        )}
                      </div>
                    );
                  }}
                />
                <Area yAxisId="val" type="monotone" dataKey="tradeValue" stroke="#1b2b48" strokeWidth={2.5} fill="url(#execTradeGrad)" isAnimationActive={false} />
                <Area yAxisId="qty" type="monotone" dataKey="qty" stroke="#a8203e" strokeWidth={2} fillOpacity={0} isAnimationActive={false} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Rice Variety Distribution */}
        <div className="lg:col-span-4 bg-white dark:bg-[#111216] border border-slate-200 dark:border-zinc-800 rounded-xl p-5 flex flex-col justify-between space-y-4">
          <div>
            <h3 className="text-sm font-bold text-[#1b2b48] dark:text-white">Rice Variety Distribution</h3>
            <p className="text-xs text-slate-500 dark:text-zinc-400">Dynamic share by normalized arrival QTL</p>
          </div>

          <div className="h-44 w-full min-w-0">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={varieties.slice(0, 6)}
                  dataKey="qty"
                  nameKey="variety"
                  innerRadius={44}
                  outerRadius={68}
                  paddingAngle={2}
                  isAnimationActive={false}
                >
                  {varieties.slice(0, 6).map((v, idx) => (
                    <Cell
                      key={v.variety}
                      fill={CHART_PALETTE[idx % CHART_PALETTE.length]}
                      className="cursor-pointer"
                      onClick={() => onSelectVariety(v.variety)}
                    />
                  ))}
                </Pie>
                <Tooltip
                  formatter={(v: any, _n: any, entry: any) => [
                    `${formatQtlValue(Number(v))} QTL (${entry?.payload?.pctOfVolume?.toFixed(1) || 0}%)`,
                    entry?.payload?.variety,
                  ]}
                />
              </PieChart>
            </ResponsiveContainer>
          </div>

          <div className="space-y-1.5 max-h-48 overflow-y-auto">
            {varieties.slice(0, 6).map((v, idx) => (
              <button
                key={v.variety}
                type="button"
                onClick={() => onSelectVariety(v.variety)}
                className="w-full flex items-center justify-between text-xs px-2 py-1 rounded-md hover:bg-slate-50 dark:hover:bg-zinc-900 cursor-pointer"
              >
                <span className="flex items-center gap-2 truncate text-slate-700 dark:text-zinc-200 font-medium">
                  <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: CHART_PALETTE[idx % CHART_PALETTE.length] }} />
                  <span className="truncate">{v.variety}</span>
                </span>
                <span className="tabular-nums text-slate-600 dark:text-zinc-400 shrink-0">
                  {formatQtlValue(v.qty)} QTL ({v.pctOfVolume.toFixed(1)}%)
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Top 5 Buyers, Top 5 Suppliers & Payment Summary */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-4 bg-white dark:bg-[#111216] border border-slate-200 dark:border-zinc-800 rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-[#1b2b48] dark:text-white flex items-center gap-1.5">
              <Users className="w-4 h-4 text-[#a8203e] dark:text-rose-400" />
              Top 5 Buyers (by QTL)
            </h3>
            <button
              type="button"
              onClick={() => onNavigateTab('buyers')}
              className="text-xs font-semibold text-[#1b2b48] dark:text-slate-300 hover:underline inline-flex items-center gap-1 cursor-pointer"
            >
              View all <ArrowRight className="w-3 h-3" />
            </button>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-zinc-800">
            {top5BuyersByQtl.map((b, i) => (
              <button
                key={b.buyerName}
                type="button"
                onClick={() => onSelectBuyer(b.buyerName)}
                className="w-full py-2.5 flex items-center justify-between text-left hover:bg-slate-50 dark:hover:bg-zinc-900/60 px-1.5 rounded-md cursor-pointer"
              >
                <div className="min-w-0 pr-2">
                  <div className="text-xs font-semibold text-[#1b2b48] dark:text-zinc-100 truncate">
                    {i + 1}. {b.buyerName}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-zinc-400">
                    {b.transactionCount} bills • {formatCompactINR(b.totalTradeValue)}
                  </div>
                </div>
                <span className="text-xs font-bold tabular-nums text-[#1b2b48] dark:text-white shrink-0">
                  {formatQtlValue(b.totalQty)} QTL
                </span>
              </button>
            ))}
          </div>
        </div>

        <div className="lg:col-span-4 bg-white dark:bg-[#111216] border border-slate-200 dark:border-zinc-800 rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-[#1b2b48] dark:text-white">Top 5 Suppliers (by QTL)</h3>
            <button
              type="button"
              onClick={() => onNavigateTab('suppliers')}
              className="text-xs font-semibold text-[#1b2b48] dark:text-slate-300 hover:underline inline-flex items-center gap-1 cursor-pointer"
            >
              View all <ArrowRight className="w-3 h-3" />
            </button>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-zinc-800">
            {top5SuppliersByQtl.map((s, i) => (
              <button
                key={s.supplierName}
                type="button"
                onClick={() => onSelectSupplier(s.supplierName)}
                className="w-full py-2.5 flex items-center justify-between text-left hover:bg-slate-50 dark:hover:bg-zinc-900/60 px-1.5 rounded-md cursor-pointer"
              >
                <div className="min-w-0 pr-2">
                  <div className="text-xs font-semibold text-[#1b2b48] dark:text-zinc-100 truncate">
                    {i + 1}. {s.supplierName}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-zinc-400">
                    {s.buyersServedCount} buyers • {formatCompactINR(s.totalTradeValue)}
                  </div>
                </div>
                <span className="text-xs font-bold tabular-nums text-[#1b2b48] dark:text-white shrink-0">
                  {formatQtlValue(s.totalQty)} QTL
                </span>
              </button>
            ))}
          </div>
        </div>

        <div className="lg:col-span-4 bg-white dark:bg-[#111216] border border-slate-200 dark:border-zinc-800 rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-[#1b2b48] dark:text-white">Payment Summary</h3>
            <button
              type="button"
              onClick={() => onNavigateTab('payments')}
              className="text-xs font-semibold text-[#1b2b48] dark:text-slate-300 hover:underline inline-flex items-center gap-1 cursor-pointer"
            >
              Ageing <ArrowRight className="w-3 h-3" />
            </button>
          </div>

          <div className="h-32 w-full min-w-0">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={paymentSummarySlices} layout="vertical" margin={{ left: 0, right: 16 }}>
                <CartesianGrid strokeDasharray="3 3" horizontal={false} strokeOpacity={0.25} />
                <XAxis type="number" hide />
                <YAxis type="category" dataKey="name" width={100} tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
                <Tooltip formatter={(v: any) => [formatCurrencyINR(Number(v)), 'Amount']} />
                <Bar dataKey="value" radius={[0, 4, 4, 0]} barSize={18} isAnimationActive={false}>
                  {paymentSummarySlices.map(s => (
                    <Cell key={s.name} fill={s.color} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>

          <div className="space-y-1.5 pt-2 border-t border-slate-100 dark:border-zinc-800 text-xs">
            <div className="flex justify-between">
              <span className="text-emerald-700 dark:text-emerald-400 font-medium">Cleared ({payments.clearedCount})</span>
              <span className="font-bold tabular-nums text-[#1b2b48] dark:text-white">{formatCurrencyINR(payments.clearedAmount)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-amber-700 dark:text-amber-400 font-medium">Pending ({payments.pendingCount})</span>
              <span className="font-bold tabular-nums text-[#1b2b48] dark:text-white">{formatCurrencyINR(payments.pendingAmount)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#a8203e] dark:text-rose-400 font-medium">Overdue &gt;45d ({payments.overdueCount})</span>
              <span className="font-bold tabular-nums text-[#a8203e] dark:text-rose-400">{formatCurrencyINR(payments.overdueAmount)}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
