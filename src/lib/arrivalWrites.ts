import { doc, runTransaction, type Firestore, type Transaction } from 'firebase/firestore';
type Row = Record<string, any>;
export const normalizePO = (s: unknown) =>
  String(s ?? '')
    .trim()
    .replace(/^#/, '')
    .toUpperCase();
export const rowPO = (r: Row) => normalizePO(r.mainPoNo || r.purchaseOrderNo);

// Change the membership token in the same commit as every arrival addition/removal.
// Readers check it across query discovery and the subsequent transaction.
export function membershipKeys(row: Row) {
  return [
    rowPO(row) && 'po-' + encodeURIComponent(rowPO(row)),
    row.sheetId && 'sheet-' + encodeURIComponent(row.sheetId),
  ].filter(Boolean) as string[];
}
export async function checkMembership(db: Firestore, tx: Transaction, rows: Row[]) {
  for (const key of new Set(rows.flatMap(membershipKeys))) {
    const token = (await tx.get(doc(db, 'arrival_membership', key))).data();
    const settledLine =
      token?.closedLines?.length &&
      rows.some(
        (r) =>
          membershipKeys(r).includes(key) &&
          (!r.subOrderId || token.closedLines.includes(normalizePO(r.subOrderId))),
      );
    if (token?.archived || token?.closed || settledLine)
      throw new Error('Archived or settled order or sheet. Review before adding deliveries.');
  }
}
export function markMembership(db: Firestore, tx: Transaction, rows: Row[]) {
  for (const id of new Set(rows.flatMap(membershipKeys)))
    tx.set(doc(db, 'arrival_membership', id), { version: crypto.randomUUID() }, { merge: true });
}

export function importIdentity(row: Row) {
  const bill = String(row.billNo ?? '')
    .trim()
    .toUpperCase();
  const business = bill
    ? ['bill', bill]
    : [
        'unbilled',
        ...[
          'date',
          'partyName',
          'millerName',
          'brand',
          'qty',
          'rate',
          'amount',
          'purchaseOrderNo',
          'subOrderId',
        ].map((k) =>
          String(row[k] ?? '')
            .trim()
            .toUpperCase(),
        ),
      ];
  return JSON.stringify([row.sheetId, ...business]);
}
export async function importId(row: Row) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(importIdentity(row)));
  return 'import-' + Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, '0')).join('');
}
export async function appendImports(db: Firestore, rows: Row[]) {
  return runTransaction(db, async (tx) => {
    if (
      rows.some((r) => r.sheetId !== rows[0].sheetId) ||
      new Set(rows.map((r) => importIdentity(r))).size !== rows.length
    )
      throw new Error('Duplicate or ambiguous import batch.');
    const refs = rows.map((r) => doc(db, 'arrival_entries', r.id));
    const current = await Promise.all(refs.map((ref) => tx.get(ref)));
    const accepted = rows.filter((r, i) => !current[i].exists());
    await checkMembership(db, tx, accepted);
    if (accepted.length) {
      const { sheetId, sheetName } = accepted[0];
      const ref = doc(db, 'arrival_sheets', sheetId);
      if (!(await tx.get(ref)).exists()) tx.set(ref, { id: sheetId, name: sheetName, createdAt: Date.now() });
    }
    for (const row of accepted) tx.set(doc(db, 'arrival_entries', row.id), row);
    markMembership(db, tx, accepted);
    return accepted;
  });
}

export type Draft = { before: Row | null; row: Row; sheetId: string; sheetName: string };
const financial = new Set([
  'amount',
  'netAmt',
  'qty',
  'rate',
  'lh',
  'cc',
  'tds',
  'shortage',
  'diffIn',
  'chqAm',
  'bank',
  'chqDt',
  'chqNo',
  'noOfDayRec',
  'billNo',
  'purchaseOrderNo',
  'mainPoNo',
  'subOrderId',
  'partyName',
  'millerName',
]);
export function prepareEdit(draft: Draft, live?: Row): Row {
  const { before, row, sheetId, sheetName } = draft;
  if (
    !!live !== !!before ||
    (live?.sheetId && live.sheetId !== sheetId) ||
    (live?.paymentRevision ?? 0) !== (before?.paymentRevision ?? 0)
  )
    throw new Error('Arrival created, deleted, moved or paid on another device. Review your draft.');
  const patch: Row = {};
  for (const k of Object.keys(row)) {
    if (
      [
        'lastUpdated',
        'sheetName',
        'sheetId',
        'id',
        'paymentHistory',
        'paymentRevision',
        'paymentBaseline',
        'outstanding',
      ].includes(k)
    )
      continue;
    if (JSON.stringify(row[k]) === JSON.stringify(before?.[k])) continue;
    if (
      live &&
      String(live[k] ?? '') !== String(before?.[k] ?? '') &&
      String(live[k] ?? '') !== String(row[k] ?? '')
    )
      throw new Error('Concurrent edit to ' + k + '. Review the saved row and your draft.');
    if (
      financial.has(k) &&
      (live?.paymentBaseline ||
        Number(live?.chqAm) > 0 ||
        /^(clear|cleared|paid|settled)$/i.test(live?.noOfDayRec))
    )
      throw new Error('Review the recorded payment before changing this bill.');
    if (row[k] !== undefined) patch[k] = row[k];
  }
  return {
    ...live,
    ...patch,
    id: row.id,
    sheetId,
    sheetName,
    lastUpdated: Math.max(Date.now(), (Number(live?.lastUpdated) || 0) + 1),
  };
}
export async function commitDrafts(db: Firestore, drafts: Draft[]) {
  return runTransaction(db, async (tx) => {
    const refs = drafts.map((d) => doc(db, 'arrival_entries', String(d.row.id).replace(/^#/, '')));
    const snaps = await Promise.all(refs.map((ref) => tx.get(ref)));
    const saved = drafts.map((draft, i) => prepareEdit(draft, snaps[i].data()));
    const changed: Row[] = [];
    saved.forEach((r, i) => {
      const prior = snaps[i].data();
      if (!prior || rowPO(prior) !== rowPO(r) || prior.subOrderId !== r.subOrderId) {
        if (prior) changed.push(prior);
        changed.push(r);
      }
    });
    await checkMembership(db, tx, changed);
    saved.forEach((r, i) => tx.set(refs[i], r, { merge: true }));
    markMembership(db, tx, changed);
    return saved;
  });
}

// Acknowledgements belong to exact draft objects. Only overlay fields that
// changed after this request started, retaining unrelated server edits.
export function acknowledgeDrafts(queue: Map<string, Draft>, sent: Draft[], saved: Row[]) {
  const results = new Map<string, Row>();
  sent.forEach((draft, i) => {
    const id = draft.row.id;
    const latest = queue.get(id);
    if (latest === draft) {
      queue.delete(id);
      results.set(id, saved[i]);
    } else if (latest) {
      const row = { ...saved[i] };
      for (const k of Object.keys(latest.row)) {
        if (JSON.stringify(latest.row[k]) !== JSON.stringify(draft.row[k])) row[k] = latest.row[k];
      }
      queue.set(id, { ...latest, before: saved[i], row });
      results.set(id, row);
    }
  });
  return results;
}
