import { markMembership, membershipKeys } from './arrivalWrites';
import { getDocFromServer, serverTimestamp } from 'firebase/firestore';
import { confirmed, settle, type Payment } from './settlement';
import {
  collection,
  doc,
  getDocsFromServer,
  query,
  where,
  runTransaction,
  type Firestore,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import {
  buildAutoLinkedLedgerEntriesForOrder,
  buildDeterministicLedgerDocId,
} from '../utils/poLedgerLinkage';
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
  // Without an explicit total, the operands are part of the reviewed invoice.
  if (!text(current.amount)) {
    for (const field of ['qty', 'quantity', 'rate', 'netAmt', 'lH', 'loadingCharges', 'cC', 'commission', 'difference']) {
      requireMatch(text(expected[field]) === text(current[field]));
    }
  }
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

export type { Payment } from './settlement';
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
  // Query both legacy and current PO columns. A sheet deletion also needs
  // the complete membership of that sheet, including arrivals without a PO.
  const arrivals = collection(db, 'arrival_entries');
  const peers = new Map<string, QueryDocumentSnapshot>();
  const tokens = await Promise.all(
    [...new Set([...rows, ...(sheet ? [{ sheetId: sheet }] : [])].flatMap(membershipKeys))].map((id) =>
      getDocFromServer(doc(db, 'arrival_membership', id)),
    ),
  );
  const aliases = new Set<string>();
  for (const [stored, id] of orderIds) {
    let variants = ['', '#'];
    for (const char of id) {
      if (variants.length >= 32) {
        for (const prefix of variants)
          for (const field of ['purchaseOrderNo', 'mainPoNo']) {
            const page = await getDocsFromServer(
              query(arrivals, where(field, '>=', prefix), where(field, '<=', prefix + '\uf8ff')),
            );
            for (const d of page.docs) if (same(po(d.data()), id)) peers.set(d.id, d);
          }
        break;
      }
      variants = [...new Set(variants.flatMap((v) => [v + char.toUpperCase(), v + char.toLowerCase()]))];
    }
    for (const value of [stored, id, ...variants]) {
      aliases.add(value);
      aliases.add('#' + value);
    }
  }
  for (const row of rows) {
    if (po(row)) aliases.add(String(row.mainPoNo || row.purchaseOrderNo));
  }
  const values = [...aliases];
  for (let start = 0; start < values.length; start += 30) {
    const pages = await Promise.all(
      ['purchaseOrderNo', 'mainPoNo'].map((field) =>
        getDocsFromServer(query(arrivals, where(field, 'in', values.slice(start, start + 30)))),
      ),
    );
    for (const page of pages) for (const d of page.docs) peers.set(d.id, d);
  }
  if (sheet) {
    requireMatch(rows.every((r) => r.sheetId === sheet));
    const members = await getDocsFromServer(query(arrivals, where('sheetId', '==', sheet)));
    requireMatch(members.docs.every((d) => ids.has(d.id)));
  }
  const ledgerRefs = new Map<string, string[]>();
  if (deleting) {
    for (const orderId of new Set(orderIds.values())) {
      const docs = await getDocsFromServer(
        query(collection(db, 'ledgers'), where('purchaseOrderNo', '==', orderId)),
      );
      ledgerRefs.set(
        orderId,
        docs.docs.map((d) => d.id),
      );
    }
  }
  return runTransaction(db, async (tx) => {
    for (const token of tokens)
      requireMatch((await tx.get(token.ref)).data()?.version === token.data()?.version);
    const archive = new Map<string, Row>();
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
    const sheetRecord = sheet ? await read('arrival_sheets', sheet) : null;
    for (const selected of rows) {
      const id = key(selected.id);
      const row = await read('arrival_entries', id);
      verifyRow(selected, row);
      if (deleting) archive.set(id, row);
      if (sheet) requireMatch(row.sheetId === sheet);
      if (
        deleting &&
        (confirmed(row) || row.paymentBaseline || Number(text(row.chqAm).replace(/,/g, '')) > 0)
      ) {
        throw new Error('Reverse the payment before deleting the arrival.');
      }
      const orderId = orderIds.get(po(row));
      const payment = !deleting ? action.payment : undefined;
      if (!deleting) {
        requireMatch(
          action.kind === 'pay' ? payment && Number.isFinite(payment.amount) && payment.amount > 0 : !payment,
        );
      }
      const receipt: Row | undefined = deleting ? undefined : settle(row, payment, action.deductions);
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
        // Read sibling balances inside the transaction so concurrent payments retry.
        const siblings: Row[] = [];
        for (const knownId of Object.keys(target.arrivalPayments ?? {}))
          requireMatch(ids.has(knownId) || peers.has(knownId));
        for (const d of peers.values()) {
          if (ids.has(d.id) || !same(po(d.data()), po(row))) continue;
          const other = await read('arrival_entries', d.id);
          requireMatch(same(po(other), po(row)));
          if (grouped) {
            const otherIndex = resolveUniqueSubOrderIndex(order.originalOrders, text(other.subOrderId)).index;
            requireMatch(otherIndex >= 0);
            if (otherIndex !== index) continue;
          }
          siblings.push({ ...other, id: d.id });
        }
        let patch: Row = {};
        if (deleting) {
          if (!siblings.length) {
            const result = applySubOrderArrivalRevert(order, { subOrderId: sub, billNo: row.billNo });
            requireMatch(!result.shouldAbort && result.updateFields);
            patch = result.updateFields;
            if (target.arrivalPayments) {
              const reset = {
                arrivalPayments: {},
                paymentDetails: null,
                paymentStatus: 'Awaiting Settlement',
                paymentRevision: (target.paymentRevision ?? 0) + 1,
              };
              if (grouped) Object.assign(patch.originalOrders[index], reset);
              else Object.assign(patch, reset);
            }
          } else if (target.arrivedQty != null || siblings.some((s) => s.qty != null)) {
            const arrivedQty = siblings.reduce((sum, s) => sum + Number(s.qty), 0);
            requireMatch(siblings.every((s) => Number(s.qty) > 0) && Number.isFinite(arrivedQty));
            const billNo = siblings.at(-1)?.billNo || '';
            const partial = {
              arrivedQty,
              billNo,
              lh: siblings.reduce((sum, s) => sum + Number(s.lh || 0), 0),
              actualSupplierBillNo: billNo,
              status: 'Partial Arrival',
              isArrived: false,
              progress: Math.max(
                50,
                Math.min(99, Math.round((100 * arrivedQty) / (Number(target.qty) || arrivedQty))),
              ),
            };
            patch = grouped
              ? {
                  status: 'Partial Arrival',
                  isArrived: false,
                  progress: 50,
                  originalOrders: order.originalOrders.map((s: Row, i: number) =>
                    i === index ? { ...s, ...partial } : s,
                  ),
                }
              : partial;
          }
          // Split deliveries may use a pending ledger ID instead of the original PO ID.
          const { canonicalOrder } = buildAutoLinkedLedgerEntriesForOrder({ ...order, id: orderId }, []);
          const ledgerSub = grouped
            ? canonicalOrder.originalOrders[index].subOrderId
            : canonicalOrder.subOrderId || orderId;
          const candidates = new Set(ledgerRefs.get(orderId));
          for (const side of ['Buyer', 'Supplier'] as const) {
            candidates.add(buildDeterministicLedgerDocId(side, orderId, ledgerSub));
          }
          const sides = new Set<string>();
          for (const ledgerId of candidates) {
            const ledger = (await tx.get(doc(db, 'ledgers', ledgerId))).data();
            if (!ledger || ledger.status !== 'Arrived') continue;
            const side = ledger.partyType;
            const exact = ledger.arrivalId === id;
            const deterministic = ledgerId === buildDeterministicLedgerDocId(side, orderId, ledgerSub);
            const matchesSub =
              ledger.subOrderId === ledgerSub ||
              (sub && ledger.subOrderId === sub) ||
              (!grouped && !ledger.subOrderId);
            if (ledger.arrivalId && !exact) continue;
            if (!exact && (siblings.length || (!matchesSub && !deterministic))) continue;
            requireMatch(matchesSub && same(po(ledger), orderId) && ['Buyer', 'Supplier'].includes(side));
            requireMatch(!sides.has(side));
            sides.add(side);
            ledgers.add(ledgerId);
          }
          requireMatch(!sides.size || sides.size === 2);
        } else {
          requireMatch(
            !bill ||
              same(bill, text(row.billNo)) ||
              siblings.length ||
              Object.values(target.supplierBillNos ?? {}).some((b) => same(text(b), text(row.billNo))) ||
              target.arrivalPayments?.[id],
          );
          const originals = action.order?.originalOrders ?? [];
          const original = grouped
            ? originals[resolveUniqueSubOrderIndex(originals, sub).index]
            : action.order;
          requireMatch(
            original &&
              original.paymentStatus === target.paymentStatus &&
              (original.paymentRevision ?? 0) === (target.paymentRevision ?? 0),
          );
        }
        if (receipt || (siblings.length && target.arrivalPayments)) {
          const deliveries = [...siblings, ...(receipt ? [{ ...row, ...receipt, id }] : [])];
          const received = !deleting && target.status !== 'Partial Arrival' && deliveries.every(confirmed);
          const paid = deliveries.reduce((sum, d) => sum + Math.round(Number(d.chqAm || 0) * 100), 0);
          requireMatch(Number.isSafeInteger(paid) && paid >= 0);
          const fields = {
            paymentStatus: received ? 'Received' : 'Awaiting Settlement',
            paymentDetails: received
              ? payment && !siblings.length
                ? { ...payment, amount: paid / 100 }
                : { amount: paid / 100 }
              : null,
            arrivalPayments: Object.fromEntries(
              deliveries.map((d) => [
                d.id,
                {
                  billNo: text(d.billNo),
                  paid: Number(d.chqAm || 0),
                  cleared: confirmed(d),
                },
              ]),
            ),
            paymentRevision: (target.paymentRevision ?? 0) + 1,
          };
          patch = grouped
            ? {
                ...patch,
                originalOrders: (patch.originalOrders || order.originalOrders).map((s: Row, i: number) =>
                  i === index ? { ...s, ...fields } : s,
                ),
              }
            : { ...patch, ...fields };
        }
        orders.set(orderId, { ...order, ...patch, id: orderId });
        if (Object.keys(patch).length) patches.set(orderId, { ...patches.get(orderId), ...patch });
      }
      if (deleting) {
        updates.set(id, null);
        continue;
      }
      requireMatch(receipt);
      const patch = receipt;
      patch.noOfDays = action.days({ ...row, ...patch, noOfDays: '' });
      updates.set(id, patch);
      const sheetId = selected.sheetId || 'def';
      const registryId = key('patti-arr-' + sheetId + '-' + id);
      const prior = (await tx.get(doc(db, 'patti_cleared_registry', registryId))).data();
      requireMatch(!prior || (prior.sourceId === id && (!prior.sheetId || prior.sheetId === sheetId)));
      registry.set(
        registryId,
        payment && confirmed(patch)
          ? {
              ...prior,
              reversed: false,
              id: registryId,
              sourceId: id,
              sourceType: 'arrival_entry',
              sheetId,
              clearedDate: payment.date,
              clearedAt: Date.now(),
              exportStatus: 'pending',
              exportCount: prior?.exportCount || 0,
              millerName: row.millerName || '',
              partyName: row.partyName || '',
              rawBillNo: row.billNo || '',
              chqAm: patch.chqAm,
              chqNo: payment.refNo,
              chqDt: payment.date,
              bank: payment.bank,
            }
          : prior
            ? { ...prior, reversed: true }
            : null,
      );
    }
    for (const [sourceId, record] of archive)
      tx.set(doc(collection(db, 'financial_archive')), {
        kind: 'arrival_entries',
        sourceId,
        record,
        archivedAt: serverTimestamp(),
      });
    markMembership(db, tx, [...archive.values()]);
    for (const [purchaseOrderNo, order] of orders) {
      const closed = order.originalOrders?.length
        ? order.originalOrders.every((s: Row) => s.paymentStatus === 'Received')
        : order.paymentStatus === 'Received';
      const closedLines = (order.originalOrders || [])
        .filter((s: Row) => s.paymentStatus === 'Received')
        .flatMap((s: Row) => [s.id, s.subOrderId, s.subOrderNo, s.supplierSubOrderNo])
        .filter(Boolean)
        .map((id: string) => canonical(id).toUpperCase());
      tx.set(
        doc(db, 'arrival_membership', membershipKeys({ purchaseOrderNo })[0]),
        { closed, closedLines, version: crypto.randomUUID() },
        { merge: true },
      );
    }
    if (sheet)
      tx.set(doc(db, 'arrival_membership', membershipKeys({ sheetId: sheet })[0]), {
        archived: true,
        version: crypto.randomUUID(),
      });
    for (const id of ledgers) tx.update(doc(db, 'ledgers', id), { status: 'Placed' });
    for (const [id, patch] of patches) tx.update(doc(db, 'placed_orders', id), patch);
    for (const [id, patch] of updates) {
      const ref = doc(db, 'arrival_entries', id);
      if (patch) tx.update(ref, patch);
      else tx.delete(ref);
    }
    for (const [id, item] of registry) if (item) tx.set(doc(db, 'patti_cleared_registry', id), item);
    if (sheet) {
      tx.set(doc(collection(db, 'financial_archive')), {
        kind: 'arrival_sheets',
        sourceId: sheet,
        record: sheetRecord,
        archivedAt: serverTimestamp(),
      });
      tx.delete(doc(db, 'arrival_sheets', sheet));
    }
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
  if (changes.ledgers.size) window.dispatchEvent(new Event('ledgers-updated'));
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
