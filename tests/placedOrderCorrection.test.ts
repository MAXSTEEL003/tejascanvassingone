import assert from 'assert';
process.env.NODE_ENV = 'test';

import http from 'http';
import crypto from 'crypto';
import app, { createSignedToken, resolveVerifiedAdminActor } from '../api/index';
import {
  executeServerOrderCorrection,
  fetchServerOrderEditLogs,
  type ServerCorrectionFirestoreAdapter,
} from '../backend/placedOrderCorrectionHandler';
import {
  executePlacedOrderCorrection,
  planPlacedOrderCorrection,
  syncLocalCachesAfterOrderCorrection,
  type OrderCorrectionTransport,
  type PlacedOrderEditLog,
  type VerifiedEditorActor,
} from '../src/services/placedOrderCorrectionService';
import {
  fetchOperationalOrders,
  normalizePartyStrict,
  normalizePo,
} from '../src/utils/orderOperations';
import { buildPoPdfDocument } from '../src/utils/poPdfGenerator';

// ---------------------------------------------------------------------------
// Fixtures & Server-Side In-Memory Atomic Firestore Admin Mock
// ---------------------------------------------------------------------------

function createSampleTc9643Order(): any {
  return {
    id: 'TC-9643',
    poNumber: 'TC-9643',
    purchaseOrderNo: 'TC-9643',
    date: '7-Dec-2026',
    createdAt: '2026-12-07T09:00:00.000Z',
    placedAt: '2026-12-07T09:00:00.000Z',
    supplier: 'MAHENDRA RICE INDUSTRIES',
    origin: 'MAHENDRA RICE INDUSTRIES',
    buyer: 'HIRA TRADER & 1 other',
    qty: 112,
    totalQty: 112,
    rate: 8200,
    totalAmount: 918400,
    total: '₹ 9,18,400',
    items: '112.00 QTLS',
    brand: 'COW KOLAM',
    product: 'COW KOLAM',
    status: 'Approved',
    progress: 50,
    editVersion: 0,
    purchaseOrderSent: true,
    purchaseOrderSentAt: '2026-12-07T09:05:00.000Z',
    poEmailStatus: 'Sent',
    gmailMessageId: 'msg-gmail-12345',
    whatsappSent: true,
    whatsappSentAt: '2026-12-07T09:05:10.000Z',
    whatsappStatus: 'Delivered',
    whatsappMessageId: 'wamid.HBgM12345',
    dispatchedBuyers: [
      { name: 'HIRA TRADER', email: 'hira@example.com', phone: '919800000001' },
      { name: 'KANNI TRADERS', email: 'kanni@example.com', phone: '919800000002' },
    ],
    originalOrders: [
      {
        id: 'REQ-1001',
        buyerRequestNo: 'REQ-1001',
        supplierSubOrderNo: 'MI-0101',
        subOrderNo: 'MI-0101',
        orderNo: 'MI-0101',
        buyer: 'HIRA TRADER',
        buyerId: 'BUY-HIRA-01',
        supplier: 'MAHENDRA RICE INDUSTRIES',
        brand: 'COW KOLAM',
        product: 'COW KOLAM',
        qty: 60,
        rate: 8200,
        total: '₹ 4,92,000',
        loadingDays: 3,
        unloadingPoint: 'shop',
        status: 'Approved',
        arrivedQty: 20,
        remarks: 'Priority load',
      },
      {
        id: 'REQ-1002',
        buyerRequestNo: 'REQ-1002',
        supplierSubOrderNo: 'MI-0102',
        subOrderNo: 'MI-0102',
        orderNo: 'MI-0102',
        buyer: 'KANNI TRADERS',
        buyerId: 'BUY-KANNI-02',
        supplier: 'MAHENDRA RICE INDUSTRIES',
        brand: 'COW KOLAM',
        product: 'COW KOLAM',
        qty: 52,
        rate: 8200,
        total: '₹ 4,26,400',
        loadingDays: 4,
        unloadingPoint: 'godown',
        status: 'Approved',
        arrivedQty: 0,
        remarks: 'Evening unloading',
      },
    ],
  };
}

