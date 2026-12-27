import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buyerPayments } from '../src/lib/buyerPayments';
import { invoiceBalance, invoiceRows } from '../src/lib/invoiceBalance';
import { settle } from '../src/lib/settlement';
import { buildArrivalDataset } from '../src/analytics/datasets';

const bill = {
  id: 'a',
  partyName: 'Demo',
  buyerId: 'A',
  millerName: 'Mill',
  billNo: '1',
  date: '2026-12-01',
  qty: 2,
  rate: 500,
  amount: '1,000.00',
  lh: 10,
};
const payment = {
  amount: 250.25,
  discountPercent: 0,
  discountAmount: 0,
  shortage: 0,
  refNo: 'P',
  date: '2026-12-02',
  bank: 'Demo',
  method: 'Cheque',
};
const part = { ...bill, ...settle(bill, payment) };

test('one document per invoice, distinct arrivals sharing a bill stay separate', () => {
  const sibling = { ...bill, id: 'b' };
  const stale = { ...bill, id: '#a', lastUpdated: Date.now() + 5000 };
  for (const rows of [
    [part, sibling, stale],
    [stale, sibling, part],
  ]) {
    assert.deepEqual(invoiceRows(rows), [part, sibling]);
    assert.deepEqual(
      buyerPayments(rows, 'DEMO', 'A').map((r) => [r.amount, r.paid]),
      [
        [739.75, 250.25],
        [990, 0],
      ],
    );
  }
});

test('exact identity, conflicting buyer IDs and legacy records', () => {
  const other = { ...bill, id: 'b', buyerId: 'B' };
  const legacy = { ...bill, id: 'c', buyerId: '' };
  const rows = [bill, other, { ...legacy, partyName: 'Demo East' }];
  assert.deepEqual(
    buyerPayments(rows, ' demo ', 'A').map((p) => p.sourceId),
    ['a'],
  );
  assert.throws(() => buyerPayments(rows, 'Demo'), /Ambiguous/);
  assert.throws(() => buyerPayments([...rows, legacy], 'Demo', 'A'), /Ambiguous/);
  assert.equal(buyerPayments([legacy], 'Demo', 'A').length, 1);
});

test('zero invoice net, deductions, no imaginary payments from legacy cheque details', () => {
  assert.equal(invoiceBalance({ ...bill, netAmt: '0.00' }).due, 0);
  assert.equal(invoiceBalance({ ...bill, netAmt: 0 }).due, 0);
  assert.deepEqual(invoiceBalance({ ...bill, chqAm: 20 }), { net: 990, due: 990, paid: 0, cleared: false });
  assert.equal(invoiceBalance({ ...bill, noOfDayRec: 'Settled' }).due, 0);
  assert.deepEqual(buyerPayments([], 'Demo'), []);
});

test('buyer, analytics and payment amounts agree after partial, final and reversal', () => {
  const full = { ...part, ...settle(part, { ...payment, amount: 739.75 }) };
  const reversed = { ...full, ...settle(full) };
  for (const row of [part, full, reversed]) {
    const b = invoiceBalance(row);
    const [line] = buyerPayments([row, bill], 'Demo', 'A');
    assert.equal(line.paid, b.paid);
    assert.equal(line.status === 'Cleared' ? 0 : line.amount, b.due);
    const { records } = buildArrivalDataset({
      cloudArrivals: [bill, row],
      localSheets: [],
      deletedSheetIds: new Set(),
      deletedArrivalIds: new Set(),
    });
    assert.equal(records.length, 1);
    const [r] = records;
    assert.equal(r.isCleared ? 0 : r.netAmount - (r.partialPaid ?? 0), b.due);
    assert.equal(b.net, b.paid + b.due);
  }
});

test('analytics separates same-name accounts and preserves different server invoices sharing a bill', () => {
  const { records } = buildArrivalDataset({
    localSheets: [],
    serverVerified: true,
    deletedArrivalIds: new Set(),
    deletedSheetIds: new Set(),
    cloudArrivals: [
      { ...bill, id: 'row-1' },
      { ...bill, id: 'row-2', buyerId: 'B' },
      { ...bill, id: 'row-3', buyerId: '' },
    ],
  });
  assert.equal(records.length, 3);
  assert.equal(new Set(records.map((r) => r.buyerName)).size, 3);
  assert.equal(
    records.reduce((s, r) => s + r.netAmount, 0),
    2970,
  );
});
