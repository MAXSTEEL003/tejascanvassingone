import type { Firestore } from 'firebase-admin/firestore';
import { isOfflinePlacedOrder } from '../src/utils/offlineOrderPolicy.js';

// A manual dispatch is not a delivery job. Never pick these documents up in
// recovery. An uncertain provider result must be reconciled before another send.
export async function reserveManualDispatch(
  db: Firestore, orderId: string, channel: 'email' | 'whatsapp', subId: string, previousId?: string,
) {
  if (!orderId || orderId.includes('/') || (channel === 'whatsapp' && !subId)) return null;
  const order = db.collection('placed_orders').doc(orderId);
  const key = Buffer.from(JSON.stringify([orderId,channel,subId])).toString('base64url');
  const ref = db.collection('manual_dispatch_claims').doc(key);
  const reserved = await db.runTransaction(async tx => {
    const [snapshot, claim] = await tx.getAll(order,ref);
    const data = snapshot.data();
    if (!data || !isOfflinePlacedOrder(data,orderId)) return false;
    const recipient = channel === 'email' ? data : data.originalOrders?.find((item: any) => item.id === subId);
    if (!recipient || claim.get('status') === 'Sending') return false;
    const accepted = claim.get('status') === 'Accepted' ? claim.get('messageId') :
      channel === 'email' ? recipient.smtpMessageId : recipient.whatsappMessageId;
    if (accepted && previousId !== accepted) return false;
    tx.set(ref,{orderId,channel,subId,status:'Sending',startedAt:new Date().toISOString()});
    return true;
  });
  if (!reserved) return null;
  return async (messageId?: string) => {
    await ref.update({status:messageId ? 'Accepted':'Failed',messageId:messageId || null,finishedAt:new Date().toISOString()});
  };
}
