import { useLayoutEffect, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, Truck, X } from 'lucide-react';
import { cn } from '../lib/utils';
import { buyerRecipientKey, normalizeManualWhatsAppPhone } from '../utils/manualOrderWhatsApp';
import SearchableSelect from './SearchableSelect';

export type ManualOrderDraft = {
  buyer: string;
  phone: string;
  supplier: string;
  product: string;
  qty: string;
  rate: string;
  urgency: 'Critical' | 'Standard' | 'High';
  loadingDays: number;
  unloadingPoint: string;
  remarks: string;
};

type Props = {
  newOrder: ManualOrderDraft;
  setNewOrder: Dispatch<SetStateAction<ManualOrderDraft>>;
  availableBuyers: { name: string }[];
  availableSuppliers: { name: string }[];
  availableBrands: string[];
  inventoryProducts: { name?: string; brand?: string; supplier?: string }[];
  handleSupplierChange: (value: string) => void;
  onClose: () => void;
  onConfirm: () => void;
  offline?: boolean;
  busy?: boolean;
  buyerPhone?: (buyer: string) => string;
  children?: ReactNode;
};

export function ManualOrderDialog({ children, onClose }: { children: ReactNode; onClose?: () => void }) {
  return createPortal(
    <div
      className="fixed inset-0 z-[120] grid place-items-center bg-black/60 p-3 sm:p-4"
      onClick={(event) => { if (event.target === event.currentTarget) onClose?.(); }}
      onKeyDown={(event) => { if (event.key === 'Escape' && !event.defaultPrevented) onClose?.(); }}
    >
      <section role="dialog" aria-modal="true" aria-label="Procurement entry" className="relative max-h-[calc(100dvh-1.5rem)] w-full max-w-3xl overflow-y-auto overscroll-contain rounded-3xl border border-neutral-200 bg-white p-4 text-on-surface shadow-2xl dark:border-neutral-800 dark:bg-neutral-900 sm:p-8">
        {children}
      </section>
    </div>,
    document.body,
  );
}