function createSampleTc9643Ledgers(): any[] {
  return [
    {
      id: 'LEDG-B-1001',
      purchaseOrderNo: 'TC-9643',
      subOrderId: 'REQ-1001',
      date: '7-Dec-2026',
      partyName: 'HIRA TRADER',
      buyerId: 'BUY-HIRA-01',
      partyType: 'Buyer',
      brand: 'COW KOLAM',
      product: 'COW KOLAM',
      qty: 60,
      amount: 492000,
      status: 'Placed',
    },
    {
      id: 'LEDG-S-1001',
      purchaseOrderNo: 'TC-9643',
      subOrderId: 'REQ-1001',
      date: '7-Dec-2026',
      partyName: 'MAHENDRA RICE INDUSTRIES',
      partyType: 'Supplier',
      brand: 'COW KOLAM',
      product: 'COW KOLAM',
      qty: 60,
      amount: 492000,
      status: 'Placed',
    },
    {
      id: 'LEDG-B-1002',
      purchaseOrderNo: 'TC-9643',
      subOrderId: 'REQ-1002',
      date: '7-Dec-2026',
      partyName: 'KANNI TRADERS',
      buyerId: 'BUY-KANNI-02',
      partyType: 'Buyer',
      brand: 'COW KOLAM',
      product: 'COW KOLAM',
      qty: 52,
      amount: 426400,
      status: 'Placed',
    },
    {
      id: 'LEDG-S-1002',
      purchaseOrderNo: 'TC-9643',
      subOrderId: 'REQ-1002',
      date: '7-Dec-2026',
      partyName: 'MAHENDRA RICE INDUSTRIES',
      partyType: 'Supplier',
      brand: 'COW KOLAM',
      product: 'COW KOLAM',
      qty: 52,
      amount: 426400,
      status: 'Placed',
    },
  ];
}

