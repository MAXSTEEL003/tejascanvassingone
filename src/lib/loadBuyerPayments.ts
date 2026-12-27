import { collection, getDocsFromServer } from 'firebase/firestore';
import { db, getCurrentCallerRole } from './firebase';
import { partyKey } from './invoiceBalance';
import { buyerPayments } from './buyerPayments';

export async function loadBuyerPayments(name: string, buyerId?: string) {
  const role = getCurrentCallerRole();
  if (role !== 'admin' && role !== 'employee') throw new Error('Financial access required.');
  const snapshot = await getDocsFromServer(collection(db, 'arrival_entries'));
  const rows = snapshot.docs.map((d) => ({ ...d.data(), id: d.id }));
  // Name-only modal navigation cannot safely choose between two accounts.
  const matches = snapshot.docs
    .map((d) => d.data())
    .filter((r) => partyKey(r.partyName || r.buyer) === partyKey(name));
  const owners = new Set(matches.map((r) => String(r.buyerId ?? '').trim()).filter(Boolean));
  if (owners.size > 1 || (buyerId && owners.size && !owners.has(String(buyerId).trim()))) {
    throw new Error('Use account details to verify this buyer.');
  }
  return buyerPayments(rows, name, buyerId);
}
