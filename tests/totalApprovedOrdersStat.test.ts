import assert from 'assert';
process.env.NODE_ENV = 'test';

// Mock localStorage before importing utils that access browser storage
const mockStorage: Record<string, string> = {};
(globalThis as any).localStorage = {
  getItem: (k: string) => (k in mockStorage ? mockStorage[k] : null),
  setItem: (k: string, v: string) => {
    mockStorage[k] = String(v);
  },
  removeItem: (k: string) => {
    delete mockStorage[k];
  },
  clear: () => {
    Object.keys(mockStorage).forEach((k) => delete mockStorage[k]);
  },
};

import {
  getPlacedOrderVolume,
  getValidDeduplicatedPlacedOrders,
  reconcilePlacedOrdersWithCloud,
} from '../src/utils/orderOperations';
import {
  applySubOrderArrivalUpdate,
  applySubOrderArrivalRevert,
} from '../src/utils/arrivalOrderMerge';
import { addDeletedPlacedOrderIds } from '../src/lib/utils';

function makeRecoveredTc5693(overrides: Record<string, any> = {}) {
  return {
    id: 'TC-5693',
    poNumber: 'TC-5693',
    supplier: 'Bhagwathi Rice and Agro Industries',
    product: 'KESHAR KALI',
    brand: 'KESHAR KALI',
    qty: 187,
    rate: 10700,
    total: '₹ 20,00,900',
    items: 'TC Grouped Orders (187.00 QTLS)',
    status: 'Approved',
    date: '3-Nov-2026',
    originalOrders: [
      { id: 'MA-4482', buyerRequestNo: 'MA-4482', supplierSubOrderNo: 'BRI-0003', subOrderNo: 'BRI-0003', buyer: 'MUDIT AGRO FOODS', product: 'KESHAR KALI', qty: 18, rate: 10700, status: 'Accepted', isArrived: false },
      { id: 'MA-9814', buyerRequestNo: 'MA-9814', supplierSubOrderNo: 'BRI-0004', subOrderNo: 'BRI-0004', buyer: 'P.V.N ENTERPRISES', product: 'KESHAR KALI', qty: 36, rate: 10700, status: 'Accepted', isArrived: false },
      { id: 'MA-9705', buyerRequestNo: 'MA-9705', supplierSubOrderNo: 'BRI-0005', subOrderNo: 'BRI-0005', buyer: 'NICE RICE TRADERS', product: 'KESHAR KALI', qty: 36, rate: 10700, status: 'Accepted', isArrived: false },
      { id: 'MA-6353', buyerRequestNo: 'MA-6353', supplierSubOrderNo: 'BRI-0006', subOrderNo: 'BRI-0006', buyer: 'S.R TRADERS', product: 'KESHAR KALI', qty: 37, rate: 10700, status: 'Accepted', isArrived: false },
      { id: 'MA-6570', buyerRequestNo: 'MA-6570', supplierSubOrderNo: 'BRI-0007', subOrderNo: 'BRI-0007', buyer: 'SLNM TRADING CO', product: 'KESHAR KALI', qty: 60, rate: 10700, status: 'Accepted', isArrived: false },
    ],
    ...overrides,
  };
}

function computeTotalApprovedStats(placedOrders: any[]) {
  const validPlaced = getValidDeduplicatedPlacedOrders(placedOrders);
  let totalApprovedQtls = 0;
  for (const p of validPlaced) {
    totalApprovedQtls += getPlacedOrderVolume(p);
  }
  return { totalApprovedQtls, totalApprovedCount: validPlaced.length, validPlaced };
}

