import assert from 'node:assert/strict';
import {
  clearUserScopedDataCaches,
  ensureSessionCacheOwner,
  getCollectionDocs,
  invalidateCollectionCache,
  seedCollectionCache,
} from '../src/lib/firebase';
import { computeDashboardOrderMetrics } from '../src/utils/dashboardOrderMetrics';
import {
  getPerfSnapshot,
  perfEnd,
  perfMark,
  perfRecordFirestoreOp,
  perfStart,
  resetPerfMetrics,
} from '../src/utils/perfMonitor';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed++;
    console.log(`✅ PASS: ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`❌ FAIL: ${name}\n  ->`, err?.stack || err?.message || err);
  }
}

function installMockStorage() {
  const map = new Map<string, string>();
  const local = {
    get length() { return map.size; },
    key: (idx: number) => Array.from(map.keys())[idx] ?? null,
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => { map.set(k, String(v)); },
    removeItem: (k: string) => { map.delete(k); },
    clear: () => { map.clear(); },
  };
  (globalThis as any).localStorage = local;
  if (typeof (globalThis as any).window === 'undefined') {
    (globalThis as any).window = globalThis;
  }
  return map;
}

async function main() {
  console.log('=== TEJAS CANVASSING: PERFORMANCE CACHE ISOLATION & TELEMETRY TESTS ===\n');
  const prevLS = (globalThis as any).localStorage;
  const store = installMockStorage();

  try {
    await test('1. User switch & ensureSessionCacheOwner purges previous user cached financial datasets', () => {
      invalidateCollectionCache();
      store.clear();

      store.set('userRole', 'admin');
      store.set('userId', 'admin-tejas-01');
      ensureSessionCacheOwner('admin:admin-tejas-01');

      store.set('placed_orders', JSON.stringify([{ id: 'TC-SECRET-1', qty: 100 }]));
      store.set('ledgers', JSON.stringify([{ id: 'LEDG-B-1', qty: 100 }]));
      store.set('cached_operational_orders', JSON.stringify([{ id: 'po-1' }]));
      store.set('firestore_cache_arrival_sheets', JSON.stringify([{ id: 'sheet-1' }]));
      seedCollectionCache('placed_orders', [{ id: 'TC-SECRET-1', qty: 100 }]);

      const scoped=['arrival_sheets','patti_export_history_v1','patti_cleared_registry_v1'];
      scoped.forEach(k=>store.set(k,'draft'));
      // Switch authenticated user -> merchant
      store.set('userRole', 'merchant');
      store.set('userId', 'buyer-uid-999');
      ensureSessionCacheOwner('merchant:buyer-uid-999');

      scoped.forEach(k=>assert.equal(store.get(k),undefined));
      assert.strictEqual(store.get('placed_orders'), undefined, 'placed_orders cache must be purged across user switch');
      assert.strictEqual(store.get('ledgers'), undefined, 'ledgers cache must be purged across user switch');
      assert.strictEqual(store.get('cached_operational_orders'), undefined, 'cached_operational_orders must be purged');
      assert.strictEqual(store.get('firestore_cache_arrival_sheets'), undefined, 'firestore_cache_* must be purged');
      ensureSessionCacheOwner('admin:admin-tejas-01');
      scoped.forEach(k=>assert.equal(store.get(k),'draft'));
    });

    await test('2. clearUserScopedDataCaches wipes all scoped storage and memory caches on logout', () => {
      store.set('userRole', 'admin');
      store.set('userId', 'admin-tejas-01');
      ensureSessionCacheOwner('admin:admin-tejas-01');
      store.set('placed_orders', '[{"id":"TC-1"}]');
      store.set('ledgers', '[{"id":"L-1"}]');
      store.set('firestore_cache_patti_cleared_registry', '[{"id":"P-1"}]');
      seedCollectionCache('ledgers', [{ id: 'L-1' }]);

      clearUserScopedDataCaches();

      assert.strictEqual(store.get('placed_orders'), undefined);
      assert.strictEqual(store.get('ledgers'), undefined);
      assert.strictEqual(store.get('firestore_cache_patti_cleared_registry'), undefined);
      assert.strictEqual(store.get('tejas_cache_owner_v1'), undefined);
    });

    await test('3. seedCollectionCache serves subsequent getCollectionDocs in 0ms without hitting network or duplicating reads', async () => {
      invalidateCollectionCache();
      store.clear();
      (globalThis as any).__TEJAS_PERF_ENABLED__ = true;
      resetPerfMetrics();

      store.set('userRole', 'admin');
      store.set('userId', 'admin-tejas-01');
      seedCollectionCache('placed_orders', [
        { id: 'TC-CACHE-1', poNumber: 'TC-CACHE-1', qty: 120, rate: 5000, officialPlacedAt: '2026-12-18T05:00:00.000Z' },
      ]);

      const docs = await getCollectionDocs('placed_orders', false);
      assert.strictEqual(docs.length, 1);
      assert.strictEqual(docs[0].id, 'TC-CACHE-1');

      const snap = getPerfSnapshot();
      assert.strictEqual(snap.totals.firestoreNetworkReads, 0, 'Warm seeded memory cache must perform 0 network reads');
      assert.strictEqual(snap.totals.firestoreForceFreshCalls, 0);
      assert.strictEqual(snap.firestoreOps[0]?.outcome, 'hit_memory');
    });

    await test('4. perfMonitor records timing spans & counts only with zero PII/token fields', () => {
      (globalThis as any).__TEJAS_PERF_ENABLED__ = true;
      resetPerfMetrics();
      perfMark('bench:start');
      const t = perfStart();
      perfEnd('dashboard:metrics_compute', t, { placed: 10, ledgers: 20 });
      perfRecordFirestoreOp({
        collection: 'ledgers',
        op: 'onSnapshotUpdate',
        outcome: 'listener',
        docCount: 20,
        durationMs: 12.5,
        forceFresh: false,
      });

      const snap = getPerfSnapshot();
      const serialized = JSON.stringify(snap);
      assert.ok(snap.marks['bench:start'] >= 0);
      assert.strictEqual(snap.totals.firestoreDocsDownloaded, 20);
      assert.ok(!serialized.includes('@'), 'Telemetry must not contain emails');
      assert.ok(!serialized.includes('Bearer'), 'Telemetry must not contain auth tokens');
    });

    await test('5. Dashboard Ordered QTL calculation still uses Ledger truth and excludes Arrived QTL double counting', () => {
      const refNow = new Date('2026-12-18T08:00:00.000Z');
      const metrics = computeDashboardOrderMetrics(
        [
          { id: 'TC-Q1', poNumber: 'TC-Q1', qty: 100, rate: 5000, officialPlacedAt: '2026-12-18T04:00:00.000Z' },
        ],
        [],
        {
          ledgersList: [
            { id: 'LEDG-B-Q1', purchaseOrderNo: 'TC-Q1', subOrderId: 'S1', partyType: 'Buyer', qty: 40, status: 'Arrived' },
            { id: 'LEDG-B-Q1-pending-1', purchaseOrderNo: 'TC-Q1', subOrderId: 'S1', partyType: 'Buyer', qty: 60, status: 'Placed' },
            { id: 'LEDG-S-Q1', purchaseOrderNo: 'TC-Q1', subOrderId: 'S1', partyType: 'Supplier', qty: 40, status: 'Arrived' },
            { id: 'LEDG-S-Q1-pending-2', purchaseOrderNo: 'TC-Q1', subOrderId: 'S1', partyType: 'Supplier', qty: 60, status: 'Placed' },
          ],
          referenceNow: refNow,
        }
      );
      assert.strictEqual(metrics.todayPlacedQtls, 100);
      assert.strictEqual(metrics.totalApprovedQtls, 100);
    });
  } finally {
    delete (globalThis as any).__TEJAS_PERF_ENABLED__;
    (globalThis as any).localStorage = prevLS;
    try {
      const { terminate } = await import('firebase/firestore');
      const { db } = await import('../src/lib/firebase');
      if (db) await terminate(db).catch(() => {});
    } catch {}
  }

  console.log(`\n=== SUMMARY: ${passed} passed, ${failed} failed (total ${passed + failed}) ===`);
  if (failed > 0) process.exitCode = 1;
}

main();
