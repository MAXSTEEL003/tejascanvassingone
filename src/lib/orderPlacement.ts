import { collection, getDocsFromServer, doc, runTransaction, type Firestore } from 'firebase/firestore';
import { buildAutoLinkedLedgerEntriesForOrder } from '../utils/poLedgerLinkage';

type Row = Record<string, any>;
export const defined = (row: Row): Row => JSON.parse(JSON.stringify(row));
export function check(
  condition: unknown,
  message = 'Record changed or missing. Refresh before retrying.',
): asserts condition {
  if (!condition) throw new Error(message);
}

export class AlreadyPlacedError extends Error {}

// Historical POs lack a searchable array of request IDs. Check the server
// before placing, even if the dashboard has stale or filtered orders.
// Concurrent placements still serialize on the request documents below.
async function rejectPlacedSources(db: Firestore, lines: Row[]) {
  const normalize = (id: unknown) =>
    String(id ?? '')
      .trim()
      .replace(/^#/, '')
      .toLowerCase();
  const ids = new Set(lines.map((line) => normalize(line.id)));
  check(!ids.has('') && ids.size === lines.length);
  const existing = await getDocsFromServer(collection(db, 'placed_orders'));
  for (const po of existing.docs) {
    const originals = po.data().originalOrders ?? [];
    check(Array.isArray(originals));
    if (originals.some((line) => ids.has(normalize(line?.id)))) {
      throw new AlreadyPlacedError(
        `A selected request is already on PO ${po.id}. Review it before placing another order.`,
      );
    }
  }
}

// Convert approved requests exactly once. A concurrent placement retries against
// the converted source and cannot create a second PO or replace a ledger.
export async function placeGroup(db: Firestore, order: Row, sources?: Row[]) {
  const lines: Row[] = order.originalOrders;
  check(lines.length && new Set(lines.map((r) => r.id)).size === lines.length);
  await rejectPlacedSources(db, lines);
  const { newEntries, canonicalOrder } = buildAutoLinkedLedgerEntriesForOrder(order, []);
  check(
    order.id &&
      order.supplier?.trim() &&
      lines.every(
        (line, i) =>
          line.buyer?.trim() &&
          line.subOrderId &&
          line.subOrderId === canonicalOrder.originalOrders[i].subOrderId &&
          (!line.poNumber || line.poNumber === order.id),
      ),
    'Review the buyer, supplier and permanent sub-order references.',
  );
  check(!order.purchaseOrderNo || order.purchaseOrderNo === order.id);
  check(!order.poNumber || order.poNumber === order.id);
  check(
    Math.abs(Number(order.qty) - lines.reduce((sum, line) => sum + Number(line.qty), 0)) < 0.000001,
    'The grouped quantity does not match the selected lines.',
  );
  check(
    newEntries.length === 2 * lines.length && new Set(newEntries.map((r) => r.id)).size === newEntries.length,
  );
  await runTransaction(db, async (tx) => {
    const po = doc(db, 'placed_orders', order.id);
    const ledgerRefs = newEntries.map((r) => doc(db, 'ledgers', r.id));
    const empty = await Promise.all(
      [po, doc(db, 'placed_orders', '#' + order.id), ...ledgerRefs].map((ref) => tx.get(ref)),
    );
    check(
      empty.every((s) => !s.exists()),
      'PO or ledger reference already exists. Refresh before retrying.',
    );
    const requests = await Promise.all(lines.map((r) => tx.get(doc(db, 'procurement_requests', r.id))));
    requests.forEach((snap, i) => {
      const current = snap.data(),
        line = lines[i];
      check(
        current &&
          !current.convertedTo &&
          !current.isArchived &&
          ['Approved', 'Accepted', 'Awaiting Grouping'].includes(current.status),
      );
      check(!current.id || current.id === line.id);
      // Compare the original contact before adding a verified placement binding.
      const source = sources?.[i] ?? line;
      check(source.id === line.id);
      check((current.phone ?? '') === (source.phone ?? ''));
      check((current.whatsappRecipientBuyer ?? '') === (source.whatsappRecipientBuyer ?? ''));
      check(line.supplier === order.supplier && Number(line.qty) > 0 && Number(line.rate) > 0);
      for (const k of [
        'qty',
        'rate',
        'buyer',
        'buyerId',
        'userId',
        'supplier',
        'product',
        'buyerEmail',
        'deliveryLocationId',
        'loadingDays',
      ]) {
        if (k === 'qty' || k === 'rate')
          check(Number(current[k]) === Number(line[k]) && Number.isFinite(Number(line[k])));
        else if (current[k] != null || ['buyerId', 'userId', 'buyerEmail'].includes(k))
          check((current[k] ?? '') === (line[k] ?? ''));
      }
    });
    tx.set(po, defined(order));
    newEntries.forEach((entry, i) => tx.set(ledgerRefs[i], defined(entry)));
    requests.forEach((s) =>
      tx.update(s.ref, {
        status: 'Converted',
        isArchived: true,
        convertedTo: order.id,
        placedAt: order.placedAt,
      }),
    );
  });
  return newEntries;
}

// The browser counter is only a historical lower bound. Two devices can supply
// the same hint, so claim the number and write the request in one transaction.
// The save handler and an immediate approval can both request the same draft.
const allocations = new WeakMap<Firestore, Map<string, Promise<Row>>>();

export function createManualRequest(db: Firestore, draft: Row): Promise<Row> {
  const key = draft.id.startsWith('MO-DRAFT-') ? draft.id : null;
  // Legacy IDs are number hints, not unique draft identities.
  if (!key) return allocateManualNumber(db, draft);
  let pending = allocations.get(db);
  if (!pending) {
    pending = new Map();
    allocations.set(db, pending);
  }
  const active = pending.get(key);
  if (active) return active;
  // Serialize cooperating tabs. Firestore remains authoritative across devices
  // and on browsers without Web Locks.
  const allocate = () => allocateManualNumber(db, draft);
  const operation = typeof window !== 'undefined' && window.navigator?.locks
    ? window.navigator.locks.request('tejas-manual-request-sequence', allocate)
    : allocate();
  const request = operation.finally(() => pending.delete(key));
  pending.set(key, request);
  return request;
}

async function allocateManualNumber(db: Firestore, draft: Row): Promise<Row> {
  const receipt = draft.id.startsWith('MO-DRAFT-') ? doc(db, 'app_metadata', 'manual-' + draft.id) : null;
  const sequence = doc(db, 'app_metadata', 'manual_request_sequence');
  return runTransaction(db, async (tx) => {
    if (receipt) {
      const prior = (await tx.get(receipt)).data();
      if (prior) {
        const existing = (await tx.get(doc(db, 'procurement_requests', prior.id))).data();
        check(existing && existing.manualDraftId === draft.id);
        return existing;
      }
    }
    const last = Number((await tx.get(sequence)).data()?.last || 0);
    let next = Math.max(153, last + 1, Number(receipt ? draft.manualNumberHint : draft.id.slice(3)));
    check(Number.isSafeInteger(next));
    for (let n = 0; n < 32; n++, next++) {
      const id = 'MO-' + String(next).padStart(4, '0');
      const refs = ['procurement_requests', 'placed_orders'].flatMap((name) =>
        [id, '#' + id].map((k) => doc(db, name, k)),
      );
      const existing = await Promise.all(refs.map((ref) => tx.get(ref)));
      if (existing.some((s) => s.exists())) continue;
      const request = { ...draft, ...(receipt ? { manualDraftId: draft.id } : {}), id, orderNo: id, buyerRequestNo: id, subOrderNo: id, _isLocalDraft: false };
      if (receipt) tx.set(receipt, { id });
      tx.set(sequence, { last: next }, { merge: true });
      tx.set(refs[0], defined(request));
      return request;
    }
    throw new Error('No available request number');
  }, { maxAttempts: 8 });
}
