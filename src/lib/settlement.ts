type Row = Record<string, any>;
export type Payment = {
  amount: number;
  bank: string;
  date: string;
  refNo: string;
  method: string;
  shortage: number;
  discountAmount: number;
  discountPercent: number;
};
const keys = ['lh', 'cc', 'diffIn', 'tds', 'shortage'] as const;
export class SettlementError extends Error {}

const decimal = /^(?:\d+|\d{1,3}(?:,\d{2})*,\d{3})(?:\.\d+)?$/;

// Legacy invoices may omit amount. Multiply decimal strings exactly and round
// once to the nearest paise, including fractional delivery quantities.
export function legacyGrossPaise(row: Row) {
  const factors = [row.qty ?? row.quantity, row.rate];
  let product = 100n;
  let scale = 1n;
  for (const value of factors) {
    if (typeof value !== 'string' && typeof value !== 'number') return null;
    const raw = String(value).trim();
    if (raw.length > 64 || !decimal.test(raw)) return null;
    const [whole, fraction = ''] = raw.replace(/,/g, '').split('.');
    product *= BigInt(whole + fraction);
    scale *= 10n ** BigInt(fraction.length);
  }
  const result = Number((product + scale / 2n) / scale);
  return Number.isSafeInteger(result) ? result : null;
}

function paise(value: unknown) {
  const raw = String(value ?? '').trim();
  if (!raw) return 0;
  const amount = Number(raw.replace(/,/g, ''));
  const result = Math.round(amount * 100);
  if (!decimal.test(raw) || !Number.isSafeInteger(result) || Math.abs(amount * 100 - result) > 0.000001)
    throw new SettlementError('Enter valid non-negative amounts with at most two decimal places.');
  return result;
}

export function confirmed(row: Row) {
  return /^(cleared|paid|clear|settled)$/i.test(String(row.noOfDayRec || row.noOfDays || '').trim());
}

// Invoice net stays independent of receipts. Each payment is an additional instalment.
export function settle(row: Row, payment?: Payment, deductions?: Row) {
  const gross =
    row.amount == null || (typeof row.amount === 'string' && !row.amount.trim())
      ? legacyGrossPaise(row)
      : paise(row.amount);
  if (gross == null) throw new SettlementError('Review the missing invoice amount, quantity and rate.');
  const baseline = Object.fromEntries(keys.map((k) => [k, row[k] ?? '']));
  if (!String(row.amount ?? '').trim()) {
    baseline.lh = row.lh ?? row.lH ?? row.loadingCharges ?? '';
    baseline.cc = row.cc ?? row.cC ?? row.commission ?? '';
    baseline.diffIn = row.diffIn ?? row.difference ?? '';
  }
  const previous = paise(row.chqAm);
  const active = row.paymentBaseline;
  const revision = (row.paymentRevision ?? 0) + 1;
  const now = Date.now();
  if (!active && (previous || confirmed(row)))
    throw new SettlementError('Historical payment needs review. Original deductions are unavailable.');
  if (!payment && !active) throw new SettlementError('No recorded payment to reverse.');
  if (payment && confirmed(row)) throw new SettlementError('This bill is already settled.');
  if (active && active.gross !== gross)
    throw new SettlementError('Bill amount changed. Review payment history.');
  const original = active ?? {
    gross,
    deductions: baseline,
    netAmt: row.netAmt ?? null,
  };
  const fields = payment ? { ...baseline } : { ...original.deductions };
  if (payment) {
    if (
      !Number.isFinite(payment.discountPercent) ||
      payment.discountPercent < 0 ||
      payment.discountPercent > 100
    )
      throw new SettlementError('Discount percentage must be between 0 and 100.');
    const discount = paise(payment.discountAmount);
    const shortage = paise(payment.shortage);
    if (deductions) {
      for (const k of keys) if (deductions[k] != null) fields[k] = deductions[k];
    } else {
      fields.tds = (paise(row.tds) + discount) / 100;
      fields.shortage = (paise(row.shortage) + shortage) / 100;
    }
  }
  const sum = (values: Row) => keys.reduce((total, k) => total + paise(values[k]), 0);
  const baseNet =
    original.netAmt == null || original.netAmt === ''
      ? gross - sum(original.deductions)
      : paise(original.netAmt);
  const net = baseNet + sum(original.deductions) - sum(fields);
  const amount = payment ? paise(payment.amount) : 0;
  const paid = payment ? previous + amount : 0;
  if (!gross || net <= 0 || net > gross || sum(fields) > gross || (payment && (!amount || paid > net)))
    throw new SettlementError(
      'Check deductions and enter a positive payment within the outstanding balance.',
    );
  const cleared = paid === net;
  return {
    ...fields,
    netAmt: (net / 100).toFixed(2),
    outstanding: (net - paid) / 100,
    paymentBaseline: payment ? original : null,
    paymentHistory: [
      ...(row.paymentHistory ?? []),
      {
        revision,
        at: now,
        payment: payment ?? null,
        deductions: fields,
        amountPaid: paid / 100,
        outstanding: (net - paid) / 100,
      },
    ],
    noOfDayRec: cleared ? 'Cleared' : payment ? 'Partial' : 'Not Cleared',
    chqAm: paid ? paid / 100 : '',
    chqNo: payment?.refNo ?? '',
    chqDt: payment?.date ?? '',
    bank: payment?.bank ?? '',
    paymentRevision: revision,
    lastUpdated: now,
  };
}
