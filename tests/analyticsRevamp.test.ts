import assert from 'node:assert/strict';
import { buildArrivalDataset, buildPoOperationsDataset } from '../src/analytics/datasets';
import { buildAnalyticsSnapshot, createDefaultFilterState } from '../src/analytics/aggregations';
import { computeWeightedRate } from '../src/analytics/normalizers';
import { resolveHeaderExportState } from '../src/analytics/exports';
import { fetchWithSyncOutcome, resolveAnalyticsSyncState } from '../src/analytics/syncStatus';
import type { OperationalPO } from '../src/utils/orderOperations';

console.log('=== TEJAS CANVASSING ANALYTICS REVAMP REGRESSION TESTS ===');

const REF_NOW = new Date(2026, 11, 8); // 2026-12-08

// Test 1: Independent Arrival (WhatsApp/Phone without Portal PO) + Verified PO Link + Duplicate Local/Cloud
{
  const localSheets = [
    {
      id: 'sheet-dec-2026',
      name: 'December 2026',
      data: [
        // Offline/WhatsApp arrival with NO portal PO
        {
          id: 'arr-wa-1',
          date: '2026-12-01',
          partyName: 'Sri Sai Traders',
          millerName: 'Bhagwati Rice and Agro Industries',
          brand: 'JSR',
          area: '4TH BLOCK',
          billNo: '101',
          qty: 100,
          rate: 5000,
          amount: 500000,
          netAmt: 495000,
          noOfDayRec: 'Not Cleared',
        },
        // Distinct bill on same day for same buyer/supplier/qty (must NEVER be merged!)
        {
          id: 'arr-wa-2',
          date: '2026-12-01',
          partyName: 'Sri Sai Traders',
          millerName: 'Bhagwati Rice and Agro Industries',
          brand: 'JSR',
          area: '4TH BLOCK',
          billNo: '102',
          qty: 100,
          rate: 5200,
          amount: 520000,
          netAmt: 515000,
          noOfDayRec: 'Cleared',
          chqDt: '2026-12-06',
          chqNo: 'CHQ-881',
          chqAm: 515000,
        },
        // Missing rate & zero qty edge cases
        {
          id: 'arr-missing-rate',
          date: '2026-11-20',
          partyName: 'Sri Sai Traders',
          millerName: 'Mahendra Rice',
          brand: 'RNR',
          billNo: '99',
          qty: 50,
          rate: 0,
          amount: 0,
          noOfDayRec: 'Not Cleared',
        },
        {
          id: 'arr-zero-qty',
          date: '2026-11-21',
          partyName: 'Balaji Agencies',
          millerName: 'Mahendra Rice',
          brand: 'SONA',
          billNo: '100',
          qty: 0,
          rate: 4800,
          amount: 0,
          noOfDayRec: 'Not Cleared',
        },
      ],
    },
    {
      id: 'sheet-oct-2026',
      name: 'October 2026',
      data: [
        // Overdue > 45 days + legacy cc===tds copy artifact (must NOT count as brokerage!)
        {
          id: 'arr-old-overdue',
          date: '2026-10-01',
          partyName: 'Balaji Agencies',
          millerName: 'Mahendra Rice',
          brand: 'HMT',
          billNo: '50',
          qty: 40,
          rate: 4500,
          amount: 180000,
          tds: 1800,
          cc: 1800, // legacy cleared discount artifact
          netAmt: 178200,
          noOfDayRec: 'Not Cleared',
        },
      ],
    },
  ];

  // Cloud duplicates arr-wa-1 + adds a PO-linked arrival with explicit sellerCom
  const cloudArrivals = [
    {
      id: 'arr-wa-1',
      date: '2026-12-01',
      partyName: 'Sri Sai Traders',
      millerName: 'Bhagwati Rice and Agro Industries',
      brand: 'JSR',
      billNo: '101',
      qty: 100,
      rate: 5000,
      amount: 500000,
      netAmt: 495000,
      noOfDayRec: 'Not Cleared',
    },
    {
      id: 'arr-po-linked',
      date: '2026-12-03',
      partyName: 'Metro Cash',
      millerName: 'Riddhe Siddhe Rice',
      brand: 'BPT',
      billNo: '103',
      purchaseOrderNo: 'TC-9001',
      qty: 60,
      rate: 6000,
      amount: 360000,
      netAmt: 356000,
      sellerCom: 660, // explicit verified brokerage
      noOfDayRec: 'Not Cleared',
    },
  ];

  const operationalPos: OperationalPO[] = [
    {
      id: 'po-1',
      poNumber: 'TC-9001',
      date: '2 Dec 2026',
      dateShort: '2 Dec',
      dateGroupKey: '2 December 2026',
      dateTimestamp: Date.UTC(2026, 11, 2),
      buyer: 'METRO CASH',
      supplier: 'RIDDHE SIDDHE RICE',
      brand: 'BPT',
      poQtl: 100,
      arrivalQtl: 60,
      rate: 6000,
      difference: -40,
      status: 'Partial Arrival',
      billNo: '103',
    },
    // Unloaded Portal PO with zero arrival
    {
      id: 'po-2',
      poNumber: 'TC-9002',
      date: '5 Nov 2026',
      dateShort: '5 Nov',
      dateGroupKey: '5 November 2026',
      dateTimestamp: Date.UTC(2026, 10, 5),
      buyer: 'UNLOADED BUYER',
      supplier: 'NIDHI AGROS',
      brand: 'SONA',
      poQtl: 80,
      arrivalQtl: 0,
      rate: 5500,
      difference: -80,
      status: 'Pending Loading',
    },
  ];

  const arrivalRes = buildArrivalDataset({
    localSheets,
    cloudArrivals,
    deletedArrivalIds: new Set(),
    deletedSheetIds: new Set(),
    referenceNow: REF_NOW,
  });

  const poRes = buildPoOperationsDataset(operationalPos, REF_NOW);

  assert.equal(arrivalRes.records.length, 6, 'Should count all 6 unique arrival bills without merging 101 and 102');
  assert.equal(arrivalRes.quality.deduplicatedCount, 1, 'Cloud duplicate arr-wa-1 must be deduplicated');
  assert.equal(arrivalRes.quality.poLinkedArrivalCount, 1, 'Only 1 arrival has an explicit purchaseOrderNo');
  assert.equal(arrivalRes.quality.unlinkedArrivalCount, 5, '5 unlinked non-PO arrivals must still be preserved');
  assert.equal(arrivalRes.quality.missingRateCount, 1, 'Missing rate count must track zero/missing rate');
  assert.equal(arrivalRes.quality.missingQtyCount, 1, 'Missing qty count must track zero qty');

  const snapshot = buildAnalyticsSnapshot({
    allArrivals: arrivalRes.records,
    allPurchaseOrders: poRes,
    baseQuality: arrivalRes.quality,
    filters: createDefaultFilterState(),
    referenceNow: REF_NOW,
  });

  // Actual Trade Value = 500000 + 520000 + 0 + 0 + 180000 + 360000 = 1560000
  assert.equal(snapshot.executive.actualTradeValue, 1560000, 'Trade value must come strictly from Arrival records, not Portal POs');
  // Actual Volume = 100 + 100 + 50 + 0 + 40 + 60 = 350 QTL
  assert.equal(snapshot.executive.actualRiceVolumeQtl, 350, 'Actual QTL must come strictly from Arrival records');

  // Weighted Avg Rate excludes invalid qty/rate: (100*5000 + 100*5200 + 40*4500 + 60*6000) / (100+100+40+60) = 1560000 / 300 = 5200
  assert.equal(snapshot.executive.weightedAvgRate, 5200, 'Weighted average rate must equal SUM(Qty*Rate)/SUM(Qty) excluding zero qty/rate');

  // Verified brokerage = 660 only (neither 1800 artifact nor fabricated % of 15.6L)
  assert.equal(snapshot.executive.hasVerifiedBrokerage, true);
  assert.equal(snapshot.executive.brokerageEarned, 660, 'Verified brokerage must equal explicit commission only');

  // Cleared = arr-wa-2 (515000); Overdue (>45d) = arr-old-overdue (2026-10-01 -> 68 days -> 178200); Pending = 495000 + 356000 = 851000
  assert.equal(snapshot.payments.clearedAmount, 515000);
  assert.equal(snapshot.payments.overdueCount, 1);
  assert.equal(snapshot.payments.overdueAmount, 178200);
  assert.equal(snapshot.payments.pendingAmount, 851000);
  assert.equal(snapshot.payments.avgDaysToPayment, 5, 'Cleared arr-wa-2 took 5 days from Dec 1 to Dec 6');

  // Portal PO Operations remain completely isolated
  assert.equal(snapshot.poOperations.totalPlacedPos, 2);
  assert.equal(snapshot.poOperations.totalPoQtl, 180);
  assert.equal(snapshot.poOperations.pendingLoadingQtl, 120);
  assert.equal(snapshot.poOperations.partiallyLoadedCount, 1);
  assert.equal(snapshot.poOperations.awaitingLoadingCount, 1);

  // Arrival-only filters (area, payment status) must NOT wipe out Portal POs
  const filteredWithArea = buildAnalyticsSnapshot({
    allArrivals: arrivalRes.records,
    allPurchaseOrders: poRes,
    baseQuality: arrivalRes.quality,
    filters: { ...createDefaultFilterState(), area: '4TH BLOCK', status: 'Cleared' },
    referenceNow: REF_NOW,
  });
  assert.equal(filteredWithArea.arrivals.length, 1);
  assert.equal(filteredWithArea.purchaseOrders.length, 2, 'Arrival-only filters must not filter Portal POs');
  console.log('PASS: Arrival independence, conservative deduplication, weighted rates, brokerage & PO isolation verified.');
}

