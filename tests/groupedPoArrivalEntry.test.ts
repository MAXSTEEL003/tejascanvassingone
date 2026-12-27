import assert from 'assert';
process.env.NODE_ENV = 'test';
import {
  applySubOrderArrivalUpdate,
  applySubOrderArrivalRevert,
  calculateGroupedPoTotalAmount,
  resolveUniqueSubOrderIndex,
  getSubOrderCompositeKey,
} from '../src/utils/arrivalOrderMerge';
import { buildWebhookPlacedOrderPatch } from '../backend/millerUpdatesService';

function createMockTc5693Order() {
  return {
    id: 'TC-5693',
    poNumber: 'TC-5693',
    purchaseOrderNo: 'TC-5693',
    supplier: 'BHAGWATHI RICE AND AGRO INDUSTRIES',
    brand: 'KESHAR KALI',
    product: 'KESHAR KALI',
    buyer: 'MUDIT AGRO FOODS & 4 others',
    qty: 187,
    rate: 10700,
    total: '₹ 20,00,900',
    items: 'TC Grouped Orders (187.00 QTLS)',
    status: 'Approved',
    progress: 50,
    date: '3-Nov-2026',
    originalOrders: [
      {
        id: 'MA-4482',
        buyerRequestNo: 'MA-4482',
        supplierSubOrderNo: 'BRI-0003',
        subOrderNo: 'BRI-0003',
        buyer: 'MUDIT AGRO FOODS',
        product: 'KESHAR KALI',
        brand: 'KESHAR KALI',
        qty: 18,
        rate: 10700,
        supplier: 'BHAGWATHI RICE AND AGRO INDUSTRIES',
        loadingDays: 2,
        unloadingPoint: 'shop',
        status: 'Approved',
      },
      {
        id: 'MA-9814',
        buyerRequestNo: 'MA-9814',
        supplierSubOrderNo: 'BRI-0004',
        subOrderNo: 'BRI-0004',
        buyer: 'P.V.N ENTERPRISES',
        product: 'KESHAR KALI',
        brand: 'KESHAR KALI',
        qty: 36,
        rate: 10700,
        supplier: 'BHAGWATHI RICE AND AGRO INDUSTRIES',
        loadingDays: 2,
        unloadingPoint: 'shop',
        status: 'Approved',
      },
      {
        id: 'MA-9705',
        buyerRequestNo: 'MA-9705',
        supplierSubOrderNo: 'BRI-0005',
        subOrderNo: 'BRI-0005',
        buyer: 'NICE RICE TRADERS',
        product: 'KESHAR KALI',
        brand: 'KESHAR KALI',
        qty: 36,
        rate: 10700,
        supplier: 'BHAGWATHI RICE AND AGRO INDUSTRIES',
        loadingDays: 3,
        unloadingPoint: 'godown',
        status: 'Approved',
      },
      {
        id: 'MA-6353',
        buyerRequestNo: 'MA-6353',
        supplierSubOrderNo: 'BRI-0006',
        subOrderNo: 'BRI-0006',
        buyer: 'S.R TRADERS',
        product: 'KESHAR KALI',
        brand: 'KESHAR KALI',
        qty: 37,
        rate: 10700,
        supplier: 'BHAGWATHI RICE AND AGRO INDUSTRIES',
        loadingDays: 2,
        unloadingPoint: 'shop',
        status: 'Approved',
      },
      {
        id: 'MA-6570',
        buyerRequestNo: 'MA-6570',
        supplierSubOrderNo: 'BRI-0007',
        subOrderNo: 'BRI-0007',
        buyer: 'SLNM TRADING CO',
        product: 'KESHAR KALI',
        brand: 'KESHAR KALI',
        qty: 60,
        rate: 10700,
        supplier: 'BHAGWATHI RICE AND AGRO INDUSTRIES',
        loadingDays: 4,
        unloadingPoint: 'shop',
        status: 'Approved',
      },
    ],
  };
}

/**
 * Simulated in-memory Firestore transaction runner over mocked documents.
 */
function runMockTransaction(
  mockDb: Record<string, any>,
  orderId: string,
  updater: (currentDoc: any) => any
) {
  const current = JSON.parse(JSON.stringify(mockDb[orderId]));
  const res = updater(current);
  if (!res || res.shouldAbort) {
    return { aborted: true, abortReason: res?.abortReason, data: current };
  }
  const nextDoc = { ...current, ...(res.updateFields || {}) };
  mockDb[orderId] = JSON.parse(JSON.stringify(nextDoc));
  return { aborted: false, data: nextDoc, result: res.result };
}

