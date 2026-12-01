import fs from "fs";
import path from "path";

export type MillerUpdateType = "BILL_UPLOADED" | "TRUCK_LOADED" | "PO_ACCEPTED";

export interface MillerUpdateRecord {
  id: string;
  type: MillerUpdateType;
  poNumber: string;
  subOrderNo?: string;
  buyerName?: string;
  billNo?: string;
  billUrl?: string;
  fileName?: string;
  millerName: string;
  vehicleNumber?: string;
  driverPhone?: string;
  weighbridgeSlip?: string;
  loadedQuantity?: number;
  loadingDate?: string;
  loadingNumber?: string;
  loadingId?: string;
  status?: string;
  timestamp: string; // ISO string
  read: boolean;
  createdAt: string;
  rawPayload?: any;
}

const DATA_DIR = process.env.VERCEL ? "/tmp" : path.join(process.cwd(), "data");
const UPDATES_FILE = path.join(DATA_DIR, "miller_updates.json");

// In-memory cache
const updatesStore = new Map<string, MillerUpdateRecord>();

function ensureDataDir() {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
  } catch (err) {
    console.warn("[MillerUpdatesStore] Could not create data dir:", err);
  }
}

function loadFromDisk() {
  try {
    ensureDataDir();
    if (fs.existsSync(UPDATES_FILE)) {
      const content = fs.readFileSync(UPDATES_FILE, "utf-8");
      const records: MillerUpdateRecord[] = JSON.parse(content);
      for (const r of records) {
        if (r && r.id) {
          updatesStore.set(r.id, r);
        }
      }
    }
  } catch (err) {
    console.warn("[MillerUpdatesStore] Could not load updates from disk:", err);
  }
}

function persistToDisk() {
  try {
    ensureDataDir();
    const array = Array.from(updatesStore.values());
    fs.writeFileSync(UPDATES_FILE, JSON.stringify(array, null, 2), "utf-8");
  } catch (err) {
    console.warn("[MillerUpdatesStore] Could not persist updates to disk:", err);
  }
}

// Initial load on boot
loadFromDisk();

export function addMillerUpdate(update: MillerUpdateRecord): MillerUpdateRecord {
  updatesStore.set(update.id, update);
  persistToDisk();
  return update;
}

export function isSyntheticTestUpdate(u?: Partial<MillerUpdateRecord> | null): boolean {
  if (!u) return true;
  const po = String(u.poNumber || "").trim().toUpperCase();
  if (po.startsWith("TEST-") || (u.rawPayload && u.rawPayload.isTest === true)) {
    return true;
  }
  // Specific historical Nov-2026 synthetic truck simulation flood (never block genuine POs by number)
  if (
    String(u.id || "").startsWith("upd_17954") &&
    u.type === "TRUCK_LOADED" &&
    String(u.vehicleNumber || "").trim().toUpperCase() === "KA-01-AB-1234" &&
    String(u.weighbridgeSlip || "").trim().toUpperCase() === "WB-1002"
  ) {
    return true;
  }
  return false;
}

export function deduplicateMillerUpdates(records: MillerUpdateRecord[]): MillerUpdateRecord[] {
  const deduped = new Map<string, MillerUpdateRecord>();
  const sorted = [...records].sort(
    (a, b) => new Date(b.timestamp || b.createdAt || 0).getTime() - new Date(a.timestamp || a.createdAt || 0).getTime()
  );

  for (const r of sorted) {
    if (!r || !r.id || !r.poNumber) continue;
    const po = String(r.poNumber).trim().toUpperCase();
    const sub = String(r.subOrderNo || r.buyerName || "").trim().toUpperCase();
    let logicalKey = r.id;
    if (r.type === "PO_ACCEPTED") {
      logicalKey = `PO_ACCEPTED|${po}`;
    } else if (r.type === "BILL_UPLOADED") {
      logicalKey = `BILL_UPLOADED|${po}|${sub}|${String(r.billNo || r.billUrl || r.id).trim().toUpperCase()}`;
    } else if (r.type === "TRUCK_LOADED") {
      logicalKey = `TRUCK_LOADED|${po}|${sub}|${String(r.loadingId || r.vehicleNumber || r.id).trim().toUpperCase()}|${String(r.loadingDate || "").trim()}`;
    }

    const existing = deduped.get(logicalKey);
    if (!existing) {
      deduped.set(logicalKey, r);
    } else {
      // Prefer canonical appb_/wh_ IDs or read=false preservation if same precedence
      const rIsCanonical = r.id.startsWith("appb_") || r.id.startsWith("wh_");
      const exIsCanonical = existing.id.startsWith("appb_") || existing.id.startsWith("wh_");
      if (rIsCanonical && !exIsCanonical) {
        deduped.set(logicalKey, { ...r, read: existing.read || r.read });
      }
    }
  }

  return Array.from(deduped.values()).sort(
    (a, b) => new Date(b.timestamp || b.createdAt || 0).getTime() - new Date(a.timestamp || a.createdAt || 0).getTime()
  );
}

export function getAllMillerUpdates(includeTest: boolean = process.env.NODE_ENV === "test"): MillerUpdateRecord[] {
  loadFromDisk();
  const list = Array.from(updatesStore.values()).filter(
    u => includeTest || !isSyntheticTestUpdate(u)
  );
  return deduplicateMillerUpdates(list);
}

export function removeTestUpdates(): number {
  let removed = 0;
  for (const [id, item] of updatesStore.entries()) {
    if (isSyntheticTestUpdate(item)) {
      updatesStore.delete(id);
      removed++;
    }
  }
  if (removed > 0) {
    persistToDisk();
  }
  return removed;
}

export function clearAllMillerUpdates(): void {
  updatesStore.clear();
  persistToDisk();
}

export function getMillerUpdateById(id: string): MillerUpdateRecord | undefined {
  return updatesStore.get(id);
}

export function getUnreadUpdatesCount(): number {
  let count = 0;
  for (const item of updatesStore.values()) {
    if (!item.read) count++;
  }
  return count;
}

export function markUpdateAsRead(id: string): boolean {
  const item = updatesStore.get(id);
  if (!item) return false;
  item.read = true;
  persistToDisk();
  return true;
}

export function markAllUpdatesAsRead(): number {
  let marked = 0;
  for (const item of updatesStore.values()) {
    if (!item.read) {
      item.read = true;
      marked++;
    }
  }
  if (marked > 0) {
    persistToDisk();
  }
  return marked;
}