// Test 2: Zero Brokerage Fallback (Never fabricates commission when absent)
{
  const arr = buildArrivalDataset({
    localSheets: [
      {
        id: 'sheet-only-gross',
        name: 'December 2026',
        data: [
          {
            id: 'no-comm-1',
            date: '2026-12-07',
            partyName: 'ABC Traders',
            millerName: 'XYZ Mill',
            brand: 'SONA',
            billNo: '777',
            qty: 100,
            rate: 5000,
            amount: 500000,
            noOfDayRec: 'Not Cleared',
          },
        ],
      },
    ],
    cloudArrivals: [],
    referenceNow: REF_NOW,
  });

  const snap = buildAnalyticsSnapshot({
    allArrivals: arr.records,
    allPurchaseOrders: [],
    baseQuality: arr.quality,
    filters: createDefaultFilterState(),
    referenceNow: REF_NOW,
  });

  assert.equal(snap.executive.hasVerifiedBrokerage, false);
  assert.equal(snap.executive.brokerageEarned, null);
  assert.equal(snap.executive.momValueGrowthPct, null, 'Must return null instead of fake +14.2% when <2 months exist');
  assert.equal(computeWeightedRate([{ qty: 0, rate: 5000 }, { qty: 10, rate: 0 }]), null);
  console.log('PASS: Zero-brokerage & single-month safety checks verified (no fabricated revenue or MoM%).');
}

