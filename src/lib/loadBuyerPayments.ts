import { collection, getDocsFromServer } from 'firebase/firestore';
import { db, getCurrentCallerRole } from './firebase';
import { buyerPayments } from './buyerPayments';

export async function loadBuyerPayments(name: string, buyerId?: string) {
  const role = getCurrentCallerRole();
  if (role !== 'admin' && role !== 'employee') throw new Error('Financial access required.');
  const snapshot = await getDocsFromServer(collection(db, 'arrival_entries'));
  return buyerPayments(
    snapshot.docs.map((d) => ({ ...d.data(), id: d.id })),
    name,
    buyerId,
  );
}
