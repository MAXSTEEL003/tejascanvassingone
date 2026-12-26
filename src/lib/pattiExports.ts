import { collection, doc, onSnapshot, runTransaction, type Firestore } from 'firebase/firestore';
import type { PattiRecordItem, PattiExportRecord } from '../utils/pattiBookManager';
import { confirmed } from './settlement';

type Registry = Record<string, Partial<PattiRecordItem>>;

export async function commitPattiExport(db: Firestore, records: PattiRecordItem[], event: PattiExportRecord) {
  if (!records.length || records.length > 499 || new Set(records.map((r) => r.id)).size !== records.length)
    throw new Error('Select between 1 and 499 distinct Pattis per export.');
  if (
    event.recordCount !== records.length ||
    event.pattiIds.length !== records.length ||
    records.some((r, i) => event.pattiIds[i] !== r.id)
  )
    throw new Error('Export history does not match the selected records.');
  const history = doc(db, 'patti_exports', event.exportId);
  return runTransaction(db, async (tx) => {
    if ((await tx.get(history)).exists()) throw new Error('Export already recorded. Refresh the history.');
    const updates = await Promise.all(
      records.map(async (r) => {
        const arrival = r.sourceType === 'arrival_entry';
        const key = arrival
          ? 'patti-arr-' + (r.sheetId || 'def') + '-' + r.sourceId
          : 'patti-po-' + r.sourceId;
        if (r.id !== key) throw new Error('Patti identity changed. Refresh the book.');
        const ref = doc(db, 'patti_cleared_registry', r.id);
        const source = doc(db, arrival ? 'arrival_entries' : 'placed_orders', r.sourceId);
        const [prior, current] = await Promise.all([tx.get(ref), tx.get(source)]);
        const old = prior.data();
        const live = current.data();
        const expected = arrival ? r.rawRow : r.rawOrder;
        if (
          !live ||
          old?.reversed ||
          (old?.sourceId && old.sourceId !== r.sourceId) ||
          (old?.sheetId && old.sheetId !== r.sheetId) ||
          (live.paymentRevision ?? 0) !== (expected?.paymentRevision ?? 0) ||
          (arrival
            ? !confirmed(live) ||
              (live.sheetId && live.sheetId !== r.sheetId) ||
              [
                'amount',
                'qty',
                'rate',
                'partyName',
                'millerName',
                'billNo',
                'chqAm',
                'chqDt',
                'chqNo',
                'tds',
                'shortage',
                'lh',
                'diffIn',
                'cc',
              ].some((k) => String(live[k] ?? '') !== String(expected?.[k] ?? ''))
            : !['Received', 'Settled', 'Cleared'].includes(live.paymentStatus))
        )
          throw new Error('Settlement changed or could not be verified. Refresh before exporting.');
        const count = old?.exportCount ?? 0;
        if (!Number.isSafeInteger(count) || count < 0)
          throw new Error('Invalid export count. Review this Patti.');
        const entry = {
          ...old,
          id: r.id,
          sourceId: r.sourceId,
          sourceType: r.sourceType,
          ...(r.sheetId ? { sheetId: r.sheetId } : {}),
          exportCount: count + 1,
          exportStatus: 'exported' as const,
          lastExportedAt: event.exportedAt,
          lastExportId: event.exportId,
        };
        return { ref, entry };
      }),
    );
    tx.set(history, event);
    for (const { ref, entry } of updates) tx.set(ref, entry, { merge: true });
    return Object.fromEntries(updates.map(({ entry }) => [entry.id, entry]));
  });
}

// Ignore optimistic local snapshots, including pending writes on this PC.
export function watchPattiExports(
  db: Firestore,
  receive: (registry: Registry, history: PattiExportRecord[]) => void,
  failed: (error: Error) => void,
) {
  let registry: Registry | undefined;
  let history: PattiExportRecord[] | undefined;
  const emit = () => {
    if (registry && history) receive(registry, history);
  };
  const options = { includeMetadataChanges: true };
  const stopRegistry = onSnapshot(
    collection(db, 'patti_cleared_registry'),
    options,
    (snapshot) => {
      if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) return;
      registry = Object.fromEntries(snapshot.docs.map((d) => [d.id, d.data()]));
      emit();
    },
    failed,
  );
  const stopHistory = onSnapshot(
    collection(db, 'patti_exports'),
    options,
    (snapshot) => {
      if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) return;
      history = snapshot.docs
        .map((d) => ({ ...d.data(), exportId: d.id }) as PattiExportRecord)
        .sort((a, b) => b.exportedAt - a.exportedAt);
      emit();
    },
    failed,
  );
  return () => {
    stopRegistry();
    stopHistory();
  };
}
