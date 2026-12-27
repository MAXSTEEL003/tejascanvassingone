import { doc, runTransaction, type Firestore } from 'firebase/firestore';
import { check, defined } from './orderPlacement';

type Row = Record<string, any>;

// A redirect records a destination. Only receipt of cargo can create a receivable.
// Never reassign original buyer ownership or copy local ledgers back to Firestore.
export function recordRedirect(db: Firestore, expected: Row, event: Row) {
  const id = expected.id;
  check(
    id &&
      event.orderId === id &&
      event.id &&
      event.shopName?.trim() &&
      Number.isFinite(event.qtls) &&
      event.qtls > 0 &&
      Number.isFinite(event.rate) &&
      event.rate > 0,
  );
  const po = doc(db, 'placed_orders', id);
  const log = doc(db, 'lifting_entries', event.id);
  return runTransaction(db, async (tx) => {
    const current = (await tx.get(po)).data();
    check(
      current && !current.isDeleted && !/cancel|reject|deleted|^arrived$|^settled$/i.test(current.status),
    );
    check(!(await tx.get(log)).exists() && !(await tx.get(doc(db, 'placed_orders', '#' + id))).exists());
    check((current.liftingRecords?.length ?? 0) === (expected.liftingRecords?.length ?? 0));
    const grouped = !!current.originalOrders?.length;
    const lines: Row[] = grouped ? current.originalOrders : [current];
    const shown: Row[] = expected.originalOrders?.length ? expected.originalOrders : [expected];
    const selected = event.scope === 'whole' ? lines.map((r) => r.id) : event.selectedSubOrderIds;
    check(selected.length && new Set(selected).size === selected.length && lines.length === shown.length);
    const picked = lines.filter((r) => selected.includes(r.id));
    check(picked.length === selected.length && new Set(lines.map((r) => r.id)).size === lines.length);
    const destination = { redirectedTo: event.shopName, liftingBillNo: event.newBillNo, isLifted: true };
    const updated = lines.map((line, index) => {
      check(line.id && line.id === shown[index].id);
      if (!selected.includes(line.id)) return line;
      check(
        !line.isArrived && !Number(line.arrivedQty) && !/arrived|partial|settled|cancel/i.test(line.status),
      );
      for (const field of ['buyer', 'buyerId', 'supplier', 'qty', 'rate', 'redirectedTo'])
        check(line[field] === shown[index][field]);
      return { ...line, ...destination };
    });
    const record = defined({
      ...event,
      selectedSubOrderIds: selected,
      selectedSubOrders: grouped ? picked : [],
    });
    const patch = {
      liftingRecords: [record, ...(current.liftingRecords ?? [])],
      lastLiftedAt: event.timestamp,
      ...(grouped ? { originalOrders: updated } : destination),
      ...(picked.length === lines.length
        ? { currentShop: event.shopName, redirectedShop: event.shopName }
        : {}),
    };
    tx.set(log, record);
    tx.update(po, patch);
    return { order: { ...current, ...patch, id }, record };
  });
}
