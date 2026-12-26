import { normalizeManualWhatsAppPhone } from '../utils/manualOrderWhatsApp';
import { summarizeOfflineMessages } from '../utils/offlineWhatsApp';
import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Loader2, Mail, MessageCircle, Plus, Send, Trash2 } from 'lucide-react';
import { cn, formatINR, getRegisteredSuppliers, removeDeletedPlacedOrderId, sanitizeSupplierName } from '../lib/utils';
import { getCollectionDocs, createOfflinePlacedOrder, runPlacedOrderTransaction, waitForAuthenticatedFirebaseUser } from '../lib/firebase';
import { dispatchOrderPlacedWhatsApp, sanitizeBrandName } from '../lib/whatsapp';
import { dispatchPurchaseOrderEmail } from '../services/poEmailClient';
import { generateSupplierPOEmailHtml, isAuthenticSupplierEmail, resolveSupplierProfile } from '../utils/poEmailTemplate';
import { getSupplierCode, invalidateOperationalOrdersCache } from '../utils/orderOperations';
import ManualOrderForm, { ManualOrderDialog, type ManualOrderDraft } from './ManualOrderForm';
import merchantsDirectory from '../data/merchants_directory.json';

type OfflineSubOrderDraft = Omit<ManualOrderDraft, 'supplier'> & { key: string };

type PlacedOfflineOrder = Record<string, any>;
type Stakeholder = Record<string, any> & { id: string; name: string };

type OfflineOrderComposerProps = {
  supplierOptions: string[];
  initialOrder?: PlacedOfflineOrder | null;
  onPlaced: (order: PlacedOfflineOrder) => void;
  onClose: () => void;
};

const makeDraft = (): OfflineSubOrderDraft => ({
  key: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
  buyer: '',
  phone: '',
  product: '',
  qty: '',
  rate: '',
  urgency: 'Standard',
  loadingDays: 0,
  unloadingPoint: 'shop',
  remarks: '',
});

function readLocalPlacedOrders(): PlacedOfflineOrder[] {
  try {
    const raw = localStorage.getItem('placed_orders');
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function persistOrderLocally(order: PlacedOfflineOrder): void {
  const existing = readLocalPlacedOrders().filter((item) => String(item?.id) !== String(order.id));
  localStorage.setItem('placed_orders', JSON.stringify([order, ...existing]));
  localStorage.removeItem('placed_orders_cleared_all');
  localStorage.removeItem('cleared_placed_orders');
  localStorage.removeItem('cached_operational_orders');
  invalidateOperationalOrdersCache();
  window.dispatchEvent(new CustomEvent('placed-orders-updated'));
  window.dispatchEvent(new CustomEvent('operational-orders-updated'));
  window.dispatchEvent(new CustomEvent('ledgers-updated'));
}

function formatOrderDate(date: Date): string {
  return new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  }).format(date).replace(/ /g, '-');
}

function normalizeSupplierKey(value: string): string {
  return String(value || '').trim().toUpperCase()
    .replace(/\s*\(LLC\)/gi, '')
    .replace(/\s*PVT\.?\s*LTD\.?/gi, '')
    .replace(/\s*\(P\)\s*LTD\.?/gi, '')
    .replace(/[^A-Z0-9]/g, '');
}

