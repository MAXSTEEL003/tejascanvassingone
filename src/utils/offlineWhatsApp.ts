export function summarizeOfflineMessages(lines: Record<string, any>[]) {
  const successful = lines.filter(line => line.whatsappSent);
  const status = !successful.length ? 'Failed' : successful.length !== lines.length ? 'Partial'
    : ['Read', 'Delivered', 'Sent', 'Accepted'].find((_, i, states) =>
      successful.every(line => states.slice(0, i + 1).includes(line.whatsappStatus))) || 'Accepted';
  return {
    originalOrders: lines,
    whatsappSent: successful.length > 0,
    whatsappStatus: status,
    whatsappError: lines.some(line => line.whatsappStatus === 'Failed') ? 'Some WhatsApp messages failed.' : null,
  };
}
