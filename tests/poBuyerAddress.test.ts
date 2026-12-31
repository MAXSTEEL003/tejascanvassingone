import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveBuyerProfile } from '../src/utils/poEmailTemplate';

test('PO directory distinguishes Raja Traders locations', () => {
  assert.match(resolveBuyerProfile('Raja Traders - Chintamani').address, /chintamani/i);
  assert.match(resolveBuyerProfile('Raja Traders').address, /4th main/i);
  for (const name of ['', 'Raja Trad', 'Raja Traders - Unknown', 'Sai Ram Traders - Unknown']) {
    assert.equal(resolveBuyerProfile(name).address, 'Address unavailable');
  }
});

test('saved buyer details stay together regardless of list order', () => {
  const first = { name: 'Raja Traders', address: 'First', phone: '111' };
  const second = { name: 'Raja Traders - Chintamani', address: 'Second', phone: '222' };
  const buyers = [first, second];
  const storage = { getItem: () => JSON.stringify({ buyers }) };
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  Object.assign(globalThis, { window: globalThis });
  try {
    assert.deepEqual(resolveBuyerProfile(' raja  traders - chintamani '),
      { address: 'Second', phone: '222', gstin: '', email: '' });
    buyers.reverse();
    assert.equal(resolveBuyerProfile(first.name).address, 'First');
    buyers.push({ ...first, address: 'Duplicate' });
    assert.equal(resolveBuyerProfile(first.name).address, 'Address unavailable');
  } finally {
    Reflect.deleteProperty(globalThis, 'window');
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});
