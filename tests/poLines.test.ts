import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkStoredRetry, failedRetryLine, summarizePoLines, storedFailedRetryLine } from '../src/utils/poLines';
import { getSubOrderStableKey, mergeSubOrderNotificationOutcomes } from '../src/utils/orderNotificationMerge';
import { retryContactFields, buyerRecipientKey, savedRetryContact, bindManualBuyer } from '../src/utils/manualOrderWhatsApp';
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

test('saved retry contact requires a unique active buyer and flags shared phones for review', () => {
  const buyer = { id: 'BUY-1', name: 'Sample', type: 'buyers', phone: '9000000001' };
  const shared = { ...buyer, id: 'BUY-2', name: 'Sample - East' };
  assert.deepEqual(savedRetryContact(failed, [buyer, shared]), {
    id: buyer.id, key: 'sample', phone: '919000000001', shared: true,
  });
  assert.equal(bindManualBuyer(failed, [buyer, shared]), failed);
  assert.equal(savedRetryContact(failed, [shared]), null);
  assert.equal(savedRetryContact(failed, [buyer, { ...shared, name: buyer.name }]), null);
  assert.equal(savedRetryContact({ ...failed, buyerId: 'BUY-2' }, [buyer, shared]), null);
  assert.equal(savedRetryContact(failed, [buyer], ['BUY-1']), null);
  for (const change of [{ phone: '' }, { type: 'suppliers' }, { status: 'Inactive' }, { isArchived: true }]) {
    assert.equal(savedRetryContact(failed, [{ ...buyer, ...change }]), null);
  }
});

test('targeted review uses the current saved number and rejects concurrent contact edits', () => {
  const old = { ...failed, phone: '9000000002', whatsappRecipientBuyer: 'sample' };
  const contact = savedRetryContact(old, [{ id: 'BUY-1', name: 'Sample', phone: '9000000001' }]);
  assert.equal(contact?.phone, '919000000001');
  const reviewed = { ...old, phone: contact!.phone.slice(2) };
  const update = (row: typeof old) => retryContactFields({ originalOrders: [good, row] }, [old], [reviewed], getSubOrderStableKey, old.id);
  assert.deepEqual(update(old), { originalOrders: [good, reviewed] });
  assert.equal(update({ ...old, phone: '9000000003' }), null);
});

test('review uses the stored order key even if display numbering padded the reference', () => {
  const stored = { ...failed, supplierSubOrderNo: 'ABC-704' };
  const display = { ...failed, supplierSubOrderNo: 'ABC-0704' };
  assert.equal(storedFailedRetryLine([good, stored], display), stored);
  assert.equal(storedFailedRetryLine([stored, stored], display), null);
  assert.equal(storedFailedRetryLine([{ ...stored, whatsappStatus: 'Accepted' }], display), null);
  assert.equal(storedFailedRetryLine([{ ...stored, id: 'MO-99' }], display), null);
});

test('retry reads the saved contact before review and guards changes during review', () => {
  const displayed = { ...failed, phone: '', whatsappRecipientBuyer: '', supplierSubOrderNo: 'SSR-0002' };
  const saved = { ...failed, phone: '9000000001', whatsappRecipientBuyer: 'sample', supplierSubOrderNo: 'SSR-2' };
  const reviewed = { ...saved, phone: '9000000002' };
  const before = checkStoredRetry([saved], displayed).line;
  assert.equal(before, saved);
  const fields = (row: typeof saved) => retryContactFields({ originalOrders: [row] }, [before], [reviewed], getSubOrderStableKey, 'SSR-2');
  assert.deepEqual(fields(saved), { originalOrders: [reviewed] });
  assert.equal(fields({ ...saved, phone: '9000000003' }), null);
  assert.match(checkStoredRetry([{ ...saved, buyer: 'Other' }], displayed).error!, /buyer/);
  assert.match(checkStoredRetry([{ ...saved, whatsappStatus: 'Delivered' }], displayed).error!, /Delivered/);
  assert.match(checkStoredRetry([saved, saved], displayed).error!, /unique/);
});

test('legacy generated display IDs can only match a unique permanent sub-order', () => {
  const saved = { buyer: 'Example', subOrderId: 'SUB-1', supplierSubOrderNo: 'SSR-2', whatsappStatus: 'Failed' };
  const displayed = { ...saved, id: 'TC-EXAMPLE-sub-1', supplierSubOrderNo: 'SSR-0002' };
  assert.equal(storedFailedRetryLine([saved], displayed), saved);
  assert.equal(storedFailedRetryLine([saved, saved], displayed), null);
  assert.equal(storedFailedRetryLine([{ ...saved, subOrderId: 'SUB-2' }], displayed), null);
});
