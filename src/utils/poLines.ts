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
export function storedFailedRetryLine(rows: any[], displayed: any) {
  const matches = displayed.id
    ? rows.filter(row => row.id === displayed.id)
    : rows.filter(row => getSubOrderStableKey(row) === getSubOrderStableKey(displayed));
  if (matches.length !== 1) return null;
  const stored = matches[0];
  if (displayed.buyerRequestNo && (stored.buyerRequestNo || stored.orderNo || stored.id) !== displayed.buyerRequestNo) return null;
  return failedRetryLine(rows, getSubOrderStableKey(stored))[0] ?? null;
}
