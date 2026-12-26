export function isOfflinePlacedOrder(order: unknown, ...references: unknown[]): boolean {
  const data = order as Record<string, unknown> | null | undefined;
  return data?.isOfflineOrder === true ||
    data?.orderType === 'offline' ||
    data?.source === 'offline-direct' ||
    [data?.id, data?.poNumber, data?.orderNo, data?.subOrderNo, ...references].some(
      (reference) => typeof reference === 'string' && /^#?OFF-(?:PO|SO|REQ)-/i.test(reference.trim()),
    );
}
