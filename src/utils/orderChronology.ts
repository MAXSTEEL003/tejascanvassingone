import { parseOperationalDate } from './orderOperations.js';

export type PlacementTimestampSource =
  | 'officialPlacedAt'
  | 'placedAt'
  | 'createdAt'
  | 'legacyDate'
  | 'unknown';

export interface OrderPlacementTimestampMeta {
  officialPlacedAtIso: string | null;
  sortTimestampMs: number;
  sourceField: PlacementTimestampSource;
  isLegacyEstimated: boolean;
}

/**
 * Safely converts an ISO string, number, Date, or Firestore Timestamp-like object
 * into epoch milliseconds (UTC). Returns 0 if invalid or unavailable.
 */
export function toMillisUtc(val: any): number {
  if (val === null || val === undefined || val === '') return 0;
  if (typeof val === 'number') {
    return Number.isFinite(val) && val > 0 ? val : 0;
  }
  if (val instanceof Date) {
    const t = val.getTime();
    return Number.isFinite(t) && t > 0 ? t : 0;
  }
  if (typeof val === 'object') {
    if (typeof val.toMillis === 'function') {
      const t = val.toMillis();
      return Number.isFinite(t) && t > 0 ? t : 0;
    }
    if (typeof val.seconds === 'number') {
      const nanos = typeof val.nanoseconds === 'number' ? val.nanoseconds : 0;
      return val.seconds * 1000 + Math.floor(nanos / 1_000_000);
    }
    if (typeof val._seconds === 'number') {
      const nanos = typeof val._nanoseconds === 'number' ? val._nanoseconds : 0;
      return val._seconds * 1000 + Math.floor(nanos / 1_000_000);
    }
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return 0;
    // Direct numeric epoch string
    if (/^\d{10,13}$/.test(trimmed)) {
      const n = Number(trimmed);
      return trimmed.length === 10 ? n * 1000 : n;
    }
    // Only parse strings containing an explicit time component or full ISO/RFC date;
    // pure calendar dates without time are handled separately as legacyDate.
    if (trimmed.includes('T') || /\d{2}:\d{2}/.test(trimmed) || trimmed.endsWith('Z')) {
      const parsed = Date.parse(trimmed);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }
  return 0;
}

/**
 * Safely converts an exact timestamp input into a normalized UTC ISO-8601 string.
 */
export function toValidIsoUtc(val: any): string | null {
  const ms = toMillisUtc(val);
  if (!ms || ms <= 0) return null;
  try {
    return new Date(ms).toISOString();
  } catch {
    return null;
  }
}

/**
 * Resolves the immutable official placement timestamp for a Placed Order.
 *
 * CRITICAL INVARIANT:
 * - Only inspects `officialPlacedAt`, `placedAt`, and `createdAt`.
 * - NEVER uses `purchaseOrderSentAt`, `updatedAt`, `lastEditedAt`,
 *   `whatsappSentAt`, `lastEmailDispatchedAt`, or ledger repair timestamps.
 * - Never fabricates exact timestamps for legacy records lacking them.
 */
export function resolveOrderPlacementMeta(order: any): OrderPlacementTimestampMeta {
  if (!order || typeof order !== 'object') {
    return {
      officialPlacedAtIso: null,
      sortTimestampMs: 0,
      sourceField: 'unknown',
      isLegacyEstimated: false,
    };
  }

  const candidateFields: Array<{
    key: 'officialPlacedAt' | 'placedAt' | 'createdAt';
    value: any;
  }> = [
    { key: 'officialPlacedAt', value: order.officialPlacedAt },
    { key: 'placedAt', value: order.placedAt },
    { key: 'createdAt', value: order.createdAt },
  ];

  for (const cand of candidateFields) {
    const iso = toValidIsoUtc(cand.value);
    if (iso) {
      return {
        officialPlacedAtIso: iso,
        sortTimestampMs: Date.parse(iso),
        sourceField: cand.key,
        isLegacyEstimated: false,
      };
    }
  }

  // Fallback ONLY for sorting historical records lacking exact placement timestamps:
  if (typeof order.dateTimestamp === 'number' && Number.isFinite(order.dateTimestamp) && order.dateTimestamp > 0) {
    return {
      officialPlacedAtIso: null,
      sortTimestampMs: order.dateTimestamp,
      sourceField: 'legacyDate',
      isLegacyEstimated: true,
    };
  }

  const legacyDateRaw = order.date || order.placedAt || order.createdAt;
  if (legacyDateRaw) {
    const opDate = parseOperationalDate(legacyDateRaw);
    if (opDate && opDate.timestamp > 0) {
      return {
        officialPlacedAtIso: null,
        sortTimestampMs: opDate.timestamp,
        sourceField: 'legacyDate',
        isLegacyEstimated: true,
      };
    }
    const fallbackMs = Date.parse(String(legacyDateRaw));
    if (Number.isFinite(fallbackMs) && fallbackMs > 0) {
      return {
        officialPlacedAtIso: null,
        sortTimestampMs: fallbackMs,
        sourceField: 'legacyDate',
        isLegacyEstimated: true,
      };
    }
  }

  return {
    officialPlacedAtIso: null,
    sortTimestampMs: 0,
    sourceField: 'unknown',
    isLegacyEstimated: true,
  };
}

export function resolveOfficialPlacedAtIso(order: any): string | null {
  return resolveOrderPlacementMeta(order).officialPlacedAtIso;
}

/**
 * Returns the permanent default sort key (epoch ms) based strictly on original placement time.
 * Resending notifications, updating notification states, editing buyers, or repairing ledgers
 * NEVER changes this sort key.
 */
export function getOrderPlacementSortKey(order: any): number {
  return resolveOrderPlacementMeta(order).sortTimestampMs;
}

/**
 * Sorts Placed Orders permanently by original placement timestamp (newest first),
 * with deterministic tie-breaking by ID/PO number descending.
 */
export function sortOrdersNewestPlacementFirst<T extends Record<string, any>>(orders: T[]): T[] {
  if (!Array.isArray(orders)) return [];
  return [...orders].sort((a, b) => {
    const timeA = getOrderPlacementSortKey(a);
    const timeB = getOrderPlacementSortKey(b);
    if (timeA !== timeB) return timeB - timeA;
    const idA = String(a?.id || a?.poNumber || a?.purchaseOrderNo || '').trim();
    const idB = String(b?.id || b?.poNumber || b?.purchaseOrderNo || '').trim();
    return idB.localeCompare(idA);
  });
}

/**
 * Formats any valid UTC timestamp into Asia/Kolkata (IST) with explicit seconds.
 * Returns `'Unavailable (legacy record)'` if missing — never fabricates a timestamp.
 */
export function formatTimestampISTWithSeconds(
  val: any,
  unavailableLabel = 'Unavailable (legacy record)'
): string {
  if (val === null || val === undefined || val === '') return unavailableLabel;
  let ms = toMillisUtc(val);
  if (!ms && typeof val === 'string') {
    const parsed = Date.parse(val.trim());
    if (Number.isFinite(parsed) && parsed > 0) ms = parsed;
  }
  if (!ms || ms <= 0) return unavailableLabel;

  try {
    const formatter = new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
    });
    return `${formatter.format(new Date(ms))} IST`;
  } catch {
    return `${new Date(ms).toISOString()} UTC`;
  }
}
