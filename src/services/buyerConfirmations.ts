import { doc, getDocFromServer, setDoc } from 'firebase/firestore';
import { auth, db } from '../lib/firebase';
import { buyerConfirmation, needsBuyerConfirmation, type SavedContact } from '../utils/whatsAppDirectory';

function confirmationRef(id: string) {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('Sign in to remember WhatsApp contacts.');
  return doc(db, 'app_metadata', 'wa-buyer-' + encodeURIComponent(JSON.stringify([uid, id])));
}

export async function requiresReview(contact: SavedContact, phones: unknown[]) {
  try {
    const saved = await getDocFromServer(confirmationRef(contact.id));
    return needsBuyerConfirmation(contact, saved.exists() ? saved.data() : null, phones);
  } catch {
    // An unavailable preference must never authorize a send.
    return true;
  }
}

// Only call after an explicit confirmation and a fresh directory check.
export async function rememberBuyerContacts(contacts: SavedContact[]) {
  try {
    await Promise.all(contacts.map(contact => setDoc(confirmationRef(contact.id), buyerConfirmation(contact))));
  } catch {
    window.alert('Could not remember the WhatsApp confirmation. You may be asked again next time.');
  }
}