// Test 3: Deleted Records Exclusion + Large Dataset Performance (10,000 arrivals + 1,000 POs)
{
  const largeRows = Array.from({ length: 10000 }, (_, i) => ({
    id: `bulk-${i}`,
    date: `2026-${String((i % 12) + 1).padStart(2, '0')}-${String((i % 28) + 1).padStart(2, '0')}`,
    partyName: `BUYER ${i % 80}`,
    millerName: `SUPPLIER ${i % 25}`,
    brand: ['JSR', 'RNR', 'HMT', 'SONA', 'BPT'][i % 5],
    area: `BLOCK ${i % 8}`,
    billNo: String(1000 + i),
    qty: 50 + (i % 40),
    rate: 4500 + (i % 15) * 100,
    noOfDayRec: i % 3 === 0 ? 'Cleared' : 'Not Cleared',
    chqDt: i % 3 === 0 ? `2026-${String((i % 12) + 1).padStart(2, '0')}-28` : '',
  }));
  const largePos: OperationalPO[] = Array.from({ length: 1000 }, (_, i) => ({
    id: `po-bulk-${i}`,
    poNumber: `TC-${5000 + i}`,
    date: '1 Dec 2026',
    dateShort: '1 Dec',
    dateGroupKey: '1 December 2026',
    dateTimestamp: Date.UTC(2026, 11, 1),
    buyer: `BUYER ${i % 80}`,
    supplier: `SUPPLIER ${i % 25}`,
    brand: ['JSR', 'RNR', 'HMT', 'SONA', 'BPT'][i % 5],
    poQtl: 100,
    arrivalQtl: i % 2 === 0 ? 100 : 40,
    rate: 5000,
    difference: i % 2 === 0 ? 0 : -60,
    status: i % 2 === 0 ? 'Arrived' : 'Partial Arrival',
  }));

  const t0 = Date.now();
  const ds = buildArrivalDataset({
    localSheets: [{ id: 'bulk-sheet', name: 'Bulk', data: largeRows }],
    cloudArrivals: [],
    deletedArrivalIds: new Set(['bulk-0']),
    referenceNow: REF_NOW,
  });
  const poDs = buildPoOperationsDataset(largePos, REF_NOW);
  const snap = buildAnalyticsSnapshot({
    allArrivals: ds.records,
    allPurchaseOrders: poDs,
    baseQuality: ds.quality,
    filters: createDefaultFilterState(),
    referenceNow: REF_NOW,
  });
  const elapsedMs = Date.now() - t0;

  assert.equal(snap.arrivals.length, 9999, 'Deleted ID bulk-0 must be excluded cleanly');
  assert.equal(snap.varieties.length, 5);
  assert.equal(snap.buyers.length, 80);
  assert.equal(snap.suppliers.length, 25);
  assert.ok(elapsedMs < 3000, `10k arrivals + 1k POs aggregation took ${elapsedMs}ms (expected < 3000ms)`);
  console.log(`PASS: Large dataset (9,999 arrivals + 1,000 POs) normalized and aggregated in ${elapsedMs}ms.`);
}

