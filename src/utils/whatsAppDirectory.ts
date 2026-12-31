import { buyerRecipientKey, normalizeManualWhatsAppPhone } from './manualOrderWhatsApp.js';

export type Party = { name?: string; id?: string; type?: string; category?: string; role?: string;
  phone?: string | number; status?: string; deleted?: boolean; isDeleted?: boolean; isArchived?: boolean };
export type Recipient = { kind: 'buyer' | 'supplier'; name: string; id?: string };
const idKey = (id?: string) => String(id ?? '').trim().replace(/^#/, '').toLowerCase();

function partyKind(p: Party) {
  const kind = String(p.type || p.category || p.role || '').trim().toLowerCase();
  if (kind) return kind.replace(/s$/, '');
  if (/^(cld-)?sup-/i.test(idKey(p.id))) return 'supplier';
  if (/^(cld-)?buy-/i.test(idKey(p.id))) return 'buyer';
  return '';
}

export function resolveSavedContact(target: Recipient, cloud: Party[], deleted: string[], directory: Party[] = []) {
  const name = buyerRecipientKey(target.name);
  const id = idKey(target.id);
  if (!name || (target.id && !id)) return null;
  const ids = new Set(cloud.map(p => idKey(p.id)));
  const registry = [...cloud, ...directory.filter(p => !ids.has(idKey(p.id)))];
  const matches = registry.filter(p => id ? idKey(p.id) === id :
    partyKind(p) === target.kind && buyerRecipientKey(p.name) === name);
  if (matches.length !== 1) return null;
  const p = matches[0];
  const key = idKey(p.id);
  if (!key || partyKind(p) !== target.kind || buyerRecipientKey(p.name) !== name ||
      registry.filter(other => idKey(other.id) === key).length !== 1 ||
      p.deleted || p.isDeleted || p.isArchived || deleted.some(x => idKey(x) === key) ||
      (p.status && p.status.trim().toLowerCase() !== 'active')) return null;
  const phone = normalizeManualWhatsAppPhone(p.phone);
  if (!phone || ['919845012345', '919845000000'].includes(phone)) return null;
  const shared = registry.some(other => other !== p && normalizeManualWhatsAppPhone(other.phone) === phone);
  return { id: String(p.id), name: String(p.name), phone, shared, bundled: !ids.has(key) };
}

export const buyerTarget = (line: {buyer?: string; buyerId?: string}): Recipient =>
  ({ kind: 'buyer', name: line.buyer || '', id: line.buyerId });

export type SavedContact = NonNullable<ReturnType<typeof resolveSavedContact>>;
export function sameContact(a: SavedContact, b: SavedContact) {
  return a.id === b.id && a.phone === b.phone && a.shared === b.shared && a.bundled === b.bundled &&
    buyerRecipientKey(a.name) === buyerRecipientKey(b.name);
}

export function buyerConfirmation(contact: SavedContact) {
  return { buyerId: contact.id, buyerName: buyerRecipientKey(contact.name), phone: contact.phone };
}

export function needsBuyerConfirmation(
  contact: SavedContact,
  previous: Partial<ReturnType<typeof buyerConfirmation>> | null,
  orderPhones: unknown[],
) {
  if (previous) {
    const current = buyerConfirmation(contact);
    return previous.buyerId !== current.buyerId || previous.buyerName !== current.buyerName ||
      previous.phone !== current.phone;
  }
  return contact.shared || contact.bundled || orderPhones.some(value => {
    const phone = normalizeManualWhatsAppPhone(String(value ?? ''));
    return !!phone && phone !== contact.phone;
  });
}

export function supplierConfirmation(contact: SavedContact) {
  return { supplierId: contact.id, supplierName: buyerRecipientKey(contact.name), phone: contact.phone };
}

export function needsSupplierConfirmation(
  contact: SavedContact,
  previous?: Partial<ReturnType<typeof supplierConfirmation>>,
) {
  const current = supplierConfirmation(contact);
  return !previous || previous.supplierId !== current.supplierId ||
    previous.supplierName !== current.supplierName || previous.phone !== current.phone;
}
