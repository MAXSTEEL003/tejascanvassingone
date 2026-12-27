import { buyerInvoices, invoiceBalance, money } from './invoiceBalance';
type Row = Record<string, any>;
const text = (v: unknown) => String(v ?? '').trim();
// Orders are commitments. Only delivered invoices contribute to the receivable.
export function buyerPayments(rows: Row[], buyer: string, buyerId?: string) {
  const lines = [];
  for (const r of buyerInvoices(rows, buyer, buyerId)) {
    const sourceId = text(r.id).replace(/^#/, '');
    const { cleared, net, paid, due } = invoiceBalance(r);
    const amount = cleared ? net : due;
    const elapsed = Date.now() - Date.parse(r.date);
    lines.push({
      id: text(r.billNo) || sourceId,
      sourceId,
      date: r.date || 'Historical',
      product: r.variety || r.brand || 'Rice',
      qty: money(r.qty),
      rate: money(r.rate),
      amount,
      paid,
      status: cleared ? 'Cleared' : 'Pending Settlement',
      type: 'Physical Cargo',
      daysOld: Number.isFinite(elapsed) ? Math.max(0, Math.floor(elapsed / 86400000)) : 0,
    });
  }
  return lines;
}
