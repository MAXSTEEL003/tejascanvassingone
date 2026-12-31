import { confirmContact, whatsAppNotice } from '../components/WhatsAppDialog';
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

export async function openSavedWhatsApp(target: Recipient, encodedMessage: string) {
  try {
    const contact = (await fetchWhatsAppDirectory())(target);
    if (!contact) {
      await whatsAppNotice(`Cannot verify a unique active ${target.kind} and valid number for ${target.name}. Check the saved contact.`);
      return;
    }
    const reviewSupplier = target.kind === 'supplier' && await supplierRequiresReview(contact);
    if (reviewSupplier && !await confirmContact(contact, 'supplierDraft')) return;
    if (target.kind === 'buyer' && !await confirmContact(contact, 'buyerDraft')) return;
    const latest = (await fetchWhatsAppDirectory())(target);
    if (!latest || !sameContact(latest, contact)) {
      await whatsAppNotice('Contact changed. Check the saved number again.');
      return;
    }
    if (reviewSupplier) await rememberSupplierContact(latest);
    window.open(`https://wa.me/${contact.phone}?text=${encodedMessage}`, '_blank', 'noopener,noreferrer');
  } catch {
    await whatsAppNotice('Could not verify the saved contact. Check your connection and try again.');
  }
}
