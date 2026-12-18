import React from 'react';
import { AreaChart, Area, XAxis, ResponsiveContainer, Tooltip, CartesianGrid } from 'recharts';
import type { DashboardChartPoint } from '../utils/dashboardOrderMetrics';

export default function OrdersVolumeChart({ data }: { data: DashboardChartPoint[] }) {
  return (
    <ResponsiveContainer width="100%" height="100%" minWidth={100} minHeight={100} initialDimension={{ width: 300, height: 180 }}>
      <AreaChart data={data}>
        <defs>
          <linearGradient id="colorVal" x1="0" y1="0" x2="0" y2="1">
            <stop offset="5%" stopColor="var(--color-primary)" stopOpacity={0.2} />
            <stop offset="95%" stopColor="var(--color-primary)" stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--color-outline-variant)" opacity={0.15} />
        <XAxis dataKey="name" stroke="var(--color-on-surface)" fontSize={10} tickLine={false} opacity={0.6} />
        <Tooltip
          contentStyle={{
            borderRadius: '16px',
            backgroundColor: 'var(--color-surface)',
            border: '1px solid var(--color-outline-variant)',
            boxShadow: '0 20px 40px rgba(0,0,0,0.12)',
            padding: '12px'
          }}
          formatter={(val: any, _name: any, item: any) => {
            const qtl = Number(val || 0).toLocaleString('en-IN', { minimumFractionDigits: 1, maximumFractionDigits: 2 });
            const count = item?.payload?.ordersCount || 0;
            return [
              `${qtl} QTL${count > 0 ? ` (${count} order${count > 1 ? 's' : ''})` : ''}`,
              'Quantity Placed'
            ];
          }}
          labelFormatter={(_label, payload) => {
            if (payload && payload[0] && payload[0].payload?.fullDate) {
              return `${payload[0].payload.name} • ${payload[0].payload.fullDate}`;
            }
            return _label;
          }}
        />
        <Area
          type="monotone"
          dataKey="value"
          stroke="var(--color-primary)"
          strokeWidth={3}
          fillOpacity={1}
          fill="url(#colorVal)"
        />
      </AreaChart>
    </ResponsiveContainer>
  );
}