async function runTests() {
  console.log('=== STARTING GROUPED PO ARRIVAL ENTRY REGRESSION TESTS ===\n');
  let passed = 0;
  let failed = 0;

  async function test(name: string, fn: () => void | Promise<void>) {
    try {
      await fn();
      console.log(`[PASS] ${name}`);
      passed++;
    } catch (err) {
      console.error(`[FAIL] ${name}`);
      console.error(err);
      failed++;
    }
  }

  // 1-5: Arrival Entry for MUDIT AGRO FOODS only, preserving all 5 buyers, qtys, rates, total ₹20,00,900
  await test('1-5. Arrival Entry for MUDIT AGRO FOODS preserves all 5 buyers, quantities, rates, and ₹20,00,900 total', () => {
    const db: Record<string, any> = { 'TC-5693': createMockTc5693Order() };

    const txn = runMockTransaction(db, 'TC-5693', (currentDoc) =>
      applySubOrderArrivalUpdate(currentDoc, {
        updates: [
          {
            supplierSubOrderNo: 'BRI-0003',
            id: 'MA-4482',
            arrivedQty: 18,
            settledRate: 10700,
            billNo: '1300',
            arrivedAt: '2026-11-05T18:21:56.181Z',
          },
        ],
        lhRate: 210,
        lhAccepted: true,
      })
    );

    assert.strictEqual(txn.aborted, false);
    const updated = db['TC-5693'];
    assert.strictEqual(updated.originalOrders.length, 5, 'All 5 buyers must remain in originalOrders');

    const buyers = updated.originalOrders.map((s: any) => s.buyer);
    assert.deepStrictEqual(buyers, [
      'MUDIT AGRO FOODS',
      'P.V.N ENTERPRISES',
      'NICE RICE TRADERS',
      'S.R TRADERS',
      'SLNM TRADING CO',
    ]);

    // Check quantities & rates remain untouched on every sub-order
    assert.deepStrictEqual(
      updated.originalOrders.map((s: any) => s.qty),
      [18, 36, 36, 37, 60]
    );
    assert.deepStrictEqual(
      updated.originalOrders.map((s: any) => s.rate),
      [10700, 10700, 10700, 10700, 10700]
    );

    // Check only MUDIT AGRO FOODS is arrived
    assert.strictEqual(updated.originalOrders[0].isArrived, true);
    assert.strictEqual(updated.originalOrders[0].status, 'Arrived');
    assert.strictEqual(updated.originalOrders[0].actualSupplierBillNo, '1300');
    assert.strictEqual(updated.originalOrders[0].lh, 3780);

    for (let i = 1; i < 5; i++) {
      assert.strictEqual(updated.originalOrders[i].isArrived, undefined);
      assert.strictEqual(updated.originalOrders[i].status, 'Approved');
      assert.strictEqual(updated.originalOrders[i].billNo, undefined);
    }

    // Parent PO quantity & value remain intact
    assert.strictEqual(updated.qty, 187);
    assert.strictEqual(calculateGroupedPoTotalAmount(updated), 2000900);
    assert.strictEqual(updated.status, 'In Transit');
  });

  // 5b: Guard against ₹0 display when sub-order qty is missing on corrupted/stub order
  await test('5b. Total calculator falls back to PO root total instead of displaying ₹0 when sub.qty is missing', () => {
    const corruptedStub = {
      id: 'TC-5693',
      qty: 187,
      rate: 10700,
      total: '₹ 20,00,900',
      originalOrders: [
        {
          id: 'BRI-0003',
          subOrderNo: 'BRI-0003',
          buyer: 'MUDIT AGRO FOODS',
          billNo: '1300',
        },
      ],
    };
    assert.strictEqual(calculateGroupedPoTotalAmount(corruptedStub), 2000900);
  });

  // 6: Partial arrivals (partial qty on one sub-order + partial PO buyers)
  await test('6. Partial arrival updates only arrivedQty on targeted buyer without affecting pending buyers', () => {
    const db: Record<string, any> = { 'TC-5693': createMockTc5693Order() };

    const txn = runMockTransaction(db, 'TC-5693', (currentDoc) =>
      applySubOrderArrivalUpdate(currentDoc, {
        updates: [
          {
            supplierSubOrderNo: 'BRI-0004',
            id: 'MA-9814',
            arrivedQty: 20, // Ordered 36 QTL, partial 20 QTL arrived
            settledRate: 10700,
            billNo: 'BILL-201',
            accumulatePartial: true,
          },
        ],
      })
    );

    assert.strictEqual(txn.aborted, false);
    const updated = db['TC-5693'];
    assert.strictEqual(updated.originalOrders.length, 5);
    assert.strictEqual(updated.originalOrders[1].qty, 36, 'Original contracted qty must remain 36');
    assert.strictEqual(updated.originalOrders[1].arrivedQty, 20);
    assert.strictEqual(updated.originalOrders[1].isArrived, false);
    assert.strictEqual(updated.originalOrders[1].status, 'Partial Arrival');
    assert.strictEqual(updated.status, 'Partial Arrival');
    assert.strictEqual(calculateGroupedPoTotalAmount(updated), 2000900);

    // Finish remaining 16 QTL
    runMockTransaction(db, 'TC-5693', (currentDoc) =>
      applySubOrderArrivalUpdate(currentDoc, {
        updates: [
          {
            supplierSubOrderNo: 'BRI-0004',
            id: 'MA-9814',
            arrivedQty: 16,
            settledRate: 10700,
            billNo: 'BILL-202',
            accumulatePartial: true,
          },
        ],
      })
    );
    assert.strictEqual(db['TC-5693'].originalOrders[1].arrivedQty, 36);
    assert.strictEqual(db['TC-5693'].originalOrders[1].isArrived, true);
    assert.strictEqual(db['TC-5693'].originalOrders[1].status, 'Arrived');
  });

  // 7: Repeated arrival updates across same and subsequent buyers
  await test('7. Repeated arrival updates remain idempotent on sub-order count and preserve siblings', () => {
    const db: Record<string, any> = { 'TC-5693': createMockTc5693Order() };

    runMockTransaction(db, 'TC-5693', (currentDoc) =>
      applySubOrderArrivalUpdate(currentDoc, {
        updates: [{ supplierSubOrderNo: 'BRI-0003', arrivedQty: 18, settledRate: 10700, billNo: '1300' }],
      })
    );
    runMockTransaction(db, 'TC-5693', (currentDoc) =>
      applySubOrderArrivalUpdate(currentDoc, {
        updates: [{ supplierSubOrderNo: 'BRI-0003', arrivedQty: 18, settledRate: 10750, billNo: '1300-REV' }],
      })
    );
    runMockTransaction(db, 'TC-5693', (currentDoc) =>
      applySubOrderArrivalUpdate(currentDoc, {
        updates: [{ supplierSubOrderNo: 'BRI-0007', arrivedQty: 60, settledRate: 10700, billNo: '1305' }],
      })
    );

    const updated = db['TC-5693'];
    assert.strictEqual(updated.originalOrders.length, 5);
    assert.strictEqual(updated.originalOrders[0].actualSupplierBillNo, '1300-REV');
    assert.strictEqual(updated.originalOrders[0].settledRate, 10750);
    assert.strictEqual(updated.originalOrders[0].rate, 10700);
    assert.strictEqual(updated.originalOrders[4].actualSupplierBillNo, '1305');
    assert.strictEqual(updated.supplierBillNos['BRI-0003'], '1300-REV');
    assert.strictEqual(updated.supplierBillNos['BRI-0007'], '1305');
    assert.strictEqual(calculateGroupedPoTotalAmount(updated), 2000900);
  });

  // 8: Concurrent supplier / loading updates preserved via transaction
  await test('8. Concurrent supplier billing/loading updates on sibling buyer are preserved during Arrival Entry transaction', () => {
    const db: Record<string, any> = { 'TC-5693': createMockTc5693Order() };

    // Simulate another process (Miller Portal / App B webhook) concurrently updating SLNM TRADING CO in Firestore
    db['TC-5693'].originalOrders[4] = {
      ...db['TC-5693'].originalOrders[4],
      vehicleNumber: 'KA-05-XY-9999',
      weighbridgeSlip: 'WB-2055',
      status: 'Loaded',
    };

    // Admin tab holds STALE copy without vehicle info and marks MUDIT AGRO FOODS arrived via transaction
    const txn = runMockTransaction(db, 'TC-5693', (currentDoc) =>
      applySubOrderArrivalUpdate(currentDoc, {
        updates: [{ supplierSubOrderNo: 'BRI-0003', id: 'MA-4482', arrivedQty: 18, settledRate: 10700, billNo: '1300' }],
      })
    );

    assert.strictEqual(txn.aborted, false);
    const updated = db['TC-5693'];
    assert.strictEqual(updated.originalOrders.length, 5);
    assert.strictEqual(updated.originalOrders[0].isArrived, true);
    assert.strictEqual(
      updated.originalOrders[4].vehicleNumber,
      'KA-05-XY-9999',
      'Concurrent lorry update on SLNM TRADING CO must survive Arrival Entry on MUDIT AGRO FOODS'
    );
    assert.strictEqual(updated.originalOrders[4].weighbridgeSlip, 'WB-2055');
  });

  // 9: Reordered originalOrders arrays
  await test('9. Reordered originalOrders matches exact buyer by ID rather than positional index', () => {
    const reordered = createMockTc5693Order();
    reordered.originalOrders = [...reordered.originalOrders].reverse();
    const db: Record<string, any> = { 'TC-5693': reordered };

    const txn = runMockTransaction(db, 'TC-5693', (currentDoc) =>
      applySubOrderArrivalUpdate(currentDoc, {
        updates: [{ supplierSubOrderNo: 'BRI-0003', id: 'MA-4482', arrivedQty: 18, settledRate: 10700, billNo: '1300' }],
      })
    );

    assert.strictEqual(txn.aborted, false);
    const updated = db['TC-5693'];
    // Now MUDIT AGRO FOODS is at index 4, SLNM TRADING CO is at index 0
    assert.strictEqual(updated.originalOrders[0].buyer, 'SLNM TRADING CO');
    assert.strictEqual(updated.originalOrders[0].isArrived, undefined);
    assert.strictEqual(updated.originalOrders[4].buyer, 'MUDIT AGRO FOODS');
    assert.strictEqual(updated.originalOrders[4].isArrived, true);

    // Passing positional string "sub-0" must NOT silently match index 0
    const positionalReject = resolveUniqueSubOrderIndex(updated.originalOrders, 'sub-0');
    assert.strictEqual(positionalReject.index, -1);
  });

  // 10: Duplicate buyer names or ambiguous identifiers
  await test('10a. Duplicate buyer names with distinct unique IDs update ONLY the targeted lot', () => {
    const dupBuyerOrder = createMockTc5693Order();
    dupBuyerOrder.originalOrders[1] = {
      ...dupBuyerOrder.originalOrders[1],
      buyer: 'MUDIT AGRO FOODS', // Same buyer name, different lot BRI-0004 / MA-9814
    };
    const db: Record<string, any> = { 'TC-5693': dupBuyerOrder };

    const txn = runMockTransaction(db, 'TC-5693', (currentDoc) =>
      applySubOrderArrivalUpdate(currentDoc, {
        updates: [{ supplierSubOrderNo: 'BRI-0004', id: 'MA-9814', arrivedQty: 36, settledRate: 10700, billNo: '1301' }],
      })
    );

    assert.strictEqual(txn.aborted, false);
    assert.strictEqual(db['TC-5693'].originalOrders[0].isArrived, undefined, 'First MUDIT lot must stay pending');
    assert.strictEqual(db['TC-5693'].originalOrders[1].isArrived, true, 'Second MUDIT lot (BRI-0004) must arrive');
  });

  await test('10b. Ambiguous identifiers or colliding composite keys without unique IDs are strictly rejected', () => {
    const ambiguousOrder = createMockTc5693Order();
    // Two identical entries with colliding duplicate ID and composite fields
    (ambiguousOrder as any).originalOrders = [
      { id: 'DUP-1', buyer: 'MUDIT AGRO FOODS', product: 'KESHAR KALI', qty: 18, rate: 10700, status: 'Approved' },
      { id: 'DUP-1', buyer: 'MUDIT AGRO FOODS', product: 'KESHAR KALI', qty: 18, rate: 10700, status: 'Approved' },
    ];
    const db: Record<string, any> = { 'TC-5693': ambiguousOrder };

    const txn = runMockTransaction(db, 'TC-5693', (currentDoc) =>
      applySubOrderArrivalUpdate(currentDoc, {
        updates: [{ id: 'DUP-1', arrivedQty: 18, settledRate: 10700, billNo: '1300' }],
      })
    );

    assert.strictEqual(txn.aborted, true, 'Ambiguous match must abort');
    assert.ok(String(txn.abortReason).toLowerCase().includes('ambiguous'));
    assert.strictEqual(db['TC-5693'].originalOrders[0].isArrived, undefined);
    assert.strictEqual(db['TC-5693'].originalOrders[1].isArrived, undefined);

    // Also test composite key collision when no IDs exist
    const noIdAmbiguous = {
      id: 'TC-9999',
      originalOrders: [
        { buyer: 'MUDIT AGRO FOODS', product: 'KESHAR KALI', qty: 18, rate: 10700 },
        { buyer: 'MUDIT AGRO FOODS', product: 'KESHAR KALI', qty: 18, rate: 10700 },
      ],
    };
    const compRes = resolveUniqueSubOrderIndex(
      noIdAmbiguous.originalOrders,
      getSubOrderCompositeKey(noIdAmbiguous.originalOrders[0])
    );
    assert.strictEqual(compRes.index, -1);
    assert.ok(String(compRes.error).toLowerCase().includes('ambiguous'));
  });

  // 11 & 12: Arrived and pending buyers remain visible; revert leaves no duplicate/deleted sub-orders
  await test('11-12. Arrived and pending buyers remain visible and reverting arrival preserves all 5 sub-orders without duplicates', () => {
    const db: Record<string, any> = { 'TC-5693': createMockTc5693Order() };

    runMockTransaction(db, 'TC-5693', (currentDoc) =>
      applySubOrderArrivalUpdate(currentDoc, {
        updates: [
          { supplierSubOrderNo: 'BRI-0003', id: 'MA-4482', arrivedQty: 18, settledRate: 10700, billNo: '1300' },
          { supplierSubOrderNo: 'BRI-0005', id: 'MA-9705', arrivedQty: 36, settledRate: 10700, billNo: '1302' },
        ],
      })
    );

    const mid = db['TC-5693'];
    assert.strictEqual(mid.originalOrders.length, 5);
    const arrivedBuyers = mid.originalOrders.filter((s: any) => s.isArrived).map((s: any) => s.buyer);
    const pendingBuyers = mid.originalOrders.filter((s: any) => !s.isArrived).map((s: any) => s.buyer);
    assert.deepStrictEqual(arrivedBuyers, ['MUDIT AGRO FOODS', 'NICE RICE TRADERS']);
    assert.deepStrictEqual(pendingBuyers, ['P.V.N ENTERPRISES', 'S.R TRADERS', 'SLNM TRADING CO']);

    // Revert only BRI-0003
    const revTxn = runMockTransaction(db, 'TC-5693', (currentDoc) =>
      applySubOrderArrivalRevert(currentDoc, {
        subOrderId: 'MA-4482',
        supplierSubOrderNo: 'BRI-0003',
        billNo: '1300',
        partyName: 'MUDIT AGRO FOODS',
      })
    );

    assert.strictEqual(revTxn.aborted, false);
    const finalDoc = db['TC-5693'];
    assert.strictEqual(finalDoc.originalOrders.length, 5);
    assert.strictEqual(finalDoc.originalOrders[0].isArrived, false);
    assert.strictEqual(finalDoc.originalOrders[0].qty, 18);
    assert.strictEqual(finalDoc.originalOrders[0].rate, 10700);
    assert.strictEqual(finalDoc.originalOrders[2].isArrived, true, 'Sibling arrived sub-order BRI-0005 must remain arrived');
    assert.strictEqual(finalDoc.supplierBillNos['BRI-0005'], '1302');
    assert.strictEqual(finalDoc.supplierBillNos['BRI-0003'], undefined);
  });

  // 13: Supplier webhook must reject ambiguous or unmatched sub-orders including root supplierBillNos/supplierBillPhotos
  await test('13. Webhook patch rejects ambiguous/unmatched sub-orders without writing root supplierBillNos or supplierBillPhotos', () => {
    const basePo = createMockTc5693Order();

    // 13a. Unmatched subOrderNo with matching buyerName must NOT fall back to buyerName or write supplierBillNos/Photos
    const unmatchedBillPatch = buildWebhookPlacedOrderPatch(basePo, {
      id: 'upd-unmatched-bill',
      type: 'BILL_UPLOADED',
      poNumber: 'TC-5693',
      subOrderNo: 'BRI-9999',
      buyerName: 'MUDIT AGRO FOODS',
      billNo: '9999',
      billUrl: '/uploads/bills/wrong.pdf',
      millerName: 'Bhagwathi Rice and Agro Industries',
      timestamp: '2026-12-01T00:00:00.000Z',
      read: false,
      createdAt: '2026-12-01T00:00:00.000Z',
    });
    assert.strictEqual(unmatchedBillPatch, null, 'Unmatched subOrderNo BILL_UPLOADED must be rejected');

    const unmatchedTruckPatch = buildWebhookPlacedOrderPatch(basePo, {
      id: 'upd-unmatched-truck',
      type: 'TRUCK_LOADED',
      poNumber: 'TC-5693',
      subOrderNo: 'BRI-9999',
      vehicleNumber: 'KA-99-XX-9999',
      millerName: 'Bhagwathi Rice and Agro Industries',
      timestamp: '2026-12-01T00:00:00.000Z',
      read: false,
      createdAt: '2026-12-01T00:00:00.000Z',
    });
    assert.strictEqual(unmatchedTruckPatch, null, 'Unmatched subOrderNo TRUCK_LOADED must be rejected');

    // 13b. Ambiguous buyerName when two sub-orders share buyer name and no subOrderNo is given must be rejected
    const dupBuyerPo = createMockTc5693Order();
    dupBuyerPo.originalOrders[1] = {
      ...dupBuyerPo.originalOrders[1],
      buyer: 'MUDIT AGRO FOODS',
    };
    const ambiguousBuyerPatch = buildWebhookPlacedOrderPatch(dupBuyerPo, {
      id: 'upd-ambig-buyer',
      type: 'BILL_UPLOADED',
      poNumber: 'TC-5693',
      buyerName: 'MUDIT AGRO FOODS',
      billNo: '7777',
      billUrl: '/uploads/bills/ambig.pdf',
      millerName: 'Bhagwathi Rice and Agro Industries',
      timestamp: '2026-12-01T00:00:00.000Z',
      read: false,
      createdAt: '2026-12-01T00:00:00.000Z',
    });
    assert.strictEqual(ambiguousBuyerPatch, null, 'Ambiguous buyerName BILL_UPLOADED must be rejected');

    // 13c. Valid unique sub-order BILL_UPLOADED preserves all 5 buyers and scopes billNo/Photo to matched sub-order only
    const validBillPatch = buildWebhookPlacedOrderPatch(basePo, {
      id: 'upd-valid-bill',
      type: 'BILL_UPLOADED',
      poNumber: 'TC-5693',
      subOrderNo: 'BRI-0003',
      buyerName: 'MUDIT AGRO FOODS',
      billNo: '1300',
      billUrl: '/uploads/bills/bill_TC-5693_BRI-0003.pdf',
      millerName: 'Bhagwathi Rice and Agro Industries',
      timestamp: '2026-12-01T00:00:00.000Z',
      read: false,
      createdAt: '2026-12-01T00:00:00.000Z',
    });
    assert.ok(validBillPatch, 'Unique sub-order webhook should produce a patch');
    assert.strictEqual(validBillPatch!.originalOrders.length, 5, 'All 5 buyers must remain');
    assert.strictEqual(validBillPatch!.originalOrders[0].billNo, '1300');
    assert.strictEqual(validBillPatch!.originalOrders[0].qty, 18);
    assert.strictEqual(validBillPatch!.originalOrders[1].billNo, undefined);
    assert.strictEqual(validBillPatch!.billNo, undefined, 'Root billNo must not be overwritten for multi-buyer grouped PO');
    assert.strictEqual(validBillPatch!.supplierBillNos['BRI-0003'], '1300');
    assert.strictEqual(validBillPatch!.supplierBillNos['MA-4482'], '1300');
    assert.strictEqual(validBillPatch!.supplierBillNos['BRI-0004'], undefined);
    assert.strictEqual(validBillPatch!.supplierBillPhotos['BRI-0003'], '/uploads/bills/bill_TC-5693_BRI-0003.pdf');
    assert.strictEqual(validBillPatch!.supplierBillPhotos['BRI-0004'], undefined);
  });

  console.log(`\n=== RESULTS: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
  process.exit(0);
}

runTests().catch((err) => {
  console.error('Regression test suite failed:', err);
  process.exit(1);
});