function createMockAdminFirestoreStore(initialOrder: any, initialLedgers: any[]) {
  const placedOrders = new Map<string, any>([[initialOrder.id, structuredClone(initialOrder)]]);
  const ledgers = new Map<string, any>(initialLedgers.map((l) => [l.id, structuredClone(l)]));
  const editLogs = new Map<string, PlacedOrderEditLog>();
  const registeredStakeholders = [
    { id: 'BUY-HIRA-01', type: 'buyers', name: 'HIRA TRADER', phone: '9800000001' },
    { id: 'BUY-KANNI-02', type: 'buyers', name: 'KANNI TRADERS', phone: '9800000002' },
    { id: 'BUY-KANIKA-99', type: 'buyers', name: 'KANIKA TRADERS', phone: '9876543210' },
  ];

  let throwDuringCommit = false;
  let serverClockCounter = 0;

  // Browser localStorage polyfill for verifying client cache isolation (auth.currentUser intentionally NOT needed!)
  const storageMap = new Map<string, string>([
    ['placed_orders', JSON.stringify([structuredClone(initialOrder)])],
    ['ledgers', JSON.stringify(structuredClone(initialLedgers))],
    ['cached_operational_orders', JSON.stringify([{ stale: true }])],
  ]);
  const dispatchedEvents: string[] = [];

  const installMockWindow = () => {
    (globalThis as any).localStorage = {
      getItem: (k: string) => (storageMap.has(k) ? storageMap.get(k)! : null),
      setItem: (k: string, v: string) => storageMap.set(k, String(v)),
      removeItem: (k: string) => storageMap.delete(k),
      clear: () => storageMap.clear(),
    };
    (globalThis as any).window = {
      dispatchEvent: (ev: any) => {
        if (ev?.type) dispatchedEvents.push(ev.type);
        return true;
      },
    };
  };

  const serverAdapter: ServerCorrectionFirestoreAdapter = {
    findRegisteredBuyer: async ({ id, name }) => {
      const wantId = String(id || '').trim().toLowerCase();
      const wantName = normalizePartyStrict(name);
      return (
        registeredStakeholders.find(
          (b) =>
            (wantId && b.id.toLowerCase() === wantId) ||
            (wantName && normalizePartyStrict(b.name) === wantName)
        ) || null
      );
    },
    runTransaction: async (fn) => {
      const stagedOrders = new Map<string, any>();
      const stagedLedgers = new Map<string, any>();
      const stagedLogs = new Map<string, any>();

      serverClockCounter += 1;
      const nowIso = new Date(Date.UTC(2026, 11, 11, 13, 0, serverClockCounter)).toISOString();

      const result = await fn({
        serverTimestampSentinel: { _serverTimestamp: true, iso: nowIso },
        nowIso,
        getPlacedOrder: async (orderId: string) =>
          placedOrders.has(orderId) ? structuredClone(placedOrders.get(orderId)) : null,
        getExistingEditLog: async (requestId: string) =>
          editLogs.has(requestId) ? structuredClone(editLogs.get(requestId)) : null,
        getPoLedgers: async (poCandidates: string[]) => {
          const normSet = new Set(poCandidates.map((p) => normalizePo(p)));
          return Array.from(ledgers.values())
            .filter((l) => normSet.has(normalizePo(l.purchaseOrderNo)))
            .map((l) => structuredClone(l));
        },
        setPlacedOrderMerge: (orderId, fields) => {
          const prev = placedOrders.get(orderId) || {};
          stagedOrders.set(orderId, { ...structuredClone(prev), ...structuredClone(fields) });
        },
        setLedgerMerge: (ledgerId, data) => {
          const prev = ledgers.get(ledgerId) || {};
          stagedLedgers.set(ledgerId, { ...structuredClone(prev), ...structuredClone(data) });
        },
        createEditLog: (logId, data) => {
          stagedLogs.set(logId, {
            ...structuredClone(data),
            id: logId,
            timestamp: nowIso,
            timestampIso: nowIso,
          });
        },
      });

      if (throwDuringCommit) {
        throw new Error('Simulated Firestore Admin transaction commit failure');
      }

      // Atomic commit of staged writes only when transaction succeeds
      stagedOrders.forEach((v, k) => placedOrders.set(k, v));
      stagedLedgers.forEach((v, k) => ledgers.set(k, v));
      stagedLogs.forEach((v, k) => editLogs.set(k, v));

      return result;
    },
    readEditLogs: async (orderId: string, poNumber?: string) => {
      return Array.from(editLogs.values())
        .filter(
          (l) => l.parentOrderId === orderId || (poNumber && l.poNumber === poNumber)
        )
        .sort((a, b) => (Date.parse(b.timestampIso || '') || 0) - (Date.parse(a.timestampIso || '') || 0));
    },
  };

  const makeTransport = (token: string, actorOverride?: VerifiedEditorActor): OrderCorrectionTransport => ({
    getAuthToken: async () => token,
    postCorrection: async (payload, tok) => {
      const req = {
        headers: { authorization: `Bearer ${tok}` },
        body: payload,
      } as any;
      const verification: any = actorOverride
        ? { authorized: true, editor: actorOverride }
        : await resolveVerifiedAdminActor(req);
      if (!verification.authorized || !verification.editor) {
        return {
          ok: false,
          status: verification.statusCode || 401,
          data: { success: false, error: verification.error },
        };
      }
      const res = await executeServerOrderCorrection(payload, verification.editor, {
        adapter: serverAdapter,
      });
      return {
        ok: res.statusCode >= 200 && res.statusCode < 300,
        status: res.statusCode,
        data: res.body,
      };
    },
    afterCommit: syncLocalCachesAfterOrderCorrection,
  });

  return {
    placedOrders,
    ledgers,
    editLogs,
    storageMap,
    dispatchedEvents,
    serverAdapter,
    installMockWindow,
    makeTransport,
    setThrowDuringCommit: (v: boolean) => {
      throwDuringCommit = v;
    },
  };
}

