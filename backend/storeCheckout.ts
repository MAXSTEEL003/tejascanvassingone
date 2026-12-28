import type { Firestore } from 'firebase-admin/firestore';

export class CheckoutConflict extends Error {}
export class InvalidCheckout extends Error {}

function field(value: unknown, required = false) {
  if (value == null && !required) return '';
  if (typeof value !== 'string' || value.length > 500 || (required && !value.trim()))
    throw new InvalidCheckout();
  return value.trim();
}

// One source request per priced line keeps approval, PO generation and supplier
// correspondence on the same quantities and rates, including mixed carts.
export async function checkout(db: Firestore, user: { uid: string; email?: string }, body: any) {
  const key = field(body?.key, true);
  if (
    !/^[a-f0-9-]{36}$/.test(key) ||
    !Array.isArray(body.lines) ||
    !body.lines.length ||
    body.lines.length > 100
  )
    throw new InvalidCheckout();
  const lines = body.lines.map((item: any) => {
    const qty = item?.qty,
      rate = item?.rate;
    const cents = Math.round(qty * rate * 100);
    if (
      !Number.isFinite(qty) ||
      !Number.isFinite(rate) ||
      qty <= 0 ||
      rate <= 0 ||
      !Number.isSafeInteger(cents) ||
      cents <= 0
    )
      throw new InvalidCheckout();
    return {
      productId: field(item.productId, true),
      product: field(item.product, true),
      brand: field(item.brand),
      supplier: field(item.supplier, true),
      qty,
      rate,
      totalAmount: cents / 100,
      total: '₹ ' + (cents / 100).toLocaleString('en-IN'),
      address: field(item.address, true),
      destination: field(item.destination),
      deliveryLocationId: field(item.deliveryLocationId),
      deliveryLocationName: field(item.deliveryLocationName),
      deliveryLocationType: field(item.deliveryLocationType),
    };
  });
  const buyer = field(body.buyer, true);
  const base = {
    buyer,
    phone: field(body.phone),
    gstin: field(body.gstin),
    loadingDays: body.loadingDays,
    initials: buyer
      .split(/\s+/)
      .map((s) => s[0])
      .join('')
      .toUpperCase()
      .slice(0, 2),
  };
  if (!Number.isInteger(base.loadingDays) || base.loadingDays < 1 || base.loadingDays > 365)
    throw new InvalidCheckout();
  const signature = JSON.stringify([base, lines]);
  const receipt = db.collection('store_checkout_receipts').doc(key);
  const counter = db.collection('store_sequences').doc('orders');
  const now = new Date();
  const date = now
    .toLocaleDateString('en-GB', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    })
    .replaceAll(' ', '-');
  return db.runTransaction(async (tx) => {
    const prior = (await tx.get(receipt)).data();
    if (prior) {
      if (prior.uid !== user.uid || prior.signature !== signature) throw new CheckoutConflict();
      return { orders: prior.orders, replayed: true };
    }
    // Check fresh catalog data in the same transaction. A replay returns the
    // original confirmation even if the catalog price has since changed.
    for (const line of lines) {
      if (line.productId.includes('/') || line.productId.startsWith('prod-')) throw new InvalidCheckout();
      const listing = (await tx.get(db.collection('store_catalog').doc(line.productId))).data();
      if (!listing || listing.status !== 'Active' || listing.price !== line.rate ||
          listing.name !== line.product) throw new InvalidCheckout();
      const products = db.collection('product_inventory');
      const current = await tx.get(products.doc(line.productId));
      const product = current.exists
        ? current.data()
        : (await tx.get(products.doc('#' + line.productId))).data();
      if (
        !product ||
        product.isDeleted ||
        product.deleted ||
        ['Discontinued', 'Restocking'].includes(product.status) ||
        String(product.name).trim() !== line.product
      )
        throw new InvalidCheckout();
    }
    // Reserve a new range above the legacy browser counter. Never reuse old IDs.
    let next = (await tx.get(counter)).data()?.next ?? 100000;
    if (!Number.isSafeInteger(next) || next < 100000) throw new CheckoutConflict();
    const ids: string[] = [];
    for (let attempt = 0; ids.length < lines.length && attempt < 10; attempt++) {
      const candidates = Array.from({ length: lines.length - ids.length }, () => 'SO-' + next++);
      const checks = await Promise.all(
        candidates.map(async (id) => {
          const refs = ['procurement_requests', 'placed_orders'].flatMap((name) =>
            [id, '#' + id].map((k) => db.collection(name).doc(k)),
          );
          return (await tx.getAll(...refs)).every((s) => !s.exists);
        }),
      );
      ids.push(...candidates.filter((_, i) => checks[i]));
    }
    if (ids.length !== lines.length) throw new CheckoutConflict();
    const orders = ids.map((id, i) => ({
      ...base,
      ...lines[i],
      id,
      orderNo: id,
      buyerRequestNo: id,
      subOrderNo: id,
      buyerId: user.uid,
      userId: user.uid,
      ...(user.email ? { buyerEmail: user.email } : {}),
      createdAt: now.toISOString(),
      date,
      urgency: 'Normal',
      status: 'Pending Approval',
      color: 'zinc',
      paymentMethod: 'Pay on Delivery / Mill Settlement',
      orderType: 'store',
    }));
    tx.set(counter, { next }, { merge: true });
    orders.forEach((row) => tx.create(db.collection('procurement_requests').doc(row.id), row));
    tx.create(receipt, { uid: user.uid, signature, orders });
    return { orders, replayed: false };
  });
}
