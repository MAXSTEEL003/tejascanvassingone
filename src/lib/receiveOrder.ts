import { checkMembership, markMembership } from './arrivalWrites';
import {
  collection,
  serverTimestamp,
  doc,
  getDocsFromServer,
  query,
  runTransaction,
  where,
  type Firestore,
} from 'firebase/firestore';
import {
  applySubOrderArrivalUpdate,
  resolveUniqueSubOrderIndex,
  type ApplyArrivalUpdateOptions,
} from '../utils/arrivalOrderMerge';
import { buildAutoLinkedLedgerEntriesForOrder } from '../utils/poLedgerLinkage';
import { getMonthYearFromDate, normalizeDate } from '../utils/dateUtils';
import { check, defined } from './orderPlacement';

type Row = Record<string, any>;
type Receipt = { order: Row; rows: Row[]; ledgers: Row[]; combined: string[] };
type Extra = { existing?: Row; remarks?: string };
const clean = (v: unknown) =>
  String(v ?? '')
    .trim()
    .replace(/^#/, '');
const positive = (n: unknown) => Number.isFinite(n) && Number(n) > 0;

export async function receiveOrder(
  db: Firestore,
  id: string,
  options: ApplyArrivalUpdateOptions,
  extra: Extra = {},
): Promise<Receipt> {
  check(id && options.updates.length && (!extra.existing || options.updates.length === 1));
  const date = normalizeDate(options.defaultArrivedAt);
  const sheetName = getMonthYearFromDate(date);
  check(sheetName);
  const sheetId = 'sheet-' + sheetName.toLowerCase().replace(/[^a-z0-9]/g, '-');
  const known = await getDocsFromServer(query(collection(db, 'ledgers'), where('purchaseOrderNo', '==', id)));
  const orderRef = doc(db, 'placed_orders', id);
  const sheetRef = doc(db, 'arrival_sheets', sheetId);
  return runTransaction(db, async (tx) => {
    const order = (await tx.get(orderRef)).data();
    check(
      order &&
        (!order.id || clean(order.id) === id) &&
        !order.isDeleted &&
        !/cancel|reject|deleted/i.test(order.status),
    );
    check(!(await tx.get(doc(db, 'placed_orders', '#' + id))).exists());
    const sheet = await tx.get(sheetRef);
    const grouped = !!order.originalOrders?.length;
    const result = applySubOrderArrivalUpdate(order, options);
    check(!result.shouldAbort && result.updateFields && result.data);
    const { canonicalOrder, newEntries } = buildAutoLinkedLedgerEntriesForOrder({ ...order, id }, []);
    const combined = new Map<string, Row>();
    const rows: Row[] = [],
      ledgers: Row[] = [];
    for (const spec of options.updates) {
      const index = grouped ? resolveUniqueSubOrderIndex(order.originalOrders, spec).index : 0;
      check(index >= 0);
      const target = grouped ? order.originalOrders[index] : order;
      const subId = grouped ? clean(target.id || target.supplierSubOrderNo || target.subOrderNo) : '';
      check(!grouped || subId);
      const ledgerKey = grouped
        ? canonicalOrder.originalOrders[index].subOrderId
        : canonicalOrder.subOrderId || id;
      const qty = Number(spec.arrivedQty),
        rate = Number(spec.settledRate ?? target.rate);
      const previous = Number(target.arrivedQty || 0);
      check(positive(qty) && positive(rate) && !target.isArrived && target.status !== 'Arrived');
      check(!previous || spec.accumulatePartial);
      const billNo = String(spec.billNo || target.actualSupplierBillNo || target.billNo || '').trim();
      const rowId = extra.existing
        ? clean(extra.existing.id)
        : 'arrival-' + encodeURIComponent(JSON.stringify([sheetId, id.toUpperCase(), subId, billNo]));
      check(rowId && !rowId.startsWith('row-empty-') && !rows.some((r) => r.id === rowId));
      const ref = doc(db, 'arrival_entries', rowId);
      const current = (await tx.get(ref)).data();
      check(!(await tx.get(doc(db, 'arrival_entries', '#' + rowId))).exists());
      const link = {
        purchaseOrderNo: id,
        mainPoNo: id,
        ...(subId ? { subOrderId: subId } : {}),
        lastUpdated: Date.now(),
      };
      const redirected = target.redirectedTo || target.redirectedShop || target.currentShop;
      if (extra.existing) {
        check(
          !redirected ||
            (String(current?.partyName || '')
              .trim()
              .toUpperCase() === String(redirected).trim().toUpperCase() &&
              !current?.buyerId),
          'Review the recipient before linking this redirected invoice.',
        );
        check(
          current &&
            !current.purchaseOrderNo &&
            !current.mainPoNo &&
            !current.subOrderId &&
            !Number(current.chqAm) &&
            !/^(paid|clear|cleared)$/i.test(current.noOfDayRec) &&
            Number(current.qty) === qty &&
            Number(current.rate || rate) === rate &&
            String(current.billNo || '').trim() === billNo &&
            current.partyName === extra.existing.partyName &&
            (!current.sheetId || current.sheetId === extra.existing.sheetId),
        );
        rows.push({ ...current, ...link, id: rowId });
      } else {
        check(!current, 'Arrival already exists. Refresh before retrying.');
        const lhPerQtl = spec.lhAccepted ? Number(spec.lhPerQtl || 0) : 0;
        const lh = Math.round(qty * lhPerQtl);
        const millerName = target.supplier || order.supplier || target.seller || '';
        rows.push({
          ...link,
          id: rowId,
          sheetId,
          sheetName,
          date,
          billNo,
          qty,
          rate,
          lh,
          lhPerQtl,
          amount: (qty * rate).toFixed(2),
          netAmt: (qty * rate - lh).toFixed(2),
          partyName: redirected || target.buyer || order.buyer,
          ...(!redirected && target.buyerId ? { buyerId: target.buyerId } : {}),
          millerName,
          seller: millerName,
          isLifted: !!redirected,
          originalBuyer: redirected ? target.buyer : '',
          redirectedTo: redirected || '',
          brand: target.brand || target.product || order.brand || order.product || '',
          place: target.location || order.location || '',
          area: target.area || order.area || '',
          remarks: extra.remarks || '',
          vehicleNo: spec.vehicleNo || '',
          truckNo: spec.vehicleNo || '',
          noOfDays: 0,
          noOfDayRec: 'Not Cleared',
          chqAm: 0,
          chqNo: '',
          chqDt: '',
          bank: '',
          cc: 0,
          tds: 0,
          shortage: 0,
          diffIn: 0,
        });
      }
      const pair = newEntries.filter((l) => l.subOrderId === ledgerKey);
      check(pair.length === 2);
      for (const template of pair) {
        const candidates = known.docs.filter((d) => {
          const entry = d.data();
          return (
            entry.partyType === template.partyType &&
            entry.status === 'Placed' &&
            (entry.subOrderId === ledgerKey || entry.subOrderId === subId || (!grouped && !entry.subOrderId))
          );
        });
        // Reversed split deliveries can return several portions to the same open balance.
        let additionalQty = 0;
        if (candidates.length > 1) {
          candidates.sort((a, b) => Number(!!b.data().arrivalId) - Number(!!a.data().arrivalId));
          check(candidates[0].data().arrivalId);
          for (const candidate of candidates.slice(1)) {
            const part = (await tx.get(candidate.ref)).data();
            check(
              part &&
                part.status === 'Placed' &&
                part.purchaseOrderNo === id &&
                part.partyType === template.partyType &&
                part.subOrderId === candidates[0].data().subOrderId &&
                part.partyName === candidates[0].data().partyName &&
                positive(Number(part.qty)) &&
                !part.paymentDetails &&
                !combined.has(candidate.id),
            );
            additionalQty += Number(part.qty);
            combined.set(candidate.id, part);
          }
        }
        const ledgerId = candidates[0]?.id || template.id;
        const ledger = (await tx.get(doc(db, 'ledgers', ledgerId))).data();
        check(!candidates.length || ledger);
        if (ledger)
          check(
            ledger.purchaseOrderNo === id &&
              ledger.partyType === template.partyType &&
              ledger.status === 'Placed' &&
              (!ledger.subOrderId || ledger.subOrderId === ledgerKey || ledger.subOrderId === subId),
          );
        else
          check(
            !previous &&
              !known.docs.some((d) => d.data().partyType === template.partyType && !d.data().subOrderId),
          );
        const base = ledger || template;
        const remaining = Number(base.qty) + additionalQty - qty;
        if (candidates.length > 1)
          check(Math.abs(Number(base.qty) + additionalQty + previous - Number(target.qty)) < 0.000001);
        ledgers.push({ ...base, id: ledgerId, status: 'Arrived', qty, amount: qty * rate, arrivalId: rowId });
        if (remaining > 0.000001) {
          const pendingId = template.id + '-pending-' + String(previous + qty) + '-' + crypto.randomUUID();
          check(!(await tx.get(doc(db, 'ledgers', pendingId))).exists());
          ledgers.push({
            ...base,
            id: pendingId,
            arrivalId: null,
            qty: remaining,
            amount: remaining * Number(target.rate),
            status: 'Placed',
          });
        }
      }
    }
    check(new Set(ledgers.map((l) => l.id)).size === ledgers.length);
    await checkMembership(db, tx, rows);
    markMembership(db, tx, rows);
    tx.update(orderRef, defined(result.updateFields));
    if (!extra.existing && !sheet.exists())
      tx.set(sheetRef, { id: sheetId, name: sheetName, createdAt: Date.now() });
    for (const row of rows) tx.set(doc(db, 'arrival_entries', row.id), row);
    for (const ledger of ledgers) tx.set(doc(db, 'ledgers', ledger.id), ledger);
    for (const [sourceId, record] of combined) {
      tx.set(doc(collection(db, 'financial_archive')), {
        kind: 'ledgers',
        sourceId,
        record,
        archivedAt: serverTimestamp(),
      });
      tx.delete(doc(db, 'ledgers', sourceId));
    }
    return { rows, ledgers, combined: [...combined.keys()], order: { ...result.data, id } };
  });
}

export function publishReceipt(receipt: Receipt) {
  try {
    const merge = (key: string, updates: Row[]) => {
      const rows: Row[] = JSON.parse(localStorage.getItem(key) || '[]');
      const ids = new Set(updates.map((r) => r.id));
      localStorage.setItem(
        key,
        JSON.stringify([
          ...updates,
          ...rows.filter((r) => !ids.has(r.id) && !(key === 'ledgers' && receipt.combined.includes(r.id))),
        ]),
      );
    };
    merge('placed_orders', [receipt.order]);
    merge('ledgers', receipt.ledgers);
    for (const key of ['arrival_entry_sheets_v4', 'arrival_sheets']) {
      const sheets: Row[] = JSON.parse(localStorage.getItem(key) || '[]');
      for (const row of receipt.rows) {
        let sheet =
          sheets.find((s) => s.data?.some((r: Row) => r?.id === row.id)) ||
          sheets.find((s) => s.id === row.sheetId);
        if (!sheet) {
          if (!row.sheetId) continue;
          sheet = { id: row.sheetId, name: row.sheetName, data: [] };
          sheets.push(sheet);
        }
        const idx = sheet.data.findIndex((r: Row) => r?.id === row.id);
        if (idx < 0) sheet.data.push(row);
        else sheet.data[idx] = row;
      }
      localStorage.setItem(key, JSON.stringify(sheets));
    }
    const grid = JSON.parse(localStorage.getItem('arrival_entry_data_v4') || '[]');
    if (grid.length)
      localStorage.setItem(
        'arrival_entry_data_v4',
        JSON.stringify(grid.map((r: Row) => receipt.rows.find((row) => row.id === r?.id) ?? r)),
      );
  } catch {
    window.alert('Arrival saved online. Refresh to reload local records.');
  }
}
