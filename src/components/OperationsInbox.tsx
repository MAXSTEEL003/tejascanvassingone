import React, { useEffect, useState } from 'react';
import { collection, doc, onSnapshot, orderBy, query, serverTimestamp, updateDoc } from 'firebase/firestore';
import { auth, db } from '../lib/firebase';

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
