export const isOrderArrived = (order: any): boolean => {
  if (!order) return false;
  const statusStr = String(order.status || '').toLowerCase().trim();
  const progress = Number(order.progress) || 0;
  if (statusStr === 'arrived' || statusStr === 'delivered' || progress >= 100) {
    return true;
  }
  if (order.arrivalHistory && Array.isArray(order.arrivalHistory) && order.arrivalHistory.length > 0) {
    const totalArrived = order.arrivalHistory.reduce((sum: number, h: any) => sum + (Number(h.qty) || 0), 0);
    const ordered = Number(order.totalQty || order.qty) || 0;
    if (ordered > 0 && totalArrived >= ordered) return true;
  }
  return false;
};

export const isOrderDelivered = (order: any): boolean => {
  if (!order) return false;
  const s = String(order.status || '').toLowerCase().trim();
  const p = Number(order.progress) || 0;
  return isOrderArrived(order) || s === 'arrived' || s === 'delivered' || s === 'unloaded' || s === 'completed' || p >= 100;
};

export const isOrderDispatched = (order: any): boolean => {
  if (!order) return false;
  if (isOrderDelivered(order)) return true;
  const s = String(order.status || '').toLowerCase().trim();
  const p = Number(order.progress) || 0;
  const hasTruck = Boolean(order.truckNo || order.vehicleNo || order.lorryNo);
  return s === 'in transit' || s === 'dispatched' || s === 'loaded' || s === 'partial arrival' || (p >= 50 && p < 100) || hasTruck;
};

export const isOrderConfirmed = (order: any): boolean => {
  if (!order) return false;
  if (isOrderDispatched(order)) return true;
  const s = String(order.status || '').toLowerCase().trim();
  const p = Number(order.progress) || 0;
  return (
    s === 'confirmed' ||
    s === 'accepted' ||
    s === 'approved' ||
    s === 'awaiting grouping' ||
    s === 'awaiting settlement' ||
    s === 'pending loading' ||
    s === 'po sent' ||
    s === 'po generated' ||
    s === 'po dispatched' ||
    Boolean(order.parentBatchId) ||
    Boolean(order.isGroupedBatch) ||
    Boolean(order.poAcknowledged) ||
    Boolean(order.acknowledgedAt) ||
    p >= 25
  );
};

export type BuyerOrderStatus = 'ALL' | 'PENDING' | 'CONFIRMED' | 'DISPATCHED' | 'DELIVERED';

export function normalizeBuyerOrderStatus(value: unknown): BuyerOrderStatus {
  switch (value) {
    case 'PENDING':
    case 'CONFIRMED':
    case 'DISPATCHED':
    case 'DELIVERED':
      return value;
    default:
      return 'ALL';
  }
}

export function normalizeBuyerOrderSearch(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, 160).toLowerCase() : '';
}

export function matchesBuyerOrder(order: any, search: string, status: BuyerOrderStatus): boolean {
  if (status === 'PENDING' && isOrderConfirmed(order)) return false;
  if (status === 'CONFIRMED' && !isOrderConfirmed(order)) return false;
  if (status === 'DISPATCHED' && !isOrderDispatched(order)) return false;
  if (status === 'DELIVERED' && !isOrderDelivered(order)) return false;
  return !search || [
    order.id, order.billNo, order.poNumber, order.subOrderNo, order.supplierSubOrderNo,
    order.buyerRequestNo, order.items, order.product, order.brand, order.supplier,
  ].some(value => String(value ?? '').toLowerCase().includes(search));
}
