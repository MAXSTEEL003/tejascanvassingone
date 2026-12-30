import {
  collection,
  doc,
  getDocsFromServer,
  getDocFromServer,
  runTransaction,
  serverTimestamp,
  type Firestore,
} from 'firebase/firestore';
import { normalizePO, membershipKeys } from './arrivalWrites';

type Row = Record<string, any>;
function check(ok: unknown): asserts ok {
  if (!ok)
    throw new Error(
      'Archive blocked. Review linked records, settlement history or changes from another device.',
    );
}
function safe(row: Row): boolean {
  return (
    !row.arrivalId &&
    !row.isLifted &&
    !row.liftedQty &&
    !row.deliveredQty &&
    !row.liftingRecords?.length &&
    !row.isArrived &&
    !row.arrivedQty &&
    !row.billNo &&
    !row.actualSupplierBillNo &&
    !row.paymentDetails &&
    !row.paymentRevision &&
    !row.paymentHistory &&
    !row.arrivalPayments &&
    !row.chqAm &&
    !row.paidAmount &&
    !row.paymentBaseline &&
    (!row.paymentStatus || /^(Pending|Awaiting Settlement|Unpaid)$/i.test(row.paymentStatus)) &&
    (!row.status || /^(Approved|Placed|Pending|Confirmed|Accepted|Awaiting Settlement|Awaiting Grouping)$/i.test(row.status)) &&
    (row.originalOrders ?? []).every(safe)
  );
}

function checkNotification(job: Row) {
  const finished = ['Sent', 'Accepted', 'Delivered', 'Read', 'Simulated'].includes(job.status)
    || (job.status === 'Failed' && job.retryable === false);
  if (!finished || job.uncertain || job.leaseOwner) {
    throw new Error('A notification is pending or needs review. Check the email and WhatsApp statuses before deleting.');
  }
}

// Rare admin operation. Include legacy links even when their case and field names vary.
export async function archiveOrders(db: Firestore, ids: string[]) {
  const keys = new Set(ids.map(normalizePO));
  check(ids.length && keys.size === ids.length && !keys.has(''));
  const tokens = await Promise.all(
    ids.map((purchaseOrderNo) =>
      getDocFromServer(doc(db, 'arrival_membership', membershipKeys({ purchaseOrderNo })[0])),
    ),
  );
  const refs = ids.map((id) => doc(db, 'placed_orders', id));
  const jobs: typeof refs = [];
  const linked = (r: Row) =>
    ['purchaseOrderNo', 'mainPoNo', 'poNo', 'poNumber', 'orderId', 'placedOrderId', 'convertedTo'].some((k) =>
      keys.has(normalizePO(r[k])),
    );
  for (const name of [
    'arrival_entries',
    'ledgers',
    'patti',
    'patti_history',
    'patti_cleared_registry',
    'patti_exports',
    'pending_loadings',
    'lifting_entries',
    'notification_jobs',
    'procurement_requests',
  ]) {
    const page = await getDocsFromServer(collection(db, name));
    for (const d of page.docs) {
      const row = d.data();
      if (
        !linked(row) &&
        !linked(row.rawRow || {}) &&
        !keys.has(normalizePO(d.id)) &&
        ![row.items, row.records, row.entries].some((list) => Array.isArray(list) && list.some(linked))
      )
        continue;
      if (name === 'notification_jobs') {
        checkNotification(row);
        jobs.push(d.ref);
        continue;
      }
      if (name === 'procurement_requests' && row.isArchived && row.status === 'Converted') continue;
      if (name !== 'ledgers') throw new Error('This order has linked activity (' + name.replace(/_/g, ' ') + '). It cannot be deleted.');
      check(ids.includes(row.purchaseOrderNo) && row.status === 'Placed' && safe(row));
      refs.push(d.ref);
    }
  }
  check(refs.length * 2 + ids.length <= 500);
  return runTransaction(db, async (tx) => {
    for (const token of tokens) check((await tx.get(token.ref)).data()?.version === token.data()?.version);
    // Keep delivery history intact. Reject a retry started after discovery.
    for (const job of await Promise.all(jobs.map(ref => tx.get(ref)))) {
      const data = job.data();
      check(data && linked(data));
      checkNotification(data);
    }
    const snaps = await Promise.all(refs.map((ref) => tx.get(ref)));
    for (const s of snaps) {
      const row = s.data();
      check(row && safe(row) && (!row.id || row.id === s.id));
      if (s.ref.parent.id === 'ledgers') check(ids.includes(row.purchaseOrderNo) && row.status === 'Placed');
    }
    for (const s of snaps) {
      tx.set(doc(collection(db, 'financial_archive')), {
        kind: s.ref.parent.id,
        sourceId: s.id,
        record: s.data(),
        archivedAt: serverTimestamp(),
      });
      tx.delete(s.ref);
    }
    for (const token of tokens) tx.set(token.ref, { version: crypto.randomUUID(), archived: true });
    return snaps.slice(ids.length).map((s) => s.id);
  });
}
