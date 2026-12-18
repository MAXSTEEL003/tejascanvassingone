import { normalizeDate } from '../utils/dateUtils';
import { dateKeyToUtcMidnightMs, formatDateKeyIST } from '../utils/orderChronology';
import type { DatePreset } from './types';

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/**
 * Parses numeric fields safely, stripping currency/comma artifacts.
 */
export function toFiniteNumber(val: unknown): number {
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  if (val === null || val === undefined) return 0;
  const cleaned = String(val).replace(/[₹,\s]/g, '').trim();
  if (!cleaned || /^=/.test(cleaned)) return 0;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : 0;
}

/**
 * Normalizes whitespace and trims entity names while preserving readable casing.
 */
export function normalizeEntityName(raw: unknown, fallback: string): string {
  const cleaned = String(raw ?? '').replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.toUpperCase() : fallback;
}

/**
 * Normalizes area / location names safely without fabricating a specific yard block.
 */
export function normalizeAreaName(raw: unknown): string {
  const cleaned = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'Unspecified';
  return cleaned.toUpperCase();
}

/**
 * Normalizes rice variety labels (preserving JSR, RNR, HMT, SONA, BPT, K.K, etc.)
 * without restricting to a hardcoded enum.
 */
export function normalizeVarietyName(raw: unknown): string {
  const rawStr = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!rawStr) return 'UNSPECIFIED';
  const upper = rawStr.toUpperCase();
  const compact = upper.replace(/[^A-Z0-9]/g, '');

  if (compact === 'KK' || upper === 'K.K' || upper.includes('KESHAR KALI') || upper.includes('KESARKALI')) {
    return 'KESHAR KALI (K.K)';
  }
  if (compact === 'HMTST' || upper === 'HMT STEAM') return 'HMT ST';
  if (compact === 'HMTRAW' || upper === 'HMT') return upper === 'HMT' ? 'HMT' : upper;
  if (upper === 'SONA MASOORI' || compact === 'SONA') return 'SONA';
  if (compact === 'BPT' || upper.includes('BPT')) return upper === 'BPT' ? 'BPT' : upper;
  if (compact === 'RNR' || upper.startsWith('RNR ')) return upper;
  if (compact === 'JSR' || upper.startsWith('JSR ')) return upper;
  return upper;
}

/**
 * Converts a raw date value to canonical YYYY-MM-DD and UTC midnight timestamp.
 * Returns empty date + 0 timestamp if invalid — never fabricates today's date.
 */
export function parseCanonicalDate(raw: unknown): {
  iso: string;
  timestamp: number;
  monthKey: string;
  monthLabel: string;
  hasValidDate: boolean;
} {
  const iso = normalizeDate(raw);
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
    return {
      iso: '',
      timestamp: 0,
      monthKey: 'UNSPECIFIED',
      monthLabel: 'Unspecified Date',
      hasValidDate: false,
    };
  }
  const [y, m, d] = iso.split('-').map(Number);
  const ts = Date.UTC(y, m - 1, d);
  const monthKey = `${y}-${String(m).padStart(2, '0')}`;
  const monthLabel = `${MONTH_SHORT[m - 1] || String(m)} ${y}`;
  return { iso, timestamp: ts, monthKey, monthLabel, hasValidDate: true };
}

/**
 * Builds UTC day boundaries for global date presets relative to a reference date.
 */