// Test 4: Strict 45-Day Overdue Rule vs Elapsed noOfDays (Check #2)
{
  const arr = buildArrivalDataset({
    localSheets: [
      {
        id: 'sheet-dec-2026',
        name: 'December 2026',
        data: [
          // Reversed/existing bill saving elapsed noOfDays: '5' at 10 days age -> must be Pending, NOT Overdue!
          {
            id: 'age-10d',
            date: '2026-11-28',
            partyName: 'ALPHA TRADERS',
            millerName: 'MILL ONE',
            brand: 'JSR',
            billNo: '301',
            qty: 50,
            rate: 5000,
            amount: 250000,
            netAmt: 248000,
            noOfDays: '5',
            noOfDayRec: 'Not Cleared',
          },
          // Exactly 45 days old -> still within 45d Pending
          {
            id: 'age-45d',
            date: '2026-10-24',
            partyName: 'ALPHA TRADERS',
            millerName: 'MILL ONE',
            brand: 'JSR',
            billNo: '302',
            qty: 40,
            rate: 5000,
            amount: 200000,
            netAmt: 200000,
            noOfDays: '15',
            noOfDayRec: 'Not Cleared',
          },
          // 46 days old -> strictly Overdue (>45d)
          {
            id: 'age-46d',
            date: '2026-10-23',
            partyName: 'BETA TRADERS',
            millerName: 'MILL ONE',
            brand: 'JSR',
            billNo: '303',
            qty: 60,
            rate: 5000,
            amount: 300000,
            netAmt: 300000,
            noOfDayRec: 'Not Cleared',
          },
        ],
      },
    ],
    cloudArrivals: [],
    referenceNow: REF_NOW,
  });

  const snap = buildAnalyticsSnapshot({
    allArrivals: arr.records,
    allPurchaseOrders: [],
    baseQuality: arr.quality,
    filters: createDefaultFilterState(),
    referenceNow: REF_NOW,
  });

  assert.equal(snap.payments.pendingCount, 2, '10-day and 45-day bills must be Pending despite noOfDays=5/15');
  assert.equal(snap.payments.overdueCount, 1, 'Only >45d bill must be Overdue');
  assert.equal(
    snap.payments.overdueAmount,
    snap.payments.ageingBuckets[3].amount,
    'Overdue amount must reconcile 1:1 with Over 45 days bucket'
  );
  console.log('PASS: 45-day Overdue cutoff & ageing bucket parity verified.');
}

