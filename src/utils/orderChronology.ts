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

export type PlacementDaySource =
  | 'officialPlacedAt'
  | 'placedAt'
  | 'date'
  | 'createdAt'
  | 'dateTimestamp'
  | 'subOrderDate'
  | 'ambiguous';

export interface OrderPlacementDayMeta {
  dayKey: string | null; // YYYY-MM-DD in Asia/Kolkata, or null when ambiguous
  isAmbiguous: boolean;
  sourceField: PlacementDaySource;
  timestampMs: number;
}

const IST_OFFSET_MS = 330 * 60 * 1000;
const MONTH_NAMES_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

function isValidCalendarYMD(y: number, m: number, d: number): boolean {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
  if (y < 1900 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function formatYMD(y: number, m: number, d: number): string {
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function excelSerialToDayKey(serial: number): string | null {
  if (!Number.isFinite(serial) || serial <= 1000 || serial > 100000) return null;
  const utcMs = Math.round((serial - 25569) * 86400 * 1000);
  const d = new Date(utcMs);
  if (isNaN(d.getTime())) return null;
  return formatYMD(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

/**
 * Formats a UTC Date or epoch-ms into an Asia/Kolkata calendar date key (`YYYY-MM-DD`).
 */
export function formatDateKeyIST(val: Date | number = new Date()): string {
  const ms = val instanceof Date ? val.getTime() : Number(val);
  if (!Number.isFinite(ms) || ms <= 0) {
    const nowMs = Date.now();
    return formatDateKeyIST(nowMs);
  }
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date(ms));
    const y = parts.find(p => p.type === 'year')?.value;
    const m = parts.find(p => p.type === 'month')?.value;
    const d = parts.find(p => p.type === 'day')?.value;
    if (y && m && d) {
      return `${y}-${m}-${d}`;
    }
  } catch {
    // Fallback to fixed UTC+05:30 offset arithmetic
  }
  const shifted = new Date(ms + IST_OFFSET_MS);
  return formatYMD(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, shifted.getUTCDate());
}

/**
 * Converts a `YYYY-MM-DD` key to `"DD Mon YYYY"` (e.g., `"17 Dec 2026"`).
 */
export function formatDisplayDateIST(dayKey: string): string {
  const m = String(dayKey || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return 'Unspecified Date';
  const year = Number(m[1]);
  const monthIdx = Number(m[2]) - 1;
  const day = Number(m[3]);
  return `${day} ${MONTH_NAMES_SHORT[monthIdx] || m[2]} ${year}`;
}

/**
 * Formats a Date or epoch-ms into legacy PO `DD-Mon-YYYY` in Asia/Kolkata (e.g., `"17-Dec-2026"`).
 */
export function formatLegacyDashDateIST(val: Date | number = new Date()): string {
  const key = formatDateKeyIST(val);
  const m = key.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return 'Unspecified';
  const year = Number(m[1]);
  const monthIdx = Number(m[2]) - 1;
  const day = Number(m[3]);
  return `${day}-${MONTH_NAMES_SHORT[monthIdx] || m[2]}-${year}`;
}

/**
 * Shifts a canonical `YYYY-MM-DD` key by `deltaDays` without local timezone / DST drift.
 */
export function shiftDateKeyDays(dayKey: string, deltaDays: number): string {
  const ms = dateKeyToUtcMidnightMs(dayKey);
  if (!ms) return dayKey;
  const shifted = new Date(ms + deltaDays * 86400 * 1000);
  return formatYMD(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, shifted.getUTCDate());
}

/**
 * Converts a canonical `YYYY-MM-DD` key into UTC midnight epoch ms (`Date.UTC(y, m - 1, d)`).
 */
export function dateKeyToUtcMidnightMs(dayKey: string): number {
  const m = String(dayKey || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return 0;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (!isValidCalendarYMD(y, mo, d)) return 0;
  return Date.UTC(y, mo - 1, d);
}

/**
 * Safely converts an ISO string, number, Date, or Firestore Timestamp-like object
 * into epoch milliseconds (UTC). Returns 0 if invalid or unavailable.
 */
export function toMillisUtc(val: any): number {
  if (val === null || val === undefined || val === '') return 0;
  if (typeof val === 'number') {
    return Number.isFinite(val) && val > 1000000000 ? val : 0;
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
    if (typeof val.toDate === 'function') {
      try {
        const d = val.toDate();
        if (d instanceof Date && !isNaN(d.getTime()) && d.getTime() > 0) return d.getTime();
      } catch {}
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
    if (/^\d{10,13}$/.test(trimmed)) {
      const n = Number(trimmed);
      return trimmed.length === 10 ? n * 1000 : n;
    }
    // Only parse strings containing an explicit time component or full ISO/RFC date;
    // pure calendar dates without time are handled separately as calendar dates.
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
 * Parses an exact timestamp or calendar date string into an Asia/Kolkata `YYYY-MM-DD` key.
 * NEVER fabricates today's date for `'Today'`, `'Invalid Date'`, empty strings, or unknown values.
 */
export function parseCalendarOnlyDayKey(val: any): string | null {
  if (val === null || val === undefined || val === '') return null;

  // 1. Exact timestamps (Date, Firestore Timestamp, ISO datetime strings, epoch ms) -> IST date
  const exactMs = toMillisUtc(val);
  if (exactMs > 0) {
    return formatDateKeyIST(exactMs);
  }

  // 2. Numeric Excel serial (1001..100000)
  if (typeof val === 'number') {
    return excelSerialToDayKey(val);
  }

  if (typeof val === 'object') {
    if ('w' in val && typeof val.w === 'string') {
      const wKey = parseCalendarOnlyDayKey(val.w);
      if (wKey) return wKey;
    }
    if ('v' in val && val.v !== undefined) {
      return parseCalendarOnlyDayKey(val.v);
    }
    return null;
  }

  const str = String(val).trim();
  if (!str) return null;
  const lower = str.toLowerCase();
  if (lower === 'today' || lower === 'yesterday' || lower === 'n/a' || lower === 'invalid date' || lower === '—') {
    return null;
  }

  // String Excel serial
  if (/^\d{4,5}(\.\d+)?$/.test(str)) {
    const sKey = excelSerialToDayKey(parseFloat(str));
    if (sKey) return sKey;
  }

  // YYYY-MM-DD or YYYY/MM/DD or YYYY.MM.DD
  const ymd = str.match(/^(\d{4})[./-](\d{1,2})[./-](\d{1,2})$/);
  if (ymd) {
    const y = Number(ymd[1]);
    const m = Number(ymd[2]);
    const d = Number(ymd[3]);
    if (isValidCalendarYMD(y, m, d)) return formatYMD(y, m, d);
  }

  // DD/MM/YYYY or DD-MM-YYYY or DD.MM.YYYY
  const dmy = str.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/);
  if (dmy) {
    const d = Number(dmy[1]);
    const m = Number(dmy[2]);
    const y = Number(dmy[3]);
    if (isValidCalendarYMD(y, m, d)) return formatYMD(y, m, d);
  }

  // DD-Mon-YYYY / DD Mon YYYY (e.g. "17-Dec-2026" or "17 Dec 2026" or "17 December 2026")
  const mon = str.match(/^(\d{1,2})[-/\s,]+([A-Za-z]+)[-/\s,]+(\d{4})$/);
  if (mon) {
    const d = Number(mon[1]);
    const mStr = mon[2].toLowerCase();
    const y = Number(mon[3]);
    const mIdx = MONTH_NAMES_SHORT.findIndex(mn => mStr.startsWith(mn.toLowerCase()));
    if (mIdx !== -1 && isValidCalendarYMD(y, mIdx + 1, d)) {
      return formatYMD(y, mIdx + 1, d);
    }
  }

  // Mon DD, YYYY (e.g. "Dec 17, 2026")
  const monFirst = str.match(/^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})$/);
  if (monFirst) {
    const mStr = monFirst[1].toLowerCase();
    const d = Number(monFirst[2]);
    const y = Number(monFirst[3]);
    const mIdx = MONTH_NAMES_SHORT.findIndex(mn => mStr.startsWith(mn.toLowerCase()));
    if (mIdx !== -1 && isValidCalendarYMD(y, mIdx + 1, d)) {
      return formatYMD(y, mIdx + 1, d);
    }
  }

  return null;
}

/**
 * Resolves the canonical original placement day in Asia/Kolkata (`YYYY-MM-DD`).
 *
 * CRITICAL INVARIANT:
 * - Only inspects original placement sources: `officialPlacedAt`, `placedAt`, `date`, `createdAt`, `dateTimestamp`
 *   (and child `subOrder.date` ONLY if the parent PO has zero valid placement dates).
 * - NEVER reads `purchaseOrderSentAt`, `whatsappSentAt`, `lastEmailDispatchedAt`, `updatedAt`, `lastModified`, or `lastEditedAt`.
 * - NEVER classifies ambiguous or `'Today'` literal historical records as today's date (`dayKey: null, isAmbiguous: true`).
 */
export function resolveOrderOriginalPlacementDay(order: any, subOrder?: any): OrderPlacementDayMeta {
  if (!order || typeof order !== 'object') {
    return { dayKey: null, isAmbiguous: true, sourceField: 'ambiguous', timestampMs: 0 };
  }

  const candidates: Array<{ source: PlacementDaySource; value: any }> = [
    { source: 'officialPlacedAt', value: order.officialPlacedAt },
    { source: 'placedAt', value: order.placedAt },
    { source: 'date', value: order.date },
    { source: 'createdAt', value: order.createdAt },
    { source: 'dateTimestamp', value: order.dateTimestamp },
  ];

  for (const cand of candidates) {
    if (cand.value === undefined || cand.value === null || cand.value === '') continue;
    const ms = toMillisUtc(cand.value);
    const dayKey = parseCalendarOnlyDayKey(cand.value);
    if (dayKey) {
      return {
        dayKey,
        isAmbiguous: false,
        sourceField: cand.source,
        timestampMs: ms > 0 ? ms : dateKeyToUtcMidnightMs(dayKey),
      };
    }
  }

  if (subOrder && typeof subOrder === 'object' && subOrder.date) {
    const subMs = toMillisUtc(subOrder.date);
    const subKey = parseCalendarOnlyDayKey(subOrder.date);
    if (subKey) {
      return {
        dayKey: subKey,
        isAmbiguous: false,
        sourceField: 'subOrderDate',
        timestampMs: subMs > 0 ? subMs : dateKeyToUtcMidnightMs(subKey),
      };
    }
  }

  return { dayKey: null, isAmbiguous: true, sourceField: 'ambiguous', timestampMs: 0 };
}

/**
 * Returns true strictly when an order's canonical original placement date (Asia/Kolkata)
 * equals the reference today date in Asia/Kolkata. Never matches retry/delivery timestamps or ambiguous records.
 */
export function isOrderPlacedTodayIST(order: any, referenceNow: Date = new Date()): boolean {
  const meta = resolveOrderOriginalPlacementDay(order);
  if (!meta.dayKey || meta.isAmbiguous) return false;
  return meta.dayKey === formatDateKeyIST(referenceNow);
}

/**
 * Resolves the immutable official placement timestamp for a Placed Order.
 *
 * CRITICAL INVARIANT:
 * - Only inspects `officialPlacedAt`, `placedAt`, and `createdAt` (plus non-today `date`/`dateTimestamp` for legacy sort).
 * - NEVER uses `purchaseOrderSentAt`, `updatedAt`, `lastEditedAt`,
 *   `whatsappSentAt`, `lastEmailDispatchedAt`, or ledger repair timestamps.
 * - Never fabricates exact timestamps or `'Today'` for legacy records lacking them.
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

  const legacyCandidates = [order.date, order.placedAt, order.createdAt];
  for (const legacyRaw of legacyCandidates) {
    const dayKey = parseCalendarOnlyDayKey(legacyRaw);
    if (dayKey) {
      const utcMs = dateKeyToUtcMidnightMs(dayKey);
      if (utcMs > 0) {
        return {
          officialPlacedAtIso: null,
          sortTimestampMs: utcMs,
          sourceField: 'legacyDate',
          isLegacyEstimated: true,
        };
      }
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

export type OrderPlacementSortDirection = 'newest' | 'oldest';

/**
 * Sorts Placed Orders permanently by original placement timestamp (`newest` or `oldest`),
 * with deterministic tie-breaking by ID/PO number. Does not mutate the input array.
 */
export function sortOrdersByPlacement<T extends Record<string, any>>(
  orders: readonly T[],
  direction: OrderPlacementSortDirection = 'newest'
): T[] {
  if (!Array.isArray(orders)) return [];
  const dir = direction === 'oldest' ? 1 : -1;
  return [...orders].sort((a, b) => {
    const timeA = getOrderPlacementSortKey(a);
    const timeB = getOrderPlacementSortKey(b);
    if (timeA !== timeB) return (timeA - timeB) * dir;
    const idA = String(a?.id || a?.poNumber || a?.purchaseOrderNo || '').trim();
    const idB = String(b?.id || b?.poNumber || b?.purchaseOrderNo || '').trim();
    return idA.localeCompare(idB) * dir;
  });
}

/**
 * Sorts Placed Orders permanently by original placement timestamp (newest first),
 * with deterministic tie-breaking by ID/PO number descending.
 */
export function sortOrdersNewestPlacementFirst<T extends Record<string, any>>(orders: T[]): T[] {
  return sortOrdersByPlacement(orders, 'newest');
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
