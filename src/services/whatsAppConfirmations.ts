import { whatsAppNotice } from '../components/WhatsAppDialog';
import { doc, getDocFromServer, setDoc } from 'firebase/firestore';
import { auth, db } from '../lib/firebase';
import { buyerConfirmation, needsBuyerConfirmation, supplierConfirmation, needsSupplierConfirmation, type SavedContact } from '../utils/whatsAppDirectory';

function confirmationRef(kind: 'buyer' | 'supplier', id: string) {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('Sign in to remember WhatsApp contacts.');
  return doc(db, 'app_metadata', 'wa-' + kind + '-' + encodeURIComponent(JSON.stringify([uid, id])));
}

export async function requiresReview(contact: SavedContact, phones: unknown[]) {
  try {
    const saved = await getDocFromServer(confirmationRef('buyer', contact.id));
    return needsBuyerConfirmation(contact, saved.exists() ? saved.data() : null, phones);
  } catch {
    // An unavailable preference must never authorize a send.
    return true;
  }
}

// Only call after an explicit confirmation and a fresh directory check.
export async function rememberBuyerContacts(contacts: SavedContact[]) {
  try {
    await Promise.all(contacts.map(contact => setDoc(confirmationRef('buyer', contact.id), buyerConfirmation(contact))));
  } catch {
    await whatsAppNotice('Could not remember the WhatsApp confirmation. You may be asked again next time.');
  }
}

export async function supplierRequiresReview(contact: SavedContact) {
  try {
    const saved = await getDocFromServer(confirmationRef('supplier', contact.id));
    return needsSupplierConfirmation(contact, saved.data());
  } catch {
    return true;
  }
}

export async function rememberSupplierContact(contact: SavedContact) {
  try {
    await setDoc(confirmationRef('supplier', contact.id), supplierConfirmation(contact));
  } catch {
    await whatsAppNotice('Could not remember this supplier number. You may be asked again next time.');
  }
}
