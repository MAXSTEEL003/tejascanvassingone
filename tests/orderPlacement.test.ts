import { buyerPayments } from '../src/lib/buyerPayments';
import { buildArrivalDataset } from '../src/analytics/datasets';
import { recordRedirect } from '../src/lib/recordRedirect';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { collection, doc, getDocs, setDoc, getDoc, type Firestore } from 'firebase/firestore';
import { checkout } from '../backend/storeCheckout';
import { createManualRequest, placeGroup } from '../src/lib/orderPlacement';
import { commitArrivals } from '../src/lib/arrivalTransactions';
import { receiveOrder } from '../src/lib/receiveOrder';

async function test() {
  const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST || '').split(':');
  assert.equal(host, '127.0.0.1');
  const projectId = 'demo-tejas-' + randomUUID().slice(0, 8);
  const env = await initializeTestEnvironment({
    projectId,
    firestore: { host, port: Number(port), rules: readFileSync('firestore.rules', 'utf8') },
  });
  const app = initializeApp({ projectId });
  const admin = getFirestore(app);
  const db = env
    .authenticatedContext('admin', { admin: true, role: 'admin' })
    .firestore() as unknown as Firestore;
  const read = async (name: string, id: string) => (await getDoc(doc(db, name, id))).data();
  const all = async (name: string) => (await getDocs(collection(db, name))).docs.map((d) => d.data());
  try {
    const req = 'procurement_requests',
      po = 'placed_orders';
    const legacy = { id: 'SO-100000', status: 'Approved', notes: 'preserve' };
    await setDoc(doc(db, req, legacy.id), legacy);
    const line = {
      productId: 'first',
      product: 'rice',
      supplier: 'Mill',
      qty: 10,
      rate: 4000,
      address: 'test',
    };
    const body = {
      key: randomUUID(),
      buyer: 'Example',
      loadingDays: 5,
      lines: [line, { ...line, productId: 'second', qty: 20, rate: 4600 }],
    };
    for (const item of body.lines)
      await admin
        .collection('product_inventory')
        .doc(item.productId)
        .set({ name: item.product, price: item.rate });
    const user = { uid: 'buyer1' };
    await assert.rejects(checkout(admin, user, body));
    for (const item of body.lines)
      await admin.collection('store_catalog').doc(item.productId)
        .set({ name: item.product, price: item.rate, status: 'Active' });
    await assert.rejects(checkout(admin, user, { ...body, lines: [{ ...line, rate: 4500 }] }));
    assert.equal((await all(req)).length, 1);
    const [a, b, c] = await Promise.all([
      checkout(admin, user, body),
      checkout(admin, user, body),
      checkout(admin, { uid: 'buyer2' }, { ...body, key: randomUUID() }),
    ]);
    assert.deepEqual(a.orders, b.orders);
    assert.notEqual(a.replayed, b.replayed);
    assert.equal(new Set([...a.orders, ...c.orders].map((o) => o.id)).size, 4);
    assert.equal(
      a.orders.reduce((total, r) => total + r.totalAmount, 0),
      132000,
    );
    assert.deepEqual(await read(req, legacy.id), legacy);
    await assert.rejects(checkout(admin, { uid: 'buyer2' }, body));
    await assert.rejects(
      checkout(admin, user, { ...body, key: randomUUID(), lines: [{ ...line, rate: 0 }] }),
    );
    assert.equal((await all(req)).length, 5);
    const draft = { id: 'MO-0153', buyer: 'Example', qty: 10, rate: 10, status: 'Pending Approval' };
    const manual = await Promise.all([createManualRequest(db, draft), createManualRequest(db, draft)]);
    assert.equal(new Set(manual.map((m) => m.id)).size, 2);
    const draftId = 'MO-DRAFT-' + randomUUID();
    const local = { ...draft, id: draftId, manualDraftId: draftId, manualNumberHint: 153 };
    const repeated = Array.from({length: 4}, () => createManualRequest(db, local));
    const results = await Promise.all(repeated);
    assert.equal(new Set(results.map(r => r.id)).size, 1);
    const recovered = results[0];
    assert.equal((await createManualRequest(db, local)).id, recovered.id);
    assert.equal(recovered._isLocalDraft, false);
    assert.equal(new Set(repeated).size, 1, 'A draft already syncing must share its pending allocation');
    const secondDevice = env.authenticatedContext('other-admin', {admin:true, role:'admin'}).firestore() as unknown as Firestore;
    const makeDraft = () => {
      const id = 'MO-DRAFT-' + randomUUID();
      return {...local, id, manualDraftId:id, manualNumberHint:755};
    };
    const reserved = {id:'#MO-0755', notes:'preserve'};
    await admin.doc('placed_orders/#MO-0755').set(reserved);
    const drafts = [makeDraft(), makeDraft(), makeDraft()];
    const allocated = await Promise.all(drafts.map((item, i) => createManualRequest(i === 1 ? secondDevice : db, item)));
    assert.deepEqual(allocated.map(r => r.id).sort(), ['MO-0756','MO-0757','MO-0758']);
    assert.deepEqual(await read(po, reserved.id), reserved);
    for (const [i, item] of drafts.entries()) {
      assert.equal((await createManualRequest(secondDevice, item)).id, allocated[i].id);
      assert.equal((await read(req, allocated[i].id))?.manualDraftId, item.id);
    }
    assert.equal((await read('app_metadata', 'manual_request_sequence'))?.last, 758);
    await admin.doc('placed_orders/#MO-0755').delete();
    console.log('PASS checkout line values, counter collision, concurrent devices, replay and invalid rates');
    const lines = a.orders.map((o, i) => ({
      ...o,
      status: 'Approved',
      subOrderId: o.id,
      supplierSubOrderNo: 'MIL-000' + (i + 1),
    }));
    const group = {
      id: 'TC-ABC234',
      supplier: 'Mill',
      originalOrders: lines,
      placedAt: '2026-01-01',
      qty: 30,
      status: 'Awaiting Settlement',
    };
    await assert.rejects(placeGroup(db, group));
    assert.equal((await read(req, lines[0].id))?.status, 'Pending Approval');
    assert.equal(await read(po, group.id), undefined);
    for (const l of lines) await setDoc(doc(db, req, l.id), l);
    // Reject the final supplier write after all reads. The emulator must roll back
    // the PO, the three previous ledger writes and both source conversions.
    const denied = await initializeTestEnvironment({
      projectId: 'demo-tejas-last-ledger',
      firestore: {
        host,
        port: Number(port),
        rules: `rules_version = '2';
        service cloud.firestore { match /databases/{database}/documents {
          match /{kind}/{id} {
            allow read: if true;
            allow write: if kind != 'ledgers' || request.resource.data.partyType != 'Supplier'
              || request.resource.data.subOrderId != '${lines[1].id}';
          }
        }}`,
      },
    });
    try {
      const testDb = denied.unauthenticatedContext().firestore() as unknown as Firestore;
      for (const line of lines) await setDoc(doc(testDb, req, line.id), line);
      await assert.rejects(placeGroup(testDb, group), { code: 'permission-denied' });
      for (const kind of [po, 'ledgers']) assert.equal((await getDocs(collection(testDb, kind))).size, 0);
      for (const line of lines) assert.deepEqual((await getDoc(doc(testDb, req, line.id))).data(), line);
      console.log('PASS final supplier denial rolls back the entire placement');
    } finally {
      await denied.cleanup();
    }
    await assert.rejects(placeGroup(db, { ...group, qty: 31 }), /grouped quantity/);
    await assert.rejects(
      placeGroup(db, {
        ...group,
        originalOrders: [lines[0], { ...lines[1], subOrderId: lines[0].subOrderId }],
      }),
    );
    const occupied = { ...group, id: 'TC-TAKEN2' };
    await setDoc(doc(db, po, occupied.id), { notes: 'preserve' });
    await assert.rejects(placeGroup(db, occupied));
    assert.deepEqual(await read(po, occupied.id), { notes: 'preserve' });
    const historical = { ...lines[0], id: 'legacy-source' };
    await setDoc(doc(db, req, historical.id), historical);
    await env.withSecurityRulesDisabled(async (ctx) => {
      await ctx
        .firestore()
        .collection(po)
        .doc(occupied.id)
        .update({
          originalOrders: [{ ...historical, id: '#LEGACY-SOURCE' }],
        });
    });
    await assert.rejects(
      placeGroup(db, { ...group, originalOrders: [historical, lines[1]] }),
      /already on PO/,
    );
    assert.deepEqual(await read(req, historical.id), historical);
    assert.equal((await all('ledgers')).length, 0);
    assert.equal(await read(po, group.id), undefined);
    const attempts = await Promise.allSettled([
      placeGroup(db, group),
      placeGroup(db, { ...group, id: 'TC-OTHER2' }),
    ]);
    assert.equal(attempts.filter((a) => a.status === 'fulfilled').length, 1);
    const id = (await read(req, lines[0].id))!.convertedTo;
    assert.equal((await read(req, lines[1].id))!.convertedTo, id);
    assert.equal((await read(req, lines[1].id))!.rate, 4600);
    assert.equal((await all('ledgers')).length, 4);
    assert.equal((await all(po)).length, 2);
    console.log('PASS group conflict, source retention, ledger creation and concurrent conversion');
    const spec = {
      targetKey: lines[0].id,
      id: lines[0].id,
      arrivedQty: 4,
      settledRate: 4000,
      billNo: '17',
      accumulatePartial: true,
    };
    const options = { updates: [spec], defaultArrivedAt: '2026-01-02' };
    const blocked = env.unauthenticatedContext().firestore() as unknown as Firestore;
    await assert.rejects(receiveOrder(blocked, id, options));
    assert.equal((await all('arrival_entries')).length, 0);
    const receipts = await Promise.allSettled([receiveOrder(db, id, options), receiveOrder(db, id, options)]);
    const success = receipts.filter((r) => r.status === 'fulfilled');
    if (!success.length) throw (receipts[0] as PromiseRejectedResult).reason;
    assert.equal(success.length, 1);
    const partial = await read(po, id);
    assert.equal(partial?.originalOrders[0].arrivedQty, 4);
    assert.deepEqual(partial?.originalOrders[1], lines[1]);
    assert.equal((await all('arrival_entries')).length, 1);
    assert.equal((await all('ledgers')).filter((l) => l.status === 'Arrived').length, 2);
    const initial = (await all('arrival_entries'))[0];
    await commitArrivals(db, [initial], { kind: 'delete' });
    await receiveOrder(db, id, options);
    assert.equal((await all('ledgers')).filter((l) => l.status === 'Arrived').length, 2);
    assert.equal((await all('ledgers')).filter((l) => l.status === 'Placed').length, 4);
    await receiveOrder(db, id, { ...options, updates: [{ ...spec, arrivedQty: 6, billNo: '18' }] });
    const full = await read(po, id);
    assert.equal(full?.originalOrders[0].arrivedQty, 10);
    const external = {
      id: 'external',
      sheetId: 'sheet-january-2026',
      date: '2026-01-02',
      millerName: 'Mill',
      qty: 20,
      rate: 4600,
      billNo: '17',
      partyName: 'Example',
      notes: 'keep',
    };
    await setDoc(doc(db, 'arrival_entries', external.id), external);
    const second = {
      ...options,
      updates: [{ ...spec, id: lines[1].id, targetKey: lines[1].id, arrivedQty: 20, settledRate: 4600 }],
    };
    await assert.rejects(receiveOrder(db, id, second, { existing: { ...external, id: 'missing' } }));
    assert.deepEqual(await read(po, id), full);
    await receiveOrder(db, id, second, { existing: external });
    assert.equal((await read(po, id))?.status, 'Arrived');
    assert.equal((await read('arrival_entries', 'external'))?.notes, 'keep');
    assert.equal((await all('arrival_entries')).length, 3);
    const ledgers = await all('ledgers');
    assert.equal(
      ledgers.filter((r) => r.partyType === 'Buyer').reduce((t, r) => t + r.amount, 0),
      132000,
    );
    const balance = async (due: number) => {
      const rows = await all('arrival_entries');
      const payments = buyerPayments(rows, 'Example', 'buyer1');
      const sum = payments.reduce((s, l) => s + (l.status === 'Cleared' ? 0 : l.amount), 0);
      const { records } = buildArrivalDataset({
        localSheets: [],
        cloudArrivals: rows,
        serverVerified: true,
        deletedArrivalIds: new Set(),
        deletedSheetIds: new Set(),
      });
      const dashboard = records.reduce(
        (s, r) => s + (r.isCleared ? 0 : r.netAmount - (r.partialPaid ?? 0)),
        0,
      );
      console.log('FLOW due / analytics', sum, dashboard);
      assert.equal(sum, due);
      assert.equal(dashboard, due);
      assert.equal(buyerPayments(rows, 'Other').length, 0);
    };
    const deliveries = await all('arrival_entries');
    const part = deliveries.find((r) => Number(r.qty) === 4)!;
    const rest = deliveries.find((r) => Number(r.qty) === 6)!;
    const submit = async (key: string, amount: number, staleRate?: number) => {
      const row = (await read('arrival_entries', key))!;
      if (staleRate !== undefined) row.rate = staleRate;
      const order = (await read(po, id))!;
      const payment = {
        amount,
        bank: 'demo',
        date: '2026-01-03',
        refNo: randomUUID(),
        method: 'RTGS',
        shortage: 0,
        discountPercent: 0,
        discountAmount: 0,
      };
      await commitArrivals(
        db,
        [row],
        amount ? { kind: 'pay', order, days: () => 1, payment } : { kind: 'reverse', order, days: () => 1 },
      );
    };
    await balance(132000);
    await submit(part.id, 6000.25);
    await balance(125999.75);
    await assert.rejects(submit(part.id, 10000));
    await balance(125999.75);
    await submit(part.id, 9999.75);
    await balance(116000);
    assert.notEqual((await read(po, id))!.originalOrders[0].paymentStatus, 'Received');
    await submit(rest.id, 24000);
    await balance(92000);
    assert.equal((await read(po, id))!.originalOrders[0].paymentStatus, 'Received');
    await assert.rejects(submit('external', 90000, 4500));
    await submit('external', 92000);
    assert.equal((await read('arrival_entries', 'external'))?.amount, undefined);
    await balance(0);
    await submit(rest.id, 0);
    await balance(24000);
    assert.equal((await read(po, id))!.originalOrders[1].paymentStatus, 'Received');
    await submit(rest.id, 24000);
    await balance(0);
    assert.deepEqual(await all('ledgers'), ledgers);
    console.log('PASS end-to-end split payments, reversal, analytics and re-settlement');
    const simple = {
      id: 'TC-SINGLE',
      buyer: 'Single',
      supplier: 'Mill',
      qty: 10,
      rate: 4000,
      status: 'Approved',
    };
    await setDoc(doc(db, po, simple.id), simple);
    const singleOptions = {
      defaultArrivedAt: '2026-01-05T12:00:00.000Z',
      updates: [{ targetKey: simple.id, arrivedQty: 10, settledRate: 4000, billNo: '17' }],
    };
    const single = await receiveOrder(db, simple.id, singleOptions);
    assert.equal(single.rows[0].amount, '40000.00');
    assert.equal(single.ledgers.length, 2);
    assert.equal(single.order.status, 'Arrived');
    const redirectId = 'TC-REDIRECT';
    const redirectGroup = {
      ...group,
      id: redirectId,
      originalOrders: lines.map((r) => ({ ...r, id: 'X' + r.id, subOrderId: 'X' + r.id })),
    };
    for (const line of redirectGroup.originalOrders) await setDoc(doc(db, req, line.id), line);
    await placeGroup(db, redirectGroup);
    const beforeRedirect = await all('ledgers');
    const first = redirectGroup.originalOrders[0];
    const redirect = {
      id: 'LFT-demo',
      orderId: redirectId,
      scope: 'suborders',
      selectedSubOrderIds: [first.id],
      timestamp: '2026-01-06',
      shopName: 'New recipient',
      newBillNo: 'LFT-1',
      rate: 4000,
      qtls: 10,
    };
    const priorCount = (await all('arrival_entries')).length;
    const attemptsRedirect = await Promise.allSettled([
      recordRedirect(db, redirectGroup, redirect),
      recordRedirect(db, redirectGroup, { ...redirect, id: 'LFT-race' }),
    ]);
    assert.equal(attemptsRedirect.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal((await all('lifting_entries')).length, 1);
    assert.deepEqual(await all('ledgers'), beforeRedirect);
    assert.equal((await all('arrival_entries')).length, priorCount);
    const redirected = await read(po, redirectId);
    assert.equal(redirected?.originalOrders[0].redirectedTo, redirect.shopName);
    assert.deepEqual(redirected?.originalOrders[1], redirectGroup.originalOrders[1]);
    const received = await receiveOrder(db, redirectId, {
      ...singleOptions,
      updates: [{ targetKey: first.id, id: first.id, arrivedQty: 10, settledRate: 4000, billNo: 'LFT-1' }],
    });
    assert.equal(received.rows[0].partyName, redirect.shopName);
    assert.equal(received.rows[0].buyerId, undefined);
    await assert.rejects(recordRedirect(db, received.order, { ...redirect, id: 'LFT-late' }));
    assert.equal((await all('arrival_entries')).length, priorCount + 1);
    console.log('PASS selected redirect recorded once, billed only at receipt');
    console.log(
      'PASS atomic arrivals, failed links, partial quantities, shared bills and preserved ledger totals',
    );
  } finally {
    await env.cleanup();
    await deleteApp(app);
  }
}
test().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
