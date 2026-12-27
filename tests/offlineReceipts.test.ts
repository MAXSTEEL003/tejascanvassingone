import { reserveManualDispatch } from '../backend/manualDispatch';
import assert from 'node:assert/strict';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { randomUUID } from 'node:crypto';
import { recordOfflineReceipt } from '../backend/offlineReceipts';
import { isOfflinePlacedOrder } from '../src/utils/offlineOrderPolicy';

assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^(localhost|127\.0\.0\.1):\d+$/, 'Local Firestore emulator required');
const app = initializeApp({ projectId: 'demo-tejas-development' }, 'receipt-test');
const db = getFirestore(app);
try {
  for (const ref of ['OFF-PO-1', '#OFF-SO-1', 'OFF-REQ-1']) assert(isOfflinePlacedOrder(null, ref));
  assert(!isOfflinePlacedOrder(null, 'PO-1'));
  const orderId = 'OFF-PO-' + randomUUID();
  const ref = db.doc('placed_orders/' + orderId);
  const a = randomUUID(), b = randomUUID(), c = randomUUID();
  const at = new Date().toISOString();
  const read = async () => (await ref.get()).data()!;
  await ref.set({id: orderId, total: 148000, originalOrders: [{id:'1'}, {id:'2'}]});
  for (const channel of ['email','whatsapp'] as const) {
    const reserve = (previousId?: string) => reserveManualDispatch(db, orderId, channel, channel === 'email' ? '' : '1', previousId);
    const contenders = await Promise.all([reserve(), reserve()]);
    assert.equal(contenders.filter(Boolean).length, 1);
    const winner = contenders.find(Boolean);
    assert(winner);
    await winner('id-one');
    assert.equal(await reserve(), null);
    const retry = await reserve('id-one');
    assert(retry);
    await retry('id-two');
    assert.equal(await reserve('id-one'), null);
  }
  await recordOfflineReceipt(db, a, 'Delivered', at);
  await recordOfflineReceipt(db, a, 'Accepted', at, {orderId, subId:'1'});
  assert.equal((await read()).whatsappStatus, 'Partial');
  await Promise.all([
    recordOfflineReceipt(db, a, 'Read', at),
    recordOfflineReceipt(db, b, 'Accepted', at, {orderId, subId:'2'}),
    ref.update({truck: 'TEST'}),
  ]);
  await recordOfflineReceipt(db, a, 'Sent', at);
  await recordOfflineReceipt(db, b, 'Failed', at);
  const partial = await read();
  assert.equal(partial.originalOrders[0].whatsappStatus, 'Read');
  assert.equal(partial.originalOrders[0].whatsappDeliveredAt, at);
  assert.equal(partial.originalOrders[1].whatsappSent, false);
  await recordOfflineReceipt(db, c, 'Accepted', at, {orderId, subId:'2'});
  await recordOfflineReceipt(db, c, 'Delivered', at);
  await recordOfflineReceipt(db, b, 'Read', at);
  const result = await read();
  assert.equal(result.whatsappStatus, 'Delivered');
  assert.equal(result.originalOrders[1].whatsappMessageId, c);
  assert.equal(result.truck, 'TEST');
  assert.equal(result.total, 148000);
  console.log('PASS: offline receipt correlation, ordering, retries and concurrent updates');
} finally {
  await deleteApp(app);
}
