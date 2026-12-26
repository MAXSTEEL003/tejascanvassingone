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