async function runTests() {
  console.log('=== STARTING TOTAL APPROVED ORDERS STAT CARD REGRESSION TESTS ===\n');
  let passed = 0;
  let failed = 0;

  async function test(name: string, fn: () => void | Promise<void>) {
    try {
      (globalThis as any).localStorage.clear();
      await fn();
      console.log(`[PASS] ${name}`);
      passed++;
    } catch (err: any) {
      console.error(`[FAIL] ${name}`);
      console.error(err);
      failed++;
    }
  }

  await test('1. Authoritative Firestore TC-5693 overrides stale localStorage copy and preserves cloud-only orders', () => {
    const cloudOrders = [
      makeRecoveredTc5693(),
      { id: 'TC-9991', qty: 250, status: 'Accepted', originalOrders: [{ id: 'MA-1', buyer: 'BUYER A', qty: 250, rate: 8000 }] },
      { id: 'TC-9992', qty: 100, status: 'Arrived', originalOrders: [{ id: 'MA-2', buyer: 'BUYER B', qty: 100, rate: 9000, isArrived: true, arrivedQty: 100 }] },
    ];

    // Simulate stale localStorage: outdated single-buyer TC-5693 + missing cloud order TC-9992 + fresh local unsynced order TC-NEW1
    const staleLocalOrders = [
      {
        id: 'TC-5693',
        qty: 18,
        status: 'Accepted',
        lastUpdated: '2026-12-01T12:00:00.000Z',
        originalOrders: [{ id: 'BRI-0003', subOrderNo: 'BRI-0003', buyer: 'MUDIT AGRO FOODS', qty: 18, rate: 10700 }],
      },
      { id: 'TC-9991', qty: 250, status: 'Accepted' },
      { id: 'TC-NEW1', qty: 45, status: 'Approved' },
    ];

    const reconciled = reconcilePlacedOrdersWithCloud(cloudOrders, staleLocalOrders);
    const stats = computeTotalApprovedStats(reconciled);

    assert.strictEqual(stats.totalApprovedCount, 4, 'Must include 3 cloud POs + 1 unsynced local PO without dropping cloud orders');
    assert.strictEqual(stats.totalApprovedQtls, 187 + 250 + 100 + 45, 'TC-5693 must contribute recovered 187 QTL, not stale 18 QTL');

    const tc5693Entries = stats.validPlaced.filter((o: any) => String(o.id).replace(/^#/, '') === 'TC-5693');
    assert.strictEqual(tc5693Entries.length, 1, 'TC-5693 must be counted exactly once');
    assert.strictEqual(tc5693Entries[0].originalOrders.length, 5);
  });

  await test('2. Storage event refresh with stale localStorage preserves authoritative Firestore snapshot (cloudRef + local merge)', () => {
    const cloudRef = [
      makeRecoveredTc5693(),
      { id: 'TC-7001', qty: 120, status: 'Accepted' },
    ];
    // Simulate another tab/component writing stale TC-5693 (old qty & missing cloud PO) and firing storage/placed-orders-updated
    const staleStorageAfterRevert = [
      { id: 'TC-5693', qty: 18, status: 'Approved', originalOrders: [{ id: 'MA-4482', qty: 18 }] },
    ];

    const refreshed = reconcilePlacedOrdersWithCloud(cloudRef, staleStorageAfterRevert);
    const stats = computeTotalApprovedStats(refreshed);

    assert.strictEqual(stats.totalApprovedCount, 2, 'Cloud-only TC-7001 must not vanish on storage event');
    assert.strictEqual(stats.totalApprovedQtls, 307, 'Expected 187 + 120 = 307 QTLS');
  });

  await test('3. getValidDeduplicatedPlacedOrders prefers complete 5-buyer record even when stale/hash-prefixed copy comes first', () => {
    const staleHashFirst = [
      {
        id: '#TC-5693',
        qty: 18,
        status: 'Accepted',
        originalOrders: [{ id: 'BRI-0003', buyer: 'MUDIT AGRO FOODS', status: 'Accepted' }], // missing qty & 4 buyers
      },
      makeRecoveredTc5693(),
    ];

    const stats = computeTotalApprovedStats(staleHashFirst);
    assert.strictEqual(stats.totalApprovedCount, 1);
    assert.strictEqual(stats.totalApprovedQtls, 187);
    assert.strictEqual(stats.validPlaced[0].id, 'TC-5693');
    assert.strictEqual(stats.validPlaced[0].originalOrders.length, 5);
  });

  await test('4. Grouped PO volume stays fixed at 187 QTL across partial arrivals, full arrival, and arrival reverts', () => {
    const basePo = makeRecoveredTc5693();
    const otherPo = { id: 'TC-8800', qty: 50, status: 'Accepted' };

    assert.strictEqual(getPlacedOrderVolume(basePo), 187);

    // Partial arrival of 10 QTL on MUDIT AGRO FOODS
    const partialRes = applySubOrderArrivalUpdate(basePo, {
      updates: [{ supplierSubOrderNo: 'BRI-0003', id: 'MA-4482', arrivedQty: 10, settledRate: 10700 }],
    });
    assert.strictEqual(partialRes.shouldAbort, false);
    assert.strictEqual(getPlacedOrderVolume(partialRes.data), 187, 'Partial arrival must keep approved volume at 187 QTL');

    // Full arrival of MUDIT AGRO FOODS (18 QTL) + NICE RICE TRADERS (36 QTL)
    const multiArrive = applySubOrderArrivalUpdate(partialRes.data, {
      updates: [
        { supplierSubOrderNo: 'BRI-0003', id: 'MA-4482', arrivedQty: 8, settledRate: 10700, accumulatePartial: true },
        { supplierSubOrderNo: 'BRI-0005', id: 'MA-9705', arrivedQty: 36, settledRate: 10700 },
      ],
    });
    assert.strictEqual(multiArrive.shouldAbort, false);
    assert.strictEqual(getPlacedOrderVolume(multiArrive.data), 187, 'Arrived status must keep approved volume at 187 QTL');

    // Revert arrival of MUDIT AGRO FOODS
    const reverted = applySubOrderArrivalRevert(multiArrive.data, {
      subOrderId: 'MA-4482',
      supplierSubOrderNo: 'BRI-0003',
      partyName: 'MUDIT AGRO FOODS',
    });
    assert.strictEqual(reverted.shouldAbort, false);
    assert.strictEqual(getPlacedOrderVolume(reverted.data), 187, 'Reverting Arrival Entry must preserve 187 QTL');

    const totalStats = computeTotalApprovedStats([reverted.data, otherPo]);
    assert.strictEqual(totalStats.totalApprovedCount, 2);
    assert.strictEqual(totalStats.totalApprovedQtls, 237);
  });

  await test('5. Existing exclusion rules (draft/rejected/pending/mock/deleted) remain preserved', () => {
    addDeletedPlacedOrderIds(['TC-DEL1']);

    const list = [
      makeRecoveredTc5693(),
      { id: 'TC-PEND', qty: 100, status: 'Pending Approval' },
      { id: 'TC-DRAFT', qty: 50, status: 'Draft Order' },
      { id: 'TC-REJ', qty: 75, status: 'Rejected' },
      { id: 'ORD-TC-1024', qty: 90, status: 'Approved' },
      { id: '#ORD-9901', qty: 80, status: 'Approved' },
      { id: 'TC-00001', qty: 60, status: 'Approved' },
      { id: 'TC-DEL1', qty: 40, status: 'Approved' },
    ];

    const stats = computeTotalApprovedStats(list);
    assert.strictEqual(stats.totalApprovedCount, 1);
    assert.strictEqual(stats.totalApprovedQtls, 187);
  });

  console.log(`\n=== RESULTS: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
  process.exit(0);
}

runTests().catch((err) => {
  console.error('Total Approved Orders Stat regression tests crashed:', err);
  process.exit(1);
});