// Test 5: Composite Patti Registry Brokerage Matching & Ambiguous Bill Guard (Check #3)
{
  const pattiRegistry = {
    'patti-arr-sheet-december-2026-p-1': {
      id: 'patti-arr-sheet-december-2026-p-1',
      sourceType: 'arrival_entry' as const,
      sourceId: 'p-1',
      sheetId: 'sheet-december-2026',
      partyName: 'BUYER ALPHA',
      millerName: 'MILL X',
      rawBillNo: '101',
      sellerCom: 1100,
      clearedAt: 1000,
    },
    'patti-arr-sheet-december-2026-idx-unlinked': {
      id: 'patti-arr-sheet-december-2026-idx-unlinked',
      sourceType: 'arrival_entry' as const,
      sourceId: 'row-sheet-december-2026-1',
      sheetId: 'sheet-december-2026',
      partyName: 'BUYER GAMMA',
      millerName: 'MILL Z',
      rawBillNo: '505',
      sellerCom: 550,
      clearedAt: 1000,
    },
    // Incomplete Patti record with missing partyName/millerName -> ambiguous bill #101 alone MUST NOT match!
    'patti-ambiguous': {
      id: 'patti-ambiguous',
      sourceType: 'arrival_entry' as const,
      rawBillNo: '101',
      sellerCom: 9999,
      clearedAt: 2000,
    },
  };

  const cloudPattiEntries = [
    {
      id: 'patti-arr-sheet-december-2026-cloud-com',
      sourceType: 'arrival_entry' as const,
      sourceId: 'p-cloud',
      sheetId: 'sheet-december-2026',
      partyName: 'BUYER DELTA',
      millerName: 'MILL W',
      rawBillNo: '808',
      sellerCom: 440,
      clearedAt: 3000,
    },
  ];

  const arr = buildArrivalDataset({
    localSheets: [
      {
        id: 'sheet-december-2026',
        name: 'December 2026',
        data: [
          // Matches by sourceId 'p-1'
          { id: 'p-1', date: '2026-12-01', partyName: 'BUYER ALPHA', millerName: 'MILL X', brand: 'SONA', billNo: '101', qty: 100, rate: 5000 },
          // Same billNo '101' for DIFFERENT buyer/supplier -> must NOT receive 1100 or 9999!
          { id: 'p-2', date: '2026-12-01', partyName: 'BUYER BETA', millerName: 'MILL Y', brand: 'SONA', billNo: '101', qty: 100, rate: 5000 },
          // Synthetic local row matching composite (bill '505' + BUYER GAMMA + MILL Z)
          { id: 'row-sheet-december-2026-1', date: '2026-12-02', partyName: 'BUYER GAMMA', millerName: 'MILL Z', brand: 'RNR', billNo: '505', qty: 50, rate: 5000 },
          // Cloud Patti entry match via sourceId 'p-cloud'
          { id: 'p-cloud', date: '2026-12-03', partyName: 'BUYER DELTA', millerName: 'MILL W', brand: 'JSR', billNo: '808', qty: 40, rate: 5200 },
        ],
      },
    ],
    cloudArrivals: [],
    pattiRegistry,
    cloudPattiEntries,
    referenceNow: REF_NOW,
  });

  const snap = buildAnalyticsSnapshot({
    allArrivals: arr.records,
    allPurchaseOrders: [],
    baseQuality: arr.quality,
    filters: createDefaultFilterState(),
    referenceNow: REF_NOW,
  });

  const p2 = snap.arrivals.find(r => r.id === 'p-2');
  assert.equal(p2?.verifiedBrokerageAmount, 0, 'Ambiguous bill #101 must NOT assign brokerage to wrong buyer/mill');
  assert.equal(snap.executive.brokerageEarned, 1100 + 550 + 440, 'Total verified brokerage must equal exact composite + cloud Patti matches');
  console.log('PASS: Patti composite brokerage matching & ambiguous bill protection verified.');
}

// Test 6: Synthetic ID (row-, cloud-, legacy-) Deduplication + Unbilled Verbal/WhatsApp Preservation (Check #4)
{
  const arr = buildArrivalDataset({
    localSheets: [
      {
        id: 'sheet-december-2026',
        name: 'December 2026',
        data: [
          // Synthetic row- ID on bill 401
          { id: 'row-sheet-december-2026-0', date: '2026-12-05', partyName: 'VERBAL BUYER', millerName: 'MILL A', brand: 'HMT', billNo: '401', qty: 55, rate: 5100 },
          // Legacy ID collision for same bill 401
          { id: 'legacy-sheet-1-0', date: '2026-12-05', partyName: 'VERBAL BUYER', millerName: 'MILL A', brand: 'HMT', billNo: '401', qty: 55, rate: 5100 },
          // Two genuinely distinct unbilled WhatsApp/verbal arrivals with identical fields in local sheet
          { id: 'row-sheet-december-2026-2', date: '2026-12-06', partyName: 'WHATSAPP BUYER', millerName: 'MILL A', brand: 'JSR', billNo: '', qty: 30, rate: 5400 },
          { id: 'row-sheet-december-2026-3', date: '2026-12-06', partyName: 'WHATSAPP BUYER', millerName: 'MILL A', brand: 'JSR', billNo: '', qty: 30, rate: 5400 },
        ],
      },
    ],
    cloudArrivals: [
      // Cloud mirror of bill 401 with synthetic cloud- ID
      { id: 'cloud-December 2026-0', date: '2026-12-05', partyName: 'VERBAL BUYER', millerName: 'MILL A', brand: 'HMT', billNo: '401', qty: 55, rate: 5100 },
      // Cloud mirror of ONE unbilled WhatsApp deal
      { id: 'cloud-December 2026-1', date: '2026-12-06', partyName: 'WHATSAPP BUYER', millerName: 'MILL A', brand: 'JSR', billNo: '', qty: 30, rate: 5400 },
    ],
    referenceNow: REF_NOW,
  });

  // Expect: 1 record for bill 401 + 2 distinct unbilled WhatsApp deals = 3 valid records; 3 duplicates skipped!
  assert.equal(arr.records.length, 3, 'Should dedupe synthetic local/cloud/legacy collisions while preserving both distinct verbal deals');
  assert.equal(arr.quality.deduplicatedCount, 3);
  assert.equal(arr.quality.unlinkedArrivalCount, 3, 'All 3 non-PO arrivals preserved cleanly');
  console.log('PASS: Synthetic row-/cloud-/legacy- deduplication & unbilled verbal arrival preservation verified.');
}

