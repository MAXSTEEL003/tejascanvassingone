type Row = Record<string, any>;
const clean = (v: unknown) => String(v ?? '').trim();
const key = (v: unknown) => clean(v).replace(/^#/, '').toLowerCase();
const aliases = (r: Row) => [r.id, r.subOrderId, r.supplierSubOrderNo, r.subOrderNo].map(key).filter(Boolean);

// A PO may have multiple deliveries. Never attribute the parent's latest bill
// to an individual line, or guess a link from the buyer and miller names.
export function resolveBrokerageBill(arrivals: Row[], order: Row, sub?: Row) {
  const line = sub ?? order;
  const po = key(order.id);
  const arrivalId = clean(line.arrivalId || line.arrivalEntryId);
  const bill = clean(line.actualSupplierBillNo || line.billNo);
  const unresolved = { billNo: 'Needs review', isVerifiedBill: false, matchingArrival: undefined };
  if (!po) return unresolved;
  const matches = new Map<string, Row>();
  for (const row of arrivals) {
    if (!row || key(row.mainPoNo || row.purchaseOrderNo) !== po) continue;
    const id = clean(row.id);
    if (arrivalId && arrivalId !== id) continue;
    const child = key(row.subOrderId);
    if (sub) {
      if (!child || !aliases(sub).includes(child)) continue;
      if ((order.originalOrders ?? []).filter((s: Row) => aliases(s).includes(child)).length !== 1)
        return unresolved;
    } else if (child && !aliases(order).includes(child)) continue;
    if (
      row.mainPoNo &&
      row.purchaseOrderNo &&
      key(row.purchaseOrderNo) !== po &&
      key(row.purchaseOrderNo) !== child
    )
      continue;
    if (!id || !clean(row.billNo)) return unresolved;
    const prior = matches.get(id);
    if (prior && key(prior.billNo) !== key(row.billNo)) return unresolved;
    if (!prior) matches.set(id, row);
  }
  const candidates = [...matches.values()];
  if (!candidates.length && !arrivalId && bill)
    return { billNo: bill, isVerifiedBill: false, matchingArrival: undefined };
  const exact = bill && !arrivalId ? candidates.filter((r) => key(r.billNo) === key(bill)) : candidates;
  if (exact.length !== 1) return unresolved;
  return { billNo: clean(exact[0].billNo), isVerifiedBill: true, matchingArrival: exact[0] };
}
