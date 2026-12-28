import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { readFileSync } from 'node:fs';
import { type Firestore } from 'firebase/firestore';
import { getSubOrderStableKey } from '../src/utils/orderNotificationMerge';
import { retryContactFields, resolveRetryBuyer, bindManualBuyer, getManualWhatsAppRecipient } from '../src/utils/manualOrderWhatsApp';
import { getPoWhatsAppStatus } from '../src/utils/poNotificationStatus';
import { createManualRequest, placeGroup } from '../src/lib/orderPlacement';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { createFirebaseAdminNotificationAdapter, NotificationReliabilityService } from '../src/server/notificationReliabilityService';

assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
const projectId = 'demo-tejas-' + randomUUID().slice(0, 8);
const env = await initializeTestEnvironment({ projectId, firestore: {
  host: '127.0.0.1', port: Number(process.env.FIRESTORE_EMULATOR_HOST!.split(':')[1]),
  rules: readFileSync('firestore.rules', 'utf8'),
}});
const client = env.authenticatedContext('admin', { admin: true, role: 'admin' }).firestore() as unknown as Firestore;
const app = initializeApp({ projectId }, 'notification-test');
const db = getFirestore(app);
try {
  const calls: string[] = [];
  const service = new NotificationReliabilityService({
    sendEmail: async ({to}) => {
      calls.push(to);
      return {success: true, status: 'Sent', messageId: randomUUID()};
    },
    sendWhatsApp: async ({to}) => {
      calls.push(to);
      return {success: true, status: 'Accepted', messageId: randomUUID()};
    },
  }, createFirebaseAdminNotificationAdapter(db)!);
  const orderId = 'TC-' + randomUUID();
  const buyers = ['9000000001', '9000000002'].map((phone, i) => ({
    id: 'BUY-' + i, name: 'Buyer ' + i, phone, type: 'buyers', status: 'Active',
  }));
  const sources = [];
  for (const buyer of buyers) {
    const draft = await createManualRequest(client, {
      id: 'MO-0001', isManual: true, buyer: buyer.name, supplier: 'Mill', product: 'Rice',
      qty: 10, rate: 100, status: 'Pending Approval',
    });
    await db.doc('procurement_requests/' + draft.id).update({status: 'Approved'});
    sources.push({ ...draft, status: 'Approved' });
  }
  for (const invalid of [
    [buyers[0], { ...buyers[1], phone: buyers[0].phone }],
    [...buyers, { ...buyers[0], id: 'BUY-9' }], [{ ...buyers[0], status: 'Inactive' }],
    [{ ...buyers[0], phone: '9845012345' }], [{ ...buyers[0], type: 'suppliers' }],
  ]) assert.equal(getManualWhatsAppRecipient(bindManualBuyer(sources[0], invalid)), '');
  assert.equal(getManualWhatsAppRecipient(bindManualBuyer({ ...sources[0], buyerId: 'BUY-1' }, buyers)), '');
  assert.equal(getManualWhatsAppRecipient(bindManualBuyer(sources[0], buyers, ['BUY-0'])), '');
  const originalOrders = sources.map((line, i) => ({
    ...line, ...bindManualBuyer(line, buyers), subOrderId: line.id, supplierSubOrderNo: 'MIL-000' + (i + 1),
  }));
  const group = { id: orderId, supplier: 'Mill', originalOrders, qty: 20,
    placedAt: new Date().toISOString(), officialPlacedAt: new Date().toISOString() };
  await placeGroup(client, group, sources);
  const saved = (await db.doc('placed_orders/' + orderId).get()).data()!;
  assert.deepEqual(saved.originalOrders.map(getManualWhatsAppRecipient), ['919000000001', '919000000002']);
  const request = {
    orderId, poNumber: orderId,
    emailRequest: {to: 'mill@example.invalid', subject: 'Test', html: 'Test', supplierName: 'Mill', poNumber: orderId},
    whatsappRequests: originalOrders.map(sub => ({
      to: getManualWhatsAppRecipient(sub), subOrderId: sub.id, buyerName: sub.buyer, brand: 'Rice', qty: '10', rate: '100', poNumber: orderId,
    })),
  };
  for (const whatsappStatus of ['Failed', 'Queued', 'Accepted', 'Delivered'])
    assert.equal(getPoWhatsAppStatus({whatsappStatus}), whatsappStatus);
  await service.dispatchOrderNotificationsDurable(request);
  assert.deepEqual(calls.sort(), ['919000000001', '919000000002', 'mill@example.invalid']);
  await service.dispatchOrderNotificationsDurable(request);
  await service.dispatchOrderNotificationsDurable({...request, orderId: 'OFF-PO-' + orderId, poNumber: 'OFF-PO-' + orderId});
  assert.equal(calls.length, 3);
  await service.dispatchOrderNotificationsDurable({
    ...request, isRetry: true, retryChannel: 'whatsapp', forceResendWhatsApp: true,
  });
  assert.deepEqual(calls.slice(3).sort(), ['919000000001', '919000000002']);
  await service.dispatchOrderNotificationsDurable({
    ...request, isRetry: true, retryChannel: 'email', forceResendEmail: true,
  });
  assert.deepEqual(calls.slice(5), ['mill@example.invalid']);
  assert.equal((await db.collection('notification_jobs').where('orderId','==',orderId).get()).size, 3);
  const legacyId = 'TC-' + randomUUID();
  const legacy = originalOrders.map(line => ({ ...line, phone: '9000000009', whatsappRecipientBuyer: '' }));
  const reviewed = legacy.map(line => resolveRetryBuyer(line, buyers, []));
  assert.deepEqual(reviewed.map(getManualWhatsAppRecipient), ['919000000001', '919000000002']);
  assert.equal(getManualWhatsAppRecipient(resolveRetryBuyer(legacy[0], [...buyers, {...buyers[0], id: 'BUY-3'}], [])), '');
  const ref = db.doc('placed_orders/' + legacyId);
  await ref.set({id: legacyId, originalOrders: [...legacy].reverse(), officialPlacedAt: new Date().toISOString()});
  assert.equal(retryContactFields({originalOrders: [legacy[0], {...legacy[1], buyer: 'Changed'}]},
    legacy, reviewed, getSubOrderStableKey), null);
  await db.runTransaction(async tx => {
    const fields = retryContactFields((await tx.get(ref)).data(), legacy, reviewed, getSubOrderStableKey);
    assert.ok(fields);
    tx.update(ref, fields);
  });
  assert.deepEqual((await ref.get()).data()!.originalOrders.map(getManualWhatsAppRecipient),
    ['919000000002', '919000000001']);
  const retry = { orderId: legacyId, poNumber: legacyId, isRetry: true, retryChannel: 'whatsapp' as const,
    whatsappRequests: request.whatsappRequests.map((r, i) => ({
      ...r, poNumber: legacyId, to: getManualWhatsAppRecipient(reviewed[i]),
    })) };
  await service.dispatchOrderNotificationsDurable(retry);
  await service.dispatchOrderNotificationsDurable(retry);
  assert.deepEqual(calls.slice(6).sort(), ['919000000001', '919000000002']);
  console.log('PASS: legacy retry binds exact buyers, tolerates reordered lines and suppresses duplicates');
  console.log('PASS: grouped PO, email, two buyers, duplicate suppression and offline exclusion');
} finally {
  await env.cleanup();
  await deleteApp(app);
}
