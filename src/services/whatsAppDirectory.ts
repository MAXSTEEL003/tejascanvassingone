import { supplierRequiresReview, rememberSupplierContact } from './whatsAppConfirmations';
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

export function confirmContact(contact: SavedContact, action: string) {
  const warnings = [
    contact.shared && 'Multiple contacts share this number. Verify the intended recipient.',
    contact.bundled && 'Directory entry only. Verify the number is still current.',
  ].filter(Boolean);
  return window.confirm([...warnings, action, contact.name + ' · ' + contact.id, '+91 ' + contact.phone.slice(2)].join('\n\n'));
}

export async function openSavedWhatsApp(target: Recipient, encodedMessage: string) {
  try {
    const contact = (await fetchWhatsAppDirectory())(target);
    if (!contact) {
      window.alert(`Cannot verify a unique active ${target.kind} and valid number for ${target.name}. Check the saved contact.`);
      return;
    }
    const reviewSupplier = target.kind === 'supplier' && await supplierRequiresReview(contact);
    if (reviewSupplier && !confirmContact(contact, 'Open a WhatsApp draft and remember this number for this supplier?')) return;
    if (target.kind === 'buyer' && !confirmContact(contact, 'Open a WhatsApp draft for this buyer?')) return;
    const latest = (await fetchWhatsAppDirectory())(target);
    if (!latest || !sameContact(latest, contact)) {
      window.alert('Contact changed. Check the saved number again.');
      return;
    }
    if (reviewSupplier) await rememberSupplierContact(latest);
    window.open(`https://wa.me/${contact.phone}?text=${encodedMessage}`, '_blank', 'noopener,noreferrer');
  } catch {
    window.alert('Could not verify the saved contact. Check your connection and try again.');
  }
}
