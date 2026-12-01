/**
 * Canonical Operational Purchase Order Service
 * Reuses existing Purchase Orders ('placed_orders'), Arrival Entries ('arrival_entries'),
 * Buyers ('stakeholders'), Suppliers, and Brands.
 * 
 * Provides unified, single-row-per-PO representation for Ledger and Pending Loadings.
 */

import { getCollectionDocs, deleteCollectionDoc, setCollectionDoc, runPlacedOrderTransaction } from '../lib/firebase';
import { applySubOrderArrivalRevert } from './arrivalOrderMerge';
import { sanitizeSupplierName, getDeletedPlacedOrderIds, getRegisteredSuppliers, getDeletedArrivalIds } from '../lib/utils';

export interface OperationalPO {
  id: string;                // Unique row key
  poNumber: string;          // Purchase Order No (e.g. TC-4398)
  subOrderId?: string;
  date: string;              // Formatted date string (e.g. 30 Sep 2026)
  dateShort: string;         // Short date (e.g. 30 Sep)
  dateGroupKey: string;      // Daily grouping header (e.g. 30 September 2026)
  dateTimestamp: number;     // Milliseconds timestamp for sorting & date filtering
  buyer: string;             // Buyer name (e.g. Tejas Stores)
  supplier: string;          // Supplier/Miller name (e.g. Riddhee Sidhee Rice)
  brand: string;             // Brand name (e.g. Brand A)
  poQtl: number;             // Original Purchase Order quantity
  arrivalQtl: number;        // Actual quantity recorded in Arrival Entry
  rate: number;              // Historical rate attached to this specific PO
  difference: number;        // arrivalQtl - poQtl (Quantity only)
  status: 'Arrived' | 'Pending Loading' | 'Partial Arrival';
  billNo?: string;
  notes?: string;
  rawOrder?: any;
}

const MONTH_NAMES_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_NAMES_LONG = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

/**
 * Normalizes any date into timestamp and standard formatted strings
 */
export function parseOperationalDate(val: any): {
  timestamp: number;
  displayLong: string;
  displayShort: string;
  groupKey: string;
} {
  const fallback = {
    timestamp: Date.now(),
    displayLong: 'Today',
    displayShort: 'Today',
    groupKey: 'Today'
  };

  if (!val) return fallback;

  // Handle Date instances or Firestore Timestamp objects
  if (val instanceof Date) {
    if (!isNaN(val.getTime())) return formatDateObj(val);
    return fallback;
  }
  if (typeof val === 'object') {
    if (typeof val.toDate === 'function') {
      try {
        const d = val.toDate();
        if (d instanceof Date && !isNaN(d.getTime())) return formatDateObj(d);
      } catch {}
    }
    if (typeof val.seconds === 'number') {
      const d = new Date(val.seconds * 1000);
      if (!isNaN(d.getTime())) return formatDateObj(d);
    }
  }

  // 1. Numeric Excel serial
  if (typeof val === 'number') {
    if (val > 1000 && val <= 100000) {
      const utcMs = Math.round((val - 25569) * 86400 * 1000);
      const d = new Date(utcMs);
      if (!isNaN(d.getTime())) {
        return formatDateObj(new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
      }
    } else if (val > 1000000000) {
      // Unix timestamp
      const d = new Date(val);
      if (!isNaN(d.getTime())) return formatDateObj(d);
    }
    return fallback;
  }

  const str = String(val).trim();
  if (!str) return fallback;

  // 2. Numeric string Excel serial (e.g. "45565")
  if (/^\d{4,5}(\.\d+)?$/.test(str)) {
    const num = parseFloat(str);
    if (num > 1000 && num <= 100000) {
      const utcMs = Math.round((num - 25569) * 86400 * 1000);
      const d = new Date(utcMs);
      if (!isNaN(d.getTime())) {
        return formatDateObj(new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
      }
    }
  }

  // 3. DD/MM/YYYY or DD-MM-YYYY
  const dmyMatch = str.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (dmyMatch) {
    const [, d, m, y] = dmyMatch.map(Number);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      const dObj = new Date(y, m - 1, d);
      if (!isNaN(dObj.getTime())) return formatDateObj(dObj);
    }
  }

  // 4. DD-Mon-YYYY (e.g. "30-Sep-2026" or "30 Sep 2026")
  const monMatch = str.match(/^(\d{1,2})[-/\s]([A-Za-z]+)[-/\s](\d{4})$/);
  if (monMatch) {
    const d = Number(monMatch[1]);
    const mStr = monMatch[2].toLowerCase();
    const y = Number(monMatch[3]);
    const mIdx = MONTH_NAMES_SHORT.findIndex(m => mStr.startsWith(m.toLowerCase()));
    if (mIdx !== -1) {
      const dObj = new Date(y, mIdx, d);
      if (!isNaN(dObj.getTime())) return formatDateObj(dObj);
    }
  }

  // 5. ISO YYYY-MM-DD
  const ymdMatch = str.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})/);
  if (ymdMatch) {
    const [, y, m, d] = ymdMatch.map(Number);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      const dObj = new Date(y, m - 1, d);
      if (!isNaN(dObj.getTime())) return formatDateObj(dObj);
    }
  }

  // Fallback to standard Date.parse
  const parsed = new Date(str);
  if (!isNaN(parsed.getTime())) {
    return formatDateObj(parsed);
  }

  return fallback;
}

function formatDateObj(d: Date) {
  const day = d.getDate();
  const monthShort = MONTH_NAMES_SHORT[d.getMonth()];
  const monthLong = MONTH_NAMES_LONG[d.getMonth()];
  const year = d.getFullYear();

  return {
    timestamp: d.getTime(),
    displayLong: `${day} ${monthShort} ${year}`,
    displayShort: `${day} ${monthShort}`,
    groupKey: `${day} ${monthLong} ${year}`
  };
}

/**
 * Normalizes PO numbers for safe comparison (strips '#', trims, uppercase)
 */
