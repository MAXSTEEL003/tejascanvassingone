import { test } from 'node:test';
import assert from 'node:assert/strict';
import { supplierConfirmation, needsSupplierConfirmation, buyerConfirmation, needsBuyerConfirmation, buyerTarget, resolveSavedContact, sameContact, type Recipient } from '../src/utils/whatsAppDirectory';

const buyer = { id: 'BUY-1', name: 'Example East', type: 'buyers', phone: '9100000001' };
const mill = { id: 'SUP-1', name: 'Example', type: 'Supplier', phone: '9100000002' };
const target = buyerTarget({ buyer: ' Example  East ', buyerId: '#BUY-1' });
const supplier: Recipient = { kind: 'supplier', name: mill.name, id: mill.id };

test('both roles preserve national numbers starting with 91 and normalize country and trunk prefixes', () => {
  for (const [party, recipient] of [[mill, supplier], [buyer, target]] as const) {
    for (const prefix of ['', '0', '+91 ', '91']) {
      const contact = resolveSavedContact(recipient, [{ ...party, phone: prefix + party.phone }], []);
      assert.equal(contact?.phone, '91' + party.phone);
    }
    for (const phone of ['+9100000001', '9000000001 / 9000000002', '1234567890', '9845012345', '']) {
      assert.equal(resolveSavedContact(recipient, [{ ...party, phone }], []), null);
    }
  }
});

test('rejects wrong roles, stale ids, similar names, duplicates and deleted contacts', () => {
  for (const change of [{ type: 'supplier' }, { id: 'BUY-2' }, { name: 'Example West' },
    { status: 'Inactive' }, { isArchived: true }, { deleted: true }]) {
    assert.equal(resolveSavedContact(target, [{ ...buyer, ...change }], []), null);
  }
  assert.equal(resolveSavedContact(target, [buyer], ['buy-1']), null);
  assert.equal(resolveSavedContact(supplier, [buyer], []), null);
  assert.equal(resolveSavedContact({ ...supplier, id: undefined }, [mill, { ...mill, id: 'SUP-2' }], []), null);
  assert.equal(resolveSavedContact(supplier, [mill, mill], []), null);
  assert.equal(resolveSavedContact({ ...supplier, id: undefined, name: 'Example North' }, [mill], []), null);
});

test('live contact overrides bundled data, even if deleted or invalid, and changes invalidate review', () => {
  const live = { ...buyer, phone: '9000000001' };
  const saved = resolveSavedContact(target, [live], [], [buyer])!;
  assert.equal(saved.phone, '919000000001');
  assert.equal(saved.bundled, false);
  assert.equal(resolveSavedContact(target, [{ ...buyer, deleted: true }], [], [buyer]), null);
  assert.equal(resolveSavedContact(target, [{ ...buyer, phone: '' }], [], [buyer]), null);
  assert.equal(sameContact(saved, resolveSavedContact(target, [buyer], [])!), false);
  const shared = resolveSavedContact(target, [live, { ...mill, phone: '+91 ' + live.phone }], [])!;
  assert.equal(shared.shared, true);
  assert.equal(sameContact(saved, shared), false);
  assert.equal(sameContact(saved, resolveSavedContact(target, [], [], [live])!), false);
});

test('a shared number is remembered only for the buyer confirmed', () => {
  const east = { id: 'BUY-1', name: 'Example East', phone: '919100000001', shared: true, bundled: false };
  const west = { ...east, id: 'BUY-2', name: 'Example West' };
  const saved = buyerConfirmation(east);
  assert.equal(needsBuyerConfirmation(east, null, []), true);
  assert.equal(needsBuyerConfirmation(east, saved, ['9000000001']), false);
  assert.equal(needsBuyerConfirmation(west, saved, []), true);
  assert.equal(needsBuyerConfirmation({ ...east, name: west.name }, saved, []), true);
  assert.equal(needsBuyerConfirmation({ ...east, phone: '919100000003', shared: false }, saved, []), true);
  assert.equal(needsBuyerConfirmation({ ...east, shared: false }, null, ['9100000001']), false);
  assert.equal(needsBuyerConfirmation({ ...east, shared: false }, null, ['9100000001', '9000000001']), true);
});

test('supplier confirmation follows one supplier and normalized number, independent of shared status', () => {
  const contact = resolveSavedContact(supplier, [mill, { ...buyer, phone: mill.phone }], [])!;
  const saved = supplierConfirmation(contact);
  assert.equal(needsSupplierConfirmation(contact), true);
  assert.equal(needsSupplierConfirmation(contact, saved), false);
  const formatted = resolveSavedContact(supplier, [{ ...mill, phone: '+91 ' + mill.phone }], [])!;
  assert.equal(needsSupplierConfirmation(formatted, saved), false);
  assert.equal(needsSupplierConfirmation({ ...contact, id: 'SUP-2' }, saved), true);
  assert.equal(needsSupplierConfirmation({ ...contact, name: 'Another Mill' }, saved), true);
  assert.equal(needsSupplierConfirmation({ ...contact, phone: '919100000009' }, saved), true);
  assert.equal(needsSupplierConfirmation(contact, buyerConfirmation(contact)), true);
});