export function resolveDatePresetBounds(
  preset: DatePreset,
  customStart: string,
  customEnd: string,
  referenceNow: Date = new Date()
): { startMs: number | null; endMs: number | null; label: string } {
  const todayKeyIST = formatDateKeyIST(referenceNow);
  const [ty, tm] = todayKeyIST.split('-').map(Number);
  const todayUtc = dateKeyToUtcMidnightMs(todayKeyIST) || Date.UTC(referenceNow.getFullYear(), referenceNow.getMonth(), referenceNow.getDate());
  const dayMs = 86400000;

  switch (preset) {
    case 'today':
      return {
        startMs: todayUtc,
        endMs: todayUtc + dayMs - 1,
        label: 'Today',
      };
    case 'yesterday':
      return {
        startMs: todayUtc - dayMs,
        endMs: todayUtc - 1,
        label: 'Yesterday',
      };
    case 'last7':
      return {
        startMs: todayUtc - 6 * dayMs,
        endMs: todayUtc + dayMs - 1,
        label: 'Last 7 Days',
      };
    case 'last30':
      return {
        startMs: todayUtc - 29 * dayMs,
        endMs: todayUtc + dayMs - 1,
        label: 'Last 30 Days',
      };
    case 'thisMonth': {
      const start = Date.UTC(ty, tm - 1, 1);
      return {
        startMs: start,
        endMs: todayUtc + dayMs - 1,
        label: `${MONTH_SHORT[tm - 1]} ${ty} (MTD)`,
      };
    }
    case 'lastMonth': {
      const prevYear = tm === 1 ? ty - 1 : ty;
      const prevMonthIdx = tm === 1 ? 11 : tm - 2;
      const start = Date.UTC(prevYear, prevMonthIdx, 1);
      const end = Date.UTC(ty, tm - 1, 1) - 1;
      return {
        startMs: start,
        endMs: end,
        label: `${MONTH_SHORT[prevMonthIdx]} ${prevYear}`,
      };
    }
    case 'custom': {
      const s = customStart ? parseCanonicalDate(customStart) : null;
      const e = customEnd ? parseCanonicalDate(customEnd) : null;
      const startMs = s?.hasValidDate ? s.timestamp : null;
      const endMs = e?.hasValidDate ? e.timestamp + dayMs - 1 : null;
      const label =
        startMs && endMs
          ? `${customStart} to ${customEnd}`
          : startMs
            ? `From ${customStart}`
            : endMs
              ? `Through ${customEnd}`
              : 'Custom Range';
      return { startMs, endMs, label };
    }
    case 'all':
    default:
      return { startMs: null, endMs: null, label: 'All Recorded Periods' };
  }
}

/**
 * Formats INR values cleanly in Indian numbering system without throwing on NaN.
 */
export function formatCurrencyINR(value: number | null | undefined, showDecimals = false): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `₹${new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: showDecimals ? 2 : 0,
    maximumFractionDigits: showDecimals ? 2 : 0,
  }).format(value)}`;
}

/**
 * Compact INR helper (Cr / L / K) for KPI cards and chart axes.
 */
export function formatCompactINR(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs >= 1e7) return `${sign}₹${(abs / 1e7).toFixed(2)} Cr`;
  if (abs >= 1e5) return `${sign}₹${(abs / 1e5).toFixed(2)} L`;
  return formatCurrencyINR(value, false);
}

/**
 * Formats Quintal volume cleanly.
 */
export function formatQtlValue(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: value % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(value);
}

/**
 * Weighted average rate = SUM(qty * rate) / SUM(qty), computed strictly over records
 * where both qty > 0 and rate > 0.
 */
export function computeWeightedRate(records: Array<{ qty: number; rate: number }>): number | null {
  let weightedSum = 0;
  let totalValidQty = 0;
  for (const r of records) {
    if (r.qty > 0 && r.rate > 0) {
      weightedSum += r.qty * r.rate;
      totalValidQty += r.qty;
    }
  }
  return totalValidQty > 0 ? weightedSum / totalValidQty : null;
}

/**
 * Resolves numeric credit term days when an explicit integer is stored (ignoring status words).
 */
export function parseCreditDays(rawNoOfDays: unknown): number | null {
  const str = String(rawNoOfDays ?? '').trim();
  if (!str) return null;
  if (/^(cleared|clear|paid|pending|not cleared|unpaid)$/i.test(str)) return null;
  const match = str.match(/^(\d{1,3})\s*(?:days?)?$/i);
  if (!match) return null;
  const parsed = parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}
