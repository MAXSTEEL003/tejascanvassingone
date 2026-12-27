import type { Firestore } from 'firebase-admin/firestore';
import { isOfflinePlacedOrder } from '../src/utils/offlineOrderPolicy.js';
import { summarizeOfflineMessages } from '../src/utils/offlineWhatsApp.js';

type Acceptance = {orderId: string; subId: string};
const rank: Record<string, number> = { Accepted: 1, Sent: 2, Failed: 3, Delivered: 4, Read: 5 };

// Direct sends have no notification job. Join signed receipts and acceptances by
// provider ID, even when they arrive out of order or on different instances.
export async function recordOfflineReceipt(db: Firestore, messageId: string, status: string, at: string, link?: Acceptance) {
  if (!messageId || !Object.hasOwn(rank, status)) return;
  const ref = db.collection('manual_whatsapp_receipts').doc(Buffer.from(messageId).toString('base64url'));
  await db.runTransaction(async tx => {
    const prev = (await tx.get(ref)).data() || {};
    if (link && prev.orderId) return;
    if (!link && rank[prev.status] >= rank[status]) return;
    const next = rank[prev.status] > rank[status] ? prev.status : status;
    const orderId = link?.orderId || prev.orderId;
    const subId = link?.subId || prev.subId;
    const times = { ...prev.times, [status]: at };
    const receipt = { messageId, status: next, times, ...(orderId ? {orderId, subId} : {}) };
    if (orderId) {
      const orderRef = db.collection('placed_orders').doc(orderId);
      const order = (await tx.get(orderRef)).data();
      if (order && isOfflinePlacedOrder(order, orderId) && Array.isArray(order.originalOrders)) {
        let changed = false;
        const lines = order.originalOrders.map(line => {
          if (line.id !== subId || (!link && line.whatsappMessageId !== messageId)) return line;
          changed = true;
          return { ...line, whatsappMessageId: messageId, whatsappStatus: next,
            whatsappSent: next !== 'Failed', whatsappSentAt: times.Accepted,
            whatsappDeliveredAt: times.Delivered || null, whatsappReadAt: times.Read || null,
            whatsappError: next === 'Failed' ? 'Provider reported delivery failure.' : null };
        });
        if (changed) tx.update(orderRef, {
          ...summarizeOfflineMessages(lines),
          ...(link ? {whatsappSentAt: at} : {}),
        });
      }
    }
    tx.set(ref, receipt);
  });
}
