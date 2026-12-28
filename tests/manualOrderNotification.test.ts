import assert from 'node:assert/strict';
import { test } from 'node:test';
import { manualDraftStatus, manualWebRecipient, buyerRecipientKey, getManualWhatsAppRecipient, normalizeManualWhatsAppPhone } from '../src/utils/manualOrderWhatsApp';
import { getPoEmailStatus } from '../src/utils/poNotificationStatus';
import { NotificationReliabilityService, createInMemoryNotificationAdapter, createInMemoryNotificationState } from '../src/server/notificationReliabilityService';

test('manual numbers are validated without changing country or substituting another number', () => {
  assert.equal(normalizeManualWhatsAppPhone('+91 (90000) 00001'), '919000000001');
  assert.equal(normalizeManualWhatsAppPhone('09000000001'), '919000000001');
  assert.equal(normalizeManualWhatsAppPhone('+44 90000 00001'), '');
  assert.equal(normalizeManualWhatsAppPhone('9000000001 ext 7'), '');
  assert.equal(getManualWhatsAppRecipient({ buyer: 'Sample buyer', phone: '9000000001' }), '');
  assert.equal(getManualWhatsAppRecipient({
    buyer: 'New buyer', phone: '9000000001', whatsappRecipientBuyer: buyerRecipientKey('Old buyer'),
  }), '');
});

test('declared manual recipient remains bound to the current persisted buyer for dispatch and retry', async () => {
  const id = 'TC-DEMO-A';
  const sub = { id: 'MO-0001', isManual: true, buyer: 'Sample Buyer', phone: '9000000001' };
  const state = createInMemoryNotificationState({ placedOrders: { [id]: { id, originalOrders: [sub] } } });
  const adapter = createInMemoryNotificationAdapter(state);
  const sent: string[] = [];
  const service = new NotificationReliabilityService({
    sendEmail: async () => ({ success: true, status: 'Simulated' }),
    sendWhatsApp: async request => {
      sent.push(request.to);
      return { success: true, status: 'Simulated', simulated: true };
    },
  }, adapter);
  const dispatch = (to: string) => service.dispatchOrderNotificationsDurable({
    orderId: id, retryChannel: 'whatsapp', isRetry: true, forceResendWhatsApp: true,
    whatsappRequests: [{ to, brand: 'Sample Rice', qty: '20', rate: '4000', buyerName: sub.buyer, subOrderId: sub.id, poNumber: id }],
  });
  assert.equal((await dispatch('919000000001')).whatsappResults[0].errorCode, 'UNCONFIRMED_MANUAL_RECIPIENT');
  await adapter.runTransaction(async tx => {
    tx.setPlacedOrderMerge(id, { originalOrders: [{ ...sub, whatsappRecipientBuyer: buyerRecipientKey(sub.buyer) }] });
  });
  assert.equal((await dispatch('919000000002')).whatsappResults[0].errorCode, 'UNCONFIRMED_MANUAL_RECIPIENT');
  assert.equal((await service.getOrderNotificationHistory(id)).order.originalOrders[0].phone, sub.phone);
  assert.equal((await dispatch('919000000001')).whatsappResults[0].status, 'Simulated');
  assert.deepEqual(sent, ['919000000001']);
});

test('draft-open evidence and queued snapshots do not override provider outcomes', () => {
  assert.equal(getPoEmailStatus({ poEmailStatus: 'Failed' }, { status: 'Queued' }), 'Failed');
  assert.equal(getPoEmailStatus({}, { status: 'Sent', timeline: [{ event: 'PO Email Sent via Direct Gmail Web' }] }), 'Not attempted');
  assert.equal(getPoEmailStatus({}, { status: 'Sent', gmailMessageId: 'synthetic-message' }), 'Sent');
});

test('only reviewed Web drafts use an exact buyer directory match', () => {
  const line = { buyer: 'Demo Mill', phone: '9000000002', isManual: true };
  const buyer = { id: 'A', name: 'Demo Mill', phone: '9000000001' };
  assert.equal(manualWebRecipient(line, [buyer]), '919000000001');
  assert.equal(getManualWhatsAppRecipient(line), '');
  assert.equal(manualWebRecipient(line, [{ ...buyer, name: 'Demo Mill North' }]), '');
  assert.equal(manualWebRecipient(line, [buyer, { ...buyer, id: 'B' }]), '');
  assert.equal(manualWebRecipient({ ...line, buyerId: 'B' }, [buyer]), '');
  assert.equal(manualWebRecipient({ ...line, whatsappRecipientBuyer: 'demo mill' }, [buyer]), '919000000002');
});

test('grouped draft availability follows buyer rows without enabling dispatch', () => {
  const lines = ['First', 'Second', 'Third'].map(buyer => ({ buyer, isManual: true }));
  const buyers = lines.map(({buyer}, i) => ({name: buyer, phone: '900000000' + i}));
  assert.equal(manualDraftStatus(lines, []), 'Unavailable');
  assert.equal(manualDraftStatus(lines, buyers.slice(1)), 'Some Web drafts available');
  assert.equal(manualDraftStatus(lines, buyers), 'Web draft available');
  assert.ok(lines.every(line => !getManualWhatsAppRecipient(line)));
});
