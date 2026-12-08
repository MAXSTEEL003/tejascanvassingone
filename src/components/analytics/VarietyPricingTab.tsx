import React, { useMemo } from 'react';
import {
  BarChart,
  Bar,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  Legend,
} from 'recharts';
import type { VarietyMetric } from '../../analytics/types';
import { formatCompactINR, formatCurrencyINR, formatQtlValue } from '../../analytics/normalizers';

interface VarietyPricingTabProps {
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
  selectedVariety: string | null;
  onSelectVariety: (variety: string | null) => void;
}

const LINE_COLORS = ['#1b2b48', '#a8203e', '#2563eb', '#0d9488', '#d97706'];

export const VarietyPricingTab: React.FC<VarietyPricingTabProps> = ({
  varieties,
  varietyMonthlyTrends,
  supplierVarietyMatrix,
  selectedVariety,
  onSelectVariety,
}) => {
  const topVarieties = varieties.slice(0, 5).map(v => v.variety);
  const activeVariety = selectedVariety || varieties[0]?.variety || null;

  const supplierComparisons = useMemo(() => {
    if (!activeVariety) return supplierVarietyMatrix.slice(0, 20);
    return supplierVarietyMatrix.filter(r => r.variety === activeVariety);
  }, [supplierVarietyMatrix, activeVariety]);

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Volume by Variety Bar Chart */}
        <div className="lg:col-span-5 bg-white dark:bg-[#111216] border border-slate-200 dark:border-zinc-800 rounded-xl p-5 space-y-3">
          <div>
            <h3 className="text-sm font-bold text-[#1b2b48] dark:text-white">Volume by Rice Variety (QTL)</h3>
            <p className="text-xs text-slate-500 dark:text-zinc-400">Generated dynamically from normalized arrival records</p>
          </div>
          <div className="h-64 w-full min-w-0">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={varieties.slice(0, 10)} layout="vertical" margin={{ left: 10, right: 16 }}>
                <CartesianGrid strokeDasharray="3 3" horizontal={false} strokeOpacity={0.25} />
                <XAxis type="number" tick={{ fontSize: 10, fill: '#64748b' }} axisLine={false} tickLine={false} />
                <YAxis type="category" dataKey="variety" width={115} tick={{ fontSize: 10, fill: '#64748b' }} axisLine={false} tickLine={false} />
                <Tooltip formatter={(v: any) => [`${formatQtlValue(Number(v))} QTL`, 'Volume']} />
                <Bar
                  dataKey="qty"
                  fill="#1b2b48"
                  radius={[0, 4, 4, 0]}
                  className="cursor-pointer"
                  isAnimationActive={false}
                  onClick={(data: any) => data?.variety && onSelectVariety(data.variety)}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Monthly Price Movement Line Chart */}
        <div className="lg:col-span-7 bg-white dark:bg-[#111216] border border-slate-200 dark:border-zinc-800 rounded-xl p-5 space-y-3">
          <div>
            <h3 className="text-sm font-bold text-[#1b2b48] dark:text-white">Monthly Weighted Price Movement (₹/QTL)</h3>
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              Weighted by quantity per variety: SUM(Quantity &times; Rate) / SUM(Quantity)
            </p>
          </div>
          <div className="h-64 w-full min-w-0">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={varietyMonthlyTrends}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} strokeOpacity={0.25} />
                <XAxis dataKey="monthLabel" tick={{ fontSize: 10, fill: '#64748b' }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 10, fill: '#64748b' }} axisLine={false} tickLine={false} domain={['auto', 'auto']} />
                <Tooltip formatter={(v: any) => [v !== null ? `${formatCurrencyINR(Number(v))}/QTL` : '—', 'Weighted Rate']} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                {topVarieties.map((v, idx) => (
                  <Line
                    key={v}
                    type="monotone"
                    dataKey={v}
                    stroke={LINE_COLORS[idx % LINE_COLORS.length]}
                    strokeWidth={2}
                    dot={{ r: 3 }}
                    connectNulls
                    isAnimationActive={false}
                  />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Variety Comparison Table */}
      <div className="bg-white dark:bg-[#111216] border border-slate-200 dark:border-zinc-800 rounded-xl p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-[#1b2b48] dark:text-white">Rice Variety Comparison</h3>
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              Click any variety row to inspect supplier pricing below. Records with invalid rates are excluded from price calculations only.
            </p>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-zinc-800 text-[11px] font-semibold uppercase text-slate-500 dark:text-zinc-400">
                <th className="py-2 pr-3">Variety</th>
                <th className="py-2 pr-3 text-right">Total QTL</th>
                <th className="py-2 pr-3 text-right">Share %</th>
                <th className="py-2 pr-3 text-right">Weighted Rate/QTL</th>
                <th className="py-2 pr-3 text-right">Min Rate</th>
                <th className="py-2 pr-3 text-right">Max Rate</th>
                <th className="py-2 pr-3 text-right">Trade Value</th>
                <th className="py-2 pr-3 text-right">Buyers</th>
                <th className="py-2 text-right">Suppliers</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/80">
              {varieties.map(v => {
                const isActive = activeVariety === v.variety;
                return (
                  <tr
                    key={v.variety}
                    onClick={() => onSelectVariety(v.variety)}
                    className={
                      isActive
                        ? 'bg-slate-100 dark:bg-zinc-800/80 cursor-pointer'
                        : 'hover:bg-slate-50 dark:hover:bg-zinc-900/50 cursor-pointer'
                    }
                  >
                    <td className="py-2.5 pr-3 font-semibold text-[#1b2b48] dark:text-white">{v.variety}</td>
                    <td className="py-2.5 pr-3 text-right font-semibold tabular-nums">{formatQtlValue(v.qty)}</td>
                    <td className="py-2.5 pr-3 text-right tabular-nums text-slate-600 dark:text-zinc-300">{v.pctOfVolume.toFixed(1)}%</td>
                    <td className="py-2.5 pr-3 text-right font-semibold tabular-nums text-[#1b2b48] dark:text-white">
                      {v.weightedAvgRate !== null ? formatCurrencyINR(Math.round(v.weightedAvgRate)) : '—'}
                    </td>
                    <td className="py-2.5 pr-3 text-right tabular-nums text-slate-600 dark:text-zinc-300">
                      {v.minRate !== null ? formatCurrencyINR(v.minRate) : '—'}
                    </td>
                    <td className="py-2.5 pr-3 text-right tabular-nums text-slate-600 dark:text-zinc-300">
                      {v.maxRate !== null ? formatCurrencyINR(v.maxRate) : '—'}
                    </td>
                    <td className="py-2.5 pr-3 text-right tabular-nums">{formatCompactINR(v.tradeValue)}</td>
                    <td className="py-2.5 pr-3 text-right tabular-nums">{v.buyerCount}</td>
                    <td className="py-2.5 text-right tabular-nums">{v.supplierCount}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Supplier Price Comparison for Selected Variety */}
      <div className="bg-white dark:bg-[#111216] border border-slate-200 dark:border-zinc-800 rounded-xl p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-[#1b2b48] dark:text-white">
              Supplier Price Comparison {activeVariety ? `— ${activeVariety}` : ''}
            </h3>
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              Rate bands across suppliers for the selected variety
            </p>
          </div>
          {selectedVariety && (
            <button
              type="button"
              onClick={() => onSelectVariety(null)}
              className="text-xs font-semibold text-[#a8203e] dark:text-rose-400 hover:underline cursor-pointer"
            >
              Show top variety default
            </button>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-zinc-800 text-[11px] font-semibold uppercase text-slate-500 dark:text-zinc-400">
                <th className="py-2 pr-3">Supplier / Miller</th>
                <th className="py-2 pr-3">Variety</th>
                <th className="py-2 pr-3 text-right">Volume (QTL)</th>
                <th className="py-2 pr-3 text-right">Weighted Rate</th>
                <th className="py-2 pr-3 text-right">Min Rate</th>
                <th className="py-2 pr-3 text-right">Max Rate</th>
                <th className="py-2 text-right">Bills</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/80">
              {supplierComparisons.map(row => (
                <tr key={`${row.variety}-${row.supplierName}`}>
                  <td className="py-2.5 pr-3 font-semibold text-[#1b2b48] dark:text-white">{row.supplierName}</td>
                  <td className="py-2.5 pr-3 text-slate-600 dark:text-zinc-300">{row.variety}</td>
                  <td className="py-2.5 pr-3 text-right tabular-nums font-medium">{formatQtlValue(row.qty)}</td>
                  <td className="py-2.5 pr-3 text-right tabular-nums font-bold text-[#1b2b48] dark:text-white">
                    {row.weightedAvgRate !== null ? formatCurrencyINR(Math.round(row.weightedAvgRate)) : '—'}
                  </td>
                  <td className="py-2.5 pr-3 text-right tabular-nums text-slate-600 dark:text-zinc-300">
                    {row.minRate !== null ? formatCurrencyINR(row.minRate) : '—'}
                  </td>
                  <td className="py-2.5 pr-3 text-right tabular-nums text-slate-600 dark:text-zinc-300">
                    {row.maxRate !== null ? formatCurrencyINR(row.maxRate) : '—'}
                  </td>
                  <td className="py-2.5 text-right tabular-nums">{row.count}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