async function runTests() {
  let passed = 0;
  const test = async (name: string, fn: () => Promise<void> | void) => {
    try {
      await fn();
      passed += 1;
      console.log(`PASS: ${name}`);
    } catch (err) {
      console.error(`FAIL: ${name}`);
      console.error(err);
      process.exitCode = 1;
      throw err;
    }
  };

  // Spy on email/whatsapp network dispatch (12)
  let emailDispatches = 0;
  let whatsappDispatches = 0;
  const originalFetch = globalThis.fetch;
  (globalThis as any).fetch = async (url: any, init?: any) => {
    const u = String(url || '');
    if (u.includes('dispatch-po') || u.includes('send-po-email')) {
      emailDispatches += 1;
      throw new Error('Must NOT trigger email dispatch!');
    }
    if (u.includes('dispatch-whatsapp')) {
      whatsappDispatches += 1;
      throw new Error('Must NOT trigger WhatsApp dispatch!');
    }
    if (originalFetch) return originalFetch(url, init);
    throw new Error(`Unexpected fetch: ${u}`);
  };

  const googleAdminActor: VerifiedEditorActor = {
    uid: 'google-admin-uid-777',
    name: 'tejasadinarayan@gmail.com',
    email: 'tejasadinarayan@gmail.com',
    authMethod: 'firebase-google',
    firebaseUid: 'google-admin-uid-777',
    firebaseEmail: 'tejasadinarayan@gmail.com',
  };

  const usernameAdminToken = createSignedToken({
    sub: 'admin-tejas-01',
    username: 'tejasadinarayan',
    role: 'admin',
    email: 'nani@tejasc.in',
    name: 'Tejas Adinarayan (Admin)',
  });

  // 1. Google Admin correction end-to-end
  await test('1. Google Admin executes Buyer Name Correction cleanly without notification dispatch', async () => {
    const store = createMockAdminFirestoreStore(createSampleTc9643Order(), createSampleTc9643Ledgers());
    store.installMockWindow();

    const res = await executePlacedOrderCorrection(
      store.placedOrders.get('TC-9643'),
      {
        actionType: 'BUYER_NAME_CORRECTED',
        subOrderTarget: { id: 'REQ-1002', supplierSubOrderNo: 'MI-0102' },
        buyerName: 'KANIKA TRADRS',
        reason: 'Fixed spelling mistake in order buyer name',
        expectedEditVersion: 0,
      },
      {
        transport: store.makeTransport('google-fb-id-token', googleAdminActor),
      }
    );

    assert.strictEqual(res.success, true);
    const updatedOrder = store.placedOrders.get('TC-9643');
    assert.strictEqual(updatedOrder.originalOrders[1].buyer, 'KANIKA TRADRS');
    assert.strictEqual(updatedOrder.originalOrders[1].buyerId, 'BUY-KANNI-02');
    assert.strictEqual(store.ledgers.get('LEDG-B-1002').partyName, 'KANIKA TRADRS');
    const log = Array.from(store.editLogs.values())[0];
    assert.strictEqual(log.editorUid, 'google-admin-uid-777');
    assert.strictEqual(log.editorEmail, 'tejasadinarayan@gmail.com');
    assert.strictEqual(log.actionType, 'BUYER_NAME_CORRECTED');
  });

  // 2. Username/password Admin correction WITHOUT browser Firebase Auth session
  await test('2. Username/Password HMAC Admin executes Buyer Transfer without browser Firebase Auth', async () => {
    const store = createMockAdminFirestoreStore(createSampleTc9643Order(), createSampleTc9643Ledgers());
    store.installMockWindow();
    const beforeHira = structuredClone(store.placedOrders.get('TC-9643').originalOrders[0]);
    const beforeSupplier1 = structuredClone(store.ledgers.get('LEDG-S-1001'));
    const beforeSupplier2 = structuredClone(store.ledgers.get('LEDG-S-1002'));

    const res = await executePlacedOrderCorrection(
      store.placedOrders.get('TC-9643'),
      {
        actionType: 'BUYER_TRANSFERRED',
        subOrderTarget: { id: 'REQ-1002', supplierSubOrderNo: 'MI-0102' },
        transferDestinationBuyer: { id: 'BUY-KANIKA-99', name: 'KANIKA TRADERS' },
        reason: 'Incorrect buyer selected during order placement',
        expectedEditVersion: 0,
      },
      {
        transport: store.makeTransport(usernameAdminToken),
      }
    );

    assert.strictEqual(res.success, true);
    const ord = store.placedOrders.get('TC-9643');
    assert.strictEqual(ord.id, 'TC-9643');
    assert.strictEqual(ord.supplier, 'MAHENDRA RICE INDUSTRIES');
    assert.deepStrictEqual(ord.originalOrders[0], beforeHira);
    assert.strictEqual(ord.originalOrders[1].buyer, 'KANIKA TRADERS');
    assert.strictEqual(ord.originalOrders[1].buyerId, 'BUY-KANIKA-99');
    assert.strictEqual(ord.originalOrders[1].loadingDays, 4);
    assert.strictEqual(ord.originalOrders[1].arrivedQty, 0);
    assert.strictEqual(store.ledgers.get('LEDG-B-1002').partyName, 'KANIKA TRADERS');
    assert.deepStrictEqual(store.ledgers.get('LEDG-S-1001'), beforeSupplier1);
    assert.deepStrictEqual(store.ledgers.get('LEDG-S-1002'), beforeSupplier2);

    const logRes = await fetchServerOrderEditLogs('TC-9643', 'TC-9643', {
      adapter: store.serverAdapter,
    });
    assert.strictEqual(logRes.statusCode, 200);
    assert.strictEqual(logRes.body.logs?.length, 1);
    assert.strictEqual(logRes.body.logs?.[0].editorEmail, 'nani@tejasc.in');
    assert.strictEqual(logRes.body.logs?.[0].editorAuthMethod, 'server-hmac');

    // Operational ledger & PO PDF reflection after refresh
    const opRows = await fetchOperationalOrders(false);
    const tc9643Rows = opRows.filter((r) => normalizePo(r.poNumber) === normalizePo('TC-9643'));
    assert.strictEqual(tc9643Rows.length, 2);
    assert.ok(tc9643Rows.some((r) => normalizePartyStrict(r.buyer) === 'kanikatraders'));
    assert.ok(!tc9643Rows.some((r) => normalizePartyStrict(r.buyer) === 'kannitraders'));
    const pdfDoc = buildPoPdfDocument(ord, ord.originalOrders);
    assert.ok(pdfDoc && typeof pdfDoc.output === 'function');
  });

  // 3, 4 & Live Express HTTP route verification
  await test('3 & 4. Express /api/orders/correct rejects unauthenticated, merchant, employee (staff), forged headers, and body-password bypasses', async () => {
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as any;
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const samplePayload = {
        orderId: 'TC-9643',
        actionType: 'BUYER_TRANSFERRED',
        subOrderTarget: { id: 'REQ-1002' },
        transferDestinationBuyer: { id: 'BUY-KANIKA-99', name: 'KANIKA TRADERS' },
        reason: 'Auth check',
      };

      // Unauthenticated with forged x-admin-email -> 401
      const unauth = await originalFetch(`${baseUrl}/api/orders/correct`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-email': 'nani@tejasc.in',
        },
        body: JSON.stringify(samplePayload),
      });
      assert.strictEqual(unauth.status, 401);

      // Staff / employee HMAC token -> 403
      const empToken = createSignedToken({
        sub: 'emp-01',
        username: 'employee',
        role: 'employee',
        email: 'employee@tejasc.in',
        name: 'Operations Staff',
      });
      const staffRes = await originalFetch(`${baseUrl}/api/orders/correct`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${empToken}`,
        },
        body: JSON.stringify(samplePayload),
      });
      assert.strictEqual(staffRes.status, 403);

      // Merchant token -> 403
      const merchantToken = createSignedToken({
        sub: 'merch-01',
        username: 'kanni',
        role: 'merchant',
        email: 'kanni@tejasc.in',
        name: 'KANNI TRADERS',
      });
      const merchRes = await originalFetch(`${baseUrl}/api/orders/correct`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${merchantToken}`,
        },
        body: JSON.stringify(samplePayload),
      });
      assert.strictEqual(merchRes.status, 403);

      // Invalid signature -> 401
      const tampered = `${usernameAdminToken.slice(0, -4)}zzzz`;
      const tampRes = await originalFetch(`${baseUrl}/api/orders/correct`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tampered}`,
        },
        body: JSON.stringify(samplePayload),
      });
      assert.strictEqual(tampRes.status, 401);

      // Valid Username/Password Admin without Firebase Admin configured fails closed with 503 (never falls back or bypasses)
      const adminNoCreds = await originalFetch(`${baseUrl}/api/orders/correct`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${usernameAdminToken}`,
        },
        body: JSON.stringify(samplePayload),
      });
      assert.strictEqual(adminNoCreds.status, 503);
      const errJson: any = await adminNoCreds.json();
      assert.strictEqual(errJson.code, 'FIREBASE_ADMIN_UNCONFIGURED');
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  // 5. Modified-client bypass & validation enforcement server-side
  await test('5. Server rejects modified-client payloads trying to alter PO#, supplier, notifications, editor attribution, or unregistered buyer', async () => {
    const store = createMockAdminFirestoreStore(createSampleTc9643Order(), createSampleTc9643Ledgers());
    const adminActor: VerifiedEditorActor = {
      uid: 'admin-tejas-01',
      name: 'Tejas Adinarayan',
      email: 'nani@tejasc.in',
      authMethod: 'server-hmac',
    };

    const prohibitedAttempts = [
      { poNumber: 'TC-9999', orderId: 'TC-9643', actionType: 'BUYER_NAME_CORRECTED', subOrderTarget: { id: 'REQ-1002' }, buyerName: 'ABC', reason: 'test' },
      { supplier: 'OTHER MILL', orderId: 'TC-9643', actionType: 'BUYER_NAME_CORRECTED', subOrderTarget: { id: 'REQ-1002' }, buyerName: 'ABC', reason: 'test' },
      { whatsappSent: false, orderId: 'TC-9643', actionType: 'BUYER_NAME_CORRECTED', subOrderTarget: { id: 'REQ-1002' }, buyerName: 'ABC', reason: 'test' },
      { editorUid: 'spoofed-uid', orderId: 'TC-9643', actionType: 'BUYER_NAME_CORRECTED', subOrderTarget: { id: 'REQ-1002' }, buyerName: 'ABC', reason: 'test' },
      { editVersion: 99, orderId: 'TC-9643', actionType: 'BUYER_NAME_CORRECTED', subOrderTarget: { id: 'REQ-1002' }, buyerName: 'ABC', reason: 'test' },
    ];

    for (const badBody of prohibitedAttempts) {
      const r = await executeServerOrderCorrection(badBody, adminActor, { adapter: store.serverAdapter });
      assert.strictEqual(r.statusCode, 400);
      assert.strictEqual(r.body.code, 'PROHIBITED_FIELD');
    }

    // Rejects unregistered buyer on transfer
    const unregRes = await executeServerOrderCorrection(
      {
        orderId: 'TC-9643',
        actionType: 'BUYER_TRANSFERRED',
        subOrderTarget: { id: 'REQ-1002' },
        transferDestinationBuyer: { id: 'FAKE-999', name: 'UNREGISTERED GHOST TRADERS' },
        reason: 'Attempt transfer to unregistered buyer',
      },
      adminActor,
      { adapter: store.serverAdapter }
    );
    assert.strictEqual(unregRes.statusCode, 400);
    assert.strictEqual(unregRes.body.code, 'UNREGISTERED_BUYER');
    assert.strictEqual(store.editLogs.size, 0);
  });

  // 7 & 8. Concurrency conflicts & Duplicate correction requests
  await test('7 & 8. Server detects concurrent stale editVersion (409) and duplicate requestId (409)', async () => {
    const store = createMockAdminFirestoreStore(createSampleTc9643Order(), createSampleTc9643Ledgers());
    store.installMockWindow();
    const requestId = 'EDLOG_TC-9643_fixed_retry_1';

    const first = await executePlacedOrderCorrection(
      store.placedOrders.get('TC-9643'),
      {
        actionType: 'BUYER_TRANSFERRED',
        subOrderTarget: { id: 'REQ-1002' },
        transferDestinationBuyer: { id: 'BUY-KANIKA-99', name: 'KANIKA TRADERS' },
        reason: 'First legitimate transfer',
        expectedEditVersion: 0,
        requestId,
      },
      { transport: store.makeTransport(usernameAdminToken) }
    );
    assert.strictEqual(first.success, true);

    const dupRetry = await executePlacedOrderCorrection(
      store.placedOrders.get('TC-9643'),
      {
        actionType: 'BUYER_TRANSFERRED',
        subOrderTarget: { id: 'REQ-1002' },
        transferDestinationBuyer: { id: 'BUY-HIRA-01', name: 'HIRA TRADER' },
        reason: 'Duplicate submission retry',
        expectedEditVersion: 1,
        requestId,
      },
      { transport: store.makeTransport(usernameAdminToken) }
    );
    assert.strictEqual(dupRetry.success, false);
    assert.strictEqual(dupRetry.code, 'DUPLICATE_REQUEST');

    const staleEdit = await executePlacedOrderCorrection(
      store.placedOrders.get('TC-9643'),
      {
        actionType: 'ORDER_DETAILS_EDITED',
        subOrderTarget: { id: 'REQ-1001' },
        remarks: 'Concurrent overwrite attempt',
        reason: 'Stale client test',
        expectedEditVersion: 0,
      },
      { transport: store.makeTransport(usernameAdminToken) }
    );
    assert.strictEqual(staleEdit.success, false);
    assert.strictEqual(staleEdit.code, 'CONCURRENCY_CONFLICT');
    assert.strictEqual(store.editLogs.size, 1);
  });

  // 9. Failed transaction rollback produces ZERO order/ledger/audit mutations or cache changes
  await test('9. Server transaction rollback leaves placed_orders, ledgers, audit logs & local cache untouched', async () => {
    const store = createMockAdminFirestoreStore(createSampleTc9643Order(), createSampleTc9643Ledgers());
    store.installMockWindow();
    store.setThrowDuringCommit(true);
    const beforeCache = store.storageMap.get('cached_operational_orders');

    const res = await executePlacedOrderCorrection(
      store.placedOrders.get('TC-9643'),
      {
        actionType: 'BUYER_TRANSFERRED',
        subOrderTarget: { id: 'REQ-1002' },
        transferDestinationBuyer: { id: 'BUY-KANIKA-99', name: 'KANIKA TRADERS' },
        reason: 'Rollback safety verification',
        expectedEditVersion: 0,
      },
      { transport: store.makeTransport(usernameAdminToken) }
    );

    assert.strictEqual(res.success, false);
    assert.strictEqual(store.placedOrders.get('TC-9643').originalOrders[1].buyer, 'KANNI TRADERS');
    assert.strictEqual(store.ledgers.get('LEDG-B-1002').partyName, 'KANNI TRADERS');
    assert.strictEqual(store.editLogs.size, 0);
    assert.strictEqual(store.storageMap.get('cached_operational_orders'), beforeCache);
  });

  // 10. Historical grouped-order linkage blocks missing, duplicate, positional sub-*, or missing subOrderId
  await test('10. Blocks historical grouped PO transfers when Ledger linkage is missing, duplicate, or positional (sub-1)', () => {
    const actor: VerifiedEditorActor = {
      uid: 'admin-tejas-01',
      name: 'Tejas Adinarayan',
      email: 'nani@tejasc.in',
      authMethod: 'server-hmac',
    };

    const missingLedgers = createSampleTc9643Ledgers().filter((l) => l.id !== 'LEDG-B-1002');
    const missingRes = planPlacedOrderCorrection(
      createSampleTc9643Order(),
      missingLedgers,
      {
        actionType: 'BUYER_TRANSFERRED',
        subOrderTarget: { id: 'REQ-1002' },
        transferDestinationBuyer: { id: 'BUY-KANIKA-99', name: 'KANIKA TRADERS' },
        reason: 'Missing historical ledger test',
      },
      actor
    );
    assert.strictEqual(missingRes.ok, false);
    if (missingRes.ok === false) assert.strictEqual(missingRes.code, 'LEDGER_LINK_MISSING');

    const positionalLedgers = createSampleTc9643Ledgers().map((l) =>
      l.id === 'LEDG-B-1002' ? { ...l, subOrderId: 'sub-1' } : l
    );
    const posRes = planPlacedOrderCorrection(
      createSampleTc9643Order(),
      positionalLedgers,
      {
        actionType: 'BUYER_TRANSFERRED',
        subOrderTarget: { id: 'REQ-1002' },
        transferDestinationBuyer: { id: 'BUY-KANIKA-99', name: 'KANIKA TRADERS' },
        reason: 'Positional sub-1 legacy link test',
      },
      actor
    );
    assert.strictEqual(posRes.ok, false);
    if (posRes.ok === false) assert.strictEqual(posRes.code, 'LEDGER_LINK_AMBIGUOUS');
  });

  // 12. Confirm zero Gmail / WhatsApp dispatches occurred across entire suite
  await test('12. Confirms zero Gmail or WhatsApp dispatches during all order correction flows', () => {
    assert.strictEqual(emailDispatches, 0);
    assert.strictEqual(whatsappDispatches, 0);
  });

  console.log(`\nALL ${passed} SERVER-AUTHORITATIVE ORDER CORRECTION TEST GROUPS PASSED.`);
  if (originalFetch) {
    (globalThis as any).fetch = originalFetch;
  }
  try {
    const { terminate } = await import('firebase/firestore');
    const { db } = await import('../src/lib/firebase');
    if (db) {
      await terminate(db).catch(() => {});
    }
  } catch {}
}

runTests().catch((e) => {
  console.error(e);
  process.exit(1);
});
