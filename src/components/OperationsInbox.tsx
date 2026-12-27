import React, { useEffect, useState } from 'react';
import {
  addDoc,
  collection,
  doc,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  updateDoc,
} from 'firebase/firestore';
import { auth, db } from '../lib/firebase';
import { getAuthToken } from '../lib/auth';

type Order = {
  id: string;
  status: string;
  lines: { buyer: string; supplier: string; phone: string; qty: number; product: string }[];
};

export function OperationsEntry() {
  const [orders, setOrders] = useState<Order[]>([]);
  const [selected, select] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, notify] = useState('Loading purchase orders…');
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/auth/operations-orders', {
      signal: controller.signal,
      headers: { Authorization: 'Bearer ' + getAuthToken() },
    })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (!Array.isArray(data)) throw new Error();
        setOrders(data);
        notify(data.length ? '' : 'No purchase orders available.');
      })
      .catch(() => {
        if (!controller.signal.aborted) notify('Could not verify order access. Sign in again.');
      });
    return () => controller.abort();
  }, []);
  const order = orders.find((o) => o.id === selected);
  return (
    <details className="rounded-xl border p-3 text-sm">
      <summary className="cursor-pointer font-bold">Purchase orders · Loading, dispatch and arrivals</summary>
      <form
        className="grid gap-3 mt-3"
        onSubmit={async (e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const values = new FormData(form);
          if (!order || busy) return;
          setBusy(true);
          try {
            await addDoc(collection(db, 'operation_submissions'), {
              actor: auth.currentUser!.uid,
              createdAt: serverTimestamp(),
              po: order.id,
              kind: values.get('kind'),
              details: String(values.get('details')).trim(),
            });
            form.reset();
            select('');
            notify('Submitted for admin review. The order and ledger are unchanged.');
          } catch {
            notify('Submission failed. Check your session and details.');
          } finally {
            setBusy(false);
          }
        }}
      >
        <select
          className="bg-transparent border p-2"
          required
          aria-label="Purchase order"
          value={selected}
          onChange={(e) => select(e.target.value)}
        >
          <option value="">Choose PO</option>
          {orders.map((o) => (
            <option key={o.id} value={o.id}>
              {o.id} · {o.status}
            </option>
          ))}
        </select>
        {order?.lines.map((line, i) => (
          <p key={i}>
            {line.supplier} → {line.buyer} {line.phone} · {line.product} × {line.qty}
          </p>
        ))}
        <select className="bg-transparent border p-2" name="kind" aria-label="Activity">
          <option>Loading</option>
          <option>Dispatch</option>
          <option>Arrival</option>
        </select>
        <textarea
          className="bg-transparent border p-2"
          required
          maxLength={500}
          name="details"
          aria-label="Details"
          placeholder="Buyer, quantity, date, vehicle and bill number"
        />
        <button
          className="rounded bg-emerald-700 text-white p-2 disabled:opacity-50"
          disabled={busy || !order}
        >
          Submit for admin review
        </button>
        <p role="status">{message}</p>
      </form>
    </details>
  );
}

export function OperationsInbox() {
  const [items, setItems] = useState<
    { id: string; po: string; kind: string; actor: string; details: string }[]
  >([]);
  const [error, setError] = useState('');
  useEffect(
    () =>
      onSnapshot(
        query(collection(db, 'operation_submissions'), orderBy('createdAt', 'desc')),
        (snapshot) => {
          setItems(
            snapshot.docs
              .filter((d) => !d.data().reviewedAt)
              .map((d) => {
                const { po, kind, actor, details } = d.data();
                return { id: d.id, po, kind, actor, details };
              }),
          );
        },
        () => setError('Employee submissions unavailable.'),
      ),
    [],
  );
  return (
    <details className="text-sm max-h-52 overflow-auto p-2">
      <summary className="cursor-pointer">
        Employee submissions ({items.length}) {error}
      </summary>
      <p>Use the normal order workflow to post verified details. Marking reviewed only closes this notice.</p>
      {items.map((item) => (
        <div className="border-t py-2" key={item.id}>
          <b>
            {item.po} · {item.kind} · {item.actor}
          </b>{' '}
          {item.details}
          <button
            type="button"
            className="ml-2 underline"
            onClick={() =>
              updateDoc(doc(db, 'operation_submissions', item.id), {
                reviewedAt: serverTimestamp(),
                reviewedBy: auth.currentUser?.uid,
              }).catch(() => setError('Review failed.'))
            }
          >
            Mark reviewed
          </button>
        </div>
      ))}
    </details>
  );
}
