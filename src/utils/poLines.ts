import { getSubOrderStableKey } from './orderNotificationMerge';
import { getPoWhatsAppStatus } from './poNotificationStatus';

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
