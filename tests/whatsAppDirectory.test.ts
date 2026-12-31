import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifiedContact, buyerTarget, resolveSavedContact, sameContact, type Recipient } from '../src/utils/whatsAppDirectory';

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

test('unique directory and cloud matches work without prompts, conflicts block the send', () => {
  for (const contact of [resolveSavedContact(target, [], [], [buyer]), resolveSavedContact(target, [buyer], [])]) {
    assert.ok(contact);
    assert.equal(verifiedContact(contact), contact);
    assert.equal(verifiedContact(contact, contact.phone), contact);
    assert.equal(verifiedContact(contact, '919000000002'), null);
    assert.equal(verifiedContact({ ...contact, shared: true }), null);
  }
  assert.equal(verifiedContact(null), null);
  assert.equal(verifiedContact(resolveSavedContact(supplier, [mill, { ...buyer, phone: mill.phone }], [])), null);
});
