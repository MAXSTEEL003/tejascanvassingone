import assert from 'node:assert/strict';
import {
  buildAutoLinkedLedgerEntriesForOrder,
  ensureOrderHasPermanentSubOrderIds,
  inspectPoLedgerLinkage,
  isPositionalSubOrderId,
  planLegacyLedgerLinkRepair,
} from '../src/utils/poLedgerLinkage.js';
import { planPlacedOrderCorrection } from '../src/utils/placedOrderCorrectionCore.js';
import {
  executeServerLegacyLinkRepair,
  executeServerOrderCorrection,
  fetchServerPoLedgerLinkageReport,
  type ServerCorrectionFirestoreAdapter,
} from '../backend/placedOrderCorrectionHandler.js';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed++;
    console.log(`PASS: ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`FAIL: ${name}\n  -> ${err?.stack || err?.message || err}`);
  }
}

const ADMIN_EDITOR = {
  uid: 'admin-tejas-01',
  name: 'Tejas Adinarayan (Admin)',
  email: 'nani@tejasc.in',
  authMethod: 'server-hmac' as const,
};

function makeInMemoryAdapter(seed: {
  orders?: Record<string, any>;
  ledgers?: Record<string, any>;
  logs?: Record<string, any>;
  buyers?: any[];
  failOnCommit?: boolean;
}): {
  adapter: ServerCorrectionFirestoreAdapter;
  orders: Map<string, any>;
  ledgers: Map<string, any>;
  logs: Map<string, any>;
} {
  const orders = new Map<string, any>(
    Object.entries(seed.orders || {}).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))])
  );
  const ledgers = new Map<string, any>(
    Object.entries(seed.ledgers || {}).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))])
  );
  const logs = new Map<string, any>(
    Object.entries(seed.logs || {}).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))])
  );

  const adapter: ServerCorrectionFirestoreAdapter = {
    findRegisteredBuyer: async ({ id, name }) => {
      const list = seed.buyers || [];
      return (
        list.find(
          (b) =>
            (id && b.id === id) ||
            String(b.name || '').trim().toLowerCase() === String(name || '').trim().toLowerCase()
        ) || null
      );
    },
    readOrderAndLedgers: async (orderId: string) => {
      const ord = orders.get(orderId) || null;
      if (!ord) return { order: null, ledgers: [] };
      const poNorm = String(ord.poNumber || ord.id || '').replace(/^#/, '').toUpperCase();
      const matched = Array.from(ledgers.values()).filter(
        (l) => String(l.purchaseOrderNo || '').replace(/^#/, '').toUpperCase() === poNorm
      );
      return { order: JSON.parse(JSON.stringify(ord)), ledgers: JSON.parse(JSON.stringify(matched)) };
    },
    runTransaction: async (fn) => {
      const stagedOrders: Array<[string, any]> = [];
      const stagedLedgers: Array<[string, any]> = [];
      const stagedLogs: Array<[string, any]> = [];

      const res = await fn({
        serverTimestampSentinel: 'SERVER_TS',
        nowIso: '2026-12-15T12:30:00.000Z',
        getPlacedOrder: async (orderId) => {
          const o = orders.get(orderId);
          return o ? JSON.parse(JSON.stringify(o)) : null;
        },
        getExistingEditLog: async (reqId) => {
          const l = logs.get(reqId);
          return l ? JSON.parse(JSON.stringify(l)) : null;
        },
        getPoLedgers: async (poCandidates) => {
          const set = new Set(poCandidates.map((c) => c.toUpperCase()));
          return Array.from(ledgers.values())
            .filter((l) => set.has(String(l.purchaseOrderNo || '').toUpperCase()))
            .map((l) => JSON.parse(JSON.stringify(l)));
        },
        setPlacedOrderMerge: (orderId, fields) => stagedOrders.push([orderId, fields]),
        setLedgerMerge: (ledgerId, data) => stagedLedgers.push([ledgerId, data]),
        createEditLog: (logId, data) => stagedLogs.push([logId, data]),
      });

      if (seed.failOnCommit) {
        throw new Error('Simulated Firestore ledger write failure');
      }

      if ((res as any)?.ok !== false) {
        for (const [id, f] of stagedOrders) {
          const prev = orders.get(id) || {};
          orders.set(id, JSON.parse(JSON.stringify({ ...prev, ...f })));
        }
        for (const [id, d] of stagedLedgers) {
          const prev = ledgers.get(id) || {};
          ledgers.set(id, JSON.parse(JSON.stringify({ ...prev, ...d })));
        }
        for (const [id, d] of stagedLogs) {
          logs.set(id, JSON.parse(JSON.stringify({ ...d, timestamp: '2026-12-15T12:30:00.000Z' })));
        }
      }
      return res;
    },
  };

  return { adapter, orders, ledgers, logs };
}

function buildTc9643Fixture() {
  const order = {
    id: 'TC-9643',
    poNumber: 'TC-9643',
    buyer: 'HIRA TRADER & 1 other',
    supplier: 'MAHENDRA RICE INDUSTRIES',
    status: 'Approved',
    qty: 67.6,
    rate: 9300,
    totalAmount: 628680,
    total: '₹ 6,28,680',
    purchaseOrderSent: true,
    originalOrders: [
      {
        id: 'MA-7148',
        buyer: 'HIRA TRADER',
        supplier: 'MAHENDRA RICE INDUSTRIES',
        brand: 'COW KOLLOM STEAM',
        qty: 15.6,
        rate: 9300,
        status: 'Approved',
      },
      {
        id: 'MA-7800',
        buyer: 'KANNI TRADERS',
        supplier: 'MAHENDRA RICE INDUSTRIES',
        brand: 'COW KOLLOM STEAM',
        qty: 52,
        rate: 9300,
        status: 'Approved',
      },
    ],
  };

  const ledgers: Record<string, any> = {
    'LEDG-B-608429': {
      id: 'LEDG-B-608429',
      purchaseOrderNo: 'TC-9643',
      date: '3-Nov-2026',
      partyName: 'HIRA TRADER',
      partyType: 'Buyer',
      brand: 'COW KOLLOM STEAM',
      qty: 15.6,
      amount: 145080,
      status: 'Placed',
    },
    'LEDG-B-136942': {
      id: 'LEDG-B-136942',
      purchaseOrderNo: 'TC-9643',
      date: '3-Nov-2026',
      partyName: 'KANNI TRADERS',
      partyType: 'Buyer',
      brand: 'COW KOLLOM STEAM',
      qty: 52,
      amount: 483600,
      status: 'Placed',
    },
    'LEDG-S-495813': {
      id: 'LEDG-S-495813',
      purchaseOrderNo: 'TC-9643',
      date: '3-Nov-2026',
      partyName: 'MAHENDRA RICE INDUSTRIES',
      partyType: 'Supplier',
      brand: 'COW KOLLOM STEAM',
      qty: 15.6,
      amount: 145080,
      status: 'Placed',
    },
    'LEDG-S-929180': {
      id: 'LEDG-S-929180',
      purchaseOrderNo: 'TC-9643',
      date: '3-Nov-2026',
      partyName: 'MAHENDRA RICE INDUSTRIES',
      partyType: 'Supplier',
      brand: 'COW KOLLOM STEAM',
      qty: 52,
      amount: 483600,
      status: 'Placed',
    },
  };

  return { order, ledgers };
}

async function run() {
  console.log('=== PO <-> LEDGER PERMANENT LINKING & REPAIR TESTS ===');

  await test('1. Single-buyer legacy PO inspects, repairs with permanent ID, and edits cleanly', async () => {
    const order = {
      id: 'TC-SINGLE-1',
      poNumber: 'TC-SINGLE-1',
      buyer: 'ALPHA TRADERS',
      supplier: 'MAHENDRA RICE INDUSTRIES',
      brand: 'SONA STEAM',
      qty: 25,
      rate: 5000,
      status: 'Approved',
    };
    const ledgers = {
      'LEDG-B-1001': {
        id: 'LEDG-B-1001',
        purchaseOrderNo: 'TC-SINGLE-1',
        partyType: 'Buyer',
        partyName: 'ALPHA TRADERS',
        qty: 25,
        amount: 125000,
        status: 'Placed',
      },
      'LEDG-S-1001': {
        id: 'LEDG-S-1001',
        purchaseOrderNo: 'TC-SINGLE-1',
        partyType: 'Supplier',
        partyName: 'MAHENDRA RICE INDUSTRIES',
        qty: 25,
        amount: 125000,
        status: 'Placed',
      },
    };
    const mem = makeInMemoryAdapter({
      orders: { 'TC-SINGLE-1': order },
      ledgers,
      buyers: [{ id: 'BUY-BETA', name: 'BETA FOODS' }],
    });

    const inspectRes = await fetchServerPoLedgerLinkageReport('TC-SINGLE-1', ADMIN_EDITOR, {
      adapter: mem.adapter,
    });
    assert.equal(inspectRes.statusCode, 200);
    assert.equal(inspectRes.body.report?.needsRepair, true);
    assert.equal(inspectRes.body.report?.suggestedBuyerMappings[0]?.confidence, 'UNIQUE_EVIDENCE');

    const repairRes = await executeServerLegacyLinkRepair(
      {
        orderId: 'TC-SINGLE-1',
        reason: 'Assign permanent ID to single-buyer legacy PO',
        expectedEditVersion: 0,
        requestId: 'REPAIR_SINGLE_1',
        buyerMappings: [{ ledgerId: 'LEDG-B-1001', subOrderTarget: { fallbackSubIndex: 0 } }],
        supplierMappings: [{ ledgerId: 'LEDG-S-1001', subOrderTarget: { fallbackSubIndex: 0 } }],
      },
      ADMIN_EDITOR,
      { adapter: mem.adapter }
    );
    assert.equal(repairRes.statusCode, 200);
    const savedOrder = mem.orders.get('TC-SINGLE-1');
    assert.ok(savedOrder.subOrderId);
    assert.equal(mem.ledgers.get('LEDG-B-1001').subOrderId, savedOrder.subOrderId);
    assert.equal(mem.ledgers.get('LEDG-S-1001').subOrderId, savedOrder.subOrderId);

    const editRes = await executeServerOrderCorrection(
      {
        orderId: 'TC-SINGLE-1',
        actionType: 'BUYER_TRANSFERRED',
        subOrderTarget: { subOrderId: savedOrder.subOrderId },
        transferDestinationBuyer: { id: 'BUY-BETA', name: 'BETA FOODS' },
        reason: 'Transfer after repair',
        expectedEditVersion: 1,
        requestId: 'EDIT_SINGLE_1',
      },
      ADMIN_EDITOR,
      { adapter: mem.adapter }
    );
    assert.equal(editRes.statusCode, 200);
    assert.equal(mem.ledgers.get('LEDG-B-1001').partyName, 'BETA FOODS');
    assert.equal(mem.ledgers.get('LEDG-S-1001').amount, 125000);
  });

  await test('2 & 14. Multi-buyer TC-9643 fixture: blocks before repair, repairs 1-to-1, then transfers KANNI TRADERS cleanly without affecting HIRA TRADER', async () => {
    const { order, ledgers } = buildTc9643Fixture();
    const mem = makeInMemoryAdapter({
      orders: { 'TC-9643': order },
      ledgers,
      buyers: [{ id: 'BUY-KANIKA', name: 'KANIKA TRADERS' }],
    });

    // Before repair: Buyer Transfer is blocked with LEDGER_LINK_AMBIGUOUS
    const blockedRes = await executeServerOrderCorrection(
      {
        orderId: 'TC-9643',
        actionType: 'BUYER_TRANSFERRED',
        subOrderTarget: { id: 'MA-7800' },
        transferDestinationBuyer: { id: 'BUY-KANIKA', name: 'KANIKA TRADERS' },
        reason: 'Fix wrong buyer selection',
        expectedEditVersion: 0,
        requestId: 'EDLOG_PRE_REPAIR',
      },
      ADMIN_EDITOR,
      { adapter: mem.adapter }
    );
    assert.equal(blockedRes.statusCode, 422);
    assert.equal(blockedRes.body.code, 'LEDGER_LINK_AMBIGUOUS');

    // Inspect linkage shows 2 unlinked buyer ledgers and unique supporting evidence
    const repRes = await fetchServerPoLedgerLinkageReport('TC-9643', ADMIN_EDITOR, {
      adapter: mem.adapter,
    });
    assert.equal(repRes.statusCode, 200);
    const rep = repRes.body.report!;
    assert.equal(rep.needsBuyerRepair, true);
    assert.equal(rep.subOrders[0].proposedSubOrderId, 'MA-7148');
    assert.equal(rep.subOrders[1].proposedSubOrderId, 'MA-7800');
    assert.equal(
      rep.suggestedBuyerMappings.find((m) => m.ledgerId === 'LEDG-B-136942')?.suggestedSubOrderIndex,
      1
    );
    assert.equal(
      rep.suggestedBuyerMappings.find((m) => m.ledgerId === 'LEDG-B-608429')?.suggestedSubOrderIndex,
      0
    );

    // Execute Admin-confirmed atomic repair
    const repairRes = await executeServerLegacyLinkRepair(
      {
        orderId: 'TC-9643',
        reason: 'Verify MA-7148 and MA-7800 Ledger mapping',
        expectedEditVersion: 0,
        requestId: 'REPAIR_TC_9643_1',
        buyerMappings: [
          { ledgerId: 'LEDG-B-608429', subOrderTarget: { id: 'MA-7148', fallbackSubIndex: 0 } },
          { ledgerId: 'LEDG-B-136942', subOrderTarget: { id: 'MA-7800', fallbackSubIndex: 1 } },
        ],
        supplierMappings: [
          { ledgerId: 'LEDG-S-495813', subOrderTarget: { id: 'MA-7148', fallbackSubIndex: 0 } },
          { ledgerId: 'LEDG-S-929180', subOrderTarget: { id: 'MA-7800', fallbackSubIndex: 1 } },
        ],
      },
      ADMIN_EDITOR,
      { adapter: mem.adapter }
    );
    assert.equal(repairRes.statusCode, 200);
    assert.equal(repairRes.body.auditLog?.actionType, 'LEDGER_LINK_REPAIRED');

    // Financial & buyer values unchanged by repair
    assert.equal(mem.ledgers.get('LEDG-B-136942').partyName, 'KANNI TRADERS');
    assert.equal(mem.ledgers.get('LEDG-B-136942').amount, 483600);
    assert.equal(mem.ledgers.get('LEDG-B-136942').subOrderId, 'MA-7800');
    assert.equal(mem.ledgers.get('LEDG-B-608429').subOrderId, 'MA-7148');

    // Now Buyer Transfer succeeds atomically for ONLY KANNI TRADERS -> KANIKA TRADERS
    const xferRes = await executeServerOrderCorrection(
      {
        orderId: 'TC-9643',
        actionType: 'BUYER_TRANSFERRED',
        subOrderTarget: { id: 'MA-7800', subOrderId: 'MA-7800' },
        transferDestinationBuyer: { id: 'BUY-KANIKA', name: 'KANIKA TRADERS' },
        reason: 'Transfer wrongly selected KANNI TRADERS sub-order to KANIKA TRADERS',
        expectedEditVersion: 1,
        requestId: 'EDLOG_POST_REPAIR',
      },
      ADMIN_EDITOR,
      { adapter: mem.adapter }
    );
    assert.equal(xferRes.statusCode, 200);
    const finalOrder = mem.orders.get('TC-9643');
    assert.equal(finalOrder.originalOrders[0].buyer, 'HIRA TRADER');
    assert.equal(finalOrder.originalOrders[0].id, 'MA-7148');
    assert.equal(finalOrder.originalOrders[1].buyer, 'KANIKA TRADERS');
    assert.equal(finalOrder.originalOrders[1].subOrderId, 'MA-7800');
    assert.equal(finalOrder.originalOrders[1].qty, 52);
    assert.equal(finalOrder.originalOrders[1].rate, 9300);
    assert.equal(mem.ledgers.get('LEDG-B-136942').partyName, 'KANIKA TRADERS');
    assert.equal(mem.ledgers.get('LEDG-B-136942').amount, 483600);
    assert.equal(mem.ledgers.get('LEDG-B-608429').partyName, 'HIRA TRADER');
    assert.equal(mem.ledgers.get('LEDG-B-608429').amount, 145080);
    assert.equal(mem.ledgers.get('LEDG-S-929180').partyName, 'MAHENDRA RICE INDUSTRIES');
    assert.equal(mem.ledgers.get('LEDG-S-929180').amount, 483600);
  });

  await test('3. Historical sub-orders missing ALL identifiers generate unique permanent SID-... IDs without touching visible refs', () => {
    const legacy = {
      id: 'TC-LEG-MISS',
      poNumber: 'TC-LEG-MISS',
      originalOrders: [
        { buyer: 'BUYER A', qty: 10, rate: 4000 },
        { buyer: 'BUYER B', qty: 20, rate: 4100 },
      ],
    };
    const ensured = ensureOrderHasPermanentSubOrderIds(legacy);
    assert.equal(ensured.changed, true);
    const [s0, s1] = ensured.order.originalOrders;
    assert.match(s0.subOrderId, /^SID-/);
    assert.match(s1.subOrderId, /^SID-/);
    assert.notEqual(s0.subOrderId, s1.subOrderId);
    assert.equal(s0.id, undefined);
    assert.equal(ensured.order.poNumber, 'TC-LEG-MISS');
  });

  await test('4. Positional identifiers (sub-0, sub-1, sub-2) are detected, rejected in edits, and replaced on repair', async () => {
    assert.equal(isPositionalSubOrderId('sub-0'), true);
    assert.equal(isPositionalSubOrderId('sub-1'), true);
    assert.equal(isPositionalSubOrderId('sub_2'), true);
    assert.equal(isPositionalSubOrderId('MA-7800'), false);

    const order = {
      id: 'TC-POS-1',
      poNumber: 'TC-POS-1',
      supplier: 'MILL A',
      originalOrders: [
        { id: 'sub-0', buyer: 'BUYER ONE', qty: 10, rate: 5000 },
        { id: 'sub-1', buyer: 'BUYER TWO', qty: 20, rate: 5000 },
      ],
    };
    const ledgers = {
      'LEDG-B-P0': { id: 'LEDG-B-P0', purchaseOrderNo: 'TC-POS-1', subOrderId: 'sub-0', partyType: 'Buyer', partyName: 'BUYER ONE', qty: 10, amount: 50000 },
      'LEDG-B-P1': { id: 'LEDG-B-P1', purchaseOrderNo: 'TC-POS-1', subOrderId: 'sub-1', partyType: 'Buyer', partyName: 'BUYER TWO', qty: 20, amount: 100000 },
    };
    const rep = inspectPoLedgerLinkage(order, Object.values(ledgers));
    assert.equal(rep.needsBuyerRepair, true);
    assert.equal(rep.buyerLedgers[0].linkState, 'POSITIONAL');
    assert.equal(rep.buyerLedgers[1].linkState, 'POSITIONAL');
    assert.match(rep.subOrders[0].proposedSubOrderId, /^SID-/);
    assert.match(rep.subOrders[1].proposedSubOrderId, /^SID-/);

    const repairPlan = planLegacyLedgerLinkRepair(
      order,
      Object.values(ledgers),
      {
        orderId: 'TC-POS-1',
        reason: 'Upgrade positional sub-0/sub-1 IDs to permanent non-positional IDs',
        buyerMappings: [
          { ledgerId: 'LEDG-B-P0', subOrderTarget: { fallbackSubIndex: 0 } },
          { ledgerId: 'LEDG-B-P1', subOrderTarget: { fallbackSubIndex: 1 } },
        ],
      },
      ADMIN_EDITOR
    );
    assert.equal(repairPlan.ok, true);
    if (repairPlan.ok) {
      const subId0 = repairPlan.plan.mergedOrderData.originalOrders[0].subOrderId;
      const subId1 = repairPlan.plan.mergedOrderData.originalOrders[1].subOrderId;
      assert.equal(isPositionalSubOrderId(subId0), false);
      assert.equal(isPositionalSubOrderId(subId1), false);
      assert.equal(repairPlan.plan.ledgerPatchUpdates.find((u) => u.ledgerId === 'LEDG-B-P0')?.patch.subOrderId, subId0);
      assert.equal(repairPlan.plan.ledgerPatchUpdates.find((u) => u.ledgerId === 'LEDG-B-P1')?.patch.subOrderId, subId1);
    }
  });

  await test('5 & 6 & 9. Duplicate buyer names with identical qty and rate are flagged AMBIGUOUS and never auto-guessed', () => {
    const order = {
      id: 'TC-DUP-SAME',
      poNumber: 'TC-DUP-SAME',
      supplier: 'MILL A',
      originalOrders: [
        { id: 'BRI-0001', buyer: 'MUDIT AGRO FOODS', brand: 'KESHAR', qty: 30, rate: 9500 },
        { id: 'BRI-0002', buyer: 'MUDIT AGRO FOODS', brand: 'KESHAR', qty: 30, rate: 9500 },
      ],
    };
    const ledgers = [
      { id: 'LEDG-B-D1', purchaseOrderNo: 'TC-DUP-SAME', partyType: 'Buyer', partyName: 'MUDIT AGRO FOODS', brand: 'KESHAR', qty: 30, amount: 285000 },
      { id: 'LEDG-B-D2', purchaseOrderNo: 'TC-DUP-SAME', partyType: 'Buyer', partyName: 'MUDIT AGRO FOODS', brand: 'KESHAR', qty: 30, amount: 285000 },
    ];
    const rep = inspectPoLedgerLinkage(order, ledgers);
    assert.equal(rep.needsBuyerRepair, true);
    assert.equal(rep.suggestedBuyerMappings[0].confidence, 'AMBIGUOUS');
    assert.equal(rep.suggestedBuyerMappings[0].suggestedSubOrderIndex, null);
    assert.equal(rep.suggestedBuyerMappings[1].confidence, 'AMBIGUOUS');
    assert.equal(rep.suggestedBuyerMappings[1].suggestedSubOrderIndex, null);
  });

  await test('7. Reordering sub-orders preserves permanent subOrderIds and keeps Buyer Ledger linked to right buyer', () => {
    const { order, ledgers } = buildTc9643Fixture();
    // Reverse order of originalOrders before creating links -> sub-orders still use MA-7800 / MA-7148 regardless of index
    const reordered = {
      ...order,
      originalOrders: [order.originalOrders[1], order.originalOrders[0]],
    };
    const repairPlan = planLegacyLedgerLinkRepair(
      reordered,
      Object.values(ledgers),
      {
        orderId: 'TC-9643',
        reason: 'Repair reordered sub-orders by explicit sub-order identity',
        buyerMappings: [
          { ledgerId: 'LEDG-B-136942', subOrderTarget: { id: 'MA-7800' } },
          { ledgerId: 'LEDG-B-608429', subOrderTarget: { id: 'MA-7148' } },
        ],
      },
      ADMIN_EDITOR
    );
    assert.equal(repairPlan.ok, true);
    if (repairPlan.ok) {
      assert.equal(repairPlan.plan.ledgerPatchUpdates.find((u) => u.ledgerId === 'LEDG-B-136942')?.patch.subOrderId, 'MA-7800');
      assert.equal(repairPlan.plan.ledgerPatchUpdates.find((u) => u.ledgerId === 'LEDG-B-608429')?.patch.subOrderId, 'MA-7148');

      // Reorder again and ensure Buyer Name Correction still hits ONLY MA-7800 / LEDG-B-136942
      const flippedAgain = {
        ...repairPlan.plan.mergedOrderData,
        originalOrders: [
          repairPlan.plan.mergedOrderData.originalOrders[1],
          repairPlan.plan.mergedOrderData.originalOrders[0],
        ],
      };
      const updatedLedgersList = [
        repairPlan.plan.ledgerPatchUpdates[0].merged,
        repairPlan.plan.ledgerPatchUpdates[1].merged,
      ];
      const corr = planPlacedOrderCorrection(
        flippedAgain,
        updatedLedgersList,
        {
          actionType: 'BUYER_NAME_CORRECTED',
          subOrderTarget: { subOrderId: 'MA-7800' },
          buyerName: 'KANNIKA TRADERS',
          reason: 'Fix spelling after reorder',
        },
        ADMIN_EDITOR
      );
      assert.equal(corr.ok, true);
      if (corr.ok) {
        assert.deepEqual(corr.plan.affectedLedgerDocIds, ['LEDG-B-136942']);
        assert.equal(corr.plan.updatedLedgerDocs[0].partyName, 'KANNIKA TRADERS');
      }
    }
  });

  await test('8 & 9. Rejects incomplete mapping, duplicate sub-order mapping, and overwriting existing conflicting link', () => {
    const { order, ledgers } = buildTc9643Fixture();

    // Incomplete mapping (only 1 of 2 unlinked Buyer Ledgers mapped)
    const inc = planLegacyLedgerLinkRepair(
      order,
      Object.values(ledgers),
      {
        orderId: 'TC-9643',
        reason: 'Incomplete test',
        buyerMappings: [{ ledgerId: 'LEDG-B-136942', subOrderTarget: { id: 'MA-7800' } }],
      },
      ADMIN_EDITOR
    );
    assert.equal(inc.ok, false);
    if (!inc.ok) assert.equal(inc.code, 'INCOMPLETE_MAPPING');

    // Duplicate sub-order target (2 ledgers mapped to same sub-order)
    const dup = planLegacyLedgerLinkRepair(
      order,
      Object.values(ledgers),
      {
        orderId: 'TC-9643',
        reason: 'Duplicate sub target test',
        buyerMappings: [
          { ledgerId: 'LEDG-B-136942', subOrderTarget: { id: 'MA-7800' } },
          { ledgerId: 'LEDG-B-608429', subOrderTarget: { id: 'MA-7800' } },
        ],
      },
      ADMIN_EDITOR
    );
    assert.equal(dup.ok, false);
    if (!dup.ok) assert.equal(dup.code, 'DUPLICATE_MAPPING');

    // Conflicting existing link
    const partialLinkedOrder = {
      ...order,
      originalOrders: [
        { ...order.originalOrders[0], subOrderId: 'MA-7148' },
        order.originalOrders[1],
      ],
    };
    const partialLedgers = [
      { ...ledgers['LEDG-B-608429'], subOrderId: 'MA-7148' },
      ledgers['LEDG-B-136942'],
    ];
    const conflict = planLegacyLedgerLinkRepair(
      partialLinkedOrder,
      partialLedgers,
      {
        orderId: 'TC-9643',
        reason: 'Conflict test',
        buyerMappings: [{ ledgerId: 'LEDG-B-136942', subOrderTarget: { id: 'MA-7148' } }],
      },
      ADMIN_EDITOR
    );
    assert.equal(conflict.ok, false);
    if (!conflict.ok) assert.equal(conflict.code, 'CONFLICTING_EXISTING_LINK');
  });

  await test('10, 11 & 12. Previously repaired PO returns NO_CHANGES, rejects stale editVersion (409), and rejects duplicate requestId (409)', async () => {
    const { order, ledgers } = buildTc9643Fixture();
    order.originalOrders[0] = { ...order.originalOrders[0], subOrderId: 'MA-7148' } as any;
    order.originalOrders[1] = { ...order.originalOrders[1], subOrderId: 'MA-7800' } as any;
    (order as any).editVersion = 2;
    ledgers['LEDG-B-608429'].subOrderId = 'MA-7148';
    ledgers['LEDG-B-136942'].subOrderId = 'MA-7800';

    const mem = makeInMemoryAdapter({
      orders: { 'TC-9643': order },
      ledgers,
      logs: { REPAIR_ALREADY_DONE: { id: 'REPAIR_ALREADY_DONE' } },
    });

    const stale = await executeServerLegacyLinkRepair(
      {
        orderId: 'TC-9643',
        reason: 'Stale edit test',
        expectedEditVersion: 1,
        requestId: 'REPAIR_FRESH_1',
        buyerMappings: [{ ledgerId: 'LEDG-B-136942', subOrderTarget: { id: 'MA-7800' } }],
      },
      ADMIN_EDITOR,
      { adapter: mem.adapter }
    );
    assert.equal(stale.statusCode, 409);
    assert.equal(stale.body.code, 'CONCURRENCY_CONFLICT');

    const dupReq = await executeServerLegacyLinkRepair(
      {
        orderId: 'TC-9643',
        reason: 'Dup request test',
        expectedEditVersion: 2,
        requestId: 'REPAIR_ALREADY_DONE',
        buyerMappings: [{ ledgerId: 'LEDG-B-136942', subOrderTarget: { id: 'MA-7800' } }],
      },
      ADMIN_EDITOR,
      { adapter: mem.adapter }
    );
    assert.equal(dupReq.statusCode, 409);
    assert.equal(dupReq.body.code, 'DUPLICATE_REQUEST');

    const alreadyLinked = await executeServerLegacyLinkRepair(
      {
        orderId: 'TC-9643',
        reason: 'Already repaired test',
        expectedEditVersion: 2,
        requestId: 'REPAIR_FRESH_2',
        buyerMappings: [{ ledgerId: 'LEDG-B-136942', subOrderTarget: { id: 'MA-7800' } }],
      },
      ADMIN_EDITOR,
      { adapter: mem.adapter }
    );
    assert.equal(alreadyLinked.statusCode, 400);
    assert.equal(alreadyLinked.body.code, 'NO_CHANGES');
  });

  await test('13. Transaction failure rolls back cleanly without modifying order, ledgers, or audit logs', async () => {
    const { order, ledgers } = buildTc9643Fixture();
    const mem = makeInMemoryAdapter({
      orders: { 'TC-9643': order },
      ledgers,
      failOnCommit: true,
    });

    const res = await executeServerLegacyLinkRepair(
      {
        orderId: 'TC-9643',
        reason: 'Rollback test',
        expectedEditVersion: 0,
        requestId: 'REPAIR_ROLLBACK_1',
        buyerMappings: [
          { ledgerId: 'LEDG-B-608429', subOrderTarget: { id: 'MA-7148' } },
          { ledgerId: 'LEDG-B-136942', subOrderTarget: { id: 'MA-7800' } },
        ],
      },
      ADMIN_EDITOR,
      { adapter: mem.adapter }
    );
    assert.equal(res.statusCode, 500);
    assert.equal(res.body.code, 'TRANSACTION_FAILED');
    assert.equal(mem.orders.get('TC-9643').originalOrders[0].subOrderId, undefined);
    assert.equal(mem.ledgers.get('LEDG-B-136942').subOrderId, undefined);
    assert.equal(mem.logs.size, 0);
  });

  await test('15. Future grouped POs automatically create permanent links and prevent duplicate Buyer Ledgers on retry', () => {
    const newGroupedPo = {
      id: 'TC-NEW999',
      poNumber: 'TC-NEW999',
      supplier: 'BHAGWATI RICE AND AGRO INDUSTRIES',
      date: '15-Dec-2026',
      originalOrders: [
        { id: 'ORD-101', supplierSubOrderNo: 'BRI-0010', buyer: 'BUYER ONE', buyerId: 'B1', brand: 'KESHAR', qty: 40, rate: 9500 },
        { id: 'ORD-102', supplierSubOrderNo: 'BRI-0011', buyer: 'BUYER TWO', buyerId: 'B2', brand: 'KESHAR', qty: 60, rate: 9500 },
      ],
    };

    const firstPass = buildAutoLinkedLedgerEntriesForOrder(newGroupedPo, []);
    assert.equal(firstPass.newEntries.length, 4);
    const sub0Id = firstPass.canonicalOrder.originalOrders[0].subOrderId;
    const sub1Id = firstPass.canonicalOrder.originalOrders[1].subOrderId;
    assert.ok(sub0Id && !isPositionalSubOrderId(sub0Id));
    assert.ok(sub1Id && !isPositionalSubOrderId(sub1Id));
    assert.notEqual(sub0Id, sub1Id);

    const buyerEntries = firstPass.newEntries.filter((e) => e.partyType === 'Buyer');
    assert.equal(buyerEntries.length, 2);
    assert.equal(buyerEntries[0].subOrderId, sub0Id);
    assert.equal(buyerEntries[1].subOrderId, sub1Id);

    // Retry with existing ledgers creates zero duplicates
    const retryPass = buildAutoLinkedLedgerEntriesForOrder(
      firstPass.canonicalOrder,
      firstPass.newEntries
    );
    assert.equal(retryPass.newEntries.length, 0);

    // Inspection shows zero repair needed on newly created order
    const inspectNew = inspectPoLedgerLinkage(firstPass.canonicalOrder, firstPass.newEntries);
    assert.equal(inspectNew.isFullyLinked, true);
    assert.equal(inspectNew.needsRepair, false);
  });

  await test('16. Repair endpoint rejects prohibited financial/buyer fields and unauthorized actors', async () => {
    const unauth = await executeServerLegacyLinkRepair(
      { orderId: 'TC-9643', reason: 'Test', buyerMappings: [{ ledgerId: 'L1', subOrderTarget: { id: 'MA-7800' } }] },
      null as any
    );
    assert.equal(unauth.statusCode, 401);

    const prohibited = await executeServerLegacyLinkRepair(
      {
        orderId: 'TC-9643',
        reason: 'Attempt tampered financial mutation during repair',
        buyer: 'ATTACKER',
        buyerMappings: [{ ledgerId: 'LEDG-B-136942', subOrderTarget: { id: 'MA-7800' } }],
      },
      ADMIN_EDITOR
    );
    assert.equal(prohibited.statusCode, 400);
    assert.equal(prohibited.body.code, 'PROHIBITED_FIELD');
  });

  await test('17. Express /api/orders/linkage-status and /api/orders/repair-ledger-links enforce Admin-only auth', async () => {
    process.env.NODE_ENV = 'test';
    const apiMod = await import('../api/index.js');
    const app = apiMod.default;
    const createSignedToken = apiMod.createSignedToken;
    const http = await import('node:http');

    const srv = await new Promise<import('node:http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = srv.address() as any;
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    try {
      const empTok = createSignedToken({
        sub: 'EMP-01',
        username: 'employee',
        role: 'employee',
        email: 'employee@tejasc.in',
        name: 'Staff',
      });
      const merchTok = createSignedToken({
        sub: 'BUY-1',
        username: 'buyer1',
        role: 'merchant',
        email: 'buyer1@tejasc.in',
        name: 'Buyer',
      });

      const rUnauth = await fetch(`${baseUrl}/api/orders/TC-9643/linkage-status`);
      assert.equal(rUnauth.status, 401);

      const rEmpInspect = await fetch(`${baseUrl}/api/orders/TC-9643/linkage-status`, {
        headers: { Authorization: `Bearer ${empTok}` },
      });
      assert.equal(rEmpInspect.status, 403);

      const rMerchRepair = await fetch(`${baseUrl}/api/orders/repair-ledger-links`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${merchTok}` },
        body: JSON.stringify({ orderId: 'TC-9643', reason: 'test', buyerMappings: [] }),
      });
      assert.equal(rMerchRepair.status, 403);

      const rEmpRepair = await fetch(`${baseUrl}/api/orders/repair-ledger-links`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${empTok}` },
        body: JSON.stringify({ orderId: 'TC-9643', reason: 'test', buyerMappings: [] }),
      });
      assert.equal(rEmpRepair.status, 403);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  console.log(`\n=== SUMMARY: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

run();
