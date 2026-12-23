export type PoEmailDisplayStatus = 'Not attempted' | 'Queued' | 'Sending' | 'Sent' | 'Simulated'
  | 'Delivered' | 'Failed' | 'Delivery unconfirmed' | 'Acknowledged' | 'Opened';

export type PoWhatsAppDisplayStatus = 'Not attempted' | 'Queued' | 'Sending' | 'Accepted'
  | 'Delivered' | 'Simulated' | 'Failed' | 'Unavailable';

export function getPoEmailStatus(order: any, tracking?: any, sending = false): PoEmailDisplayStatus {
  if (sending || order?.poEmailStatus === 'Sending' || order?.poEmailStatus === 'In Progress' || tracking?.status === 'Sending') return 'Sending';
  if (order?.poEmailDryRun || order?.poEmailStatus === 'Simulated' || tracking?.status === 'Simulated') return 'Simulated';
  switch (tracking?.status) {
    case 'Acknowledged':
    case 'Delivered':
    case 'Delivery unconfirmed':
    case 'Opened':
      return tracking.status;
    case 'Bounced/Failed':
    case 'Failed':
      return 'Failed';
  }
  // Older versions told the tracker an email was sent when the Gmail draft was opened.
  const hasLegacyComposeEvent = tracking?.timeline?.some((event: { event?: string }) =>
    event.event === 'PO Email Sent via Direct Gmail Web');
  if (tracking?.gmailMessageId || order?.poEmailStatus === 'Sent') return 'Sent';
  if (order?.poEmailStatus === 'Failed') return 'Failed';
  if (!hasLegacyComposeEvent && (tracking?.status === 'Sent' || order?.purchaseOrderSent)) return 'Sent';
  if (tracking?.status === 'Queued' || order?.poEmailStatus === 'Pending' || order?.poEmailStatus === 'Queued') return 'Queued';
  return 'Not attempted';
}

export function getPoWhatsAppStatus(order: any, tracking?: any, sending = false): PoWhatsAppDisplayStatus {
  if (sending || ['Sending', 'In Progress'].includes(order?.whatsappStatus)) return 'Sending';
  if (order?.whatsappDryRun || order?.whatsappStatus === 'Simulated') return 'Simulated';
  if (order?.whatsappStatus === 'Delivered' || tracking?.whatsappStatus === 'Delivered') return 'Delivered';
  if (order?.whatsappStatus === 'Accepted' || tracking?.whatsappStatus === 'Accepted'
    || (order?.whatsappSent && !order?.whatsappStatus)) return 'Accepted';
  if (order?.whatsappStatus === 'Failed' || tracking?.whatsappStatus === 'Failed') return 'Failed';
  if (order?.whatsappStatus === 'Pending' || order?.whatsappStatus === 'Queued') return 'Queued';
  return 'Not attempted';
}

export function recordPoDraftOpened(orderId: string): void {
  try {
    sessionStorage.setItem(`po-draft-opened:${orderId}`, 'true');
  } catch {}
}

export function wasPoDraftOpened(orderId: string): boolean {
  try {
    return sessionStorage.getItem(`po-draft-opened:${orderId}`) === 'true';
  } catch {
    return false;
  }
}
