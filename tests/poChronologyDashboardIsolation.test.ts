import assert from 'node:assert/strict';
import {
  formatDateKeyIST,
  formatLegacyDashDateIST,
  formatTimestampISTWithSeconds,
  getOrderPlacementSortKey,
  isOrderPlacedTodayIST,
  parseCalendarOnlyDayKey,
  resolveOrderOriginalPlacementDay,
  sortOrdersNewestPlacementFirst,
} from '../src/utils/orderChronology';
import {
  computeDashboardOrderMetrics,
  getPlacedOrderAmount,
  indexLedgersByPo,
  resolvePoOrderedQtl,
} from '../src/utils/dashboardOrderMetrics';
import {
  fetchOperationalOrders,
  getPlacedOrderVolume,
  reconcilePlacedOrdersWithCloud,
  type OperationalPO,
} from '../src/utils/orderOperations';
import { buildPoOperationsDataset } from '../src/analytics/datasets';
import {
  buildAnalyticsSnapshot,
  createDefaultFilterState,
  filterPoRecords,
} from '../src/analytics/aggregations';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed++;
    console.log(`✅ PASS: ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`❌ FAIL: ${name}\n  -> ${err?.stack || err?.message || err}`);
  }
}

async function runTests() {
  console.log('=== TEJAS CANVASSING: PO CHRONOLOGY & DASHBOARD ISOLATION REGRESSION TESTS ===\n');

  // Reference: 18-Dec-2026 11:00:00 AM IST = 2026-12-18T05:30:00.000Z
  const REF_NOW_DEC18 = new Date('2026-12-18T05:30:00.000Z');
  // Yesterday 17-Dec-2026 4:30:00 PM IST = 2026-12-17T11:00:00.000Z
  const DEC17_430PM_IST = '2026-12-17T11:00:00.000Z';
  // Newer order today 18-Dec-2026 09:00:00 AM IST = 2026-12-18T03:30:00.000Z
  const DEC18_900AM_IST = '2026-12-18T03:30:00.000Z';

  // 1. Yesterday's PO (150 QTL) whose Gmail is resent today at 11:00 AM IST stays on 17-Dec-2026
  await test('1. Yesterday PO Gmail resent today stays in Yesterday metrics and does not inflate Today or move above newer POs', () => {
    const yesterdayPo = {
      id: 'TC-DEC17-150',
      poNumber: 'TC-DEC17-150',
      buyer: 'SRI SAI TRADERS',
      supplier: 'BHAGWATI MILL',
      qty: 150,
      rate: 5000,
      officialPlacedAt: DEC17_430PM_IST,
      placedAt: DEC17_430PM_IST,
      createdAt: DEC17_430PM_IST,
      date: '17-Dec-2026',
      // Resent today at 11:00 AM IST:
      purchaseOrderSent: true,
      purchaseOrderSentAt: '2026-12-18T05:30:00.000Z',
      lastEmailDispatchedAt: '2026-12-18T05:30:00.000Z',
      updatedAt: '2026-12-18T05:30:00.000Z',
      lastModified: '2026-12-18T05:30:00.000Z',
    };

    const todayPo = {
      id: 'TC-DEC18-050',
      poNumber: 'TC-DEC18-050',
      buyer: 'KANIKA TRADERS',
      supplier: 'MAHENDRA MILL',
      qty: 50,
      rate: 6000,
      officialPlacedAt: DEC18_900AM_IST,
      placedAt: DEC18_900AM_IST,
      createdAt: DEC18_900AM_IST,
      date: '18-Dec-2026',
    };

    const metrics = computeDashboardOrderMetrics([yesterdayPo, todayPo], [], {
      chartRange: '7d',
      referenceNow: REF_NOW_DEC18,
    });

    assert.strictEqual(metrics.todayKeyIST, '2026-12-18');
    assert.strictEqual(metrics.yesterdayKeyIST, '2026-12-17');
    assert.strictEqual(metrics.todayPlacedOrders.length, 1);
    assert.strictEqual(metrics.todayPlacedOrders[0].id, 'TC-DEC18-050');
    assert.strictEqual(metrics.todayPlacedQtls, 50);
    assert.strictEqual(metrics.todayPlacedValue, 300000);
    assert.strictEqual(metrics.yesterdayPlacedCount, 1);
    assert.strictEqual(metrics.yesterdayPlacedQtls, 150);

    const chartDec17 = metrics.chartData.find((c) => c.dateKey === '2026-12-17');
    const chartDec18 = metrics.chartData.find((c) => c.dateKey === '2026-12-18');
    assert.strictEqual(chartDec17?.value, 150);
    assert.strictEqual(chartDec18?.value, 50);

    const sorted = sortOrdersNewestPlacementFirst([yesterdayPo, todayPo]);
    assert.strictEqual(sorted[0].id, 'TC-DEC18-050');
    assert.strictEqual(sorted[1].id, 'TC-DEC17-150');
  });

  // 2 & 3. Yesterday's PO WhatsApp resent & BOTH channels resent today + webhook updates
  await test('2, 3 & 7. Yesterday PO WhatsApp retry, both-channel retry, and Meta Sent/Delivered/Read webhook updates never affect Dashboard or chronology', () => {
    const olderRetriedBoth = {
      id: 'TC-OLD-BOTH',
      poNumber: 'TC-OLD-BOTH',
      buyer: 'ALPHA TRADERS',
      qty: 150,
      rate: 5200,
      officialPlacedAt: DEC17_430PM_IST,
      date: '17-Dec-2026',
      purchaseOrderSent: true,
      purchaseOrderSentAt: '2026-12-18T05:30:00.000Z',
      lastEmailDispatchedAt: '2026-12-18T05:31:00.000Z',
      whatsappSent: true,
      whatsappStatus: 'Delivered',
      whatsappSentAt: '2026-12-18T05:32:00.000Z',
      whatsappDeliveredAt: '2026-12-18T05:32:10.000Z',
      whatsappReadAt: '2026-12-18T05:33:00.000Z',
      updatedAt: '2026-12-18T05:33:00.000Z',
    };

    const metrics = computeDashboardOrderMetrics([olderRetriedBoth], [], {
      chartRange: '7d',
      referenceNow: REF_NOW_DEC18,
    });

    assert.strictEqual(metrics.todayPlacedOrders.length, 0);
    assert.strictEqual(metrics.todayPlacedQtls, 0);
    assert.strictEqual(metrics.todayPlacedValue, 0);
    assert.strictEqual(metrics.yesterdayPlacedQtls, 150);
    assert.strictEqual(isOrderPlacedTodayIST(olderRetriedBoth, REF_NOW_DEC18), false);
    assert.strictEqual(getOrderPlacementSortKey(olderRetriedBoth), Date.parse(DEC17_430PM_IST));
  });

  // 4 & 8. Truly new PO placed today + Gmail dispatch failed preserves original placement metrics
  await test('4 & 8. New PO placed today counts in Today even if Gmail failed; retrying later keeps Today count identical without duplication', () => {
    const failedTodayPo = {
      id: 'TC-TODAY-FAIL',
      poNumber: 'TC-TODAY-FAIL',
      buyer: 'BETA ENTERPRISES',
      qty: 80,
      rate: 4800,
      officialPlacedAt: DEC18_900AM_IST,
      poEmailStatus: 'Failed',
      purchaseOrderSent: false,
      poEmailError: 'SMTP timeout',
    };

    const m1 = computeDashboardOrderMetrics([failedTodayPo], [], { referenceNow: REF_NOW_DEC18 });
    assert.strictEqual(m1.todayPlacedQtls, 80);
    assert.strictEqual(m1.todayPlacedOrders.length, 1);

    const retriedSuccessToday = {
      ...failedTodayPo,
      poEmailStatus: 'Sent',
      purchaseOrderSent: true,
      purchaseOrderSentAt: '2026-12-18T07:00:00.000Z',
      lastEmailDispatchedAt: '2026-12-18T07:00:00.000Z',
    };
    const m2 = computeDashboardOrderMetrics([retriedSuccessToday], [], { referenceNow: REF_NOW_DEC18 });
    assert.strictEqual(m2.todayPlacedQtls, 80);
    assert.strictEqual(m2.todayPlacedOrders.length, 1);
    assert.strictEqual(m2.todayPlacedValue, 384000);
  });

  // 5. Multiple POs placed within same minute & deterministic tie-breaker
  await test('5. Multiple POs within same minute sort by exact seconds/ms and deterministic PO ID tie-breaker', () => {
    const a = { id: 'TC-1001', poNumber: 'TC-1001', officialPlacedAt: '2026-12-18T05:10:05.100Z' };
    const b = { id: 'TC-1002', poNumber: 'TC-1002', officialPlacedAt: '2026-12-18T05:10:42.500Z' };
    const cSameMs = { id: 'TC-1003', poNumber: 'TC-1003', officialPlacedAt: '2026-12-18T05:10:42.500Z' };

    const sorted = sortOrdersNewestPlacementFirst([a, b, cSameMs]);
    assert.deepStrictEqual(
      sorted.map((s) => s.id),
      ['TC-1003', 'TC-1002', 'TC-1001']
    );
  });

  // 6, 9, 10, 15, 16. Grouped POs, Buyer Transfer, Ledger Repair, Browser Refresh / Deduplication
  await test('6, 9, 10, 15 & 16. Grouped PO avoids double counting across local/cloud + Buyer Transfer + Ledger Repair keep original date', () => {
    const groupedPo = {
      id: 'TC-GRP-17',
      poNumber: 'TC-GRP-17',
      supplier: 'SRI MILL',
      officialPlacedAt: DEC17_430PM_IST,
      date: '17-Dec-2026',
      lastEditedAt: '2026-12-18T06:00:00.000Z', // Buyer Transfer today
      editVersion: 2,
      lastLedgerRepairedAt: '2026-12-18T06:05:00.000Z', // Ledger Repair today
      purchaseOrderSentAt: '2026-12-18T06:10:00.000Z', // Retry today
      originalOrders: [
        { id: 'SUB-1', buyer: 'BUYER TRANSFERRED CO', qty: 90, rate: 5000, date: '15-Dec-2026' },
        { id: 'SUB-2', buyer: 'BUYER TWO CO', qty: 60, rate: 5100, date: '16-Dec-2026' },
      ],
    };

    const staleLocalCopy = {
      id: '#TC-GRP-17',
      poNumber: 'TC-GRP-17',
      officialPlacedAt: DEC17_430PM_IST,
      originalOrders: [{ id: 'SUB-1', buyer: 'BUYER OLD CO', qty: 90, rate: 5000 }],
    };

    const reconciled = reconcilePlacedOrdersWithCloud([groupedPo], [staleLocalCopy]);
    assert.strictEqual(reconciled.length, 1, 'Cloud & #-prefixed local copy must deduplicate to 1 grouped PO');

    const metrics = computeDashboardOrderMetrics(reconciled, [], { referenceNow: REF_NOW_DEC18 });
    assert.strictEqual(metrics.todayPlacedQtls, 0);
    assert.strictEqual(metrics.yesterdayPlacedQtls, 150, 'Grouped sub-order sum is 90 + 60 = 150 QTL on Dec 17');
    assert.strictEqual(metrics.yesterdayPlacedCount, 1);

    const dec17Hist = metrics.dailyPlacedHistory.find((g) => g.dateKey === '2026-12-17');
    assert.ok(dec17Hist);
    assert.strictEqual(dec17Hist.posCount, 1);
    assert.strictEqual(dec17Hist.ordersCount, 2);
    assert.strictEqual(dec17Hist.totalQtls, 150);
    assert.strictEqual(dec17Hist.totalAmount, 90 * 5000 + 60 * 5100);
    assert.strictEqual(getPlacedOrderVolume(groupedPo), 150);
    assert.strictEqual(getPlacedOrderAmount(groupedPo), 90 * 5000 + 60 * 5100);
  });

  // 11 & 12. IST Midnight, Month-End, and Year-End boundaries
  await test('11 & 12. IST midnight, month-end, and year-end UTC timestamps classify strictly into Asia/Kolkata calendar days', () => {
    // 2026-12-17T18:29:59Z = 2026-12-17 23:59:59 IST
    assert.strictEqual(formatDateKeyIST(Date.parse('2026-12-17T18:29:59.000Z')), '2026-12-17');
    // 2026-12-17T18:30:01Z = 2026-12-18 00:00:01 IST
    assert.strictEqual(formatDateKeyIST(Date.parse('2026-12-17T18:30:01.000Z')), '2026-12-18');
    // 2026-12-31T18:30:00Z = 2027-01-01 00:00:00 IST (Year-end boundary!)
    const jan1IstOrder = {
      id: 'TC-NY-01',
      officialPlacedAt: '2026-12-31T18:30:00.000Z',
    };
    const dayMeta = resolveOrderOriginalPlacementDay(jan1IstOrder);
    assert.strictEqual(dayMeta.dayKey, '2027-01-01');
    assert.strictEqual(formatLegacyDashDateIST(Date.parse('2026-12-31T18:30:00.000Z')), '1-Jan-2027');
    assert.ok(formatTimestampISTWithSeconds('2026-12-31T18:30:00.000Z').includes('01 Jan 2027'));

    // Check PO Analytics filter presets against Year-End Dec 31 vs Jan 1 IST
    const poOps: OperationalPO[] = [
      {
        id: 'po-ny',
        poNumber: 'TC-NY-01',
        date: '1 Jan 2027',
        dateShort: '1 Jan',
        dateGroupKey: '1 January 2027',
        dateTimestamp: Date.parse('2026-12-31T18:30:00.000Z'),
        buyer: 'NY BUYER',
        supplier: 'NY MILL',
        brand: 'JSR',
        poQtl: 120,
        arrivalQtl: 0,
        rate: 5000,
        difference: -120,
        status: 'Pending Loading',
        rawOrder: {
          officialPlacedAt: '2026-12-31T18:30:00.000Z',
          purchaseOrderSentAt: '2027-01-05T10:00:00.000Z', // retried 4 days later
        },
      },
    ];
    const ds = buildPoOperationsDataset(poOps, new Date('2027-01-05T06:00:00.000Z'));
    assert.strictEqual(ds[0].dateIso, '2027-01-01');
    assert.strictEqual(ds[0].monthKey, '2027-01');

    const todayFilter = { ...createDefaultFilterState(), datePreset: 'today' as const };
    const filteredOnJan5 = filterPoRecords(ds, todayFilter, new Date('2027-01-05T06:00:00.000Z'));
    assert.strictEqual(filteredOnJan5.length, 0, 'Jan 1 PO retried on Jan 5 must NOT appear in Today analytics');

    const filteredOnJan1 = filterPoRecords(ds, todayFilter, new Date('2027-01-01T06:00:00.000Z'));
    assert.strictEqual(filteredOnJan1.length, 1);

    const snapJan5 = buildAnalyticsSnapshot({
      allArrivals: [],
      allPurchaseOrders: filteredOnJan5,
      baseQuality: {
        rawArrivalRowsScanned: 0,
        validArrivalCount: 0,
        deduplicatedCount: 0,
        deletedFilteredCount: 0,
        missingQtyCount: 0,
        missingRateCount: 0,
        missingDateCount: 0,
        unlinkedArrivalCount: 0,
        poLinkedArrivalCount: 0,
        poRecordCount: 0,
        verifiedBrokerageRecordCount: 0,
        hasVerifiedBrokerageData: false,
        isDemoDataActive: false,
      },
      filters: todayFilter,
      referenceNow: new Date('2027-01-05T06:00:00.000Z'),
    });
    assert.strictEqual(snapJan5.poOperations.totalPlacedPos, 0);
    assert.strictEqual(snapJan5.poOperations.totalPoQtl, 0);
  });

  // 13. Historical orders missing officialPlacedAt & ambiguous `'Today'` / invalid strings
  await test('13. Historical orders missing officialPlacedAt never fabricate Today or get poisoned by retry timestamps', () => {
    const legacyValid = {
      id: 'TC-LEG-VALID',
      qty: 40,
      rate: 4500,
      date: '10-Nov-2026',
      purchaseOrderSentAt: '2026-12-18T05:30:00.000Z',
    };
    const legacyTodayLiteral = {
      id: 'TC-LEG-AMBIG-TODAY',
      qty: 99,
      rate: 5000,
      date: 'Today', // Unsafe legacy literal without createdAt/placedAt
      purchaseOrderSentAt: '2026-12-18T05:30:00.000Z',
    };
    const legacyEmpty = {
      id: 'TC-LEG-EMPTY',
      qty: 75,
      rate: 5000,
      whatsappSentAt: '2026-12-18T05:30:00.000Z',
    };

    assert.strictEqual(resolveOrderOriginalPlacementDay(legacyValid).dayKey, '2026-11-10');
    assert.strictEqual(resolveOrderOriginalPlacementDay(legacyTodayLiteral).dayKey, null);
    assert.strictEqual(resolveOrderOriginalPlacementDay(legacyTodayLiteral).isAmbiguous, true);
    assert.strictEqual(resolveOrderOriginalPlacementDay(legacyEmpty).isAmbiguous, true);
    assert.strictEqual(parseCalendarOnlyDayKey('Today'), null);

    const metrics = computeDashboardOrderMetrics(
      [legacyValid, legacyTodayLiteral, legacyEmpty],
      [],
      { referenceNow: REF_NOW_DEC18 }
    );
    assert.strictEqual(metrics.todayPlacedOrders.length, 0);
    assert.strictEqual(metrics.todayPlacedQtls, 0);
    assert.strictEqual(metrics.ambiguousPlacedCount, 2);

    const unspecifiedGroup = metrics.dailyPlacedHistory.find((g) => g.dateKey === 'UNSPECIFIED');
    assert.ok(unspecifiedGroup, 'Ambiguous records go to UNSPECIFIED history bucket, never Today');
    assert.strictEqual(unspecifiedGroup.isToday, false);
    assert.strictEqual(unspecifiedGroup.totalQtls, 174);
  });

  // 14. Operational PO builder uses parent officialPlacedAt even when child sub-order has older request date & no storage contamination
  await test('14. fetchOperationalOrders uses parent PO officialPlacedAt over earlier buyer request sub-date and excludes retry timestamps', async () => {
    const prevLS = (globalThis as any).localStorage;
    const store = new Map<string, string>();
    store.set(
      'placed_orders',
      JSON.stringify([
        {
          id: 'TC-OPS17A',
          poNumber: 'TC-OPS17A',
          purchaseOrderNo: 'TC-OPS17A',
          supplier: 'S-MILL',
          officialPlacedAt: DEC17_430PM_IST,
          purchaseOrderSentAt: '2026-12-18T05:30:00.000Z',
          date: '17-Dec-2026',
          originalOrders: [
            { id: 'SUB-OPS-1', buyer: 'MERCHANT X', qty: 150, rate: 5000, date: '14-Dec-2026' },
          ],
        },
      ])
    );
    (globalThis as any).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    };

    try {
      const rows = await fetchOperationalOrders(false);
      const seeded = rows.find((r) => r.poNumber === 'TC-OPS17A');
      assert.ok(seeded, 'Seeded TC-OPS17A PO must be present in fetchOperationalOrders');
      assert.strictEqual(seeded.date, '17 Dec 2026');
      assert.strictEqual(formatDateKeyIST(seeded.dateTimestamp), '2026-12-17');
    } finally {
      (globalThis as any).localStorage = prevLS;
    }
  });

  // 15. Ledger-first Ordered QTL: Buyer/Supplier dedup, partial-arrival splits, multiple sub-orders, corrections, fallbacks & orphans
  await test('15. Dashboard Ordered QTL uses canonical Ledger qty, avoids Buyer/Supplier double counting, preserves partial-arrival splits, and isolates Ledger correction dates', () => {
    const refNow = new Date('2026-12-18T06:00:00.000Z'); // 18-Dec-2026 11:30 AM IST

    const poToday = {
      id: 'TC-LDG-TODAY',
      poNumber: 'TC-LDG-TODAY',
      officialPlacedAt: '2026-12-18T04:00:00.000Z',
      qty: 100, // stale placed_order qty after correction in Ledger
      rate: 5000,
    };
    const poYesterdayPartial = {
      id: 'TC-LDG-YEST',
      poNumber: 'TC-LDG-YEST',
      officialPlacedAt: '2026-12-17T11:00:00.000Z',
      purchaseOrderSentAt: '2026-12-18T05:30:00.000Z',
      whatsappSentAt: '2026-12-18T05:45:00.000Z',
      qty: 150,
      rate: 5000,
    };
    const poPrevMonthMultiSub = {
      id: 'TC-LDG-NOV',
      poNumber: 'TC-LDG-NOV',
      officialPlacedAt: '2026-11-28T09:00:00.000Z',
      purchaseOrderSentAt: '2026-12-18T05:50:00.000Z',
      originalOrders: [
        { id: 'SUB-N1', buyer: 'B1', qty: 80, rate: 4800 },
        { id: 'SUB-N2', buyer: 'B2', qty: 120, rate: 4900 },
      ],
    };
    const poMissingLedger = {
      id: 'TC-NO-LEDGER',
      poNumber: 'TC-NO-LEDGER',
      officialPlacedAt: '2026-12-18T05:00:00.000Z',
      qty: 60,
      rate: 5100,
    };

    const ledgers = [
      // Today PO corrected in Ledger from 100 -> 115 QTL (Buyer + Supplier pair)
      {
        id: 'LEDG-B-TODAY',
        purchaseOrderNo: 'TC-LDG-TODAY',
        subOrderId: 'SUB-T1',
        partyType: 'Buyer',
        qty: 115,
        status: 'Placed',
        date: '18-Dec-2026',
        lastCorrectedAt: '2026-12-18T05:10:00.000Z',
      },
      {
        id: 'LEDG-S-TODAY',
        purchaseOrderNo: 'TC-LDG-TODAY',
        subOrderId: 'SUB-T1',
        partyType: 'Supplier',
        qty: 115,
        status: 'Placed',
        date: '18-Dec-2026',
      },
      // Yesterday PO: partial arrival split (90 Arrived + 60 pending = 150 Ordered QTL), retried/arrived today
      {
        id: 'LEDG-B-YEST',
        purchaseOrderNo: '#TC-LDG-YEST',
        subOrderId: 'SUB-Y1',
        partyType: 'Buyer',
        qty: 90,
        status: 'Arrived',
        date: '18-Dec-2026', // arrival date in Ledger MUST NOT move Ordered QTL to Today!
      },
      {
        id: 'LEDG-B-YEST-pending-1234',
        purchaseOrderNo: 'TC-LDG-YEST',
        subOrderId: 'SUB-Y1',
        partyType: 'Buyer',
        qty: 60,
        status: 'Placed',
        date: '17-Dec-2026',
      },
      {
        id: 'LEDG-S-YEST',
        purchaseOrderNo: 'TC-LDG-YEST',
        subOrderId: 'SUB-Y1',
        partyType: 'Supplier',
        qty: 90,
        status: 'Arrived',
        date: '18-Dec-2026',
      },
      {
        id: 'LEDG-S-YEST-pending-9999',
        purchaseOrderNo: 'TC-LDG-YEST',
        subOrderId: 'SUB-Y1',
        partyType: 'Supplier',
        qty: 60,
        status: 'Placed',
        date: '17-Dec-2026',
      },
      // Prev month multi-suborder + accidental duplicate non-split Buyer row + corrected SUB-N2 (120 -> 130)
      {
        id: 'LEDG-B-N1',
        purchaseOrderNo: 'TC-LDG-NOV',
        subOrderId: 'SUB-N1',
        partyType: 'Buyer',
        qty: 80,
        status: 'Placed',
        date: '18-Dec-2026',
      },
      {
        id: 'LEDG-B-N1-DUP',
        purchaseOrderNo: 'TC-LDG-NOV',
        subOrderId: 'SUB-N1',
        partyType: 'Buyer',
        qty: 80,
        status: 'Placed',
        date: '18-Dec-2026',
      },
      {
        id: 'LEDG-B-N2',
        purchaseOrderNo: 'TC-LDG-NOV',
        subOrderId: 'SUB-N2',
        partyType: 'Buyer',
        qty: 130,
        status: 'Placed',
        date: '18-Dec-2026',
      },
      // Orphan Ledger PO missing placed_orders parent and missing date
      {
        id: 'LEDG-B-ORPHAN',
        purchaseOrderNo: 'TC-ORPHAN-1',
        subOrderId: 'SUB-O1',
        partyType: 'Buyer',
        qty: 45,
        status: 'Placed',
      },
    ];

    const byPo = indexLedgersByPo(ledgers);
    const todayRes = resolvePoOrderedQtl(poToday, byPo);
    assert.strictEqual(todayRes.orderedQty, 115);
    assert.strictEqual(todayRes.qtySource, 'ledger_buyer');

    const yestRes = resolvePoOrderedQtl(poYesterdayPartial, byPo);
    assert.strictEqual(yestRes.orderedQty, 150, 'Partial arrival 90 Arrived + 60 pending must sum to 150 Ordered QTL');

    const novRes = resolvePoOrderedQtl(poPrevMonthMultiSub, byPo);
    assert.strictEqual(novRes.orderedQty, 210, 'Two genuine sub-orders (80 + 130) deduplicated of non-split Buyer duplicate');

    const missingRes = resolvePoOrderedQtl(poMissingLedger, byPo);
    assert.strictEqual(missingRes.orderedQty, 60);
    assert.strictEqual(missingRes.qtySource, 'placed_order_fallback');

    const metrics = computeDashboardOrderMetrics(
      [poPrevMonthMultiSub, poYesterdayPartial, poToday, poMissingLedger],
      [],
      { ledgersList: ledgers, referenceNow: refNow }
    );

    // Today's Ordered QTL = 115 (TC-LDG-TODAY from Ledger) + 60 (TC-NO-LEDGER fallback) = 175
    assert.strictEqual(metrics.todayPlacedQtls, 175);
    assert.strictEqual(metrics.todayPlacedOrders.length, 2);
    assert.strictEqual(metrics.yesterdayPlacedQtls, 150, 'Yesterday partial-arrival PO remains in 17-Dec-2026 bucket (150 QTL)');
    assert.strictEqual(metrics.thisMonthOrderedQtl, 325, 'Dec 2026 Ordered QTL = 175 Today + 150 Yesterday = 325 (Nov 210 excluded)');
    assert.strictEqual(metrics.lastMonthOrderedQtl, 210, 'Nov 2026 PO stays in Nov despite Dec 18 retry and Dec 18 Ledger update');
    assert.strictEqual(metrics.missingLedgerPoCount, 1);
    assert.strictEqual(metrics.orphanLedgerPoCount, 1);
    assert.strictEqual(metrics.totalApprovedCount, 4, "Only saved POs count toward placed orders");

    const unspecifiedGroup = metrics.dailyPlacedHistory.find((g) => g.dateKey === 'UNSPECIFIED');
    assert.ok(unspecifiedGroup, 'Orphan Ledger PO without date belongs in UNSPECIFIED bucket');
    assert.strictEqual(unspecifiedGroup.totalQtls, 45);
  });

  // 16. Cross-month IST midnight boundary + deterministic same-timestamp chronology
  await test('16. Cross-month IST midnight boundary and deterministic tie-breaker sorting work accurately', () => {
    // 2026-11-30T18:30:00.000Z == 2026-12-01 00:00:00 IST (belongs to December)
    // 2026-11-30T18:29:59.000Z == 2026-11-30 23:59:59 IST (belongs to November)
    const poJustBeforeDec = {
      id: 'TC-NOV-LAST-SEC',
      poNumber: 'TC-NOV-LAST-SEC',
      officialPlacedAt: '2026-11-30T18:29:59.000Z',
      qty: 50,
      rate: 5000,
    };
    const poDecExactMidnightA = {
      id: 'TC-DEC-001',
      poNumber: 'TC-DEC-001',
      officialPlacedAt: '2026-11-30T18:30:00.000Z',
      qty: 70,
      rate: 5000,
    };
    const poDecExactMidnightB = {
      id: 'TC-DEC-002',
      poNumber: 'TC-DEC-002',
      officialPlacedAt: '2026-11-30T18:30:00.000Z',
      qty: 80,
      rate: 5000,
    };

    const sorted = sortOrdersNewestPlacementFirst([
      poJustBeforeDec,
      poDecExactMidnightA,
      poDecExactMidnightB,
    ]);
    assert.deepStrictEqual(
      sorted.map((o) => o.poNumber),
      ['TC-DEC-002', 'TC-DEC-001', 'TC-NOV-LAST-SEC'],
      'Same-timestamp POs tie-break deterministically and Nov 23:59:59 IST sorts after Dec 00:00:00 IST'
    );

    const metrics = computeDashboardOrderMetrics(
      [poJustBeforeDec, poDecExactMidnightA, poDecExactMidnightB],
      [],
      { referenceNow: new Date('2026-12-01T01:00:00.000Z') }
    );
    assert.strictEqual(metrics.todayPlacedQtls, 150);
    assert.strictEqual(metrics.thisMonthOrderedQtl, 150);
    assert.strictEqual(metrics.lastMonthOrderedQtl, 50);
  });

  console.log(`\n=== SUMMARY: ${passed} passed, ${failed} failed (total ${passed + failed}) ===`);
  try {
    const { terminate } = await import('firebase/firestore');
    const { db } = await import('../src/lib/firebase');
    if (db) {
      await terminate(db).catch(() => {});
    }
  } catch {}
  if (failed > 0) process.exitCode = 1;
}

runTests().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