// Test 7: Cloud Sync Status Honesty & Export Routing (Checks #1 & #5)
{
  const poExportState = resolveHeaderExportState('purchase_orders', 25, 4);
  assert.equal(poExportState.excelMode, 'po_operations');
  assert.equal(poExportState.excelDisabled, false);
  assert.equal(poExportState.pdfDisabled, true, 'Arrival Executive PDF must be disabled on PO tab');

  const poEmptyState = resolveHeaderExportState('purchase_orders', 10, 0);
  assert.equal(poEmptyState.excelDisabled, true, 'Empty PO export must be disabled');

  const execExportState = resolveHeaderExportState('executive', 5, 0);
  assert.equal(execExportState.excelMode, 'arrivals');
  assert.equal(execExportState.excelDisabled, false);
  assert.equal(execExportState.pdfDisabled, false);

  const execEmptyState = resolveHeaderExportState('executive', 0, 5);
  assert.equal(execEmptyState.excelDisabled, true, 'Empty Arrivals export must stay disabled even when POs exist');

  async function verifySyncOutcomes() {
    const offlineOutcome = await fetchWithSyncOutcome(Promise.resolve([1]), [], 200, false);
    assert.equal(offlineOutcome.fromServer, false);
    assert.equal(offlineOutcome.offline, true);

    const timeoutOutcome = await fetchWithSyncOutcome(new Promise(() => {}), ['cached'], 30, true);
    assert.equal(timeoutOutcome.fromServer, false);
    assert.equal(timeoutOutcome.timedOut, true);
    assert.deepEqual(timeoutOutcome.data, ['cached']);

    const errorOutcome = await fetchWithSyncOutcome(Promise.reject(new Error('503 unavailable')), ['cached'], 200, true);
    assert.equal(errorOutcome.fromServer, false);

    const liveOutcome = await fetchWithSyncOutcome(Promise.resolve(['live']), [], 200, true);
    assert.equal(liveOutcome.fromServer, true);

    const stateTimeout = resolveAnalyticsSyncState({
      demoMode: false,
      outcomes: [liveOutcome, timeoutOutcome],
      previousServerSyncAt: '10:00:00 AM',
    });
    assert.equal(stateTimeout.status, 'cached_timeout');
    assert.equal(stateTimeout.isStaleCache, true);
    assert.ok(!stateTimeout.label.startsWith('Cloud Synced'), 'Must never display Synced on timeout');

    const stateOffline = resolveAnalyticsSyncState({
      demoMode: false,
      outcomes: [offlineOutcome],
      previousServerSyncAt: '10:00:00 AM',
    });
    assert.equal(stateOffline.status, 'cached_offline');
    assert.equal(stateOffline.isStaleCache, true);

    const stateError = resolveAnalyticsSyncState({
      demoMode: false,
      outcomes: [liveOutcome, errorOutcome],
    });
    assert.equal(stateError.status, 'cached_error');
    assert.equal(stateError.isStaleCache, true);

    const stateLive = resolveAnalyticsSyncState({
      demoMode: false,
      outcomes: [liveOutcome],
    });
    assert.equal(stateLive.status, 'live_synced');
    assert.equal(stateLive.isStaleCache, false);
    assert.ok(stateLive.label.startsWith('Cloud Synced'));
    console.log('PASS: Cloud sync status (offline/timeout/error/live) & PO/Arrival export routing verified.');
  }

  verifySyncOutcomes().catch(err => {
    console.error(err);
    process.exit(1);
  });
}
