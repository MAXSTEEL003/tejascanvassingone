import { test } from 'node:test';
import assert from 'node:assert/strict';
import { failedRetryLine, summarizePoLines } from '../src/utils/poLines';
import { getSubOrderStableKey, mergeSubOrderNotificationOutcomes } from '../src/utils/orderNotificationMerge';
import { retryContactFields, buyerRecipientKey } from '../src/utils/manualOrderWhatsApp';
import { NotificationReliabilityService, createInMemoryNotificationAdapter, createInMemoryNotificationState } from '../src/server/notificationReliabilityService';

const good = { id: 'MO-11', buyer: 'Sample', whatsappStatus: 'Accepted', whatsappMessageId: 'msg1' };
const failed = { id: 'MO-12', buyer: 'Sample', whatsappStatus: 'Failed' };
const originalOrders = [good, failed, { ...good, id: 'MO-13', buyer: 'Sample - East' }];

test('count orders separately while keeping buyer locations distinct', () => {
  const { buyers, counts } = summarizePoLines({ originalOrders });
  assert.deepEqual([...buyers], [['SAMPLE', 2], ['SAMPLE - EAST', 1]]);
  assert.deepEqual([...counts], [['Accepted', 2], ['Failed', 1]]);
  assert.deepEqual(failedRetryLine(originalOrders, good.id), []);
  assert.deepEqual(failedRetryLine([failed, failed], failed.id), []);
  assert.deepEqual(failedRetryLine(originalOrders, failed.id), [failed]);
});

test('contact review and durable retry only touch the selected failed order', async () => {
  const id = 'TC-DEMO';
  const reviewed = { ...failed, phone: '9000000001', whatsappRecipientBuyer: buyerRecipientKey(failed.buyer) };
  const fields = retryContactFields({ originalOrders }, [failed], [reviewed], getSubOrderStableKey, failed.id);
  assert.deepEqual(fields, { originalOrders: [good, reviewed, originalOrders[2]] });
  const state = createInMemoryNotificationState({ placedOrders: { [id]: { id, ...fields } } });
  const sent: string[] = [];
  const service = new NotificationReliabilityService({
    sendEmail: async () => { throw Error('Unexpected email'); },
    sendWhatsApp: async req => {
      sent.push(req.to);
      return { success: true, status: 'Simulated', simulated: true };
    },
  }, createInMemoryNotificationAdapter(state));
  const result = await service.dispatchOrderNotificationsDurable({
    orderId: id, retryChannel: 'whatsapp', isRetry: true, targetSubOrderKey: failed.id,
    whatsappRequests: originalOrders.map(line => ({
      subOrderId: line.id, buyerName: line.buyer, to: '919000000001', brand: 'Rice', qty: '10', rate: '5000', poNumber: id,
    })),
  });
  assert.deepEqual(result.whatsappResults.map(r => r.subOrderId), [failed.id]);
  assert.deepEqual(sent, ['919000000001']);
});

test('same-message failure shows provider details, stale failures cannot downgrade success', () => {
  const outcome = { subId: good.id, whatsappStatus: 'Failed' as const, whatsappSent: false,
    whatsappMessageId: 'msg1', whatsappErrorCode: '131026', whatsappError: 'Undeliverable', providerDeliveryFailure: true };
  const merge = (line: any) => mergeSubOrderNotificationOutcomes([line], [outcome], {}).mergedSubOrders[0];
  assert.equal(merge(good).whatsappStatus, 'Failed');
  assert.equal(merge(good).whatsappErrorCode, '131026');
  assert.equal(merge(good).whatsappError, 'Undeliverable');
  assert.equal(merge({ ...good, whatsappMessageId: 'later' }).whatsappStatus, 'Accepted');
  assert.equal(merge({ ...good, whatsappStatus: 'Delivered' }).whatsappStatus, 'Delivered');
});
