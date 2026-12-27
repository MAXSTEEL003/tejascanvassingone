import { invoiceBalance } from '../src/lib/invoiceBalance';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { confirmed, settle, SettlementError } from '../src/lib/settlement';
import { buildArrivalDataset } from '../src/analytics/datasets';
import { buildAnalyticsSnapshot, createDefaultFilterState } from '../src/analytics/aggregations';

const payment = {
  amount: 0.01,
  bank: 'demo',
  date: '2026-12-02',
  refNo: 'demo',
  method: 'Cheque',
  shortage: 0,
  discountAmount: 0,
  discountPercent: 0,
};
const bill = {
  id: 'demo',
  date: '2026-12-01',
  billNo: 'B',
  partyName: 'Test',
  millerName: 'Mill',
  qty: 1,
  rate: 1000,
  amount: '1,000.00',
};

test('cumulative paise, original invoice deductions and reversal history', () => {
  const original = { ...bill, lh: 10, tds: 5, cc: 3, shortage: 2, diffIn: 1, netAmt: '979.00' };
  const first = { ...original, ...settle(original, payment, { tds: 55, shortage: 4 }) };
  assert.equal(first.outstanding, 926.99);
  assert.equal(confirmed(first), false);
  assert.throws(() => settle(first, { ...payment, amount: 927 }), SettlementError);
  const last = { ...first, ...settle(first, { ...payment, amount: 926.99 }) };
  assert.equal(last.chqAm, 927);
  assert.equal(last.outstanding, 0);
  assert.equal(confirmed(last), true);
  const reversed = { ...last, ...settle(last) };
  for (const field of ['lh', 'tds', 'cc', 'shortage', 'diffIn', 'netAmt'] as const)
    assert.equal(reversed[field], original[field]);
  assert.equal(reversed.outstanding, 979);
  assert.equal(reversed.paymentHistory.length, 3);
  assert.equal(settle(reversed, payment).outstanding, 978.99);
});

test('legacy conflicts and invalid deductions fail without mutating the source', () => {
  const legacy = Object.freeze({ ...bill, noOfDayRec: 'Cleared', chqAm: 1 });
  assert.throws(() => settle(legacy), /review/);
  assert.throws(() => settle(legacy, payment), /review/);
  for (const field of ['lh', 'tds', 'cc', 'shortage', 'diffIn']) {
    for (const value of [-1, Infinity, NaN, 1001]) {
      assert.throws(() => settle(bill, payment, { [field]: value }), SettlementError);
    }
  }
  assert.equal(confirmed({ chqAm: 1000, bank: 'demo', chqNo: '123' }), false);
});

test('analytics counts a partial receipt and only the remaining balance as due', () => {
  const referenceNow = new Date(2026, 11, 8);
  const row = { ...bill, ...settle(bill, { ...payment, amount: 1 }) };
  const result = buildArrivalDataset({
    localSheets: [{ id: 's', name: 'December 2026', data: [row] }],
    cloudArrivals: [],
    deletedArrivalIds: new Set(),
    deletedSheetIds: new Set(),
    referenceNow,
  });
  const { payments } = buildAnalyticsSnapshot({
    allArrivals: result.records,
    allPurchaseOrders: [],
    baseQuality: result.quality,
    filters: createDefaultFilterState(),
    referenceNow,
  });
  assert.equal(payments.clearedAmount, 1);
  assert.equal(payments.pendingAmount, 999);
});

test('legacy quantity and rate support partial payment, reversal and change protection', () => {
  const row = Object.freeze({ quantity: '20', rate: '4,600', loadingCharges: '100' });
  const first = { ...row, ...settle(row, { ...payment, amount: 90000 }) };
  assert.equal(invoiceBalance(first).due, 1900);
  assert.throws(() => settle(first, { ...payment, amount: 1900.01 }), SettlementError);
  assert.throws(() => settle({ ...first, quantity: 21 }, payment), SettlementError);
  const paid = { ...first, ...settle(first, { ...payment, amount: 1900 }) };
  assert.equal(invoiceBalance(paid).due, 0);
  assert.equal(invoiceBalance({ ...paid, ...settle(paid) }).due, 91900);
  assert.equal('amount' in paid, false);
});

test('fractional quantities round once and explicit amounts take precedence', () => {
  for (const amount of [null, undefined, '  ']) {
    const row = { amount, qty: '0.335', rate: '3' };
    assert.equal(invoiceBalance(row).due, 1.01);
    assert.ok(confirmed(settle(row, { ...payment, amount: 1.01 })));
  }
  assert.ok(confirmed(settle({ amount: 1, qty: 20, rate: 4600 }, { ...payment, amount: 1 })));
  for (const amount of [0, 'bad', '1.001']) {
    assert.throws(() => settle({ amount, qty: 20, rate: 4600 }, payment), SettlementError);
  }
});

test('missing, malformed, negative or unsafe legacy factors cannot authorize payment', () => {
  for (const row of [
    { qty: 2 },
    { rate: 5 },
    { qty: -2, rate: -5 },
    { qty: '1,2', rate: 1 },
    { qty: 1e15, rate: 10 },
    { qty: 1, rate: 0 },
  ]) {
    assert.throws(() => settle(row, payment), SettlementError);
  }
});
