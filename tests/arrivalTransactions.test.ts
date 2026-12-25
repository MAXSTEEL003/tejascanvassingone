import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, type Firestore } from 'firebase/firestore';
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
    const changes = await commitArrivals(db, [(await read('A'))!], { kind: 'delete' });
    assert.deepEqual(changedRows([a, b, c], changes), [b, c]);
    assert.equal(await read('A'), undefined);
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
    await commitArrivals(db, [b], { kind: 'delete' });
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