export default function ManualOrderForm({
  newOrder, setNewOrder, availableBuyers, availableSuppliers, availableBrands,
  inventoryProducts, handleSupplierChange, onClose, onConfirm, offline, busy, buyerPhone, children,
}: Props) {
  const [showManualOrderErrors, setShowManualOrderErrors] = useState(false);
  const createOrderDialogRef = useRef<HTMLDialogElement>(null);

  useLayoutEffect(() => {
    const dialog = createOrderDialogRef.current;
    if (!dialog) return;
    const trigger = document.activeElement;

    // Mobile keyboards can shrink the visual viewport without resizing the layout viewport.
    const viewport = window.visualViewport;
    const fitViewport = () => {
      if (!viewport) return;
      dialog.style.top = `${viewport.offsetTop}px`;
      dialog.style.height = `${viewport.height}px`;
    };

    fitViewport();
    dialog.showModal();
    viewport?.addEventListener('resize', fitViewport);
    viewport?.addEventListener('scroll', fitViewport);
    return () => {
      viewport?.removeEventListener('resize', fitViewport);
      viewport?.removeEventListener('scroll', fitViewport);
      dialog.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) {
        trigger.focus({ preventScroll: true });
      }
    };
  }, []);

  const isPositive = (value: string) => Number.isFinite(Number(value)) && Number(value) > 0;
  const manualOrderErrors = {
    'manual-order-supplier': offline && !newOrder.supplier.trim() ? 'Enter a supplier.' : '',
    'manual-order-buyer': newOrder.buyer.trim() ? '' : 'Enter a buyer.',
    'manual-order-product': newOrder.product.trim() ? '' : 'Enter a product variety.',
    'manual-order-quantity': isPositive(newOrder.qty) ? '' : 'Enter a quantity greater than 0 QTLS.',
    'manual-order-rate': isPositive(newOrder.rate) ? '' : 'Enter a rate greater than ₹0 per QTL.',
  };

  const manualFieldError = (id: keyof typeof manualOrderErrors) => {
    const message = showManualOrderErrors && manualOrderErrors[id];
    return message ? <p id={`${id}-error`} className="text-xs text-red-700 dark:text-red-300" role="alert">{message}</p> : null;
  };

  const manualFieldAccessibility = (id: keyof typeof manualOrderErrors) => ({
    id,
    'aria-required': id !== 'manual-order-supplier' || Boolean(offline),
    'aria-invalid': Boolean(showManualOrderErrors && manualOrderErrors[id]),
    'aria-describedby': showManualOrderErrors && manualOrderErrors[id] ? `${id}-error` : undefined,
  });

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const firstInvalid = Object.entries(manualOrderErrors).find(([, message]) => message);
    if (firstInvalid) {
      setShowManualOrderErrors(true);
      document.getElementById(firstInvalid[0])?.focus();
      return;
    }
    onConfirm();
  };

  return (
    <dialog
      ref={createOrderDialogRef}
      aria-labelledby="manual-order-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      onClick={(event) => {
        if (!busy && event.target === event.currentTarget) onClose();
      }}
      className="fixed inset-x-0 top-0 m-0 h-dvh max-h-none w-full max-w-none items-center justify-center overflow-hidden bg-transparent p-0 open:flex backdrop:bg-black/60 backdrop:backdrop-blur-sm md:p-4"
    >
      <form noValidate onSubmit={handleSubmit} className="flex h-full w-full max-w-3xl flex-col overflow-hidden bg-white text-on-surface dark:bg-neutral-900 md:h-auto md:max-h-full md:rounded-3xl md:border md:border-neutral-200 md:shadow-2xl dark:md:border-neutral-800">
          {/* Modal Header */}
          <div className="flex shrink-0 items-start justify-between gap-2 border-b border-neutral-100 px-4 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))] dark:border-neutral-800 md:px-8 md:py-5">
            <div>
              <h3 id="manual-order-title" className="text-lg font-black tracking-tight text-neutral-900 dark:text-white md:text-2xl">{offline ? "Offline Procurement Entry" : "Manual Procurement Entry"}</h3>
              <p className="text-xs text-neutral-500 font-bold uppercase tracking-widest mt-1">Authorized Internal Order Booking System</p>
            </div>
            <button
              type="button"
              aria-label="Close order form"
              disabled={busy}
              onClick={onClose}
              className="shrink-0 p-3 hover:bg-neutral-100 dark:hover:bg-neutral-800 rounded-xl transition-all"
            >
              <X className="w-5 h-5 text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-100" />
            </button>
          </div>

          {/* Form Content in Two Columns */}
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 md:px-8 md:py-6">
            {children}
            <div className="grid grid-cols-1 content-start gap-5 md:grid-cols-2 md:gap-8">

              {/* Left Column: Commercial & Priority */}
              <div className="space-y-6">
                <div>
                  <h4 className="text-xs font-black uppercase tracking-wider text-primary mb-4 pb-1 border-b border-neutral-100 dark:border-neutral-800">01. Stakeholders & Urgency</h4>
                </div>

                <div className="space-y-2">
                  <label htmlFor="manual-order-buyer" className="text-[10px] font-black uppercase tracking-widest text-neutral-500 ml-1">Buyer Entity (required)</label>
                  <SearchableSelect
                    inputProps={manualFieldAccessibility('manual-order-buyer')}
                    options={availableBuyers.map(b => b.name)}
                    value={newOrder.buyer}
                    onChange={(val) => {
                      const phone = normalizeManualWhatsAppPhone(buyerPhone?.(val));
                      setNewOrder(prev => ({
                        ...prev,
                        buyer: val,
                        phone: buyerRecipientKey(prev.buyer) === buyerRecipientKey(val) ? prev.phone : phone,
                      }));
                    }}
                    placeholder="Select Buyer or enter merchant name..."
                    allowCustom commitOnSelection
                  />


                  {manualFieldError('manual-order-buyer')}
                  {newOrder.buyer.trim() && (
                    <div className="space-y-1.5 rounded-xl border border-neutral-200 px-3 py-2 dark:border-neutral-700">
                      <label htmlFor="manual-order-whatsapp" className="block text-xs font-semibold">
                        WhatsApp number for {newOrder.buyer.trim()} (optional)
                      </label>
                      <input
                        id="manual-order-whatsapp"
                        type="tel"
                        value={newOrder.phone}
                        onChange={(e) => setNewOrder({ ...newOrder, phone: e.target.value })}
                        placeholder="10-digit mobile"
                        aria-describedby="manual-order-whatsapp-help"
                        className="w-full rounded-lg border border-neutral-200 bg-surface px-3 py-2 text-sm text-on-surface dark:border-neutral-700"
                      />
                      <p id="manual-order-whatsapp-help" className="text-xs text-secondary">
                        {normalizeManualWhatsAppPhone(newOrder.phone) ? 'Check this number before placing the order.' : 'WhatsApp unavailable until you enter a valid Indian mobile number.'}
                      </p>
                    </div>
                  )}
                </div>

                <div className="space-y-2">
                  <div className="flex justify-between items-center">
                    <label htmlFor="manual-order-supplier" className="text-[10px] font-black uppercase tracking-widest text-neutral-500 ml-1">{offline ? 'Assigned Supplier (required)' : 'Assigned Supplier'}</label>
                    {newOrder.supplier && (
                      <span className="text-[9px] font-bold text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-full">
                        Supplier Selected
                      </span>
                    )}
                  </div>
                  <SearchableSelect
                    inputProps={manualFieldAccessibility('manual-order-supplier')}
                    options={availableSuppliers.map(s => s.name)}
                    value={newOrder.supplier}
                    onChange={handleSupplierChange}
                    placeholder="Select Mill/Supplier (or type custom)..."
                    allowCustom commitOnSelection
                  />
                  {manualFieldError('manual-order-supplier')}
                </div>
              </div>

              {/* Right Column: Specifications & Live Financial Calculation */}
              <div className="space-y-6">
                <div>
                  <h4 className="text-xs font-black uppercase tracking-wider text-primary mb-4 pb-1 border-b border-neutral-100 dark:border-neutral-800">02. Material Specs & Financials</h4>
                </div>

                <div className="space-y-2">
                  <div className="flex justify-between items-center">
                    <label htmlFor="manual-order-product" className="text-[10px] font-black uppercase tracking-widest text-neutral-500 ml-1">Brand Name / Product (required)</label>
                    {newOrder.supplier ? (
                      <span className="text-[9px] font-bold text-primary bg-primary/10 px-2 py-0.5 rounded-full font-mono">
                        {availableBrands.length} Brand{availableBrands.length !== 1 ? 's' : ''} Available
                      </span>
                    ) : (
                      <span className="text-[9px] font-bold text-neutral-500 bg-neutral-100 dark:bg-neutral-800 px-2 py-0.5 rounded-full">
                        All Varieties
                      </span>
                    )}
                  </div>
                  <SearchableSelect
                    inputProps={manualFieldAccessibility('manual-order-product')}
                    options={
                      newOrder.supplier
                        ? availableBrands
                        : Array.from(new Set(inventoryProducts.map(p => (p.name || p.brand)?.trim()).filter(Boolean))).sort()
                    }
                    value={newOrder.product}
                    onChange={(val) => {
                      if (!newOrder.supplier) {
                        const match = inventoryProducts.find(p => (p.name || p.brand)?.trim().toLowerCase() === val.trim().toLowerCase());
                        if (match?.supplier) {
                          setNewOrder(prev => ({ ...prev, product: val, supplier: match.supplier }));
                          return;
                        }
                      }
                      setNewOrder(prev => ({ ...prev, product: val }));
                    }}
                    placeholder={newOrder.supplier ? (availableBrands.length > 0 ? `Select Brand for ${newOrder.supplier}...` : `Type custom brand for ${newOrder.supplier}...`) : "Select or type rice variety..."}
                    allowCustom commitOnSelection
                  />
                  {manualFieldError('manual-order-product')}
                  {newOrder.supplier && (
                    <p className="text-[9px] font-medium text-neutral-500 ml-1">
                      {availableBrands.length > 0 ? (
                        <>Showing brands exclusively for <strong className="text-neutral-700 dark:text-neutral-300">{newOrder.supplier}</strong></>
                      ) : (
                        <>No inventory brands registered under <strong className="text-neutral-700 dark:text-neutral-300">{newOrder.supplier}</strong> (type custom brand above)</>
                      )}
                    </p>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <label htmlFor="manual-order-quantity" className="text-[10px] font-black uppercase tracking-widest text-neutral-500 ml-1">Volume (QTLS)</label>
                    <input
                      type="number"
                      {...manualFieldAccessibility('manual-order-quantity')}
                      placeholder="500.00"
                      value={newOrder.qty}
                      onChange={(e) => setNewOrder({ ...newOrder, qty: e.target.value })}
                      className="w-full bg-neutral-50 dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded-2xl px-5 py-3 text-sm font-bold outline-none focus:ring-2 focus:ring-primary/20 transition-all placeholder:text-neutral-400 text-neutral-900 dark:text-white"
                    />
                    {manualFieldError('manual-order-quantity')}
                  </div>
                  <div className="space-y-2">
                    <label htmlFor="manual-order-rate" className="text-[10px] font-black uppercase tracking-widest text-neutral-500 ml-1">Rate (₹/QTLS)</label>
                    <input
                      type="number"
                      {...manualFieldAccessibility('manual-order-rate')}
                      placeholder="4250"
                      value={newOrder.rate}
                      onChange={(e) => setNewOrder({ ...newOrder, rate: e.target.value })}
                      className="w-full bg-neutral-50 dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded-2xl px-5 py-3 text-sm font-bold outline-none focus:ring-2 focus:ring-primary/20 transition-all placeholder:text-neutral-400 text-neutral-900 dark:text-white"
                    />
                    {manualFieldError('manual-order-rate')}
                  </div>
                </div>


              </div>

              {/* Section 03: PO Logistics Details (No of days for loading & Unloading Point) */}
              <div className="col-span-1 md:col-span-2 pt-4 border-t border-neutral-200 dark:border-neutral-800">
                <div className="flex items-center justify-between mb-4 pb-1 border-b border-neutral-100 dark:border-neutral-800">
                  <h4 className="text-xs font-black uppercase tracking-wider text-primary flex items-center gap-1.5">
                    <Truck className="w-3.5 h-3.5" />
                    03. Purchase Order Logistics (PO Details)
                  </h4>
                  <span className="text-[10px] text-neutral-500 dark:text-neutral-400 font-semibold">
                    Directly populates the PO &quot;Details&quot; column
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-6 bg-red-500/[0.03] dark:bg-red-500/[0.02] border border-red-500/20 p-5 rounded-2xl">
                  {/* No of days for loading */}
                  <div className="space-y-2">
                    <div className="flex justify-between items-center">
                      <label className="text-[10px] font-black uppercase tracking-widest text-neutral-700 dark:text-neutral-300 ml-1">
                        No of days for loading
                      </label>
                      <span className="text-[9px] font-bold text-red-700 dark:text-red-400 bg-red-500/10 px-2 py-0.5 rounded-full font-mono">
                        {newOrder.loadingDays} Day{newOrder.loadingDays !== 1 ? 's' : ''}
                      </span>
                    </div>
                    <div className="space-y-2">
                      <input
                        type="number"
                        min="0"
                        max="30"
                        placeholder="0"
                        value={newOrder.loadingDays}
                        onChange={(e) => setNewOrder({ ...newOrder, loadingDays: parseInt(e.target.value) || 0 })}
                        className="w-full bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded-xl px-4 py-2.5 text-sm font-bold outline-none focus:ring-2 focus:ring-primary/20 transition-all text-neutral-900 dark:text-white font-mono"
                      />
                      <div className="flex items-center gap-1 flex-wrap">
                        {[0, 1, 2, 3, 5, 7].map((d) => (
                          <button
                            key={d}
                            type="button"
                            onClick={() => setNewOrder({ ...newOrder, loadingDays: d })}
                            className={cn(
                              "px-2.5 py-1 rounded-lg text-[10px] font-bold transition-all border cursor-pointer",
                              newOrder.loadingDays === d
                                ? "bg-primary text-on-primary border-primary shadow-xs"
                                : "bg-white dark:bg-neutral-900 text-neutral-600 dark:text-neutral-400 border-neutral-200 dark:border-neutral-800 hover:border-primary/40"
                            )}
                          >
                            {d}d
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* Unloading Point */}
                  <div className="space-y-2">
                    <div className="flex justify-between items-center">
                      <label className="text-[10px] font-black uppercase tracking-widest text-neutral-700 dark:text-neutral-300 ml-1">
                        Unloading Point
                      </label>
                      <span className="text-[9px] font-medium text-neutral-500">
                        Destination
                      </span>
                    </div>
                    <div className="space-y-2">
                      <input
                        type="text"
                        placeholder="shop, godown, warehouse..."
                        value={newOrder.unloadingPoint}
                        onChange={(e) => setNewOrder({ ...newOrder, unloadingPoint: e.target.value })}
                        className="w-full bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded-xl px-4 py-2.5 text-sm font-medium outline-none focus:ring-2 focus:ring-primary/20 transition-all placeholder:text-neutral-400 text-neutral-900 dark:text-white"
                      />
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {['shop', 'godown', 'warehouse', 'APMC Yard'].map((pt) => (
                          <button
                            key={pt}
                            type="button"
                            onClick={() => setNewOrder({ ...newOrder, unloadingPoint: pt })}
                            className={cn(
                              "px-2 py-1 rounded-md text-[9px] font-bold uppercase tracking-wider transition-all border cursor-pointer",
                              (newOrder.unloadingPoint || '').toLowerCase() === pt.toLowerCase()
                                ? "bg-primary text-on-primary border-primary shadow-xs"
                                : "bg-white dark:bg-neutral-900 text-neutral-600 dark:text-neutral-400 border-neutral-200 dark:border-neutral-800 hover:border-primary/40"
                            )}
                          >
                            {pt}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* Remarks / Excess Details */}
                  <div className="col-span-1 md:col-span-2 space-y-1.5 pt-3 border-t border-red-500/15">
                    <div className="flex justify-between items-center">
                      <label className="text-[10px] font-black uppercase tracking-widest text-neutral-700 dark:text-neutral-300 ml-1">
                        Remarks
                      </label>
                      <span className="text-[9px] text-neutral-400 font-medium">
                        Optional • Notes for PO
                      </span>
                    </div>
                    <input
                      type="text"
                      placeholder="e.g. 50kg bags, extra stitches, direct mill loading, specific gate..."
                      value={newOrder.remarks || ''}
                      onChange={(e) => setNewOrder({ ...newOrder, remarks: e.target.value })}
                      className="w-full bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded-xl px-4 py-2 text-xs font-medium outline-none focus:ring-2 focus:ring-primary/20 transition-all placeholder:text-neutral-400 text-neutral-900 dark:text-white"
                    />
                  </div>
                </div>
              </div>

            </div>

          </div>

          {/* Action Buttons */}
          <div className="flex shrink-0 justify-end gap-2 border-t border-neutral-100 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] dark:border-neutral-800 md:gap-4 md:px-8 md:py-5">
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              className="px-3 py-3 rounded-2xl font-black text-xs uppercase tracking-widest text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-all cursor-pointer md:px-6"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="bg-primary hover:bg-primary/95 text-on-primary px-3 py-3 rounded-2xl font-black text-xs uppercase tracking-wider shadow-xl shadow-primary/25 hover:scale-[1.02] active:scale-[0.98] transition-all disabled:opacity-50 disabled:grayscale disabled:scale-100 flex items-center justify-center gap-2 cursor-pointer md:px-8 md:py-4 md:text-sm"
            >
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{busy ? "Placing order…" : offline ? "Confirm & Place Offline Order" : "Confirm & Book Manual Order"}</span>
            </button>
          </div>
      </form>
    </dialog>
  );
}
