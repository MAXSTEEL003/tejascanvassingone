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
  if (text.startsWith('+') && !/^91[6-9]\d{9}$/.test(digits)) return '';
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

// Placement and explicitly reviewed retries use the same exact buyer checks.
export function bindManualBuyer(
  line: OrderRecipient & { buyerId?: string },
  buyers: readonly RegisteredBuyer[],
  deletedIds: readonly string[] = [],
) {
  if (!isManualOrder(line) || line.whatsappRecipientBuyer) return line;
  const contact = lookupBuyerContact(line, buyers, deletedIds);
  if (!contact || contact.shared) return line;
  const { phone, key } = contact;
  return { ...line, phone: phone.slice(2), whatsappRecipientBuyer: key };
}


// A shared number may be displayed for explicit review, never auto-bound.
export function savedRetryContact(
  line: OrderRecipient & { buyerId?: string },
  buyers: readonly RegisteredBuyer[],
  deletedIds: readonly string[] = [],
) {
  return lookupBuyerContact(line, buyers.map(b => /^buyer$/i.test(b.type || '') ? { ...b, type: 'buyers' } : b), deletedIds);
}

function lookupBuyerContact(
  line: OrderRecipient & { buyerId?: string },
  buyers: readonly RegisteredBuyer[],
  deletedIds: readonly string[] = [],
) {
  if (!isManualOrder(line)) return null;
  const key = buyerRecipientKey(line.buyer);
  const idKey = (value?: string) => String(value || '').trim().replace(/^#/, '');
  const matches = buyers.filter(b => buyerRecipientKey(b.name) === key &&
    (!line.buyerId || idKey(line.buyerId) === idKey(b.id)));
  if (!key || matches.length !== 1) return null;
  const buyer = matches[0];
  const id = idKey(buyer.id);
  if (!id || (buyer.type && buyer.type !== 'buyers') || (!buyer.type && !/^BUY-/i.test(id))
    || buyer.deleted || buyer.isDeleted || buyer.isArchived
    || (buyer.status && buyer.status.trim().toLowerCase() !== 'active')
    || deletedIds.some(x => idKey(x).toLowerCase() === id.toLowerCase())) return null;
  const phone = manualWebRecipient({ ...line, phone: '', whatsappRecipientBuyer: '' }, buyers);
  if (!phone) return null;
  const shared = buyers.some(other => other !== buyer && normalizeManualWhatsAppPhone(other.phone) === phone);
  return { id, key, phone, shared };
}

// Resolve only missing bindings. Never use a legacy account phone as a buyer contact.
export function resolveRetryBuyer(
  line: OrderRecipient & { buyerId?: string },
  buyers: readonly RegisteredBuyer[],
  deletedIds: readonly string[],
) {
  if (!isManualOrder(line) || getManualWhatsAppRecipient(line)) return line;
  return bindManualBuyer({ ...line, phone: '', whatsappRecipientBuyer: '' }, buyers, deletedIds);
}

// Merge contacts into the latest snapshot without replacing concurrent business edits.
export function retryContactFields(
  current: any, before: any[], reviewed: any[], keyOf: (line: any) => string, targetKey?: string,
) {
  if (!current || current.isArchived || current.isDeleted || before.length !== reviewed.length) return null;
  const grouped = Array.isArray(current.originalOrders) && current.originalOrders.length > 0;
  const rows: any[] = grouped ? current.originalOrders : [current];
  if (targetKey) {
    if (before.length !== 1 || keyOf(before[0]) !== targetKey) return null;
  } else if (rows.length !== before.length) return null;
  const updated = [...rows];
  for (const [index, old] of before.entries()) {
    const key = keyOf(old);
    const hits = rows.filter(row => keyOf(row) === key);
    if (!key || hits.length !== 1 || before.filter(row => keyOf(row) === key).length !== 1) return null;
    const row = hits[0];
    if (buyerRecipientKey(row.buyer) !== buyerRecipientKey(old.buyer)
      || row.buyerId !== old.buyerId || isManualOrder(row) !== isManualOrder(old)
      || (row.phone ?? '') !== (old.phone ?? '')
      || row.whatsappRecipientBuyer !== old.whatsappRecipientBuyer) return null;
    if (!targetKey && (!isManualOrder(old) || getManualWhatsAppRecipient(old))) continue;
    const phone = getManualWhatsAppRecipient(reviewed[index]);
    if (!phone || buyerRecipientKey(reviewed[index].buyer) !== buyerRecipientKey(row.buyer)) return null;
    const contact = { phone: phone.slice(2), whatsappRecipientBuyer: buyerRecipientKey(row.buyer) };
    if (!grouped) return contact;
    updated[rows.indexOf(row)] = { ...row, ...contact };
  }
  return grouped ? { originalOrders: updated } : null;
}
