import { collection, getDocsFromServer } from 'firebase/firestore';
import { db } from '../lib/firebase';
import directory from '../data/merchants_directory.json';
import { resolveSavedContact, sameContact, type SavedContact, type Recipient } from '../utils/whatsAppDirectory';

export async function fetchWhatsAppDirectory() {
  const snapshot = await getDocsFromServer(collection(db, 'stakeholders'));
  const cloud = snapshot.docs.map(doc => ({ ...doc.data(), id: doc.data().id || doc.id }));
  const deleted = JSON.parse(localStorage.getItem('deleted_stakeholder_ids') || '[]');
  return (target: Recipient) => resolveSavedContact(target, cloud, deleted, directory);
}

export async function openSavedWhatsApp(target: Recipient, encodedMessage: string, notify: (message: string) => void) {
  try {
    const contact = (await fetchWhatsAppDirectory())(target);
    if (!contact || contact.shared) {
      notify(`Cannot verify a unique active ${target.kind} number for ${target.name}. Check the saved contact.`);
      return;
    }
    const latest = (await fetchWhatsAppDirectory())(target);
    if (!latest || !sameContact(latest, contact)) {
      notify('Contact changed. Check the saved number again.');
      return;
    }
    window.open(`https://wa.me/${contact.phone}?text=${encodedMessage}`, '_blank', 'noopener,noreferrer');
  } catch {
    notify('Could not verify the saved contact. Check your connection and try again.');
  }
}
