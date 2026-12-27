import { confirmed } from './settlement';

type Row = Record<string, any>;
const text = (v: unknown) => String(v ?? '').trim();
export const partyKey = (v: unknown) => text(v).replace(/\s+/g, ' ').toUpperCase();
export const money = (v: unknown) => {
  const n = Number(text(v).replace(/,/g, ''));
  return Number.isFinite(n) ? n : 0;
};
const cents = (v: unknown) => Math.round(money(v) * 100);

// This is a projection only. Never rewrite an invoice while reading it.
export function invoiceBalance(row: Row) {
  const gross = text(row.amount)
    ? cents(row.amount)
    : cents(money(row.qty ?? row.quantity) * money(row.rate));
  const deductions = [
    row.lh ?? row.lH ?? row.loadingCharges,
    row.cc ?? row.cC ?? row.commission,
    row.diffIn ?? row.difference,
    row.tds,
    row.shortage,
  ].reduce((sum, v) => sum + cents(v), 0);
  const net = Math.max(0, text(row.netAmt) ? cents(row.netAmt) : gross - deductions);
  const cleared = confirmed(row);
  // Unconfirmed legacy cheque details are not proof of collection.
  const due = cleared
    ? 0
    : !row.paymentBaseline
      ? net
      : Math.max(0, Math.min(net, text(row.outstanding) ? cents(row.outstanding) : net - cents(row.chqAm)));
  return { net: net / 100, paid: (net - due) / 100, due: due / 100, cleared };
}

export function newerInvoice(candidate: Row, current: Row) {
  const revision = money(candidate.paymentRevision) - money(current.paymentRevision);
  const stamp = (v: any) => v?.toMillis?.() ?? (money(v) || (typeof v === 'string' ? Date.parse(v) || 0 : 0));
  return revision ? revision > 0 : stamp(candidate.lastUpdated) >= stamp(current.lastUpdated);
}

// Merge only copies of the same document. A bill can cover multiple distinct arrivals.
export function invoiceRows<T extends Row>(rows: T[]): T[] {
  const selected = new Map<string, T>();
  const unkeyed: T[] = [];
  for (const row of rows) {
    if (!row) continue;
    const id = text(row.id).replace(/^#/, '');
    if (id.startsWith('row-empty-')) continue;
    if (!id) {
      unkeyed.push(row);
      continue;
    }
    const prior = selected.get(id);
    if (!prior || newerInvoice(row, prior)) selected.set(id, row);
  }
  return [...selected.values(), ...unkeyed];
}

export function buyerInvoices(rows: Row[], buyer: string, buyerId?: string) {
  const key = partyKey(buyer);
  const id = text(buyerId);
  const matches = invoiceRows(rows).filter((r) => r.id && key && partyKey(r.partyName || r.buyer) === key);
  const ids = new Set(matches.map((r) => text(r.buyerId)).filter(Boolean));
  if (
    (!id && ids.size > 1) ||
    (matches.some((r) => !text(r.buyerId)) && (ids.size > 1 || (id && ids.size && !ids.has(id))))
  ) {
    throw new Error('Ambiguous buyer identity. Review arrival links.');
  }
  return matches.filter((r) => !id || !text(r.buyerId) || text(r.buyerId) === id);
}
