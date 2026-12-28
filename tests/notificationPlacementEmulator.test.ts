import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { createFirebaseAdminNotificationAdapter, NotificationReliabilityService } from '../src/server/notificationReliabilityService';

assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
const app = initializeApp({ projectId: 'demo-tejas-development' }, 'notification-test');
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
  const originalOrders = ['9000000001', '9000000002'].map((phone, i) => ({
    id: 'MO-' + i, isManual: true, buyer: 'Buyer ' + i, whatsappRecipientBuyer: 'buyer ' + i, phone,
  }));
  const request = {
    orderId, poNumber: orderId,
    emailRequest: {to: 'mill@example.invalid', subject: 'Test', html: 'Test', supplierName: 'Mill', poNumber: orderId},
    whatsappRequests: originalOrders.map(sub => ({
      to: '91' + sub.phone, subOrderId: sub.id, buyerName: sub.buyer, brand: 'Rice', qty: '10', rate: '100', poNumber: orderId,
    })),
  };
  await db.doc('placed_orders/' + orderId).set({id: orderId, originalOrders, officialPlacedAt: new Date().toISOString()});
  await service.dispatchOrderNotificationsDurable(request);
  assert.deepEqual(calls.sort(), ['919000000001', '919000000002', 'mill@example.invalid']);
  await service.dispatchOrderNotificationsDurable(request);
  await service.dispatchOrderNotificationsDurable({...request, orderId: 'OFF-PO-' + orderId, poNumber: 'OFF-PO-' + orderId});
  assert.equal(calls.length, 3);
  assert.equal((await db.collection('notification_jobs').where('orderId','==',orderId).get()).size, 3);
  console.log('PASS: grouped PO, email, two buyers, duplicate suppression and offline exclusion');
} finally {
  await deleteApp(app);
}