export function normalizePo(po: string | undefined | null): string {
  if (!po) return '';
  return String(po).trim().toUpperCase().replace(/^#/, '');
}

/**
 * Normalizes party names for comparison (lowercase, trimmed)
 */
export function normalizeParty(name: string | undefined | null): string {
  if (!name) return '';
  return String(name).trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Strict alphanumeric normalization for robust party name matching
 */
export function normalizePartyStrict(name: string | undefined | null): string {
  if (!name) return '';
  return String(name).trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Fallback seed orders strictly matching operational examples when database is completely empty
 */
const SEED_OPERATIONAL_POS: OperationalPO[] = [];

export const CUTOFF_NOV_3_2026 = new Date(2026, 10, 3, 0, 0, 0, 0).getTime();

/**
 * Checks if a date is strictly before November 3, 2026
 */
export function isDateBeforeNov3(_val: any): boolean {
  // Deprecated: Never filter or hide valid user orders/ledgers by date
  return false;
}

export const BHAGWATI_CANONICAL_NAME = 'BHAGWATI RICE AND AGRO INDUSTRIES';

const BHAGWATI_ALIAS_KEYS = new Set([
  'BHAGWATI',
  'BHAGWATHI',
  'BHAGWATIRICE',
  'BHAGWATHIRICE',
  'BHAGWATIRICEMILL',
  'BHAGWATHIRICEMILL',
  'BHAGWATIRICEMILLS',
  'BHAGWATHIRICEMILLS',
  'BHAGWATIRICEINDUSTRIES',
  'BHAGWATHIRICEINDUSTRIES',
  'BHAGWATIAGRO',
  'BHAGWATHIAGRO',
  'BHAGWATIAGROINDUSTRIES',
  'BHAGWATHIAGROINDUSTRIES',
  'BHAGWATIRICEAGROINDUSTRIES',
  'BHAGWATHIRICEAGROINDUSTRIES',
  'BHAGWATIRICEANDAGROINDUSTRIES',
  'BHAGWATHIRICEANDAGROINDUSTRIES',
  'BHAGWATIRICEANDAGRO',
  'BHAGWATHIRICEANDAGRO',
  'BRI',
]);

function normalizeSupplierAliasKey(name?: string): string {
  return String(name || '')
    .trim()
    .toUpperCase()
    .replace(/&/g, ' AND ')
    .replace(/[^A-Z0-9]/g, '');
}

/**
 * Strictly checks whether a supplier name belongs to Bhagwati/Bhagwathi Rice and Agro Industries.
 */
export function isBhagwatiSupplier(name?: string): boolean {
  const key = normalizeSupplierAliasKey(name);
  if (!key) return false;
  return BHAGWATI_ALIAS_KEYS.has(key);
}

/**
 * Resolves verified Bhagwati/Bhagwathi variants to canonical name without altering other suppliers.
 */
export function canonicalizeSupplierName(name?: string, fallback?: string): string {
  const clean = String(name || '').trim();
  if (!clean) return fallback || '';
  if (isBhagwatiSupplier(clean)) return BHAGWATI_CANONICAL_NAME;
  return clean;
}

/**
 * Known Default Supplier Codes
 */
export const KNOWN_SUPPLIER_CODES: Record<string, string> = {
  'BHAGWATI RICE AND AGRO INDUSTRIES': 'BRI',
  'BHAGWATHI RICE AND AGRO INDUSTRIES': 'BRI',
  'BHAGWATI RICE & AGRO INDUSTRIES': 'BRI',
  'BHAGWATHI RICE & AGRO INDUSTRIES': 'BRI',
  'RIDDHE SIDDHE RICE INDUSTRIES PVT LTD': 'RSR',
  'SRI LAKSHMI RICE INDUSTRIES': 'SLR',
  'SAI TEJA PARBOILED RICE MILLS (P) LTD': 'STP',
  'NIDHI AGROS': 'NAR',
  'VAISHNAVI FOOD PRODUCTS PVT LTD': 'VFP',
  'ANNAPURNA RICE & AGRO INDUSTRIES': 'ARA',
  'AMRITSAR GRAIN EXPORT LTD.': 'AGE'
};

/**
 * Automatically suggests a short supplier code derived from company name
 * E.g.: "Bhagwati Rice and Agro Industries" -> "BRI"
 *       "Riddhe Siddhe Rice Industries Pvt Ltd" -> "RSR"
 *       "Sri Lakshmi Rice Industries" -> "SLR"
 */
export function deriveSupplierCode(supplierName: string, existingCodes?: Set<string>): string {
  if (!supplierName) return 'SUP';
  const clean = supplierName.trim().toUpperCase();

  if (isBhagwatiSupplier(clean)) {
    return 'BRI';
  }

  // 1. Check known lookup
  if (KNOWN_SUPPLIER_CODES[clean]) {
    return KNOWN_SUPPLIER_CODES[clean];
  }
  for (const [k, v] of Object.entries(KNOWN_SUPPLIER_CODES)) {
    if (clean === k || clean.includes(k) || k.includes(clean)) {
      return v;
    }
  }

  // 2. Tokenize words, filtering out generic corporate designations
  const stopWords = new Set([
    'PVT', 'LTD', 'PRIVATE', 'LIMITED', 'AND', '&', 'CO', 'CORP',
    'MILLS', 'MILL', 'COMPANY', 'ENTERPRISES', 'ENTERPRISE', '(P)', 'P'
  ]);

  const words = clean
    .replace(/[^A-Z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(w => w && !stopWords.has(w));

  let candidate = '';
  if (words.length >= 3) {
    candidate = (words[0][0] + words[1][0] + words[2][0]).toUpperCase();
  } else if (words.length === 2) {
    candidate = (words[0].slice(0, 2) + words[1][0]).toUpperCase();
  } else if (words.length === 1) {
    candidate = words[0].slice(0, 3).toUpperCase();
  } else {
    candidate = clean.replace(/[^A-Z0-9]/g, '').slice(0, 3) || 'SUP';
  }

  // Enforce 2-4 uppercase characters
  candidate = candidate.slice(0, 4);
  if (candidate.length < 2) candidate = candidate.padEnd(2, 'X');

  // If existingCodes provided, prevent duplicates
  if (existingCodes && existingCodes.has(candidate)) {
    let suffix = 2;
    while (existingCodes.has(`${candidate.slice(0, 3)}${suffix}`)) {
      suffix++;
    }
    candidate = `${candidate.slice(0, 3)}${suffix}`;
  }

  return candidate;
}

/**
 * Resolves a supplier's permanent code from registered stakeholders or lookup
 */
export function getSupplierCode(supplierNameOrId?: string): string {
  if (!supplierNameOrId) return 'SUP';
  const clean = String(supplierNameOrId).trim();

  try {
    const reg = getRegisteredSuppliers();
    const match = reg.find(s => 
      (s.id && s.id.toLowerCase() === clean.toLowerCase()) || 
      (s.name && s.name.toLowerCase() === clean.toLowerCase()) ||
      (s.name && (s.name.toLowerCase().includes(clean.toLowerCase()) || clean.toLowerCase().includes(s.name.toLowerCase())))
    );
    if (match && match.code && String(match.code).trim()) {
      return String(match.code).trim().toUpperCase();
    }
  } catch {}

  return deriveSupplierCode(clean);
}

/**
 * Generates confidential random Grouped PO reference e.g. "TC-K8M492"
 * Avoids exposing total order volume through sequential numbers.
 */
export function generateRandomPoNumber(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // excludes ambiguous 0, O, 1, I
  let rand = '';
  for (let i = 0; i < 6; i++) {
    rand += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return `TC-${rand}`;
}

/**
 * Resolves a valid confidential Grouped PO reference (e.g. "TC-K8M492").
 * Strictly filters out legacy IDs and buyer request references (MA-, MO-, SO-, OD-).
 * Generates a stable confidential reference if not already present.
 */
export function resolveGroupedPoNumber(order: any): string {
  if (!order) return generateRandomPoNumber();
  const candidates = [order.poNumber, order.batchId, order.id, order.purchaseOrderNo];
  for (const c of candidates) {
    if (c && typeof c === 'string') {
      const clean = c.trim().toUpperCase();
      if (/^TC-[A-Z0-9]{4,10}$/i.test(clean)) {
        return clean;
      }
    }
  }

  // Derive a stable deterministic confidential code from order identifier if available
  const seedId = order.id || order.billNo || order.date;
  if (seedId) {
    const cleanId = String(seedId).replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    if (cleanId.length >= 3) {
      const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      let hash = 0;
      for (let i = 0; i < cleanId.length; i++) {
        hash = ((hash << 5) - hash) + cleanId.charCodeAt(i);
        hash |= 0;
      }
      let code = '';
      let absHash = Math.abs(hash);
      for (let i = 0; i < 6; i++) {
        code += chars.charAt((absHash + i * 7) % chars.length);
      }
      const generated = `TC-${code}`;
      if (typeof order === 'object') {
        order.poNumber = generated;
      }
      return generated;
    }
  }

  const generated = generateRandomPoNumber();
  if (typeof order === 'object') {
    order.poNumber = generated;
  }
  return generated;
}

/**
 * Generates sequential buyer request numbering for manual orders starting from MO-0001
 * Intelligently scans both active procurement requests AND placed orders to prevent duplicate IDs.
 * Base sequence floor is maintained at 152 (highest placed historical MO sub-order) to ensure no collisions.
 */
export function getNextManualOrderNumber(extraOrders?: any[]): string {
  try {
    let maxIdx = 152; // Historical floor across existing placed orders in the system

    const scanOrder = (o: any) => {
      if (!o) return;
      const str = String(o.buyerRequestNo || o.orderNo || o.subOrderNo || o.id || '');
      const m = str.match(/MO[-_\s]*0*(\d+)/i);
      if (m && m[1]) {
        const num = parseInt(m[1], 10);
        if (num > maxIdx && num < 100000) maxIdx = num;
      }
      if (Array.isArray(o.originalOrders)) {
        o.originalOrders.forEach(scanOrder);
      }
      if (Array.isArray(o.items)) {
        o.items.forEach(scanOrder);
      }
    };

    // 1. Scan optional in-memory orders (e.g. current placed orders state)
    if (Array.isArray(extraOrders)) {
      extraOrders.forEach(scanOrder);
    }

    // 2. Scan localStorage procurement_requests
    const rawProc = localStorage.getItem('procurement_requests');
    if (rawProc) {
      try {
        const procs = JSON.parse(rawProc);
        if (Array.isArray(procs)) procs.forEach(scanOrder);
      } catch {}
    }

    // 3. Scan localStorage placed_orders
    const rawPlaced = localStorage.getItem('placed_orders');
    if (rawPlaced) {
      try {
        const placed = JSON.parse(rawPlaced);
        if (Array.isArray(placed)) placed.forEach(scanOrder);
      } catch {}
    }

    // 4. Scan global window caches if available
    if (typeof window !== 'undefined') {
      const winPlaced = (window as any).__placedOrders || (window as any).__latestPlacedOrders;
      if (Array.isArray(winPlaced)) winPlaced.forEach(scanOrder);
    }

    // 5. Check persistent localStorage counter
    const saved = parseInt(localStorage.getItem('mo_sequence_counter') || '0', 10);
    if (!isNaN(saved) && saved > maxIdx) maxIdx = saved;

    const nextIdx = maxIdx + 1;
    localStorage.setItem('mo_sequence_counter', String(nextIdx));
    return `MO-${String(nextIdx).padStart(4, '0')}`;
  } catch {
    return 'MO-0153';
  }
}

/**
 * Generates sequential buyer request numbering for online store orders starting from SO-0001
 * Intelligently scans active procurement requests, placed orders, and persistent counters.
 */
export function getNextStoreOrderNumber(extraOrders?: any[]): string {
  try {
    let maxIdx = 0;

    const scanOrder = (o: any) => {
      if (!o) return;
      const str = String(o.buyerRequestNo || o.orderNo || o.subOrderNo || o.id || '');
      const m = str.match(/SO[-_\s]*0*(\d+)/i);
      if (m && m[1]) {
        const num = parseInt(m[1], 10);
        if (num > maxIdx && num < 100000) maxIdx = num;
      }
      if (Array.isArray(o.originalOrders)) {
        o.originalOrders.forEach(scanOrder);
      }
      if (Array.isArray(o.items)) {
        o.items.forEach(scanOrder);
      }
    };

    if (Array.isArray(extraOrders)) {
      extraOrders.forEach(scanOrder);
    }

    const rawProc = localStorage.getItem('procurement_requests');
    if (rawProc) {
      try {
        const procs = JSON.parse(rawProc);
        if (Array.isArray(procs)) procs.forEach(scanOrder);
      } catch {}
    }

    const rawPlaced = localStorage.getItem('placed_orders');
    if (rawPlaced) {
      try {
        const placed = JSON.parse(rawPlaced);
        if (Array.isArray(placed)) placed.forEach(scanOrder);
      } catch {}
    }

    if (typeof window !== 'undefined') {
      const winPlaced = (window as any).__placedOrders || (window as any).__latestPlacedOrders;
      if (Array.isArray(winPlaced)) winPlaced.forEach(scanOrder);
    }

    const saved = parseInt(localStorage.getItem('so_sequence_counter') || '0', 10);
    if (!isNaN(saved) && saved > maxIdx) maxIdx = saved;

    const nextIdx = maxIdx + 1;
    localStorage.setItem('so_sequence_counter', String(nextIdx));
    return `SO-${String(nextIdx).padStart(4, '0')}`;
  } catch {
    return 'SO-0001';
  }
}

/**
 * Generates sequential supplier-specific sub-order reference starting at 0001
 * Format: SUPPLIERCODE-XXXX (e.g. BRI-0001, BRI-0002, RSR-0001, SLR-0001)
 * Each supplier maintains an independent sequence.
 */
export function getNextSupplierSubOrderNumber(supplierNameOrCode: string): string {
  try {
    const code = (supplierNameOrCode && supplierNameOrCode.length <= 5 && /^[A-Z0-9]+$/i.test(supplierNameOrCode))
      ? supplierNameOrCode.toUpperCase()
      : getSupplierCode(supplierNameOrCode);

    let maxIdx = 0;
    const regex = new RegExp(`^${code}[-_\\s]*0*(\\d+)$`, 'i');

    // 1. Scan placed_orders (both top-level single orders and sub-orders)
    const rawPlaced = localStorage.getItem('placed_orders');
    if (rawPlaced) {
      const placed = JSON.parse(rawPlaced);
      if (Array.isArray(placed)) {
        placed.forEach((p: any) => {
          if (!p) return;
          const pStr = String(p.supplierSubOrderNo || p.subOrderNo || p.billNo || p.id || '');
          const pm = pStr.match(regex);
          if (pm && pm[1]) {
            const num = parseInt(pm[1], 10);
            if (num > maxIdx && num < 100000) maxIdx = num;
          }
          if (Array.isArray(p.originalOrders)) {
            p.originalOrders.forEach((sub: any) => {
              if (!sub) return;
              const subStr = String(sub.supplierSubOrderNo || sub.subOrderNo || sub.orderNo || sub.id || '');
              const m = subStr.match(regex);
              if (m && m[1]) {
                const num = parseInt(m[1], 10);
                if (num > maxIdx && num < 100000) maxIdx = num;
              }
            });
          }
        });
      }
    }

    // 2. Scan procurement_requests
    const rawProc = localStorage.getItem('procurement_requests');
    if (rawProc) {
      const procs = JSON.parse(rawProc);
      if (Array.isArray(procs)) {
        procs.forEach((o: any) => {
          if (!o) return;
          const oStr = String(o.supplierSubOrderNo || o.subOrderNo || o.orderNo || o.id || '');
          const m = oStr.match(regex);
          if (m && m[1]) {
            const num = parseInt(m[1], 10);
            if (num > maxIdx && num < 100000) maxIdx = num;
          }
        });
      }
    }

    // 3. Check persistent counter for this specific supplier
    const storageKey = `suborder_seq_${code}`;
    const saved = parseInt(localStorage.getItem(storageKey) || '0', 10);
    if (!isNaN(saved) && saved > maxIdx) maxIdx = saved;

    const nextIdx = maxIdx + 1;
    localStorage.setItem(storageKey, String(nextIdx));
    return `${code}-${String(nextIdx).padStart(4, '0')}`;
  } catch {
    const code = deriveSupplierCode(supplierNameOrCode);
    return `${code}-0001`;
  }
}

/**
 * Normalizes all placed orders so that sub-orders for each supplier are sequentially,
 * chronologically incremented (e.g. BRI-0001, BRI-0002, BRI-0003, RSR-0001, RSR-0002).
 * Eliminates duplicate sequence numbers and assigns valid confidential Grouped PO numbers (TC-XXXXXX).
 */
export function normalizePlacedOrdersSequential(placedOrders: any[]): any[] {
  if (!Array.isArray(placedOrders) || placedOrders.length === 0) return [];

  // Sort orders chronologically (oldest first) so earlier orders get earlier sequence numbers
  const indexed = placedOrders.map((o, idx) => ({ order: o ? { ...o } : o, origIdx: idx }));
  indexed.sort((a, b) => {
    const da = new Date(a.order?.date || a.order?.createdAt || 0).getTime();
    const db = new Date(b.order?.date || b.order?.createdAt || 0).getTime();
    if (da !== db && !isNaN(da) && !isNaN(db)) return da - db;
    return a.origIdx - b.origIdx;
  });

  const usedPerSupplier = new Map<string, Set<number>>();
  const maxPerSupplier = new Map<string, number>();

  const getNextSeq = (code: string): number => {
    const used = usedPerSupplier.get(code) || new Set<number>();
    usedPerSupplier.set(code, used);
    let cur = 1;
    while (used.has(cur)) {
      cur++;
    }
    used.add(cur);
    const prevMax = maxPerSupplier.get(code) || 0;
    if (cur > prevMax) maxPerSupplier.set(code, cur);
    return cur;
  };

  const registerUsedSeq = (code: string, num: number) => {
    const used = usedPerSupplier.get(code) || new Set<number>();
    used.add(num);
    usedPerSupplier.set(code, used);
    const prevMax = maxPerSupplier.get(code) || 0;
    if (num > prevMax) maxPerSupplier.set(code, num);
  };

  // First pass: register pre-existing, valid, non-duplicate supplier sub-order numbers
  indexed.forEach(({ order }) => {
    if (!order) return;
    const parentSupplier = order.supplier || 'Direct Mill';
    const subs = (Array.isArray(order.originalOrders) && order.originalOrders.length > 0)
      ? order.originalOrders
      : [order];

    subs.forEach(sub => {
      if (!sub) return;
      const subSup = sub.supplier || parentSupplier;
      const code = getSupplierCode(subSup);
      const direct = String(sub.supplierSubOrderNo || '').trim().toUpperCase();
      const m = direct.match(new RegExp(`^${code}-0*(\\d+)$`, 'i'));
      if (m && m[1]) {
        const num = parseInt(m[1], 10);
        const used = usedPerSupplier.get(code) || new Set<number>();
        if (!used.has(num)) {
          registerUsedSeq(code, num);
        }
      }
    });
  });

  // Second pass: assign sequential numbers to sub-orders that have no number or were duplicates
  indexed.forEach(({ order }) => {
    if (!order) return;
    const parentSupplier = order.supplier || 'Direct Mill';
    const poRef = resolveGroupedPoNumber(order);
    order.poNumber = poRef;

    if (Array.isArray(order.originalOrders) && order.originalOrders.length > 0) {
      order.originalOrders = order.originalOrders.map((sub: any, sIdx: number) => {
        const subSup = sub.supplier || parentSupplier;
        const code = getSupplierCode(subSup);
        const direct = String(sub.supplierSubOrderNo || '').trim().toUpperCase();
        const m = direct.match(new RegExp(`^${code}-0*(\\d+)$`, 'i'));
        let subRef = '';
        if (m && m[1]) {
          const num = parseInt(m[1], 10);
          subRef = `${code}-${String(num).padStart(4, '0')}`;
        } else {
          const nextNum = getNextSeq(code);
          subRef = `${code}-${String(nextNum).padStart(4, '0')}`;
        }

        return {
          ...sub,
          id: sub.id || `${order.id}-sub-${sIdx + 1}`,
          supplierSubOrderNo: subRef,
          subOrderNo: subRef,
          buyerRequestNo: sub.buyerRequestNo || sub.orderNo || sub.id,
          poNumber: poRef,
          supplier: subSup,
          supplierCode: code
        };
      });
      order.poNumber = poRef;
    } else {
      // Single order
      const code = getSupplierCode(parentSupplier);
      const direct = String(order.supplierSubOrderNo || '').trim().toUpperCase();
      const m = direct.match(new RegExp(`^${code}-0*(\\d+)$`, 'i'));
      let subRef = '';
      if (m && m[1]) {
        subRef = `${code}-${String(parseInt(m[1], 10)).padStart(4, '0')}`;
      } else {
        const nextNum = getNextSeq(code);
        subRef = `${code}-${String(nextNum).padStart(4, '0')}`;
      }
      order.supplierSubOrderNo = subRef;
      order.subOrderNo = subRef;
      order.supplierCode = code;
      order.poNumber = poRef;
    }
  });

  // Persist updated counters so future orders continue incrementing
  maxPerSupplier.forEach((maxVal, code) => {
    try {
      const storageKey = `suborder_seq_${code}`;
      const saved = parseInt(localStorage.getItem(storageKey) || '0', 10);
      if (isNaN(saved) || maxVal > saved) {
        localStorage.setItem(storageKey, String(maxVal));
      }
    } catch {}
  });

  // Restore back to original array order
  indexed.sort((a, b) => a.origIdx - b.origIdx);
  return indexed.map(i => i.order);
}

/**
 * Resolves a sub-order's supplier-specific operational identifier (e.g. BRI-0001, RSR-0002)
 */
export function resolveSubOrderNumber(sub: any, sIdx: number = 0, fallbackSupplier?: string): string {
  if (!sub) return `SUP-${String(sIdx + 1).padStart(4, '0')}`;

  // 1. Direct property (exclude non-supplier prefixes such as MO-, SO-, MA-, ONI-, OD-, PO-, TC-)
  if (sub.supplierSubOrderNo && typeof sub.supplierSubOrderNo === 'string' && sub.supplierSubOrderNo.trim()) {
    const direct = sub.supplierSubOrderNo.trim().toUpperCase();
    if (!/^(MO|SO|MA|ONI|OD|PO|TC|BUY|SUP)-/i.test(direct)) {
      return direct;
    }
  }

  // 2. Check candidates for SUPPLIERCODE-XXXX pattern (e.g. BRI-0001, RSR-0002)
  // Must strictly exclude buyer requests (MO-, SO-, MA-, ONI-), internal orders (OD-), and grouped POs (PO-, TC-)
  const candidates = [sub.subOrderNo, sub.orderNo, sub.id, sub.subOrderId];
  for (const c of candidates) {
    if (c && typeof c === 'string') {
      const trimmed = c.trim().toUpperCase();
      if (/^[A-Z]{2,5}-\d{4}$/.test(trimmed) && !/^(MO|SO|MA|ONI|OD|PO|TC|BUY|SUP)-/i.test(trimmed)) {
        return trimmed;
      }
    }
  }

  // 3. Derive code from supplier and format
  let resolvedSup = sub.supplier || sub.seller || sub.millerName || sub.assignedSupplier || sub.origin || fallbackSupplier;
  if (!resolvedSup) {
    try {
      const poKey = sub.poNumber || sub.purchaseOrderNo;
      if (poKey) {
        const raw = localStorage.getItem('placed_orders');
        if (raw) {
          const list = JSON.parse(raw);
          const found = list.find((p: any) => p && (p.id === poKey || p.poNumber === poKey));
          if (found && found.supplier) {
            resolvedSup = found.supplier;
          }
        }
      }
    } catch {}
  }

  if (!resolvedSup || resolvedSup === 'DIRECT MILL') {
    try {
      const reg = getRegisteredSuppliers();
      if (reg.length > 0 && reg[0].name) {
        resolvedSup = reg[0].name;
      }
    } catch {}
  }

  const code = getSupplierCode(resolvedSup);
  return `${code}-${String(sIdx + 1).padStart(4, '0')}`;
}

// Backward-compatibility aliases
export const getNextPoNumber = generateRandomPoNumber;
export const getNextSubOrderNumber = getNextManualOrderNumber;

let isPurgingNov3 = false;
let hasPurgedNov3 = false;

/**
 * Purges all orders and ledger records dated before November 3, 2026 across LocalStorage and Cloud Firestore
 */
export async function purgeRecordsBeforeNov3(): Promise<void> {
  // Deprecated: No-op to prevent deleting legitimate orders or ledger records
  return;
}

let operationalOrdersMemCache: { data: OperationalPO[]; timestamp: number } | null = null;
const OP_CACHE_TTL_MS = 60000;

export function invalidateOperationalOrdersCache() {
  operationalOrdersMemCache = null;
  if (typeof window !== 'undefined') {
    try {
      localStorage.removeItem('cached_operational_orders');
      window.dispatchEvent(new CustomEvent('operational-orders-updated'));
    } catch (e) {}
  }
}

/**
 * Reverts the arrived state of an order or sub-order in placed_orders
 * when its corresponding arrival row is deleted from Arrival Entry.
 * Ensures the order reverts to 'Approved'/'In Transit' and is never resurrected on refresh.
 */
export async function revertArrivalInPlacedOrders(opts: {
  poNo?: string;
  billNo?: string;
  subOrderId?: string;
  partyName?: string;
}): Promise<boolean> {
  try {
    const raw = localStorage.getItem('placed_orders');
    if (!raw) return false;
    let placedOrders: any[] = JSON.parse(raw);
    if (!Array.isArray(placedOrders) || placedOrders.length === 0) return false;

    const normPo = (opts.poNo || '').trim().toLowerCase().replace(/^#/, '');
    const normBill = (opts.billNo || '').trim().toLowerCase();
    const normSub = (opts.subOrderId || '').trim().toLowerCase();
    const normParty = (opts.partyName || '').trim().toLowerCase();

    let modified = false;
    const updatedOrders = await Promise.all(placedOrders.map(async (order: any) => {
      if (!order) return order;
      const orderId = String(order.id || '').trim().toLowerCase().replace(/^#/, '');
      const orderPo = String(order.purchaseOrderNo || '').trim().toLowerCase().replace(/^#/, '');
      const orderBill = String(order.actualSupplierBillNo || order.billNo || '').trim().toLowerCase();
      const hasSubs = Array.isArray(order.originalOrders) && order.originalOrders.length > 0;

      // Check if this order matches
      const isTargetOrder = (normPo && (orderId === normPo || orderPo === normPo)) ||
                            (normBill && orderBill === normBill);

      if (hasSubs && (isTargetOrder || !normPo)) {
        // Check if this grouped PO is the target (by PO number or sub-order ID/bill)
        const revertOpts = {
          subOrderId: opts.subOrderId,
          billNo: opts.billNo,
          partyName: opts.partyName
        };
        const localOutcome = applySubOrderArrivalRevert(order, revertOpts);
        if (!localOutcome.shouldAbort && localOutcome.data) {
          let canonicalUpdated = localOutcome.data;
          let aborted = false;
          try {
            const txnRes = await runPlacedOrderTransaction(order.id, (currentDoc) => {
              return applySubOrderArrivalRevert(currentDoc, revertOpts);
            });
            if (txnRes?.aborted) {
              aborted = true;
            } else if (txnRes?.data) {
              canonicalUpdated = txnRes.data;
            } else if (txnRes === null) {
              setCollectionDoc('placed_orders', order.id, canonicalUpdated).catch(() => {});
            }
          } catch {
            // Fallback to local validated data; do NOT replace cloud array with stale local if txn errored
          }
          if (!aborted) {
            modified = true;
            return canonicalUpdated;
          }
        }
      } else if (isTargetOrder) {
        modified = true;
        const localOutcome = applySubOrderArrivalRevert(order, {
          subOrderId: opts.subOrderId,
          billNo: opts.billNo,
          partyName: opts.partyName
        });
        const updated = localOutcome.data || {
          ...order,
          isArrived: false,
          status: 'Approved',
          progress: 50
        };
        runPlacedOrderTransaction(order.id, (currentDoc) => applySubOrderArrivalRevert(currentDoc, {
          subOrderId: opts.subOrderId,
          billNo: opts.billNo,
          partyName: opts.partyName
        })).catch(() => {});
        return updated;
      }

      return order;
    }));

    if (modified) {
      localStorage.setItem('placed_orders', JSON.stringify(updatedOrders));

      // Revert matching buyer ledger in ledgers collection to 'Placed'
      try {
        const rawLedgers = localStorage.getItem('ledgers');
        if (rawLedgers) {
          const ledgers = JSON.parse(rawLedgers);
          if (Array.isArray(ledgers)) {
            let ledgersModified = false;
            const updatedLedgers = ledgers.map((l: any) => {
              if (!l) return l;
              const lPo = String(l.purchaseOrderNo || '').trim().toLowerCase().replace(/^#/, '');
              const lParty = String(l.partyName || '').trim().toLowerCase();
              const poMatches = normPo ? (lPo === normPo) : true;
              const partyMatches = normParty ? (lParty === normParty) : false;
              if (poMatches && partyMatches && l.partyType === 'Buyer' && l.status === 'Arrived') {
                ledgersModified = true;
                const updL = { ...l, status: 'Placed' };
                setCollectionDoc('ledgers', l.id, updL).catch(() => {});
                return updL;
              }
              return l;
            });
            if (ledgersModified) {
              localStorage.setItem('ledgers', JSON.stringify(updatedLedgers));
              window.dispatchEvent(new Event('ledgers-updated'));
            }
          }
        }
      } catch (e) {
        console.warn('Error reverting ledgers:', e);
      }

      window.dispatchEvent(new Event('placed-orders-updated'));
      window.dispatchEvent(new Event('operational-orders-updated'));
      window.dispatchEvent(new Event('storage'));
      return true;
    }
  } catch (err) {
    console.error('revertArrivalInPlacedOrders error:', err);
  }
  return false;
}

/**
 * Permanently purges ledger entries and operational order records
 * associated with deleted placed orders across Cloud Firestore and LocalStorage.
 */
export async function purgeOperationalAndLedgerRecords(orderIds: string[]): Promise<void> {
  if (!orderIds || orderIds.length === 0) return;

  const normalizeKey = (k: any) => String(k || '').trim().toLowerCase().replace(/^#/, '');
  const delSet = new Set(orderIds.map(normalizeKey).filter(Boolean));

  // 1. Purge from localStorage 'ledgers'
  try {
    const rawLedgers = localStorage.getItem('ledgers');
    if (rawLedgers) {
      const ledgers = JSON.parse(rawLedgers);
      if (Array.isArray(ledgers)) {
        const remaining = ledgers.filter((l: any) => {
          if (!l) return false;
          const poNorm = normalizeKey(l.purchaseOrderNo);
          const idNorm = normalizeKey(l.id);
          const ordIdNorm = normalizeKey(l.orderId);
          return !delSet.has(poNorm) && !delSet.has(idNorm) && !delSet.has(ordIdNorm);
        });
        localStorage.setItem('ledgers', JSON.stringify(remaining));
      }
    }
  } catch (e) {
    console.warn('Error purging local ledgers:', e);
  }

  // 2. Purge from Firestore 'ledgers' collection
  try {
    const cloudLedgers = await getCollectionDocs('ledgers').catch(() => []);
    if (Array.isArray(cloudLedgers) && cloudLedgers.length > 0) {
      const deletePromises: Promise<any>[] = [];
      cloudLedgers.forEach((l: any) => {
        if (!l || !l.id) return;
        const poNorm = normalizeKey(l.purchaseOrderNo);
        const idNorm = normalizeKey(l.id);
        const ordIdNorm = normalizeKey(l.orderId);
        if (delSet.has(poNorm) || delSet.has(idNorm) || delSet.has(ordIdNorm)) {
          deletePromises.push(deleteCollectionDoc('ledgers', l.id).catch(() => {}));
        }
      });
      if (deletePromises.length > 0) {
        await Promise.allSettled(deletePromises);
      }
    }
  } catch (e) {
    console.warn('Error purging cloud ledgers:', e);
  }

  // 3. Purge from localStorage 'cached_operational_orders' (Pending Loadings & Ledger cache)
  try {
    const cached = localStorage.getItem('cached_operational_orders');
    if (cached) {
      const all: any[] = JSON.parse(cached);
      if (Array.isArray(all)) {
        const remaining = all.filter((po: any) => {
          if (!po) return false;
          const poNorm = normalizeKey(po.poNumber);
          const idNorm = normalizeKey(po.id);
          const subNorm = normalizeKey(po.subOrderId);
          const rawIdNorm = normalizeKey(po.rawOrder?.id);
          return !delSet.has(poNorm) && !delSet.has(idNorm) && !delSet.has(subNorm) && !delSet.has(rawIdNorm);
        });
        localStorage.setItem('cached_operational_orders', JSON.stringify(remaining));
      }
    }
  } catch (e) {
    console.warn('Error purging cached operational orders:', e);
  }

  // 4. Invalidate in-memory operational cache
  invalidateOperationalOrdersCache();

  // 5. Dispatch reactive window events so open views update immediately
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('operational-orders-updated', { detail: { deletedIds: orderIds } }));
    window.dispatchEvent(new CustomEvent('ledgers-updated', { detail: { deletedIds: orderIds } }));
  }
}

/**
 * Permanently purges all ledger entries and operational order records across Cloud Firestore and LocalStorage.
 */
export async function purgeAllOperationalAndLedgerRecords(): Promise<void> {
  // 1. Clear local ledgers & operational cache
  try {
    localStorage.removeItem('ledgers');
    localStorage.setItem('ledgers', '[]');
    localStorage.removeItem('cached_operational_orders');
  } catch (e) {}

  // 2. Invalidate in-memory operational cache
  invalidateOperationalOrdersCache();

  // 3. Delete all documents from Firestore 'ledgers'
  try {
    const cloudLedgers = await getCollectionDocs('ledgers').catch(() => []);
    if (Array.isArray(cloudLedgers) && cloudLedgers.length > 0) {
      const deletePromises = cloudLedgers.map((l: any) => {
        if (l?.id) return deleteCollectionDoc('ledgers', l.id).catch(() => {});
        return Promise.resolve();
      });
      await Promise.allSettled(deletePromises);
    }
  } catch (e) {
    console.warn('Error purging all cloud ledgers:', e);
  }

  // 4. Dispatch reactive window events
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('operational-orders-updated', { detail: { clearedAll: true } }));
    window.dispatchEvent(new CustomEvent('ledgers-updated', { detail: { clearedAll: true } }));
  }
}

/**
 * Loads all Purchase Orders, reconciles with recorded Arrival Entries,
 * and produces clean single-row-per-PO records.
 */
export async function fetchOperationalOrders(forceFresh = false): Promise<OperationalPO[]> {
  try {
    if (!forceFresh && operationalOrdersMemCache && (Date.now() - operationalOrdersMemCache.timestamp < OP_CACHE_TTL_MS)) {
      return operationalOrdersMemCache.data;
    }

    // Track whether Firestore ledgers succeeded (including legitimate empty []) vs offline failure
    let ledgersSyncedFromCloud = false;
    let cloudLedgersFailed = false;
    const prevCloudLedgerIds = new Set<string>();
    if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
      try {
        const prevRaw = localStorage.getItem('firestore_cache_ledgers');
        if (prevRaw) {
          const parsedPrev = JSON.parse(prevRaw);
          if (Array.isArray(parsedPrev)) {
            parsedPrev.forEach((l: any) => {
              if (l?.id) prevCloudLedgerIds.add(String(l.id));
            });
          }
        }
      } catch {}
    }
    const onLedgersSynced = (ev: any) => {
      if (ev?.detail?.collectionName === 'ledgers') {
        ledgersSyncedFromCloud = true;
      }
    };
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('collection-synced', onLedgersSynced);
    }

    // 1. Fetch Placed Orders, Procurement Requests, Arrival Entries, and Ledgers in PARALLEL
    let cloudPlaced: any[] = [];
    let cloudProc: any[] = [];
    let cloudArrivals: any[] = [];
    let cloudLedgers: any[] = [];
    try {
      [cloudPlaced, cloudProc, cloudArrivals, cloudLedgers] = await Promise.all([
        getCollectionDocs('placed_orders', forceFresh).catch(() => []),
        getCollectionDocs('procurement_requests', forceFresh).catch(() => []),
        getCollectionDocs('arrival_entries', forceFresh).catch(() => []),
        getCollectionDocs('ledgers', forceFresh).catch(() => {
          cloudLedgersFailed = true;
          return [];
        })
      ]);
    } finally {
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('collection-synced', onLedgersSynced);
      }
    }
    const hasAuthoritativeCloudLedgers = !cloudLedgersFailed && (ledgersSyncedFromCloud || cloudLedgers.length > 0);

    let localPlaced: any[] = [];
    try {
      localPlaced = JSON.parse(localStorage.getItem('placed_orders') || '[]');
    } catch {}

    let localProc: any[] = [];
    try {
      localProc = JSON.parse(localStorage.getItem('procurement_requests') || '[]');
    } catch {}

    // Deduplicate placed orders by normalized ID
    const deletedPlaced = getDeletedPlacedOrderIds();
    const isDeletedPo = (id: string) => {
      if (!id) return false;
      const lower = String(id).trim().toLowerCase().replace(/^#/, '');
      const upper = String(id).trim().toUpperCase().replace(/^#/, '');
      return deletedPlaced.has(lower) || deletedPlaced.has(upper);
    };

    const isWiped = localStorage.getItem('cleared_placed_orders') === 'true' || localStorage.getItem('placed_orders_cleared_all') === 'true';

    if (cloudPlaced.length > 0) {
      try {
        localStorage.removeItem('cleared_placed_orders');
        localStorage.removeItem('placed_orders_cleared_all');
      } catch (e) {}
    }

    const placedOrderMap = new Map<string, any>();
    if (!isWiped || cloudPlaced.length > 0 || localPlaced.length > 0) {
      [...cloudPlaced, ...localPlaced].forEach(ord => {
        if (!ord || !ord.id) return;
        if (ord.status === 'Rejected') return;
        const key = normalizePo(ord.purchaseOrderNo || ord.id);
        if (!key || isDeletedPo(key)) return;

        const existing = placedOrderMap.get(key);
        if (!existing) {
          placedOrderMap.set(key, ord);
        } else {
          const ordSubs = Array.isArray(ord.originalOrders) ? ord.originalOrders.length : 0;
          const existSubs = Array.isArray(existing.originalOrders) ? existing.originalOrders.length : 0;
          if (ordSubs > existSubs) {
            placedOrderMap.set(key, { ...existing, ...ord });
          } else {
            placedOrderMap.set(key, { ...ord, ...existing });
          }
        }
      });
    }

    let localArrivals: any[] = [];
    try {
      localArrivals = JSON.parse(localStorage.getItem('arrival_entry_data_v4') || '[]');
    } catch {}

    // Also extract rows from sheet tabs if present (support both arrival_sheets and legacy arrival_entry_sheets_v4)
    try {
      const sheetsRaw = localStorage.getItem('arrival_sheets') || localStorage.getItem('arrival_entry_sheets_v4');
      if (sheetsRaw) {
        const sheets = JSON.parse(sheetsRaw);
        if (Array.isArray(sheets)) {
          sheets.forEach(s => {
            if (Array.isArray(s.data)) {
              localArrivals.push(...s.data);
            }
          });
        }
      }
    } catch {}

    // 1. Deduplicate arrival entries from cloud and local, strictly filtering out deleted arrivals
    const deletedArrivals = getDeletedArrivalIds();
    const isArrivalDeleted = (arr: any) => {
      if (!arr) return true;
      const rId = arr.id ? String(arr.id).trim().toLowerCase().replace(/^#/, '') : '';
      const rBill = arr.billNo ? String(arr.billNo).trim().toLowerCase().replace(/^(bill[-.\s]*|bil[-.\s]*|tc[-.\s]*)/i, '') : '';
      const rPo = String(arr.purchaseOrderNo || arr.poNo || arr.mainPoNo || '').trim().toLowerCase().replace(/^#/, '');
      const rParty = String(arr.partyName || arr.buyer || '').trim().toLowerCase();

      if (rId && deletedArrivals.has(rId)) return true;
      if (rBill && deletedArrivals.has(rBill)) return true;
      if (rPo && rBill && deletedArrivals.has(`${rPo}_${rBill}`)) return true;
      if (rPo && rParty && deletedArrivals.has(`${rPo}_${rParty}`)) return true;
      return false;
    };

    const arrivalEntriesMap = new Map<string, any>();
    [...cloudArrivals, ...localArrivals].forEach((arr, idx) => {
      if (!arr || isArrivalDeleted(arr)) return;
      const rowKey = arr.id || `${arr.purchaseOrderNo || arr.poNo || ''}_${arr.subOrderId || ''}_${arr.partyName || ''}_${arr.qty || 0}_${idx}`;
      if (!arrivalEntriesMap.has(rowKey)) {
        arrivalEntriesMap.set(rowKey, arr);
      }
    });
    const uniqueArrivals = Array.from(arrivalEntriesMap.values());

    // 2. Build Arrival Map keyed by normalized PO number (used strictly for single-PO orders and historical ledgers)
    const arrivedPoMap = new Map<string, { totalQty: number; billNos: Set<string>; rows: any[] }>();
    uniqueArrivals.forEach(arr => {
      const poKey = normalizePo(arr.purchaseOrderNo || arr.poNo || arr.mainPoNo);
      if (!poKey) return;

      const qty = Number(arr.qty) || 0;
      if (!arrivedPoMap.has(poKey)) {
        arrivedPoMap.set(poKey, { totalQty: 0, billNos: new Set(), rows: [] });
      }
      const entry = arrivedPoMap.get(poKey)!;
      entry.totalQty += qty;
      if (arr.billNo && String(arr.billNo).trim()) {
        entry.billNos.add(String(arr.billNo).trim());
      }
      entry.rows.push(arr);
    });

    // 3. Historical Ledgers Fallback
    // When Firestore returned authoritative ledgers (even an empty collection), retain only
    // unsynced local entries for active/pending orders and discard deleted cloud ledger entries.
    let localLedgers: any[] = [];
    try {
      const parsedLocal = JSON.parse(localStorage.getItem('ledgers') || '[]');
      if (Array.isArray(parsedLocal)) {
        localLedgers = parsedLocal;
      }
    } catch {}

    let historicalLedgers: any[];
    if (hasAuthoritativeCloudLedgers) {
      const cloudLedgerIds = new Set(cloudLedgers.map((l: any) => l?.id).filter(Boolean).map(String));
      const activeProcPos = new Set(
        [...cloudProc, ...localProc]
          .map((p: any) => normalizePo(p?.purchaseOrderNo || p?.orderNo || p?.id))
          .filter(Boolean)
      );
      const validUnsyncedLocal = localLedgers.filter((l: any) => {
        if (!l) return false;
        const lId = l.id ? String(l.id) : '';
        if (lId && cloudLedgerIds.has(lId)) return false;
        // If this entry previously came from Firestore cache and is now absent in cloud, it was deleted in Firestore
        if (lId && prevCloudLedgerIds.has(lId)) return false;
        const poKey = normalizePo(l.purchaseOrderNo);
        if (poKey && (isDeletedPo(poKey) || (lId && isDeletedPo(lId)))) return false;
        // Keep genuine unsynced entries if explicitly marked OR tied to an active local PO/procurement order
        if (l._unsynced === true || l.pendingSync === true) return true;
        return Boolean(poKey && (placedOrderMap.has(poKey) || activeProcPos.has(poKey)));
      });
      historicalLedgers = [...cloudLedgers, ...validUnsyncedLocal];
      if (typeof window !== 'undefined') {
        try {
          localStorage.setItem('ledgers', JSON.stringify(historicalLedgers));
        } catch {}
      }
    } else {
      historicalLedgers = [...cloudLedgers, ...localLedgers];
    }

    // Multi-buyer ledger records map
    const ledgerBuyerMap = new Map<string, { poKey: string; buyer: string; supplier?: string; date?: any; qty: number; rate: number; amount: number; brand?: string; product?: string; id?: string }>();
    const supplierNamesByPo = new Map<string, string>();

    historicalLedgers.forEach(l => {
      if (!l || !l.purchaseOrderNo) return;
      const poKey = normalizePo(l.purchaseOrderNo);
      if (!poKey || isDeletedPo(poKey) || isDeletedPo(l.id)) return;

      if (l.partyType === 'Supplier' && l.partyName) {
        supplierNamesByPo.set(poKey, l.partyName);
      } else if (l.partyType === 'Buyer') {
        const buyer = String(l.partyName || 'General Merchant').trim();
        const buyerKey = `${poKey}__${normalizePartyStrict(buyer)}__${l.id || ''}`;
        if (!ledgerBuyerMap.has(buyerKey)) {
          ledgerBuyerMap.set(buyerKey, {
            poKey,
            buyer,
            date: l.date,
            qty: Number(l.qty) || 0,
            rate: Number(l.rate) || 0,
            amount: Number(l.amount) || 0,
            brand: l.brand || l.product || l.variety || l.itemName,
            id: l.id
          });
        }
      }
    });

    // Track sub-order keys that belong to grouped batches so they are not treated as independent orders
    const groupedSubOrderIds = new Set<string>();
    Array.from(placedOrderMap.values()).forEach(ord => {
      const parentPoKey = normalizePo(ord.purchaseOrderNo || ord.id);
      if (ord.originalOrders && Array.isArray(ord.originalOrders) && ord.originalOrders.length > 0) {
        ord.originalOrders.forEach((sub: any) => {
          [sub?.id, sub?.orderNo, sub?.subOrderNo, sub?.supplierSubOrderNo, sub?.buyerRequestNo].forEach(idVal => {
            if (idVal) {
              const norm = normalizePo(idVal);
              if (norm && norm !== parentPoKey) {
                groupedSubOrderIds.add(norm);
              }
            }
          });
        });
      }
    });

    // Remove any standalone orders from placedOrderMap that are already inside a grouped order
    groupedSubOrderIds.forEach(subKey => {
      if (placedOrderMap.has(subKey)) {
        placedOrderMap.delete(subKey);
      }
    });

    // Ingest any active orders from procurement_requests that are not already inside a placed batch
    const allProc = [...cloudProc, ...localProc];
    allProc.forEach((proc: any) => {
      if (!proc || !proc.id) return;
      if (proc.status === 'Rejected' || proc.status === 'Draft Order') return;
      if (String(proc.id).startsWith('#ORD-99') || String(proc.id).startsWith('TC-0000') || proc.id === 'ORD-TC-1024') return;
      
      const candidateKeys = [
        proc.id,
        proc.orderNo,
        proc.subOrderNo,
        proc.supplierSubOrderNo,
        proc.buyerRequestNo,
        proc.purchaseOrderNo,
        proc.poNumber
      ].filter(Boolean).map(normalizePo);

      // If any identifier belongs to an already-placed grouped batch or placed order, do not duplicate!
      const isAlreadyGrouped = candidateKeys.some(k => groupedSubOrderIds.has(k) || placedOrderMap.has(k));
      if (isAlreadyGrouped) return;

      const key = normalizePo(proc.purchaseOrderNo || proc.orderNo || proc.id);
      if (!key || isDeletedPo(key)) return;
      if (groupedSubOrderIds.has(key) || placedOrderMap.has(key)) return;

      placedOrderMap.set(key, {
        ...proc,
        purchaseOrderNo: proc.purchaseOrderNo || proc.orderNo || proc.id,
        supplier: sanitizeSupplierName(proc.supplier, 'DIRECT MILL'),
        buyer: String(proc.buyer || proc.partyName || 'General Merchant').trim(),
        product: proc.product || proc.brand || proc.variety || proc.items || 'Standard Rice',
        brand: proc.brand || proc.product || proc.variety || 'Standard Rice',
        qty: Number(proc.qty) || Number(proc.totalQty) || 0,
        rate: Number(proc.rate) || Number(proc.pricePerUnit) || 0
      });
    });

    const results: OperationalPO[] = [];
    const processedPoKeys = new Set<string>();

    // A. Process Placed Orders
    Array.from(placedOrderMap.values()).forEach(ord => {
      const parentPo = ord.purchaseOrderNo || ord.id || '';
      const normParentPo = normalizePo(parentPo);
      if (!normParentPo) return;

      // Handle multi-suborder batch contracts
      if (ord.originalOrders && Array.isArray(ord.originalOrders) && ord.originalOrders.length > 0) {
        // Mark parent PO and ID as processed
        processedPoKeys.add(normParentPo);
        if (ord.id) processedPoKeys.add(normalizePo(ord.id));
        if (ord.purchaseOrderNo) processedPoKeys.add(normalizePo(ord.purchaseOrderNo));

        ord.originalOrders.forEach((sub: any, sIdx: number) => {
          const supplier = sanitizeSupplierName(sub.supplier || sub.seller || ord.supplier || ord.seller, 'DIRECT MILL');
          const subId = resolveSubOrderNumber(sub, sIdx, supplier);
          const normSubId = normalizePo(subId);
          const normSubPo = normalizePo(sub.purchaseOrderNo);

          // Confidential Grouped PO reference (e.g. TC-K8M492)
          const poNumber = resolveGroupedPoNumber(ord);

          const subUniqueRef = String(sub.id || sub.subOrderId || sub.subOrderNo || sub.orderNo || `${normSubId}_${sIdx}`).trim().toUpperCase();
          const rowKey = `${normParentPo}_${subUniqueRef}`;

          if (processedPoKeys.has(rowKey)) return;
          processedPoKeys.add(rowKey);
          if (normSubPo) processedPoKeys.add(normSubPo);
          if (poNumber) processedPoKeys.add(normalizePo(poNumber));

          const dateMeta = parseOperationalDate(sub.date || ord.date || ord.createdAt);
          const buyer = String(sub.buyer || sub.partyName || ord.buyer || 'General Merchant').trim();
          
          // Accurately resolve brand without falling back to hardcoded 1121 Sella Rice
          const brand = String(
            sub.brand ||
            sub.product ||
            sub.variety ||
            sub.itemName ||
            (ord.brand && !ord.brand.startsWith('TC Grouped') ? ord.brand : '') ||
            (ord.product && !ord.product.startsWith('TC Grouped') ? ord.product : '') ||
            (ord.items && !ord.items.startsWith('TC Grouped') ? ord.items.replace(/\(\d+.*$/, '').trim() : '') ||
            'Standard Rice'
          ).trim();

          const poQtl = Number(sub.qty || sub.totalQty) || 0;
          if (poQtl <= 0) return;

          let rate = Number(sub.rate || sub.pricePerUnit) || Number(ord.rate) || 0;
          if (rate <= 0 && ord.totalAmount && ord.qty) {
            rate = Math.round(Number(ord.totalAmount) / Number(ord.qty));
          }

          // Link Arrival Entry SPECIFICALLY for this individual sub-order.
          // CRITICAL: NEVER fall back to arrivedPoMap.get(normParentPo) because that holds the entire truck total!
          const normPartyStrict = normalizePartyStrict(buyer);
          const normSubRawId = sub.id ? normalizePo(sub.id) : '';
          const normSubUniqueRef = subUniqueRef ? normalizePo(subUniqueRef) : '';
          const normSubOrderNo = (sub.supplierSubOrderNo || sub.subOrderId || sub.orderNo) ? normalizePo(sub.supplierSubOrderNo || sub.subOrderId || sub.orderNo) : '';
          const normIdxKey = normalizePo(`sub-${sIdx}`);

          const matchedArrivalRows: any[] = [];
          const seenArrivalIds = new Set<string>();

          uniqueArrivals.forEach((arr, arrIdx) => {
            if (!arr) return;
            const rowId = arr.id || `arr-${arr.purchaseOrderNo || ''}-${arr.partyName || ''}-${arr.qty || 0}-${arrIdx}`;
            if (seenArrivalIds.has(rowId)) return;

            const arrPo = normalizePo(arr.purchaseOrderNo || arr.poNo || arr.mainPoNo);
            const arrSubId = arr.subOrderId ? normalizePo(arr.subOrderId) : '';
            const arrSubNo = arr.subOrderNo ? normalizePo(arr.subOrderNo) : '';
            const arrPartyStrict = normalizePartyStrict(arr.partyName || arr.originalBuyer || arr.buyer);

            let isMatch = false;

            // 1. Direct Sub-order identifier match
            if (arrSubId && (
              arrSubId === normSubId || 
              arrSubId === normSubRawId || 
              arrSubId === normSubOrderNo || 
              arrSubId === normIdxKey || 
              arrSubId === normSubUniqueRef
            )) {
              isMatch = true;
            } else if (arrSubNo && (
              arrSubNo === normSubId || 
              arrSubNo === normSubRawId || 
              arrSubNo === normSubOrderNo || 
              arrSubNo === normIdxKey || 
              arrSubNo === normSubUniqueRef
            )) {
              isMatch = true;
            }
            // 2. Parent PO match + Buyer Name match (strictly excluding multi-buyer summary labels like "& 7 others")
            else if (
              (arrPo === normParentPo || (poNumber && arrPo === normalizePo(poNumber))) &&
              arrPartyStrict && 
              normPartyStrict && 
              !arrPartyStrict.includes('other')
            ) {
              if (arrPartyStrict === normPartyStrict) {
                isMatch = true;
              } else if (arrPartyStrict.length >= 5 && normPartyStrict.length >= 5) {
                if (arrPartyStrict.includes(normPartyStrict) || normPartyStrict.includes(arrPartyStrict)) {
                  isMatch = true;
                }
              }
            }

            if (isMatch) {
              seenArrivalIds.add(rowId);
              matchedArrivalRows.push(arr);
            }
          });

          let arrivalQtl = 0;
          let billNo: string | undefined = undefined;

          if (matchedArrivalRows.length > 0) {
            arrivalQtl = matchedArrivalRows.reduce((sum, r) => sum + (Number(r.qty) || 0), 0);
            billNo = matchedArrivalRows.map(r => String(r.billNo || '').trim()).find(Boolean) || (sub.actualSupplierBillNo || sub.billNo || '').trim() || undefined;
          } else if (uniqueArrivals.length === 0 && (sub.isArrived === true || sub.status === 'Arrived')) {
            // Cold start fallback if arrivals could not be loaded from storage
            const recQty = Number(sub.arrivedQty);
            arrivalQtl = (!isNaN(recQty) && recQty > 0 && recQty <= poQtl * 2) ? recQty : poQtl;
            billNo = (sub.actualSupplierBillNo || sub.billNo || '').trim() || undefined;
          } else {
            // Sub-order has NOT been entried in Arrival Entry -> 0 QTL arrived, strictly Pending Loading
            arrivalQtl = 0;
            billNo = (sub.actualSupplierBillNo || sub.billNo || '').trim() || undefined;
          }

          const difference = arrivalQtl - poQtl;

          let status: 'Arrived' | 'Pending Loading' | 'Partial Arrival' = 'Pending Loading';
          if (arrivalQtl >= poQtl && poQtl > 0) {
            status = 'Arrived';
          } else if (arrivalQtl > 0) {
            status = 'Partial Arrival';
          } else {
            status = 'Pending Loading';
          }

          results.push({
            id: `po-${rowKey}`,
            poNumber,
            subOrderId: subId,
            date: dateMeta.displayLong,
            dateShort: dateMeta.displayShort,
            dateGroupKey: dateMeta.groupKey,
            dateTimestamp: dateMeta.timestamp,
            buyer,
            supplier,
            brand,
            poQtl,
            arrivalQtl,
            rate,
            difference,
            status,
            billNo,
            rawOrder: sub
          });
        });
      } else {
        // Single PO Order
        if (processedPoKeys.has(normParentPo)) return;
        processedPoKeys.add(normParentPo);
        if (ord.id) processedPoKeys.add(normalizePo(ord.id));
        if (ord.purchaseOrderNo) processedPoKeys.add(normalizePo(ord.purchaseOrderNo));

        const dateMeta = parseOperationalDate(ord.date || ord.createdAt);
        const buyer = String(ord.buyer || ord.partyName || 'General Merchant').trim();
        const supplier = sanitizeSupplierName(ord.supplier || ord.seller, 'DIRECT MILL');
        
        const brand = String(
          ord.brand ||
          ord.product ||
          ord.variety ||
          ord.itemName ||
          (ord.items && !ord.items.startsWith('TC Grouped') ? ord.items.replace(/\(\d+.*$/, '').trim() : '') ||
          'Standard Rice'
        ).trim();

        let poQtl = Number(ord.qty || ord.totalQty) || 0;
        if (poQtl <= 0 && ord.items) {
          poQtl = parseFloat(ord.items.match(/\d+(\.\d+)?/)?.[0] || '0');
        }
        if (poQtl <= 0) return;

        let rate = Number(ord.rate) || 0;
        if (rate <= 0 && ord.totalAmount) {
          rate = Math.round(Number(ord.totalAmount) / poQtl);
        } else if (rate <= 0 && ord.total) {
          const rawAmt = parseFloat(String(ord.total).replace(/[^0-9.]/g, ''));
          if (rawAmt && poQtl) rate = Math.round(rawAmt / poQtl);
        }

        const subId = resolveSubOrderNumber(ord, 0, supplier);
        const normSubId = normalizePo(subId);

        // Link Arrival Entry for Single PO Order
        const arrData = arrivedPoMap.get(normParentPo) || (normSubId ? arrivedPoMap.get(normSubId) : null) || { totalQty: 0, billNos: new Set(), rows: [] };
        const normParty = normalizePartyStrict(buyer);
        let arrivalQtl = 0;
        let billNo = Array.from(arrData.billNos)[0] || ord.actualSupplierBillNo || ord.billNo || undefined;

        if (arrData.rows.length > 0) {
          const matchingRows = arrData.rows.filter(r => {
            const rParty = normalizePartyStrict(r.partyName || r.originalBuyer || r.buyer);
            if (normParty && rParty) {
              if (normParty === rParty) return true;
              if (normParty.length >= 5 && rParty.length >= 5 && (normParty.includes(rParty) || rParty.includes(normParty))) return true;
            }
            return !r.partyName;
          });
          if (matchingRows.length > 0) {
            arrivalQtl = matchingRows.reduce((sum, r) => sum + (Number(r.qty) || 0), 0);
            billNo = matchingRows.map(r => String(r.billNo || '').trim()).find(Boolean) || billNo;
          } else {
            arrivalQtl = Math.min(poQtl, arrData.totalQty);
          }
        } else if (ord.isArrived === true || ord.status === 'Arrived') {
          arrivalQtl = Number(ord.arrivedQty) || poQtl;
        }
        const difference = arrivalQtl - poQtl;

        let status: 'Arrived' | 'Pending Loading' | 'Partial Arrival' = 'Pending Loading';
        if (arrivalQtl >= poQtl && poQtl > 0) {
          status = 'Arrived';
        } else if (arrivalQtl > 0) {
          status = 'Partial Arrival';
        } else {
          status = 'Pending Loading';
        }

        const poNumber = resolveGroupedPoNumber(ord);

        results.push({
          id: `po-${normParentPo}`,
          poNumber: poNumber,
          subOrderId: subId,
          date: dateMeta.displayLong,
          dateShort: dateMeta.displayShort,
          dateGroupKey: dateMeta.groupKey,
          dateTimestamp: dateMeta.timestamp,
          buyer,
          supplier,
          brand,
          poQtl,
          arrivalQtl,
          rate,
          difference,
          status,
          billNo,
          rawOrder: ord
        });
      }
    });

    // B. Historical Ledger Reconciliation (if PO / Buyer not present in placed_orders)
    ledgerBuyerMap.forEach((rec, buyerRowKey) => {
      const { poKey, buyer } = rec;
      if (isDeletedPo(poKey) || (rec.id && isDeletedPo(rec.id))) return;
      const normParty = normalizePartyStrict(buyer);
      const rowKey = `${poKey}_${normParty}`;
      if (placedOrderMap.has(poKey) || processedPoKeys.has(poKey) || processedPoKeys.has(rowKey) || groupedSubOrderIds.has(poKey)) return;
      processedPoKeys.add(rowKey);

      const supplier = sanitizeSupplierName(supplierNamesByPo.get(poKey) || rec.supplier, 'DIRECT MILL');
      const dateMeta = parseOperationalDate(rec.date);
      const poQtl = Number(rec.qty) || 0;
      if (poQtl <= 0) return;

      let rate = Number(rec.rate) || 0;
      if (rate <= 0 && rec.amount && poQtl) {
        rate = Math.round(Number(rec.amount) / poQtl);
      }

      // Check arrival entry for brand and arrival qty SPECIFICALLY for this party
      const arrData = arrivedPoMap.get(poKey) || { totalQty: 0, billNos: new Set(), rows: [] };
      const partyArrivalRows = arrData.rows.filter(r => {
        const rParty = normalizePartyStrict(r.partyName || r.originalBuyer || r.buyer);
        if (normParty && rParty) {
          if (normParty === rParty) return true;
          if (normParty.length >= 5 && rParty.length >= 5 && (normParty.includes(rParty) || rParty.includes(normParty))) return true;
        }
        return false;
      });

      let arrivalQtl = 0;
      let billNo: string | undefined = undefined;

      if (partyArrivalRows.length > 0) {
        arrivalQtl = partyArrivalRows.reduce((sum, r) => sum + (Number(r.qty) || 0), 0);
        billNo = partyArrivalRows.map(r => String(r.billNo || '').trim()).find(Boolean) || undefined;
      } else if (arrData.rows.length === 1 && (!arrData.rows[0].partyName || arrData.rows[0].partyName === 'General Merchant')) {
        arrivalQtl = Math.min(poQtl, arrData.totalQty);
        billNo = Array.from(arrData.billNos)[0] || undefined;
      } else {
        arrivalQtl = 0;
      }

      const difference = arrivalQtl - poQtl;
      const brand = String(partyArrivalRows[0]?.brand || arrData.rows[0]?.brand || rec.brand || rec.product || 'Standard Rice').trim();

      let status: 'Arrived' | 'Pending Loading' | 'Partial Arrival' = 'Pending Loading';
      if (arrivalQtl >= poQtl && poQtl > 0) {
        status = 'Arrived';
      } else if (arrivalQtl > 0) {
        status = 'Partial Arrival';
      } else {
        status = 'Pending Loading';
      }

      results.push({
        id: `po-hist-${poKey}-${normParty}-${rec.id || ''}`,
        poNumber: poKey,
        date: dateMeta.displayLong,
        dateShort: dateMeta.displayShort,
        dateGroupKey: dateMeta.groupKey,
        dateTimestamp: dateMeta.timestamp,
        buyer,
        supplier,
        brand,
        poQtl,
        arrivalQtl,
        rate,
        difference,
        status,
        billNo
      });
    });

    // Robust deduplication pass: Guarantee an order is never shown twice with different brands
    const dedupedResults: OperationalPO[] = [];
    const seenOrderKeys = new Set<string>();

    for (const po of results) {
      const normPo = normalizePo(po.poNumber);
      const normSubId = po.subOrderId ? normalizePo(po.subOrderId) : '';
      const normBuyer = normalizeParty(po.buyer);

      const normBrand = normalizeParty(po.brand);
      // Unique deduplication key: preserves distinct suborders/brands for the same buyer while preventing exact duplicate rows
      const uniqueKey = po.id || `${normPo}__${normSubId}__${normBuyer}__${normBrand}__${po.poQtl}`;

      if (seenOrderKeys.has(uniqueKey)) {
        continue;
      }

      seenOrderKeys.add(uniqueKey);
      dedupedResults.push(po);
    }

    // Filter out any deleted PO
    const activeResults = dedupedResults.filter(po => {
      const normPo = normalizePo(po.poNumber);
      const normId = normalizePo(po.id);
      const normSub = po.subOrderId ? normalizePo(po.subOrderId) : '';
      if (isDeletedPo(normPo) || isDeletedPo(normId) || (normSub && isDeletedPo(normSub))) {
        return false;
      }
      return true;
    });

    if (activeResults.length === 0) {
      return [];
    }

    // Sort chronologically by dateTimestamp (newest date first)
    const sorted = activeResults.sort((a, b) => b.dateTimestamp - a.dateTimestamp);
    operationalOrdersMemCache = { data: sorted, timestamp: Date.now() };
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem('cached_operational_orders', JSON.stringify(sorted));
      } catch (e) {}
    }
    return sorted;
  } catch (error) {
    console.error('Error fetching operational orders:', error);
    return [];
  }
}

/**
 * Format Quantity (e.g. 500 QTL)
 */
export function formatQtl(qtl: number | undefined | null): string {
  if (qtl === undefined || qtl === null || isNaN(qtl)) return '0 QTL';
  const clean = Number(qtl);
  return `${clean.toLocaleString('en-IN', { maximumFractionDigits: 2 })} QTL`;
}

/**
 * Format Difference Quantity with explicit + or - sign
 */
export function formatDifference(diff: number | undefined | null): {
  text: string;
  colorClass: string;
  badgeClass: string;
} {
  if (diff === undefined || diff === null || isNaN(diff)) {
    return { text: '0 QTL', colorClass: 'text-slate-500', badgeClass: 'bg-slate-100 text-slate-700 dark:bg-neutral-800 dark:text-slate-300' };
  }

  const clean = Number(diff);
  if (clean > 0) {
    return {
      text: `+${clean.toLocaleString('en-IN', { maximumFractionDigits: 2 })} QTL`,
      colorClass: 'text-emerald-600 dark:text-emerald-400 font-bold',
      badgeClass: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20'
    };
  } else if (clean < 0) {
    return {
      text: `${clean.toLocaleString('en-IN', { maximumFractionDigits: 2 })} QTL`,
      colorClass: 'text-rose-600 dark:text-rose-400 font-bold',
      badgeClass: 'bg-rose-500/10 text-rose-700 dark:text-rose-400 border border-rose-500/20'
    };
  } else {
    return {
      text: '0 QTL',
      colorClass: 'text-slate-600 dark:text-slate-400 font-medium',
      badgeClass: 'bg-slate-100 text-slate-700 dark:bg-neutral-800 dark:text-slate-300'
    };
  }
}

/**
 * Safely extracts the total quantity / volume in QTL from any placed order
 * Checks constituent sub-orders first, then totalQty, items text, or qty.
 */
export function getPlacedOrderVolume(ord: any): number {
  if (!ord) return 0;
  if (Array.isArray(ord.originalOrders) && ord.originalOrders.length > 0) {
    const subSum = ord.originalOrders.reduce((sum: number, sub: any) => {
      const q = parseFloat(sub?.qty || sub?.quantity || sub?.totalQty || "0") || 0;
      return sum + q;
    }, 0);
    if (subSum > 0) return subSum;
  }
  return parseFloat(ord.totalQty || ord.items?.match(/\d+(\.\d+)?/)?.[0] || ord.qty || "0") || 0;
}

function getOrderFreshnessMs(ord: any): number {
  if (!ord || typeof ord !== 'object') return 0;
  const candidates = [
    ord.lastUpdated,
    ord.updatedAt,
    ord.acknowledgedAt,
    ord.dispatchedAt,
    ord.arrivedAt,
    ord.purchaseOrderSentAt,
    ord.createdAt,
  ];
  let best = 0;
  for (const val of candidates) {
    if (!val) continue;
    const ms = typeof val === 'number' ? val : Date.parse(String(val));
    if (!isNaN(ms) && ms > best) best = ms;
  }
  return best;
}

function getOrderSubQtyCompleteness(ord: any): { subCount: number; validQtyCount: number } {
  if (!ord || !Array.isArray(ord.originalOrders)) return { subCount: 0, validQtyCount: 0 };
  let validQtyCount = 0;
  for (const sub of ord.originalOrders) {
    const q = parseFloat(sub?.qty || sub?.quantity || sub?.totalQty || '0') || 0;
    if (q > 0) validQtyCount++;
  }
  return { subCount: ord.originalOrders.length, validQtyCount };
}

function pickPreferredPlacedOrder(existing: any, candidate: any): any {
  const prevComp = getOrderSubQtyCompleteness(existing);
  const nextComp = getOrderSubQtyCompleteness(candidate);

  // Never overwrite a multi-buyer grouped PO with a truncated/partial stub
  if (nextComp.validQtyCount > prevComp.validQtyCount && nextComp.subCount >= prevComp.subCount) {
    return candidate;
  }
  if (prevComp.validQtyCount > nextComp.validQtyCount && prevComp.subCount >= nextComp.subCount) {
    return existing;
  }
  if (prevComp.subCount > 1 && nextComp.subCount === 1) {
    return existing;
  }
  if (nextComp.subCount > 1 && prevComp.subCount === 1) {
    return candidate;
  }

  const prevMs = getOrderFreshnessMs(existing);
  const nextMs = getOrderFreshnessMs(candidate);
  if (nextMs > prevMs) return candidate;
  if (prevMs > nextMs) return existing;

  const existingHasHash = String(existing?.id || '').trim().startsWith('#');
  const candidateHasHash = String(candidate?.id || '').trim().startsWith('#');
  if (existingHasHash && !candidateHasHash) return candidate;

  return existing;
}

/**
 * Normalizes, filters, and deduplicates placed orders to match canonical Placed Orders view
 */
export function getValidDeduplicatedPlacedOrders(placedList: any[]): any[] {
  if (!Array.isArray(placedList)) return [];

  const deletedPlacedSet = getDeletedPlacedOrderIds();
  const isDeleted = (id: any) => {
    if (!id) return false;
    const norm = String(id).trim().toLowerCase().replace(/^#/, '');
    return deletedPlacedSet.has(norm);
  };

  if (typeof localStorage !== 'undefined') {
    const isCleared =
      localStorage.getItem('cleared_placed_orders') === 'true' ||
      localStorage.getItem('placed_orders_cleared_all') === 'true';
    if (isCleared) {
      try {
        const rawPlaced = localStorage.getItem('placed_orders');
        if (!rawPlaced || JSON.parse(rawPlaced).length === 0) {
          return [];
        }
      } catch {
        return [];
      }
    }
  }

  const uniqueMap = new Map<string, any>();

  placedList.forEach((o: any) => {
    if (!o || !o.id) return;
    const normKey = String(o.id).trim().toLowerCase().replace(/^#/, '');

    // Ignore deleted orders
    if (isDeleted(o.id) || isDeleted(normKey)) return;

    // Ignore test / mock orders
    if (o.id === 'ORD-TC-1024' || String(o.id).startsWith('#ORD-99') || String(o.id).startsWith('TC-0000')) return;

    // Exclude draft, rejected, or pending approval orders
    const status = String(o.status || '').trim().toLowerCase();
    if (status === 'pending approval' || status === 'draft order' || status === 'rejected') return;

    if (!uniqueMap.has(normKey)) {
      uniqueMap.set(normKey, o);
    } else {
      uniqueMap.set(normKey, pickPreferredPlacedOrder(uniqueMap.get(normKey), o));
    }
  });

  return Array.from(uniqueMap.values());
}

/**
 * Reconciles authoritative Firestore placed_orders with localStorage fallback entries.
 * Firestore documents take strict precedence so stale localStorage copies (e.g. pre-recovery
 * partial records) can never override authoritative cloud records, while unsynced local-only
 * orders remain visible until persisted to Firestore.
 */
export function reconcilePlacedOrdersWithCloud(cloudOrders: any[], localOrders: any[]): any[] {
  const validCloud = getValidDeduplicatedPlacedOrders(Array.isArray(cloudOrders) ? cloudOrders : []);
  if (!Array.isArray(localOrders) || localOrders.length === 0) {
    return validCloud;
  }

  const cloudKeys = new Set<string>(
    validCloud.map((o: any) => String(o.id).trim().toLowerCase().replace(/^#/, ''))
  );

  // Only include local entries whose normalized ID is not already governed by Firestore
  const localOnly = localOrders.filter((o: any) => {
    if (!o || !o.id) return false;
    const normKey = String(o.id).trim().toLowerCase().replace(/^#/, '');
    return !cloudKeys.has(normKey);
  });

  return getValidDeduplicatedPlacedOrders([...validCloud, ...localOnly]);
}

