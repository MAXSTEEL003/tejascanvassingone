import { useEffect, useState } from 'react';
import { collection, doc, getDocFromServer, onSnapshot, query, runTransaction, where } from 'firebase/firestore';
import { db } from './firebase';

export type Listing = {
  about?: string; variant?: string; brand?: string; previousPrice?: number;
  id: string; name: string; supplier: string; price: number; category: string;
  image: string; promoBadge: string; isBestSeller: boolean;
  status: 'Active' | 'Restocking' | 'Hidden';
};

export function useMerchantCatalog(enabled: boolean, manage = false) {
  const [products, setProducts] = useState<Listing[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  const [attempt, retry] = useState(0);
  useEffect(() => {
    setProducts([]);
    setStatus('loading');
    if (!enabled) return;
    const catalog = collection(db, 'store_catalog');
    const source = manage ? catalog : query(catalog, where('status', 'in', ['Active', 'Restocking']));
    return onSnapshot(source, { includeMetadataChanges: true }, snapshot => {
      // Never promote an old cached listing or a pending local write to a live offer.
      if (snapshot.metadata.hasPendingWrites) return;
      if (snapshot.metadata.fromCache) {
        setStatus(navigator.onLine ? 'loading' : 'unavailable');
        setProducts([]);
        return;
      }
      setProducts(snapshot.docs.map(row => ({ ...row.data(), id: row.id } as Listing)));
      setStatus('ready');
    }, () => {
      setProducts([]);
      setStatus('unavailable');
    });
  }, [enabled, manage, attempt]);
  return { products, status, reload: () => retry(n => n + 1) };
}

export async function saveListing(id: string, form: {
  price: string; category: string; image: string; status: string; promoBadge: string; isBestSeller: boolean;
}) {
  const price = Number(form.price);
  const status = form.status;
  if (status !== 'Hidden' && status !== 'Active' && status !== 'Restocking') throw Error('Select a listing status.');
  if (status !== 'Hidden' && (!Number.isFinite(price) || price <= 0)) throw Error('Enter a positive merchant price before listing.');
  await runTransaction(db, async tx => {
    const product = await tx.get(doc(db, 'product_inventory', id));
    if (!product.exists()) throw Error('This product is no longer in inventory. Refresh and try again.');
    const stock = product.data();
    if (status !== 'Hidden' && stock.status === 'Discontinued') throw Error('Reactivate this product in inventory before listing.');
    if (status === 'Active' && stock.status === 'Restocking') throw Error('Choose Restocking while the product is out of stock.');
    // Only the merchant-facing fields belong in this document.
    const listing: Listing = {
      id, name: stock.name, supplier: stock.supplier || '', status,
      price: Number.isFinite(price) ? price : 0, image: form.image, category: form.category,
      promoBadge: form.promoBadge.trim(), isBestSeller: form.isBestSeller
    };
    const ref = doc(db, 'store_catalog', id);
    const previous = await tx.get(ref);
    const lastPrice = previous.data()?.price;
    const prior = lastPrice !== price ? lastPrice : previous.data()?.previousPrice;
    if (typeof prior === 'number' && prior > 0) listing.previousPrice = prior;
    tx.set(ref, listing);
  });
}

export async function confirmCartListings(items: {id: string; price: number}[]) {
  const results = await Promise.all(items.map(async item => {
    const row = await getDocFromServer(doc(db, 'store_catalog', item.id));
    return row.exists() && row.get('status') === 'Active' && row.get('price') === item.price;
  }));
  return results.length > 0 && results.every(Boolean);
}
