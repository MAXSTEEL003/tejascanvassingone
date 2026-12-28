import { commitPattiExport, watchPattiExports } from '../src/lib/pattiExports';
import type { PattiRecordItem, PattiExportRecord } from '../src/utils/pattiBookManager';
import { buildDeterministicLedgerDocId } from '../src/utils/poLedgerLinkage';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { appendImports, commitDrafts, importId } from '../src/lib/arrivalWrites';
import { archiveOrders } from '../src/lib/orderArchive';
import { collection, getDocs, doc, getDoc, setDoc, updateDoc, type Firestore } from 'firebase/firestore';
import { commitArrivals, linkedOrder, uniqueArrival, changedRows } from '../src/lib/arrivalTransactions';

async function test() {
  const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST || '').split(':');
  assert.equal(host, '127.0.0.1');
  const env = await initializeTestEnvironment({
    projectId: 'demo-tejas-transactions',
    firestore: { host, port: Number(port), rules: readFileSync('firestore.rules', 'utf8') },
  });
  try {
    const db = env
      .authenticatedContext('admin', { admin: true, role: 'admin' })
      .firestore() as unknown as Firestore;
    const a = { id: 'A', sheetId: 's', billNo: '17', purchaseOrderNo: 'PO-A', partyName: 'One', amount: 100 };
    const b = { ...a, id: 'B', purchaseOrderNo: 'PO-B', partyName: 'Two' };
    const c = { ...a, id: 'C', billNo: '18' };
    const oa = { id: 'PO-A', billNo: '17', status: 'Arrived', buyer: 'One' };
    const ob = { ...oa, id: 'PO-B', buyer: 'Two' };
    const ref = (id: string) => doc(db, id.startsWith('PO-') ? 'placed_orders' : 'arrival_entries', id);
    const read = async (id: string) => (await getDoc(ref(id))).data();
    for (const r of [a, b, oa, ob]) await setDoc(ref(r.id), r);
    assert.equal(linkedOrder(a, [ob, oa]), oa);
    assert.equal(linkedOrder({ ...a, purchaseOrderNo: '' }, [ob]), undefined);
    assert.equal(uniqueArrival([{ id: 's', data: [b, a] }], a).id, 'A');
    assert.throws(() => uniqueArrival([{ id: 's', data: [a, a] }], a));
    const action = {
      kind: 'pay' as const,
      order: oa,
      days: () => 2,
      payment: {
        amount: 90,
        bank: 'demo',
        date: '2026-01-01',
        refNo: 'test',
        method: 'RTGS',
        shortage: 0,
        discountAmount: 10,
        discountPercent: 10,
      },
    };
    await assert.rejects(commitArrivals(db, [a], { ...action, order: ob }));
    await assert.rejects(commitArrivals(db, [{ ...a, sheetId: 'wrong' }], { kind: 'delete' }));
    const staff = env.authenticatedContext('staff', { role: 'employee' }).firestore() as unknown as Firestore;
    await assert.rejects(commitArrivals(staff, [a], action));
    assert.deepEqual(await read('A'), a);
    assert.deepEqual(await read('PO-A'), oa);
    await updateDoc(ref('PO-A'), { notes: 'concurrent edit' });
    const attempts = await Promise.allSettled([
      commitArrivals(db, [a], action),
      commitArrivals(db, [a], action),
    ]);
    assert.equal(attempts.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal((await read('A'))?.chqAm, 90);
    assert.equal((await read('PO-A'))?.paymentStatus, 'Received');
    assert.equal((await read('PO-A'))?.notes, 'concurrent edit');
    assert.deepEqual(await read('PO-B'), ob);
    await assert.rejects(commitArrivals(db, [(await read('A'))!], { kind: 'delete' }));
    const registry = doc(db, 'patti_cleared_registry', 'patti-arr-s-A');
    assert.equal((await getDoc(registry)).data()?.chqAm, 90);
    await commitArrivals(db, [(await read('A'))!], {
      kind: 'reverse',
      days: () => 0,
      order: await read('PO-A'),
    });
    assert.equal((await getDoc(registry)).data()?.reversed, true);
    assert.equal((await read('PO-A'))?.paymentDetails, null);
    await setDoc(ref('C'), c);
    const reversed = await read('A');
    const changes = await commitArrivals(db, [(await read('A'))!], { kind: 'delete' });
    assert.deepEqual(changedRows([a, b, c], changes), [b, c]);
    assert.equal(await read('A'), undefined);
    const archived = (await getDocs(collection(db, 'financial_archive'))).docs.find(
      (d) => d.data().sourceId === 'A',
    )!;
    assert.deepEqual(archived.data().record, reversed);
    assert.ok(archived.data().record.paymentHistory.length >= 2);
    await assert.rejects(updateDoc(archived.ref, { record: null }));
    await setDoc(doc(db, 'test', 'restore'), archived.data().record);
    assert.deepEqual((await getDoc(doc(db, 'test', 'restore'))).data(), reversed);
    await assert.rejects(commitDrafts(db, [{ before: a, row: a, sheetId: 's', sheetName: 'demo' }]));
    const demo = {
      ...a,
      sheetId: 'demo',
      sheetName: 'demo',
      purchaseOrderNo: 'PO-123',
      billNo: 'A/1',
      qty: 40,
    };
    const item = { ...demo, id: await importId(demo) };
    const retry = await Promise.all([appendImports(db, [item]), appendImports(db, [item])]);
    assert.equal(retry.flat().length, 1);
    const sibling = { ...item, id: 'mixed', purchaseOrderNo: 'Po-123', billNo: 'A1', qty: 60 };
    await appendImports(db, [sibling]);
    const order = { ...oa, id: 'PO-123', billNo: 'A/1', qty: 100, arrivedQty: 100 };
    await setDoc(ref(order.id), order);
    const [edit] = await commitDrafts(db, [
      { before: item, row: { ...item, notes: 'edit' }, sheetId: 'demo', sheetName: 'demo' },
    ]);
    await commitArrivals(db, [edit], { ...action, order });
    assert.equal((await read(order.id))?.paymentStatus, 'Awaiting Settlement');
    await assert.rejects(archiveOrders(db, [order.id]));
    await commitArrivals(db, [sibling], { kind: 'delete' });
    assert.equal((await read(order.id))?.arrivedQty, 40);
    assert.equal((await read(order.id))?.status, 'Partial Arrival');
    const target = 'PO-delete';
    const row = {id: target, status:'Awaiting Settlement', originalOrders:[{status:'Approved', qty:10}]};
    await setDoc(ref(target), row);
    const archiveLedger = doc(db, 'ledgers', 'unfulfilled');
    await setDoc(archiveLedger, {id:archiveLedger.id, purchaseOrderNo:target, status:'Placed', amount:100});
    const job = doc(db, 'notification_jobs', 'delivery');
    const setJob = (status:string) => env.withSecurityRulesDisabled(async ctx => {
      await ctx.firestore().collection('notification_jobs').doc(job.id).set({orderId:target,status});
    });
    await setJob('Sending');
    await assert.rejects(archiveOrders(db,[target]), /notification is pending/);
    await setJob('Delivered');
    await updateDoc(ref(target), {paidAmount:20});
    await assert.rejects(archiveOrders(db,[target]));
    assert.ok((await getDoc(archiveLedger)).exists());
    await updateDoc(ref(target), {paidAmount:0});
    assert.deepEqual(await archiveOrders(db,[target]), [archiveLedger.id]);
    assert.equal(await read(target), undefined);
    assert.equal((await getDoc(archiveLedger)).exists(), false);
    assert.equal((await getDoc(job)).data()?.status, 'Delivered');
    const copies = (await getDocs(collection(db,'financial_archive'))).docs.map(d => d.data());
    assert.equal(copies.filter(c => c.sourceId === target || c.sourceId === archiveLedger.id).length, 2);
    assert.ok(await read(order.id));
    console.log('PASS: single PO removal, archived ledger, retained delivery history and blocked payment or pending send');
    await setDoc(ref('PO-free'), { id: 'PO-free', status: 'Placed' });
    await assert.rejects(archiveOrders(db, ['PO-free', order.id]));
    assert.ok(await read('PO-free'));
    await archiveOrders(db, ['PO-free']);
    assert.equal(await read('PO-free'), undefined);
    await assert.rejects(appendImports(db, [{ ...item, id: 'blocked', purchaseOrderNo: 'PO-free' }]));
    assert.deepEqual(await read('B'), b);
    assert.deepEqual(await read('C'), c);
    assert.equal((await read('PO-A'))?.status, 'Arrived');
    await setDoc(doc(db, 'arrival_sheets', 's'), { id: 's' });
    await assert.rejects(commitArrivals(db, [b], { kind: 'delete', sheetId: 's' }));
    assert.deepEqual(await read('B'), b);
    const group = {
      id: 'PO-G',
      originalOrders: [
        { id: 's1', buyer: 'One', billNo: '17' },
        { id: 's2', buyer: 'Two', billNo: '17' },
      ],
    };
    const g = { ...a, id: 'G', purchaseOrderNo: group.id, subOrderId: 's1' };
    await setDoc(ref(group.id), group);
    await setDoc(ref(g.id), g);
    await commitArrivals(db, [g], { ...action, order: group });
    const after = await read(group.id);
    assert.equal(after?.originalOrders[0].paymentStatus, 'Received');
    assert.deepEqual(after?.originalOrders[1], group.originalOrders[1]);
    assert.equal(after?.paymentStatus, undefined);
    await assert.rejects(appendImports(db, [{ ...g, id: 'late-group', billNo: 'extra', sheetName: 'demo' }]));
    const racing = { ...oa, id: 'PO-race' };
    const original = { ...a, id: 'original', purchaseOrderNo: racing.id };
    const added = { ...original, id: 'other', billNo: '19', sheetName: 'demo' };
    await setDoc(ref(racing.id), racing);
    await setDoc(ref(original.id), original);
    const race = await Promise.allSettled([
      commitArrivals(db, [original], { ...action, order: racing }),
      appendImports(db, [added]),
    ]);
    assert.ok(race.some((r) => r.status === 'fulfilled'));
    if (await read(added.id)) assert.notEqual((await read(racing.id))?.paymentStatus, 'Received');
    else assert.equal((await read(racing.id))?.paymentStatus, 'Received');
    const preserved = await read(original.id);
    assert.deepEqual(await appendImports(db, [{ ...original, amount: 9999 }]), []);
    assert.deepEqual(await read(original.id), preserved);
    const first = { ...a, id: 'early', purchaseOrderNo: 'PO-S', amount: 1000 };
    const second = { ...first, id: 'late', billNo: '21', mainPoNo: '#po-s', purchaseOrderNo: '' };
    const split = { ...oa, id: 'PO-S', billNo: '21' };
    for (const r of [first, second, split]) await setDoc(ref(r.id), r);
    const pay = async (id: string, amount: number, discount = 0) =>
      commitArrivals(db, [(await read(id))!], {
        ...action,
        order: await read(split.id),
        payment: { ...action.payment, amount, discountAmount: discount, discountPercent: 0 },
      });
    const reverse = async (id: string) =>
      commitArrivals(db, [(await read(id))!], {
        kind: 'reverse',
        days: () => 0,
        order: await read(split.id),
      });
    for (const amount of [1100, 0, -1, 0.001, NaN, Infinity]) await assert.rejects(pay(first.id, amount));
    await assert.rejects(pay(first.id, 1, -1));
    await assert.rejects(pay(first.id, 1, 1000));
    assert.deepEqual(await read(first.id), first);
    await pay(first.id, 1);
    const partial = (await read(first.id))!;
    assert.equal(partial.outstanding, 999);
    assert.equal(partial.noOfDayRec, 'Partial');
    const earlyRegistry = doc(db, 'patti_cleared_registry', 'patti-arr-s-early');
    assert.equal((await getDoc(earlyRegistry)).exists(), false);
    await assert.rejects(pay(first.id, 999.01));
    await assert.rejects(commitArrivals(db, [partial], { kind: 'delete' }));
    assert.deepEqual(await read(first.id), partial);
    await pay(first.id, 999);
    assert.equal((await getDoc(earlyRegistry)).data()?.chqAm, 1000);
    assert.equal((await read(split.id))?.paymentStatus, 'Awaiting Settlement');
    const secondPC = env
      .authenticatedContext('admin2', { admin: true, role: 'admin' })
      .firestore() as unknown as Firestore;
    const patti = {
      id: earlyRegistry.id,
      sheetId: 's',
      sourceId: first.id,
      sourceType: 'arrival_entry',
      rawRow: await read(first.id),
    } as PattiRecordItem;
    const event = (exportId: string) =>
      ({
        exportId,
        exportedAt: Date.now(),
        pattiIds: [patti.id],
        recordCount: 1,
        status: 'success',
      }) as PattiExportRecord;
    await updateDoc(earlyRegistry, { preserved: 'original' });
    await assert.rejects(commitPattiExport(staff, [patti], event('denied')));
    assert.equal((await getDoc(doc(db, 'patti_exports', 'denied'))).exists(), false);
    assert.equal((await getDoc(earlyRegistry)).data()?.exportCount, 0);
    let stopWatching = () => {};
    const synchronized = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Patti sync timed out')), 15000);
      stopWatching = watchPattiExports(
        secondPC,
        (entries, history) => {
          if (entries[patti.id]?.exportCount === 2 && history.length === 2) {
            clearTimeout(timer);
            resolve();
          }
        },
        reject,
      );
    });
    try {
      await Promise.all([
        commitPattiExport(db, [patti], event('one')),
        commitPattiExport(secondPC, [patti], event('two')),
      ]);
      await synchronized;
    } finally {
      stopWatching();
    }
    const exported = (await getDoc(earlyRegistry)).data()!;
    assert.equal(exported.preserved, 'original');
    assert.equal(exported.exportStatus, 'exported');
    await assert.rejects(commitPattiExport(db, [patti], event('one')));
    await assert.rejects(
      commitPattiExport(db, [patti, { ...patti, id: 'patti-arr-s-missing', sourceId: 'missing' }], {
        ...event('aborted'),
        recordCount: 2,
        pattiIds: [patti.id, 'patti-arr-s-missing'],
      }),
    );
    assert.equal((await getDoc(doc(db, 'patti_exports', 'aborted'))).exists(), false);
    assert.deepEqual((await getDoc(earlyRegistry)).data(), exported);
    console.log('PASS: two-PC Patti sync, concurrent counts, denied writes, rollback, preserved metadata');
    await pay(second.id, 950, 50);
    assert.equal((await read(split.id))?.paymentStatus, 'Received');
    assert.equal((await read(split.id))?.paymentDetails.amount, 1950);
    await reverse(second.id);
    assert.equal((await read(second.id))?.outstanding, 1000);
    assert.equal((await read(second.id))?.netAmt, '1000.00');
    assert.equal((await read(first.id))?.outstanding, 0);
    assert.equal((await read(split.id))?.paymentStatus, 'Awaiting Settlement');
    await reverse(first.id);
    await assert.rejects(commitPattiExport(db, [patti], event('reversed')));
    assert.equal((await read(first.id))?.paymentHistory.length, 3);
    await pay(first.id, 1000);
    const renewed = (await getDoc(earlyRegistry)).data()!;
    assert.equal(renewed.exportStatus, 'pending');
    assert.equal(renewed.exportCount, 2);
    await reverse(first.id);
    for (const delivery of [first, second]) {
      for (const partyType of ['Buyer', 'Supplier']) {
        await setDoc(doc(db, 'ledgers', delivery.id + partyType), {
          partyType,
          status: 'Arrived',
          purchaseOrderNo: split.id,
          arrivalId: delivery.id,
          subOrderId: split.id,
        });
      }
    }
    await commitArrivals(db, [(await read(first.id))!], { kind: 'delete' });
    for (const side of ['Buyer', 'Supplier']) {
      assert.equal((await getDoc(doc(db, 'ledgers', first.id + side))).data()?.status, 'Placed');
      assert.equal((await getDoc(doc(db, 'ledgers', second.id + side))).data()?.status, 'Arrived');
    }
    const ledger = (side: 'Buyer' | 'Supplier') =>
      doc(db, 'ledgers', buildDeterministicLedgerDocId(side, ob.id, ob.id));
    for (const side of ['Buyer', 'Supplier'] as const) {
      await setDoc(ledger(side), {
        partyType: side,
        purchaseOrderNo: ob.id,
        subOrderId: ob.id,
        amount: 100,
        status: 'Arrived',
      });
    }
    await updateDoc(ledger('Supplier'), { status: 'Placed' });
    await assert.rejects(commitArrivals(db, [b], { kind: 'delete' }));
    assert.deepEqual(await read(b.id), b);
    assert.equal((await getDoc(ledger('Buyer'))).data()?.status, 'Arrived');
    await updateDoc(ledger('Supplier'), { status: 'Arrived' });
    await commitArrivals(db, [b], { kind: 'delete' });
    for (const side of ['Buyer', 'Supplier'] as const) {
      const entry = (await getDoc(ledger(side))).data();
      assert.equal(entry?.status, 'Placed');
      assert.equal(entry?.amount, 100);
    }
    console.log(
      'PASS: partial receipts, validation, split bills, reversals, atomic buyer and supplier ledgers',
    );

    assert.equal((await read('PO-B'))?.status, 'Approved');
    assert.deepEqual(await read('C'), c);
    console.log(
      'PASS: exact arrivals, duplicate bills, rollback, concurrent payments, reversal, grouped PO and sheet isolation',
    );
  } finally {
    await env.cleanup();
  }
}
test().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
