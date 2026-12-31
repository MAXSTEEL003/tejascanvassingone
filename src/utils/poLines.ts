import { buyerRecipientKey } from './manualOrderWhatsApp';
import { getSubOrderStableKey } from './orderNotificationMerge';
import { getPoWhatsAppStatus, type PoWhatsAppDisplayStatus } from './poNotificationStatus';

export function summarizePoLines(order: any) {
  const lines: any[] = Array.isArray(order.originalOrders) && order.originalOrders.length
    ? order.originalOrders : [order];
  const buyers = new Map<string, number>();
  const counts = new Map<PoWhatsAppDisplayStatus, number>();
  for (const line of lines) {
    const buyer = String(line.buyer || line.customerName || line.shopName || order.buyer || order.partyName || '')
      .trim().replace(/\s+/g, ' ').toUpperCase() || 'Unassigned buyer';
    buyers.set(buyer, (buyers.get(buyer) || 0) + 1);
    const status = getPoWhatsAppStatus(line);
    counts.set(status, (counts.get(status) || 0) + 1);
  }
  return { lines, buyers, counts };
}

export function failedRetryLine(lines: any[], key: string) {
  const matches = lines.filter(line => getSubOrderStableKey(line) === key);
  return key && matches.length === 1 && getPoWhatsAppStatus(matches[0]) === 'Failed' ? matches : [];
}

// Display numbering can pad or generate supplier references. Dispatch with the stored key.
export function checkStoredRetry(rows: any[], displayed: any) {
  const matches = rows.filter(row => {
    if (displayed.subOrderId) return row.subOrderId === displayed.subOrderId;
    if (displayed.id) return row.id === displayed.id;
    return getSubOrderStableKey(row) === getSubOrderStableKey(displayed);
  });
  if (matches.length !== 1) return { error: 'The saved order has no unique matching line. Check the order reference.' };
  const stored = matches[0];
  if ((displayed.id && stored.id && displayed.id !== stored.id) ||
      (displayed.buyerRequestNo && (stored.buyerRequestNo || stored.orderNo || stored.id) !== displayed.buyerRequestNo)) {
    return { error: 'The saved order reference changed. Review the updated order.' };
  }
  if (!buyerRecipientKey(stored.buyer) || buyerRecipientKey(stored.buyer) !== buyerRecipientKey(displayed.buyer) ||
      (displayed.buyerId ?? '') !== (stored.buyerId ?? '')) {
    return { error: 'The buyer on the saved order changed. Check the buyer before retrying.' };
  }
  const status = getPoWhatsAppStatus(stored);
  if (status !== 'Failed') return { error: `Saved WhatsApp status is “${status}”. No retry was sent.` };
  if (!failedRetryLine(rows, getSubOrderStableKey(stored)).length) {
    return { error: 'Multiple lines share the saved order reference. Check the order before retrying.' };
  }
  return { line: stored };
}

export function storedFailedRetryLine(rows: any[], displayed: any) {
  return checkStoredRetry(rows, displayed).line ?? null;
}
