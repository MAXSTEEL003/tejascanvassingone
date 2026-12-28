type OrderRecipient = {
  id?: string;
  buyerRequestNo?: string;
  orderType?: string;
  isManual?: boolean;
  source?: string;
  buyer?: string;
  phone?: string | number;
  whatsappRecipientBuyer?: string;
};

export function buyerRecipientKey(buyer?: string): string {
  return String(buyer || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

export function isManualOrder(order: OrderRecipient | null | undefined): boolean {
  if (!order) return false;
  return order.isManual === true || order.orderType === 'manual' || order.source === 'manual'
    || /^(?:MO|MA)-/i.test(String(order.buyerRequestNo || order.id || ''));
}

export function normalizeManualWhatsAppPhone(value?: string | number): string {
  const text = String(value ?? '').trim();
  if (!/^\+?[\d\s().-]+$/.test(text)) return '';
  const digits = text.replace(/\D/g, '');
  const match = /^(?:91|0)?([6-9]\d{9})$/.exec(digits);
  return match ? `91${match[1]}` : '';
}

export function getManualWhatsAppRecipient(order: OrderRecipient): string {
  const buyer = buyerRecipientKey(order.buyer);
  // Legacy manual orders may contain an account fallback. Require a number saved for this buyer.
  return buyer && order.whatsappRecipientBuyer === buyer ? normalizeManualWhatsAppPhone(order.phone) : '';
}

export const missingManualWhatsAppRecipient = 'WhatsApp unavailable · add or confirm the buyer number.';

// For a user-reviewed Web draft only. Automatic dispatch still requires a bound number.
export function manualWebRecipient(
  line: OrderRecipient & { buyerId?: string },
  buyers: readonly { id?: string; name?: string; phone?: string | number }[],
): string {
  const saved = getManualWhatsAppRecipient(line);
  if (saved) return saved;
  const name = buyerRecipientKey(line.buyer);
  if (!name) return '';
  const id = String(line.buyerId ?? '').trim().replace(/^#/, '');
  const matches = buyers.filter(b => id
    ? String(b.id ?? '').trim().replace(/^#/, '') === id
    : buyerRecipientKey(b.name) === name);
  if (matches.length !== 1 || buyerRecipientKey(matches[0].name) !== name) return '';
  const phone = normalizeManualWhatsAppPhone(matches[0].phone);
  return ['919845012345', '919845000000'].includes(phone) ? '' : phone;
}

export function manualDraftStatus(
  lines: readonly OrderRecipient[],
  buyers: Parameters<typeof manualWebRecipient>[1],
) {
  const ready = lines.filter(line => manualWebRecipient(line, buyers)).length;
  if (!ready) return 'Unavailable';
  return ready === lines.length ? 'Web draft available' : 'Some Web drafts available';
}


type RegisteredBuyer = {
  id?: string; name?: string; phone?: string | number; type?: string;
  status?: string; deleted?: boolean; isDeleted?: boolean; isArchived?: boolean;
};

// Only placement can promote a registry match. Retries use the saved binding.
export function bindManualBuyer(
  line: OrderRecipient & { buyerId?: string },
  buyers: readonly RegisteredBuyer[],
  deletedIds: readonly string[] = [],
) {
  if (!isManualOrder(line) || line.whatsappRecipientBuyer) return line;
  const key = buyerRecipientKey(line.buyer);
  const idKey = (value?: string) => String(value || '').trim().replace(/^#/, '');
  const matches = buyers.filter(b => buyerRecipientKey(b.name) === key &&
    (!line.buyerId || idKey(line.buyerId) === idKey(b.id)));
  if (!key || matches.length !== 1) return line;
  const buyer = matches[0];
  const id = idKey(buyer.id);
  if (!id || (buyer.type && buyer.type !== 'buyers') || (!buyer.type && !/^BUY-/i.test(id))
    || buyer.deleted || buyer.isDeleted || buyer.isArchived
    || (buyer.status && buyer.status.trim().toLowerCase() !== 'active')
    || deletedIds.some(x => idKey(x).toLowerCase() === id.toLowerCase())) return line;
  const phone = manualWebRecipient(line, buyers);
  if (!phone || buyers.some(other => other !== buyer && normalizeManualWhatsAppPhone(other.phone) === phone)) return line;
  return { ...line, phone: phone.slice(2), whatsappRecipientBuyer: key };
}