function makeOfflinePoNumber(date: Date): string {
  const datePart = date.toISOString().slice(0, 10).replace(/-/g, '');
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const suffix = Array.from({ length: 6 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
  return `OFF-PO-${datePart}-${suffix}`;
}

export default function OfflineOrderComposer({ supplierOptions, initialOrder, onPlaced, onClose }: OfflineOrderComposerProps) {
  const [supplier, setSupplier] = useState('');
  const [supplierEmail, setSupplierEmail] = useState(initialOrder?.sellerEmail || '');
  const [subOrders, setSubOrders] = useState<OfflineSubOrderDraft[]>(() => [makeDraft()]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [createdOrder, setCreatedOrder] = useState<PlacedOfflineOrder | null>(initialOrder ?? null);
  const [isSaving, setIsSaving] = useState(false);
  const [sending, setSending] = useState<'email' | 'whatsapp' | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [composeUrl, setComposeUrl] = useState('');
  const [supplierRecords, setSupplierRecords] = useState<Stakeholder[]>([]);
  const [registeredBuyers, setRegisteredBuyers] = useState<Stakeholder[]>([]);
  const [inventoryProducts, setInventoryProducts] = useState<Record<string, any>[]>(() => {
    try {
      const parsed = JSON.parse(localStorage.getItem('product_inventory') || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });

  const registeredSupplierNames = useMemo(() => {
    const savedSuppliers: Stakeholder[] = [];
    try {
      const saved = JSON.parse(localStorage.getItem('stakeholders_v2') || 'null');
      if (Array.isArray(saved?.suppliers)) savedSuppliers.push(...saved.suppliers.filter((item: any) => item?.name));
    } catch {}
    const records = [...savedSuppliers, ...supplierRecords, ...getRegisteredSuppliers() as Stakeholder[]];
    return Array.from(new Set(records.map((item) => item?.name?.trim()).filter(Boolean) as string[]))
      .sort((a, b) => a.localeCompare(b));
  }, [supplierRecords]);
  const supplierNames = useMemo(
    () => {
      const names = new Map<string, string>();
      [...supplierOptions, ...registeredSupplierNames].forEach((name) => {
        if (name?.trim()) names.set(name.trim().toUpperCase(), name.trim());
      });
      return Array.from(names.values()).sort((a, b) => a.localeCompare(b));
    },
    [registeredSupplierNames, supplierOptions],
  );
  const availableBrands = useMemo(() => {
    const supplierKey = normalizeSupplierKey(supplier);
    if (!supplierKey) return [];
    const deleted = new Set<string>();
    try {
      const raw = JSON.parse(localStorage.getItem('deleted_product_inventory_ids') || '[]');
      if (Array.isArray(raw)) raw.forEach((value: any) => deleted.add(String(value || '').trim().toLowerCase().replace(/^#/, '')));
    } catch {}
    const brands = new Set<string>();
    inventoryProducts.forEach((product) => {
      const id = String(product?.id || '').trim().toLowerCase().replace(/^#/, '');
      const name = String(product?.name || '').trim();
      if (!name || deleted.has(id) || deleted.has(name.toLowerCase())) return;
      if (normalizeSupplierKey(product?.supplier || '') !== supplierKey) return;
      brands.add(name);
      if (String(product.brand || '').trim()) brands.add(String(product.brand).trim());
    });
    return Array.from(brands).sort((a, b) => a.localeCompare(b));
  }, [inventoryProducts, supplier]);

  useEffect(() => {
    let active = true;
    const loadRegisteredData = async () => {
      const supplierMap = new Map<string, Stakeholder>();
      const buyerMap = new Map<string, Stakeholder>();
      let deletedStakeholderIds = new Set<string>();
      try {
        const deletedRaw = JSON.parse(localStorage.getItem('deleted_stakeholder_ids') || '[]');
        if (Array.isArray(deletedRaw)) {
          deletedStakeholderIds = new Set(deletedRaw.map((id: any) => String(id).trim().toLowerCase().replace(/^#/, '')));
        }
        const saved = JSON.parse(localStorage.getItem('stakeholders_v2') || 'null');
        (Array.isArray(saved?.suppliers) ? saved.suppliers : []).forEach((record: any) => {
          if (record?.name && !deletedStakeholderIds.has(String(record.id || '').toLowerCase().replace(/^#/, ''))) supplierMap.set(record.name.trim().toUpperCase(), { ...record, id: String(record.id || record.name), name: record.name.trim() });
        });
        (Array.isArray(saved?.buyers) ? saved.buyers : []).forEach((record: any) => {
          if (record?.name && !deletedStakeholderIds.has(String(record.id || '').toLowerCase().replace(/^#/, ''))) buyerMap.set(record.name.trim().toUpperCase(), { ...record, id: String(record.id || record.name), name: record.name.trim() });
        });
        getRegisteredSuppliers().forEach((record: any) => {
          if (record?.name && !deletedStakeholderIds.has(String(record.id || '').toLowerCase().replace(/^#/, ''))) supplierMap.set(record.name.trim().toUpperCase(), { ...record, id: String(record.id || record.name), name: record.name.trim() });
        });
        (merchantsDirectory as any[]).forEach((record) => {
          if (record?.name && !buyerMap.has(record.name.trim().toUpperCase())) {
            buyerMap.set(record.name.trim().toUpperCase(), { ...record, id: String(record.id || record.name), name: record.name.trim() });
          }
        });
      } catch {}
      if (active) {
        setSupplierRecords(Array.from(supplierMap.values()));
        setRegisteredBuyers(Array.from(buyerMap.values()));
      }

      const authState = await waitForAuthenticatedFirebaseUser().catch(() => ({ authenticated: false } as any));
      if (!active || !authState.authenticated) return;
      const [stakeholders, cloudProducts] = await Promise.all([
        getCollectionDocs('stakeholders').catch(() => []),
        getCollectionDocs('product_inventory').catch(() => []),
      ]);
      if (!active) return;
      (stakeholders || []).forEach((record: any) => {
        if (!record?.name) return;
        if (deletedStakeholderIds.has(String(record.id || '').toLowerCase().replace(/^#/, ''))) return;
        const type = record.type || (String(record.id || '').toUpperCase().startsWith('SUP') ? 'suppliers' : 'buyers');
        const normalized = { ...record, id: String(record.id || record.name), name: record.name.trim() };
        if (type === 'suppliers') supplierMap.set(normalized.name.toUpperCase(), { ...supplierMap.get(normalized.name.toUpperCase()), ...normalized });
        if (type === 'buyers') buyerMap.set(normalized.name.toUpperCase(), { ...buyerMap.get(normalized.name.toUpperCase()), ...normalized });
      });
      setSupplierRecords(Array.from(supplierMap.values()));
      setRegisteredBuyers(Array.from(buyerMap.values()));
      const mergedProducts = new Map<string, Record<string, any>>();
      [...inventoryProducts, ...(cloudProducts || [])].forEach((product: any) => {
        if (product?.id && !String(product.id).toLowerCase().startsWith('prod-')) {
          mergedProducts.set(String(product.id), { ...mergedProducts.get(String(product.id)), ...product });
        }
      });
      setInventoryProducts(Array.from(mergedProducts.values()));
    };
    void loadRegisteredData();
    const reload = () => { void loadRegisteredData(); };
    window.addEventListener('stakeholders-updated', reload);
    window.addEventListener('inventory-updated', reload);
    return () => {
      active = false;
      window.removeEventListener('stakeholders-updated', reload);
      window.removeEventListener('inventory-updated', reload);
    };
  }, []);

  useEffect(() => {
    if (!supplier || createdOrder) return;
    const profile = resolveSupplierProfile(supplier);
    const record = supplierRecords.find((item) => item.name.toLowerCase() === supplier.trim().toLowerCase());
    const email = record?.email || profile.email || '';
    setSupplierEmail(isAuthenticSupplierEmail(email) ? email : '');
  }, [supplier, supplierRecords, createdOrder]);

  const close = () => {
    if (isSaving || sending) return;
    onClose();
    setCreatedOrder(null);
    setSupplier('');
    setSupplierEmail('');
    setSubOrders([makeDraft()]);
    setNotice('');
    setError('');
    setComposeUrl('');
    setSending(null);
  };

  const selectSupplier = (value: string) => {
    if (value === supplier) return;
    setSupplier(value);
    setSubOrders((current) => current.map((item) => ({ ...item, product: '' })));
  };

  const currentDraft = { ...subOrders[activeIndex], supplier };
  const setCurrentDraft: React.Dispatch<React.SetStateAction<ManualOrderDraft>> = (update) => {
    const next = typeof update === 'function' ? update(currentDraft) : update;
    if (next.supplier !== supplier) selectSupplier(next.supplier);
    setSubOrders((current) => current.map((item, index) => index === activeIndex ? { ...item, ...next } : item));
  };

  const placeOfflineOrder = async () => {
    if (isSaving) return;
    setError('');
    setNotice('');

    const cleanSupplier = sanitizeSupplierName(supplier, '');
    if (!cleanSupplier) {
      setError('Enter the supplier or mill name before placing this offline PO.');
      return;
    }
    if (subOrders.length === 0 || subOrders.some((item) => !item.buyer.trim() || !item.product.trim() || !Number.isFinite(Number(item.qty)) || !Number.isFinite(Number(item.rate)) || Number(item.qty) <= 0 || Number(item.rate) <= 0)) {
      setError('Each sub-order needs a buyer, product, quantity, and positive rate.');
      return;
    }

    setIsSaving(true);
    try {
      const authState = await waitForAuthenticatedFirebaseUser();
      if (!authState.authenticated) throw new Error('Sign in again before placing the offline order.');
      const now = new Date();
      let poId = '';
      for (let attempts = 0; attempts < 10; attempts += 1) {
        const candidate = makeOfflinePoNumber(now);
        if (readLocalPlacedOrders().some((item) => String(item?.id) === candidate)) continue;
        poId = candidate;
        break;
      }
      if (!poId) throw new Error('Could not reserve a unique offline PO number. Please try again.');

      const placedAt = now.toISOString();
      const subOrderRecords = subOrders.map((draft, index) => {
        const code = getSupplierCode(cleanSupplier);
        const supplierSubOrderNo = `${poId.replace(/^OFF-PO-/, 'OFF-SO-')}-${String(index + 1).padStart(2, '0')}`;
        const buyer = draft.buyer.trim();
        const product = draft.product.trim();
        const qty = Number(draft.qty);
        const rate = Number(draft.rate);
        const initials = buyer.split(/\s+/).filter(Boolean).map((part) => part[0]).join('').slice(0, 2).toUpperCase() || 'TC';
        return {
          id: `${poId}-${index + 1}`,
          orderNo: supplierSubOrderNo,
          subOrderNo: supplierSubOrderNo,
          supplierSubOrderNo,
          buyerRequestNo: `OFF-REQ-${poId.slice('OFF-PO-'.length)}-${String(index + 1).padStart(2, '0')}`,
          poNumber: poId,
          orderType: 'offline',
          isOfflineOrder: true,
          buyer,
          phone: normalizeManualWhatsAppPhone(draft.phone).slice(2),
          supplier: cleanSupplier,
          supplierCode: code,
          product,
          brand: product,
          qty,
          rate,
          urgency: draft.urgency,
          status: 'Approved',
          isArrived: false,
          initials,
          loadingDays: Math.max(0, Number(draft.loadingDays) || 0),
          unloadingPoint: draft.unloadingPoint.trim() || 'shop',
          remarks: draft.remarks.trim(),
          date: formatOrderDate(now),
          createdAt: placedAt,
          whatsappSent: false,
          whatsappStatus: 'Not Sent',
        };
      });

      const totalQty = subOrderRecords.reduce((sum, item) => sum + item.qty, 0);
      const totalValue = subOrderRecords.reduce((sum, item) => sum + item.qty * item.rate, 0);
      const uniqueBuyers = Array.from(new Set(subOrderRecords.map((item) => item.buyer)));
      const configuredSenderEmail = localStorage.getItem('companyEmail') || '';
      const senderEmail = configuredSenderEmail && !configuredSenderEmail.includes('riceaggregator.com')
        ? configuredSenderEmail
        : 'nani@tejasc.in';
      const cleanSupplierEmail = isAuthenticSupplierEmail(supplierEmail) ? supplierEmail.trim() : '';
      const order: PlacedOfflineOrder = {
        id: poId,
        poNumber: poId,
        purchaseOrderNo: poId,
        batchId: poId,
        orderType: 'offline',
        source: 'offline-direct',
        isOfflineOrder: true,
        officialPlacedAt: placedAt,
        createdAt: placedAt,
        placedAt,
        date: formatOrderDate(now),
        items: `${totalQty.toFixed(2)} QTLS`,
        total: `₹ ${formatINR(totalValue)}`,
        status: 'Awaiting Settlement',
        progress: 0,
        origin: 'Consolidated Hub',
        destination: uniqueBuyers.length === 1 ? subOrderRecords[0].unloadingPoint : 'Multiple Destinations',
        buyer: uniqueBuyers.length === 1 ? uniqueBuyers[0] : `${uniqueBuyers.length} Buyers`,
        supplier: cleanSupplier,
        originalOrders: subOrderRecords,
        purchaseOrderSent: false,
        poEmailStatus: 'Not Sent',
        poEmailError: undefined,
        whatsappSent: false,
        whatsappStatus: 'Not Sent',
        whatsappError: undefined,
        companyEmail: senderEmail,
        sellerEmail: cleanSupplierEmail,
        qty: totalQty,
        rate: Number((totalValue / totalQty).toFixed(2)),
        product: subOrderRecords[0].product,
        brand: subOrderRecords[0].product,
        initials: subOrderRecords[0].initials,
        urgency: 'Standard',
        offlineOrderNote: 'Entered directly from an order agreed outside the app. No approval workflow or automatic notifications.',
        dispatchedBuyers: uniqueBuyers.map((name) => ({
          name,
          phone: subOrderRecords.find((item) => item.buyer === name)?.phone || '',
        })),
      };

      await createOfflinePlacedOrder(order);
      removeDeletedPlacedOrderId(poId);
      persistOrderLocally(order);
      onPlaced(order);
      setCreatedOrder(order);
      setNotice('Placed successfully. No email or WhatsApp messages were sent.');
    } catch (placeError: any) {
      setError(placeError?.message || 'Could not place the offline PO. Please try again.');
    } finally {
      setIsSaving(false);
    }
  };

  const saveNotificationUpdate = async (
    orderId: string,
    getUpdate: (current: PlacedOfflineOrder) => Record<string, unknown>,
  ) => {
    const result = await runPlacedOrderTransaction(orderId, (current) => ({ updateFields: getUpdate(current) }));
    if (!result?.data || result.aborted) throw new Error('Could not save the notification result to this PO.');
    persistOrderLocally(result.data);
    setCreatedOrder(result.data);
    onPlaced(result.data);
  };

  const sendSupplierEmail = async () => {
    if (!createdOrder) return;
    if (!isAuthenticSupplierEmail(supplierEmail)) {
      setError('Add a valid supplier email before sending the PO.');
      return;
    }
    if (!window.confirm(`Send purchase order ${createdOrder.id} to ${supplierEmail}?`)) return;

    setSending('email');
    setError('');
    setNotice('Sending the purchase order email…');
    try {
      const emailHtml = generateSupplierPOEmailHtml(createdOrder.supplier, createdOrder, createdOrder.originalOrders || []);
      const emailText = [
        `Purchase Order: ${createdOrder.id}`,
        `Supplier: ${createdOrder.supplier}`,
        `Total Quantity: ${createdOrder.qty} QTLS`,
        '',
        ...(createdOrder.originalOrders || []).map((item: any) => `${item.orderNo} | ${item.buyer} | ${item.product} | ${item.qty} QTLS @ ₹${item.rate}`),
      ].join('\n');
      const result = await dispatchPurchaseOrderEmail({
        to: supplierEmail.trim(),
        from: createdOrder.companyEmail,
        subject: `Tejas Canvassing: Purchase Order ${createdOrder.id} - ${createdOrder.supplier}`,
        html: emailHtml,
        text: emailText,
        orderId: createdOrder.id,
        poNumber: createdOrder.id,
        supplierName: createdOrder.supplier,
        orderDetails: createdOrder,
        manualOfflineSend: true,
      });
      if (result.status !== 'Simulated') {
        await saveNotificationUpdate(createdOrder.id, (current) => ({
          sellerEmail: supplierEmail.trim(),
          ...(current.purchaseOrderSent && !result.isLiveSent ? {} : {
            purchaseOrderSent: result.isLiveSent,
            smtpMessageId: result.messageId || current.smtpMessageId,
            purchaseOrderSentAt: current.purchaseOrderSentAt || (result.isLiveSent ? new Date().toISOString() : null),
            poEmailStatus: result.status,
            poEmailError: result.error || null,
          }),
        }));
      }
      setComposeUrl(result.gmailComposeUrl || '');
      setNotice(result.isLiveSent ? 'Supplier PO email sent.' : `Email status: ${result.status}.`);
      if (result.error) setError(result.error);
    } catch (sendError: any) {
      setError(sendError?.message || 'Could not send the supplier email.');
      setNotice('The PO remains placed. Check delivery history before retrying.');
    } finally {
      setSending(null);
    }
  };

  const sendBuyerWhatsApp = async (subId?: string) => {
    if (!createdOrder) return;
    const candidates = (createdOrder.originalOrders || []).filter((item: any) =>
      subId ? item.id === subId : !item.whatsappSent && !['Accepted', 'Sent', 'Delivered', 'Read'].includes(item.whatsappStatus));
    if (!candidates.length) {
      setNotice('All buyers have already been contacted. Use an individual resend if needed.');
      return;
    }
    const recipients = candidates.filter((item: any) => normalizeManualWhatsAppPhone(item.phone));
    if (recipients.length === 0) {
      setError('Add a 10-digit buyer phone number to at least one sub-order before sending WhatsApp.');
      return;
    }
    const contacts = recipients.map((item: any) => `${item.buyer} · +${normalizeManualWhatsAppPhone(item.phone)}`);
    if (!window.confirm(`Send WhatsApp order updates to these buyers?\n\n${contacts.join('\n')}`)) return;

    setSending('whatsapp');
    setError('');
    setNotice('Sending buyer WhatsApp messages…');
    try {
      const outcomes = new Map<string, Record<string, unknown>>();
      let sentCount = 0;
      let simulatedCount = 0;
      for (const recipient of recipients) {
        const result = await dispatchOrderPlacedWhatsApp({
          to: normalizeManualWhatsAppPhone(recipient.phone),
          subOrderId: recipient.id,
          previousMessageId: recipient.whatsappMessageId,
          manualOfflineSend: true,
          buyerName: recipient.buyer,
          brand: sanitizeBrandName(recipient.product || recipient.brand),
          qty: recipient.qty,
          rate: recipient.rate,
          orderId: createdOrder.id,
          poNumber: createdOrder.id,
        });
        if (result.simulated) {
          simulatedCount++;
          continue;
        }
        if (result.status === 409) {
          setError('Dispatch already started. Refresh this order before retrying.');
          continue;
        }
        const isSent = result.success && result.deliveryStatus !== 'Failed';
        if (isSent) sentCount++;
        outcomes.set(recipient.id, {
          buyer: recipient.buyer,
          whatsappSent: isSent,
          whatsappSentAt: isSent ? new Date().toISOString() : null,
          whatsappStatus: isSent ? (result.deliveryStatus || 'Accepted') : 'Failed',
          whatsappMessageId: result.messageId || null,
          whatsappError: isSent ? null : (result.error || 'WhatsApp could not be sent.'),
        });
      }
      if (outcomes.size > 0) {
        await saveNotificationUpdate(createdOrder.id, (current) => {
          const originalOrders = (current.originalOrders || []).map((item: any) => {
            const outcome = outcomes.get(item.id);
            if (!outcome || item.buyer !== outcome.buyer || (item.whatsappSent && !outcome.whatsappSent)) return item;
            if (item.whatsappMessageId && item.whatsappMessageId === outcome.whatsappMessageId) return item;
            const { buyer: _buyer, ...fields } = outcome;
            return { ...item, ...fields };
          });
          return {
            ...summarizeOfflineMessages(originalOrders),
            whatsappSentAt: sentCount ? new Date().toISOString() : (current.whatsappSentAt || null),
          };
        });
      }
      setNotice(simulatedCount
        ? `WhatsApp simulated for ${simulatedCount} of ${recipients.length} sub-orders.`
        : `WhatsApp accepted for ${sentCount} of ${recipients.length} buyers.`);
      const updatedSubs = candidates;
      if (recipients.length < updatedSubs.length) {
        setError(`${updatedSubs.length - recipients.length} sub-order${updatedSubs.length - recipients.length === 1 ? '' : 's'} had no valid phone number and were skipped.`);
      }
    } catch (sendError: any) {
      setError(sendError?.message || 'Could not send buyer WhatsApp messages.');
      setNotice('The PO remains placed. Check delivery history before retrying.');
    } finally {
      setSending(null);
    }
  };

  const inputClass = 'w-full rounded-xl border border-outline-variant/50 bg-surface-container-low px-3 py-2.5 text-sm text-on-surface outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/15';

  if (createdOrder) {
    return (
      <ManualOrderDialog onClose={sending ? undefined : close}>
        <h2 className="mb-4 text-xl font-black">Offline order confirmation</h2>
        <div className="space-y-5">
          <div className="rounded-2xl border border-emerald-500/25 bg-emerald-500/5 p-4 sm:p-5">
            <div className="flex items-start gap-3">
              <div className="rounded-xl bg-emerald-500/10 p-2 text-emerald-600 dark:text-emerald-400"><CheckCircle2 className="h-5 w-5" /></div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-black text-on-surface">Offline PO placed</p>
                <p className="mt-1 text-xs text-secondary">{createdOrder.id} · {createdOrder.supplier} · {Number(createdOrder.qty).toFixed(2)} QTLS</p>
                <p className="mt-2 text-xs font-semibold text-emerald-700 dark:text-emerald-300">No email or WhatsApp messages were sent automatically.</p>
              </div>
            </div>
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            <div className="rounded-2xl border border-outline-variant/40 bg-surface-container-lowest p-4">
              <div className="mb-3 flex items-center gap-2 text-sm font-black"><Mail className="h-4 w-4 text-primary" /> Supplier email <span className="ml-auto text-[10px] font-bold uppercase text-secondary">{createdOrder.poEmailStatus}</span></div>
              <label className="mb-1.5 block text-[10px] font-bold uppercase tracking-wider text-secondary">Recipient</label>
              <input className={inputClass} type="email" value={supplierEmail} onChange={(event) => setSupplierEmail(event.target.value)} placeholder="supplier@example.com" />
              <button type="button" onClick={sendSupplierEmail} disabled={sending !== null} className="mt-3 inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-xl bg-primary px-3 py-2 text-xs font-black uppercase tracking-wider text-on-primary disabled:opacity-60">
                {sending === 'email' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                {createdOrder.purchaseOrderSent ? 'Resend supplier PO' : 'Send supplier PO'}
              </button>
              {composeUrl && <a className="mt-2 block text-center text-xs font-bold text-primary underline" href={composeUrl} target="_blank" rel="noreferrer">Open Gmail compose</a>}
            </div>

            <div className="rounded-2xl border border-outline-variant/40 bg-surface-container-lowest p-4">
              <div className="mb-2 flex items-center gap-2 text-sm font-black"><MessageCircleIcon /> Buyer WhatsApp <span className="ml-auto text-[10px] font-bold uppercase text-secondary">{createdOrder.whatsappStatus}</span></div>
              <p className="mb-3 text-xs leading-relaxed text-secondary">Bulk send skips accepted messages. Use Resend to repeat a specific message.</p>
              <div className="space-y-1.5">
                {(createdOrder.originalOrders || []).map((item: any) => (
                  <div key={item.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-surface-container-low px-2.5 py-2 text-[11px]">
                    <span className="min-w-0 truncate font-bold">{item.buyer}</span>
                    <span>{item.whatsappStatus || 'Not Sent'}</span>
                    <button type="button" disabled={sending !== null || !normalizeManualWhatsAppPhone(item.phone)} className="font-bold text-emerald-700 dark:text-emerald-300 disabled:opacity-50" onClick={() => sendBuyerWhatsApp(item.id)}>
                      {item.whatsappSent ? 'Resend' : 'Send'}
                    </button>
                    <input
                      disabled={sending !== null}
                      aria-label={`${item.buyer} phone number for WhatsApp`}
                      className="w-36 shrink-0 rounded-lg border border-outline-variant/40 bg-surface px-2 py-1.5 text-right text-[10px] font-semibold text-on-surface outline-none focus:border-emerald-500"
                      inputMode="tel"
                      placeholder="Add phone"
                      value={item.phone || ''}
                      onChange={(event) => setCreatedOrder((current) => current ? {
                        ...current,
                        originalOrders: (current.originalOrders || []).map((sub: any) => sub.id === item.id
                          ? { ...sub, phone: event.target.value }
                          : sub),
                      } : current)}
                    />
                  </div>
                ))}
              </div>
              <button type="button" onClick={() => sendBuyerWhatsApp()} disabled={sending !== null} className="mt-3 inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-xl border border-emerald-600 bg-emerald-600 px-3 py-2 text-xs font-black uppercase tracking-wider text-white disabled:opacity-60">
                {sending === 'whatsapp' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                Send buyer WhatsApp
              </button>
            </div>
          </div>
          {notice && <p role="status" className="rounded-xl bg-surface-container-low px-3 py-2 text-xs font-semibold text-secondary">{notice}</p>}
          {error && <p role="alert" className="rounded-xl border border-rose-500/20 bg-rose-500/5 px-3 py-2 text-xs font-semibold text-rose-700 dark:text-rose-300">{error}</p>}
        </div>

        <button type="button" onClick={close} className="mt-4 rounded-xl border px-4 py-2">Done</button>
      </ManualOrderDialog>
    );
  }

  return (
    <ManualOrderForm
      offline
      busy={isSaving}
      newOrder={currentDraft}
      setNewOrder={setCurrentDraft}
      availableBuyers={registeredBuyers}
      availableSuppliers={supplierNames.map((name) => ({ name }))}
      availableBrands={availableBrands}
      inventoryProducts={supplier ? inventoryProducts : []}
      handleSupplierChange={selectSupplier}
      buyerPhone={(name) => {
        const buyer = registeredBuyers.find((item) => item.name.toLowerCase() === name.trim().toLowerCase());
        return name === currentDraft.buyer
          ? currentDraft.phone
          : normalizeManualWhatsAppPhone(buyer?.phone || buyer?.mobile || buyer?.phoneNumber);
      }}
      onClose={close}
      onConfirm={placeOfflineOrder}
    >
      <div className="mb-5 flex flex-wrap items-center gap-2">
        {subOrders.map((item, index) => (
          <button key={item.key} type="button" onClick={() => setActiveIndex(index)}
            aria-pressed={activeIndex === index}
            className={cn('rounded-xl border px-3 py-2 text-xs font-bold', activeIndex === index && 'border-primary text-primary')}>
            Sub-order {index + 1}
          </button>
        ))}
        <button type="button" className="inline-flex items-center gap-1 rounded-xl border px-3 py-2 text-xs font-bold"
          onClick={() => {
            setSubOrders((current) => [...current, makeDraft()]);
            setActiveIndex(subOrders.length);
          }}>
          <Plus className="size-4" /> Add sub-order
        </button>
        {subOrders.length > 1 && (
          <button type="button" aria-label="Remove selected sub-order" className="rounded-xl border p-2"
            onClick={() => {
              setSubOrders((current) => current.filter((_, index) => index !== activeIndex));
              setActiveIndex(Math.max(0, activeIndex - 1));
            }}>
            <Trash2 className="size-4" />
          </button>
        )}
      </div>
      {error && <p role="alert" className="mb-4 text-sm text-red-600">{error}</p>}
    </ManualOrderForm>
  );
}

function MessageCircleIcon() {
  return <MessageCircle className="h-4 w-4 text-emerald-600" />;
}
