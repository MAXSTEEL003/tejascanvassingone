import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolveBrokerageBill } from '../src/lib/brokerageBill';
import { derivePaymentStatus } from '../src/lib/importPaymentStatus';
import { normalizeExcelData } from '../src/lib/analyticsEngine';
import { recalculateRowBusinessLogic } from '../src/utils/formulaEngine';

test('cheque details and elapsed days do not settle bills in imports, sheet formulas or analytics', () => {
  const cheque = { chqNo: '123', chqAm: 1000, bank: 'demo', chqDt: '2026-12-01' };
  for (const status of ['', 'Not Cleared', 'unpaid', '19 days', 'Partial']) {
    assert.notEqual(derivePaymentStatus({ ...cheque, noOfDayRec: status }).effectiveStatus, 'Cleared');
    assert.notEqual(
      recalculateRowBusinessLogic({ ...cheque, noOfDayRec: status }, 'chqNo').noOfDayRec,
      'Cleared',
    );
    const row = normalizeExcelData([
      { ...cheque, chequeAmount: 1000, netAmount: 1000, paymentReceivedDays: 20, paymentStatus: status },
    ])[0];
    assert.equal(row.paymentStatus, 'Pending');
  }
  assert.equal(derivePaymentStatus({ ...cheque, noOfDayRec: 'Paid' }).effectiveStatus, 'Cleared');
  assert.equal(normalizeExcelData([{ paymentStatus: 'Received' }])[0].paymentStatus, 'Cleared');
});
test('brokerage verifies only the exact PO, unique sub-order and arrival', () => {
  const sub = { id: 'line-1', buyer: 'Same', supplier: 'Mill', arrivalId: 'a' };
  const order = { id: 'PO-1', actualSupplierBillNo: 'other', originalOrders: [sub, { id: 'line-2' }] };
  const row = {
    purchaseOrderNo: '#po-1',
    subOrderId: sub.id,
    id: 'a',
    billNo: 'correct',
    partyName: 'Same',
    millerName: 'Mill',
  };
  const noise = [
    { ...row, id: 'b', billNo: 'other' },
    { ...row, subOrderId: 'line-2' },
    { ...row, purchaseOrderNo: 'PO-2' },
  ];
  assert.equal(resolveBrokerageBill(noise, order, sub).isVerifiedBill, false);
  assert.equal(resolveBrokerageBill([...noise, row, row], order, sub).billNo, 'correct');
  const ambiguous = { ...sub, arrivalId: '' };
  assert.equal(resolveBrokerageBill([...noise, row], order, ambiguous).isVerifiedBill, false);
  assert.equal(
    resolveBrokerageBill([row], { ...order, originalOrders: [sub, sub] }, sub).isVerifiedBill,
    false,
  );
  assert.equal(resolveBrokerageBill([row, { ...row, billNo: 'conflict' }], order, sub).isVerifiedBill, false);
});
test('arrival transaction discovery never issues an unfiltered collection read for arrivals', () => {
  const source = readFileSync('src/lib/arrivalTransactions.ts', 'utf8');
  assert.doesNotMatch(source, /getDocsFromServer\(\s*(?:collection\(db, 'arrival_entries'\)|arrivals)\s*\)/);
  assert.match(source, /where\(field, 'in'/);
});
