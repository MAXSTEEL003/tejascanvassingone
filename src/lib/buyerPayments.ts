import { confirmed } from './settlement';
type Row = Record<string, any>;
const text = (v: unknown) => String(v ?? '').trim();
const name = (v: unknown) => text(v).toUpperCase();

// Orders are commitments. Only delivered invoices contribute to the receivable.
export function buyerPayments(rows: Row[], buyer: string, buyerId?: string) {
  const byId = new Map<string, Row>();
  for (const r of rows) {
    if (!r?.id || String(r.id).startsWith('row-empty-')) continue;
    const id = text(r.id).replace(/^#/, '');
    const prior = byId.get(id);
    if (
      !prior ||
      Number(r.paymentRevision || 0) > Number(prior.paymentRevision || 0) ||
      (Number(r.paymentRevision || 0) === Number(prior.paymentRevision || 0) &&
        Number(r.lastUpdated || 0) >= Number(prior.lastUpdated || 0))
    )
      byId.set(id, r);
  }
  const money = (v: unknown) => Number(text(v).replace(/,/g, '')) || 0;
  const lines = [];
  for (const [sourceId, r] of byId) {
    if (!name(buyer) || name(r.partyName || r.buyer) !== name(buyer)) continue;
    if (buyerId && r.buyerId && text(r.buyerId) !== text(buyerId)) continue;
    const cleared = confirmed(r);
    const net = money(r.netAmt) || money(r.amount) || money(r.qty) * money(r.rate);
    const amount = !cleared && r.paymentBaseline && r.outstanding != null ? money(r.outstanding) : net;
    const paid = cleared ? net : r.paymentBaseline ? money(r.chqAm) : 0;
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
