import { collection, doc, getDocsFromServer, runTransaction, type Firestore } from 'firebase/firestore';
import { buildDeterministicLedgerDocId } from '../utils/poLedgerLinkage';
import { applySubOrderArrivalRevert, resolveUniqueSubOrderIndex } from '../utils/arrivalOrderMerge';

type Row = Record<string, any>;
const text = (value: unknown) => String(value ?? '').trim();
export const canonical = (value: unknown) => text(value).replace(/^#/, '');
const po = (r: Row) => canonical(r.mainPoNo || r.purchaseOrderNo);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
function requireMatch(ok: unknown): asserts ok {
  if (!ok)
    throw new Error(
      'Missing, ambiguous or changed record. Refresh and verify the arrival, sheet and PO before retrying.',
    );
}
function key(value: unknown) {
  const id = canonical(value);
  requireMatch(id && !id.includes('/') && !id.startsWith('row-empty-'));
  return id;
}

// Never fall through to a bill, buyer or supplier when an order cannot be identified.
export function linkedOrder(row: Row, orders: Row[]) {
  if (!po(row)) return undefined;
  const matches = orders.filter((o) => o && same(canonical(o.id), po(row)));
  return matches.length === 1 ? matches[0] : undefined;
}

export function uniqueArrival(sheets: Row[], selected: Row) {
  const id = key(selected.id);
  const matches = sheets.flatMap((s) =>
    s.data.filter((r: Row) => r && canonical(r.id) === id).map((r: Row) => ({ ...r, sheetId: s.id })),
  );
  requireMatch(matches.length === 1 && matches[0].sheetId === selected.sheetId);
  verifyRow(selected, matches[0]);
  return matches[0];
}

function verifyRow(expected: Row, current: Row) {
  requireMatch(!current.id || canonical(current.id) === canonical(expected.id));
  if (expected.lastUpdated && current.lastUpdated)
    requireMatch(text(expected.lastUpdated) === text(current.lastUpdated));
  requireMatch(!current.sheetId || current.sheetId === expected.sheetId);
  for (const field of [
    'purchaseOrderNo',
    'mainPoNo',
    'subOrderId',
    'partyName',
    'billNo',
    'amount',
    'chqAm',
    'chqNo',
    'chqDt',
    'bank',
    'noOfDayRec',
    'tds',
    'shortage',
    'cc',
    'lh',
    'diffIn',
  ]) {
    requireMatch(text(expected[field]) === text(current[field]));
  }
  requireMatch((expected.paymentRevision ?? 0) === (current.paymentRevision ?? 0));
}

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
type Action =
  | { kind: 'delete'; sheetId?: string }
  | {
      kind: 'pay' | 'reverse';
      order?: Row;
      payment?: Payment;
      deductions?: { lh?: number; cc?: number; diffIn?: number; tds?: number; shortage?: number };
      days: (r: Row) => number | string;
    };

export async function commitArrivals(db: Firestore, rows: Row[], action: Action) {
  const deleting = action.kind === 'delete';
  const sheet = deleting && action.sheetId ? key(action.sheetId) : '';
  requireMatch(sheet || rows.length === 1);
  const ids = new Set(rows.map((r) => key(r.id)));
  requireMatch(ids.size === rows.length);
  const orderIds = new Map<string, string>();
  for (const r of rows) {
    if (r.subOrderId) requireMatch(po(r));
    if (r.mainPoNo && r.purchaseOrderNo)
      requireMatch(
        same(canonical(r.mainPoNo), canonical(r.purchaseOrderNo)) ||
          canonical(r.purchaseOrderNo) === canonical(r.subOrderId),
      );
  }
  // Resolve mixed-case historical PO references against real document IDs.
  if (rows.some((r) => po(r))) {
    const orders = deleting
      ? (await getDocsFromServer(collection(db, 'placed_orders'))).docs.map((d) => ({ id: d.id }))
      : action.order
        ? [action.order]
        : [];
    for (const row of rows.filter((r) => po(r))) {
      const order = linkedOrder(row, orders);
      requireMatch(order);
      orderIds.set(po(row), key(order.id));
    }
  }
  const peers =
    sheet || orderIds.size ? (await getDocsFromServer(collection(db, 'arrival_entries'))).docs : [];
  if (sheet) {
    requireMatch(rows.every((r) => r.sheetId === sheet));
    requireMatch(peers.every((d) => d.data().sheetId !== sheet || ids.has(d.id)));
  }
  return runTransaction(db, async (tx) => {
    const orders = new Map<string, Row>();
    const patches = new Map<string, Row>();
    const updates = new Map<string, Row | null>();
    const ledgers = new Set<string>();
    const registry = new Map<string, Row | null>();
    // Complete every read before issuing any write, including all rows of a sheet.
    const read = async (name: string, id: string) => {
      const snap = await tx.get(doc(db, name, id));
      requireMatch(snap.exists() && !(await tx.get(doc(db, name, '#' + id))).exists());
      requireMatch(!snap.data().id || canonical(snap.data().id) === id);
      return snap.data();
    };
    if (sheet) await read('arrival_sheets', sheet);
    for (const selected of rows) {
      const id = key(selected.id);
      const row = await read('arrival_entries', id);
      verifyRow(selected, row);
      if (sheet) requireMatch(row.sheetId === sheet);
      if (deleting && (/^(cleared|paid|clear)$/i.test(text(row.noOfDayRec)) || Number(row.chqAm) > 0)) {
        throw new Error('Reverse the payment before deleting the arrival.');
      }
      const orderId = orderIds.get(po(row));
      const payment = !deleting ? action.payment : undefined;
      if (!deleting) {
        requireMatch(
          action.kind === 'pay' ? payment && Number.isFinite(payment.amount) && payment.amount > 0 : !payment,
        );
      }
      if (orderId) {
        const order = orders.get(orderId) ?? (await read('placed_orders', orderId));
        const grouped = !!order.originalOrders?.length;
        const sub = text(row.subOrderId);
        const index = grouped && sub ? resolveUniqueSubOrderIndex(order.originalOrders, sub).index : -1;
        requireMatch(!grouped || index >= 0);
        if (!grouped && sub)
          requireMatch(
            [order.id, order.subOrderId, order.supplierSubOrderNo, order.subOrderNo].includes(sub),
          );
        const target = grouped ? order.originalOrders[index] : order;
        const bill = text(target.actualSupplierBillNo || target.billNo);
        const sibling = peers.some((d) => {
          if (ids.has(d.id) || !same(po(d.data()), po(row))) return false;
          if (!grouped) return true;
          const other = text(d.data().subOrderId);
          const otherIndex = other ? resolveUniqueSubOrderIndex(order.originalOrders, other).index : -1;
          return otherIndex < 0 || otherIndex === index;
        });
        let patch: Row = {};
        if (deleting) {
          if (!sibling && (!bill || same(bill, text(row.billNo)))) {
            const result = applySubOrderArrivalRevert(order, { subOrderId: sub, billNo: row.billNo });
            requireMatch(!result.shouldAbort && result.updateFields);
            patch = result.updateFields;
            const ledgerSub = text(target.subOrderId || (grouped ? sub : orderId));
            const ledgerId = buildDeterministicLedgerDocId('Buyer', orderId, ledgerSub);
            const ledger = (await tx.get(doc(db, 'ledgers', ledgerId))).data();
            if (ledger && ledger.status === 'Arrived') {
              requireMatch(
                ledger.partyType === 'Buyer' && same(po(ledger), orderId) && ledger.subOrderId === ledgerSub,
              );
              ledgers.add(ledgerId);
            }
          }
        } else {
          requireMatch(!bill || same(bill, text(row.billNo)));
          const originals = action.order?.originalOrders ?? [];
          const original = grouped
            ? originals[resolveUniqueSubOrderIndex(originals, sub).index]
            : action.order;
          requireMatch(
            original &&
              original.paymentStatus === target.paymentStatus &&
              (original.paymentRevision ?? 0) === (target.paymentRevision ?? 0),
          );
          // A partial shipment cannot settle an entire PO or another delivery.
          if (!sibling) {
            const fields = {
              paymentStatus: payment ? 'Received' : 'Awaiting Settlement',
              paymentDetails: payment ?? null,
              paymentRevision: (target.paymentRevision ?? 0) + 1,
            };
            patch = grouped
              ? {
                  originalOrders: order.originalOrders.map((s: Row, i: number) =>
                    i === index ? { ...s, ...fields } : s,
                  ),
                }
              : fields;
          }
        }
        orders.set(orderId, { ...order, ...patch, id: orderId });
        if (Object.keys(patch).length) patches.set(orderId, { ...patches.get(orderId), ...patch });
      }
      if (deleting) {
        updates.set(id, null);
        continue;
      }
      const number = (x: unknown) => parseFloat(String(x)) || 0;
      const {
        lh = number(row.lh),
        cc = number(row.cc),
        diffIn = number(row.diffIn),
      } = action.deductions ?? {};
      const tds = action.deductions?.tds ?? (payment?.discountAmount || number(row.tds));
      const shortage = action.deductions?.shortage ?? payment?.shortage ?? number(row.shortage);
      requireMatch([lh, cc, diffIn, tds, shortage].every(Number.isFinite));
      const patch: Row = {
        noOfDayRec: payment ? 'Cleared' : 'Not Cleared',
        chqAm: payment?.amount ?? '',
        chqNo: payment?.refNo ?? '',
        chqDt: payment?.date ?? '',
        bank: payment?.bank ?? '',
        lh,
        cc,
        diffIn,
        shortage,
        tds,
        lastUpdated: Date.now(),
        paymentRevision: (row.paymentRevision ?? 0) + 1,
        netAmt: (number(row.amount) - lh - cc - tds - shortage - diffIn - (payment?.amount ?? 0)).toFixed(2),
      };
      patch.noOfDays = action.days({ ...row, ...patch });
      updates.set(id, patch);
      const sheetId = selected.sheetId || 'def';
      const registryId = key('patti-arr-' + sheetId + '-' + id);
      const prior = (await tx.get(doc(db, 'patti_cleared_registry', registryId))).data();
      requireMatch(!prior || (prior.sourceId === id && (!prior.sheetId || prior.sheetId === sheetId)));
      registry.set(
        registryId,
        payment
          ? {
              ...prior,
              reversed: false,
              id: registryId,
              sourceId: id,
              sourceType: 'arrival_entry',
              sheetId,
              clearedDate: payment.date,
              clearedAt: Date.now(),
              exportStatus: prior?.exportStatus || 'pending',
              exportCount: prior?.exportCount || 0,
              millerName: row.millerName || '',
              partyName: row.partyName || '',
              rawBillNo: row.billNo || '',
              chqAm: payment.amount,
              chqNo: payment.refNo,
              chqDt: payment.date,
              bank: payment.bank,
            }
          : prior
            ? { ...prior, reversed: true }
            : null,
      );
    }
    for (const id of ledgers) tx.update(doc(db, 'ledgers', id), { status: 'Placed' });
    for (const [id, patch] of patches) tx.update(doc(db, 'placed_orders', id), patch);
    for (const [id, patch] of updates) {
      const ref = doc(db, 'arrival_entries', id);
      if (patch) tx.update(ref, patch);
      else tx.delete(ref);
    }
    for (const [id, item] of registry) if (item) tx.set(doc(db, 'patti_cleared_registry', id), item);
    if (sheet) tx.delete(doc(db, 'arrival_sheets', sheet));
    return { updates, orders, registry, ledgers };
  });
}

type Changes = Awaited<ReturnType<typeof commitArrivals>>;
export function changedRows<T extends Row>(rows: T[], changes: Changes): T[] {
  return rows.flatMap((r) => {
    const patch = changes.updates.get(canonical(r?.id));
    return patch === null ? [] : patch ? [{ ...r, ...patch }] : [r];
  });
}

// Patch the latest cache, never replace it with a component's pre-transaction snapshot.
export function cacheCommitted(changes: Changes, removedSheet?: string) {
  const patch = (name: string, transform: (items: any) => any) => {
    const raw = localStorage.getItem(name);
    if (raw) localStorage.setItem(name, JSON.stringify(transform(JSON.parse(raw))));
  };
  for (const name of ['arrival_entry_sheets_v4', 'arrival_sheets']) {
    patch(name, (sheets) =>
      sheets
        .filter((s: Row) => !removedSheet || s.id !== removedSheet)
        .map((s: Row) => ({ ...s, data: changedRows(s.data, changes) })),
    );
  }
  patch('arrival_entry_data_v4', (rows) => changedRows(rows, changes));
  if (changes.ledgers.size)
    patch('ledgers', (rows) =>
      rows.map((r: Row) => (changes.ledgers.has(r.id) ? { ...r, status: 'Placed' } : r)),
    );
  patch('placed_orders', (orders) => orders.map((o: Row) => changes.orders.get(canonical(o.id)) ?? o));
  if (changes.registry.size) {
    const name = 'patti_cleared_registry_v1';
    const registry = JSON.parse(localStorage.getItem(name) || '{}');
    for (const [id, item] of changes.registry) {
      if (item && !item.reversed) registry[id] = item;
      else delete registry[id];
    }
    localStorage.setItem(name, JSON.stringify(registry));
    window.dispatchEvent(new Event('patti-registry-updated'));
  }
}
