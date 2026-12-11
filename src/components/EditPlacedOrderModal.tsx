import React, { useMemo, useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Building2,
  CheckCircle2,
  Edit3,
  FileText,
  Loader2,
  Lock,
  Pencil,
  Search,
  ShieldCheck,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { cn, formatINR, sanitizeSupplierName } from '../lib/utils';
import {
  resolveGroupedPoNumber,
  resolveSubOrderNumber,
} from '../utils/orderOperations';
import { calculateGroupedPoTotalAmount } from '../utils/arrivalOrderMerge';
import { getSubOrderStableKey } from '../utils/orderNotificationMerge';
import {
  createCorrectionRequestId,
  executePlacedOrderCorrection,
  getRegisteredBuyerDirectoryOptions,
  hasOrderBeenCommunicated,
  inspectSubOrderAccountingState,
  type CorrectionPlan,
  type OrderCorrectionActionType,
  type RegisteredBuyerOption,
} from '../services/placedOrderCorrectionService';

interface EditPlacedOrderModalProps {
  order: any | null;
  trackingRecord?: any;
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (plan: CorrectionPlan) => void;
}

function normalizeSubsForDisplay(order: any): any[] {
  if (!order) return [];
  if (Array.isArray(order.originalOrders) && order.originalOrders.length > 0) {
    return order.originalOrders;
  }
  const fallbackQty =
    parseFloat(
      String(
        order.qty ||
          order.totalQty ||
          String(order.items || '').match(/\d+(\.\d+)?/)?.[0] ||
          '0'
      )
    ) || 0;
  const fallbackRate = parseFloat(String(order.rate || order.price || '0')) || 0;
  return [
    {
      id: order.id,
      poNumber: order.poNumber || order.purchaseOrderNo || order.id,
      buyer: order.buyer || order.partyName || '',
      buyerId: order.buyerId || null,
      brand:
        order.brand ||
        order.product ||
        order.variety ||
        String(order.items || '').replace(/\(\d+.*$/, '').trim() ||
        'Standard Rice',
      product: order.product || order.brand || 'Standard Rice',
      qty: fallbackQty,
      rate: fallbackRate,
      status: order.status || 'Approved',
      paymentStatus: order.paymentStatus || 'Awaiting Proof',
      isArrived: order.isArrived === true || order.status === 'Arrived',
      arrivedQty: order.arrivedQty,
      loadingDays: order.loadingDays,
      unloadingPoint: order.unloadingPoint,
      remarks: order.remarks || '',
    },
  ];
}

export default function EditPlacedOrderModal({
  order,
  trackingRecord,
  isOpen,
  onClose,
  onSuccess,
}: EditPlacedOrderModalProps) {
  const [selectedSubIdx, setSelectedSubIdx] = useState<number | null>(null);
  const [actionMode, setActionMode] = useState<OrderCorrectionActionType>(
    'BUYER_TRANSFERRED'
  );

  // Fields state
  const [correctedBuyerName, setCorrectedBuyerName] = useState('');
  const [buyerSearchQuery, setBuyerSearchQuery] = useState('');
  const [selectedDestBuyer, setSelectedDestBuyer] =
    useState<RegisteredBuyerOption | null>(null);
  const [editBrand, setEditBrand] = useState('');
  const [editQty, setEditQty] = useState('');
  const [editRate, setEditRate] = useState('');
  const [editRemarks, setEditRemarks] = useState('');
  const [reason, setReason] = useState('');

  // Step / submission state
  const [isConfirmationStep, setIsConfirmationStep] = useState(false);
  const [requestId, setRequestId] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const subOrders = useMemo(() => normalizeSubsForDisplay(order), [order]);
  const directoryBuyers = useMemo(
    () => (isOpen ? getRegisteredBuyerDirectoryOptions() : []),
    [isOpen]
  );

  const poNumber = order ? resolveGroupedPoNumber(order) : '';
  const supplierName = order
    ? sanitizeSupplierName(
        order.supplier || order.seller || order.origin,
        'DIRECT MILL'
      )
    : '';
  const alreadyCommunicated = useMemo(
    () => hasOrderBeenCommunicated(order, trackingRecord),
    [order, trackingRecord]
  );

  useEffect(() => {
    if (!isOpen || !order) {
      setSelectedSubIdx(null);
      setIsConfirmationStep(false);
      setErrorMsg(null);
      setReason('');
      setBuyerSearchQuery('');
      setSelectedDestBuyer(null);
      return;
    }
    // If single sub-order, preselect it automatically for faster admin workflow
    if (subOrders.length === 1) {
      openSubEditor(0, 'BUYER_TRANSFERRED');
    } else {
      setSelectedSubIdx(null);
      setIsConfirmationStep(false);
      setErrorMsg(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, order?.id]);

  const openSubEditor = (
    idx: number,
    initialMode: OrderCorrectionActionType = 'BUYER_TRANSFERRED'
  ) => {
    const sub = subOrders[idx];
    if (!sub) return;
    setSelectedSubIdx(idx);
    setActionMode(initialMode);
    setCorrectedBuyerName(String(sub.buyer || sub.partyName || '').trim());
    setBuyerSearchQuery('');
    setSelectedDestBuyer(null);
    setEditBrand(
      String(sub.brand || sub.product || sub.variety || 'Standard Rice').trim()
    );
    setEditQty(String(parseFloat(String(sub.qty ?? sub.totalQty ?? 0)) || 0));
    setEditRate(
      String(parseFloat(String(sub.rate ?? sub.price ?? order?.rate ?? 0)) || 0)
    );
    setEditRemarks(String(sub.remarks || '').trim());
    setReason('');
    setIsConfirmationStep(false);
    setRequestId(createCorrectionRequestId(order?.id || poNumber));
    setErrorMsg(null);
  };

  const activeSub =
    selectedSubIdx !== null ? subOrders[selectedSubIdx] || null : null;
  const activeAccountingState = useMemo(
    () => (activeSub ? inspectSubOrderAccountingState(activeSub, []) : null),
    [activeSub]
  );

  const filteredDirectoryBuyers = useMemo(() => {
    const q = buyerSearchQuery.trim().toLowerCase();
    const list = q
      ? directoryBuyers.filter((b) => {
          return (
            b.name.toLowerCase().includes(q) ||
            (b.id && b.id.toLowerCase().includes(q)) ||
            (b.phone && b.phone.toLowerCase().includes(q)) ||
            (b.gstin && b.gstin.toLowerCase().includes(q)) ||
            (b.road && b.road.toLowerCase().includes(q)) ||
            (b.mandi && b.mandi.toLowerCase().includes(q))
          );
        })
      : directoryBuyers;
    return list.slice(0, 60);
  }, [directoryBuyers, buyerSearchQuery]);

  // Live recalculated values for details edit preview
  const liveCalc = useMemo(() => {
    const q = parseFloat(editQty) || 0;
    const r = parseFloat(editRate) || 0;
    const nextSubAmount = Math.round(q * r);
    const parentCurrentTotal = order ? calculateGroupedPoTotalAmount(order) : 0;

    let nextParentTotal = parentCurrentTotal;
    if (order && activeSub && selectedSubIdx !== null) {
      const oldSubQty = parseFloat(String(activeSub.qty ?? activeSub.totalQty ?? 0)) || 0;
      const oldSubRate =
        parseFloat(String(activeSub.rate ?? activeSub.price ?? order.rate ?? 0)) || 0;
      const oldSubAmount = Math.round(oldSubQty * oldSubRate);
      nextParentTotal = Math.max(0, parentCurrentTotal - oldSubAmount + nextSubAmount);
    }

    return { nextSubAmount, parentCurrentTotal, nextParentTotal };
  }, [editQty, editRate, order, activeSub, selectedSubIdx]);

  if (!isOpen || !order || typeof document === 'undefined') return null;

  const activeSubRef = activeSub
    ? activeSub.supplierSubOrderNo ||
      resolveSubOrderNumber(activeSub, selectedSubIdx || 0, supplierName) ||
      getSubOrderStableKey(activeSub)
    : '';
  const activeCurrentBuyer = activeSub
    ? String(activeSub.buyer || activeSub.partyName || order.buyer || '').trim()
    : '';

  const validateBeforeConfirmation = (): string | null => {
    if (!activeSub || selectedSubIdx === null) {
      return 'Please select a sub-order to edit.';
    }
    if (reason.trim().length < 3) {
      return 'Please enter a clear Reason for Change (at least 3 characters).';
    }
    if (actionMode === 'BUYER_NAME_CORRECTED') {
      if (!correctedBuyerName.trim()) {
        return 'Corrected buyer name cannot be empty.';
      }
      if (correctedBuyerName.trim() === activeCurrentBuyer) {
        return 'Buyer name is unchanged. Enter the corrected spelling or formatting.';
      }
    } else if (actionMode === 'BUYER_TRANSFERRED') {
      if (!selectedDestBuyer) {
        return 'Please select a registered destination buyer from the Buyers directory.';
      }
      if (
        selectedDestBuyer.name.trim().toLowerCase() ===
          activeCurrentBuyer.toLowerCase() &&
        (!selectedDestBuyer.id ||
          !activeSub.buyerId ||
          selectedDestBuyer.id === activeSub.buyerId)
      ) {
        return 'Destination buyer must differ from the original buyer. Use "Correct Buyer Name" for spelling fixes.';
      }
    } else if (actionMode === 'ORDER_DETAILS_EDITED') {
      if (!editBrand.trim()) {
        return 'Brand / Variety cannot be empty.';
      }
      const q = parseFloat(editQty);
      const r = parseFloat(editRate);
      if (!Number.isFinite(q) || q <= 0) {
        return 'Quantity (QTL) must be greater than 0.';
      }
      if (!Number.isFinite(r) || r <= 0) {
        return 'Rate (Rs/QTL) must be greater than 0.';
      }
      const oldBrand = String(
        activeSub.brand || activeSub.product || activeSub.variety || 'Standard Rice'
      ).trim();
      const oldQty = parseFloat(String(activeSub.qty ?? activeSub.totalQty ?? 0)) || 0;
      const oldRate =
        parseFloat(String(activeSub.rate ?? activeSub.price ?? order.rate ?? 0)) || 0;
      const oldRemarks = String(activeSub.remarks || '').trim();
      if (
        editBrand.trim() === oldBrand &&
        Math.round(q * 100) === Math.round(oldQty * 100) &&
        Math.round(r * 100) === Math.round(oldRate * 100) &&
        editRemarks.trim() === oldRemarks
      ) {
        return 'No changes detected compared to existing sub-order details.';
      }
    }
    return null;
  };

  const handleProceedToConfirm = () => {
    const err = validateBeforeConfirmation();
    if (err) {
      setErrorMsg(err);
      return;
    }
    setErrorMsg(null);
    setRequestId(createCorrectionRequestId(order.id || poNumber));
    setIsConfirmationStep(true);
  };

  const handleConfirmSave = async () => {
    if (!activeSub || selectedSubIdx === null || isSaving) return;
    setIsSaving(true);
    setErrorMsg(null);

    try {
      const result = await executePlacedOrderCorrection(
        order,
        {
          actionType: actionMode,
          subOrderTarget: {
            targetKey: getSubOrderStableKey(activeSub),
            id: activeSub.id,
            supplierSubOrderNo: activeSub.supplierSubOrderNo,
            subOrderNo: activeSub.subOrderNo,
            buyerRequestNo: activeSub.buyerRequestNo,
            orderNo: activeSub.orderNo,
          },
          buyerName:
            actionMode === 'BUYER_NAME_CORRECTED'
              ? correctedBuyerName.trim()
              : undefined,
          transferDestinationBuyer:
            actionMode === 'BUYER_TRANSFERRED' ? selectedDestBuyer : undefined,
          brand:
            actionMode === 'ORDER_DETAILS_EDITED' ? editBrand.trim() : undefined,
          qty:
            actionMode === 'ORDER_DETAILS_EDITED'
              ? parseFloat(editQty)
              : undefined,
          rate:
            actionMode === 'ORDER_DETAILS_EDITED'
              ? parseFloat(editRate)
              : undefined,
          remarks:
            actionMode === 'ORDER_DETAILS_EDITED' ? editRemarks.trim() : undefined,
          reason: reason.trim(),
          expectedEditVersion: Number(order.editVersion ?? 0),
          requestId,
        },
        { trackingRecord }
      );

      if (!result.success || !result.plan) {
        setErrorMsg(result.error || 'Failed to save order correction.');
        setIsSaving(false);
        return;
      }

      onSuccess(result.plan);
      onClose();
    } catch (err: any) {
      setErrorMsg(
        err?.message || 'Unexpected error while saving order correction.'
      );
    } finally {
      setIsSaving(false);
    }
  };

  return createPortal(
    <AnimatePresence>
      <div
        className="fixed inset-0 bg-black/60 backdrop-blur-md flex items-center justify-center z-[100] p-4"
        onClick={onClose}
      >
        <motion.div
          initial={{ scale: 0.96, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          exit={{ scale: 0.96, opacity: 0 }}
          onClick={(e) => e.stopPropagation()}
          className="bg-surface border border-outline-variant w-full max-w-3xl rounded-2xl overflow-hidden shadow-2xl flex flex-col max-h-[92vh]"
        >
          {/* Header */}
          <div className="p-5 border-b border-outline-variant bg-surface-container/50 flex items-center justify-between gap-4 shrink-0">
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="p-2 rounded-xl bg-primary/10 text-primary border border-primary/20">
                  <Pencil className="w-4 h-4" />
                </span>
                <div>
                  <h3 className="font-black text-base text-on-surface flex items-center gap-2 flex-wrap">
                    <span>
                      {isConfirmationStep && actionMode === 'BUYER_TRANSFERRED'
                        ? `Transfer Buyer — ${poNumber}`
                        : `Edit Order — ${poNumber}`}
                    </span>
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-surface-container border border-outline-variant text-secondary">
                      {order.status || 'Approved'}
                    </span>
                  </h3>
                  <p className="text-xs text-secondary font-medium truncate">
                    Supplier: <strong className="text-on-surface">{supplierName}</strong> •{' '}
                    {subOrders.length} Sub-Order{subOrders.length === 1 ? '' : 's'} • Total: ₹{' '}
                    {formatINR(calculateGroupedPoTotalAmount(order))}
                  </p>
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 hover:bg-surface-container rounded-lg transition-colors text-secondary hover:text-on-surface cursor-pointer"
              aria-label="Close Edit Order modal"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Body */}
          <div className="p-5 space-y-5 overflow-y-auto flex-1">
            {/* Immutable PO / Supplier Notice */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-surface-container/60 border border-outline-variant/60 text-[11px] text-secondary">
              <div className="flex items-center gap-2">
                <Lock className="w-3.5 h-3.5 text-primary shrink-0" />
                <span>
                  PO Number (<strong className="font-mono text-on-surface">{poNumber}</strong>)
                  and Supplier (<strong className="text-on-surface">{supplierName}</strong>) are
                  locked. Changes synchronize linked Ledger records & record an audit log.
                </span>
              </div>
            </div>

            {/* Sub-order selector list */}
            {!isConfirmationStep && (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h4 className="text-[11px] font-black uppercase tracking-widest text-secondary flex items-center gap-1.5">
                    <Users className="w-3.5 h-3.5 text-primary" />
                    <span>Sub-Orders in PO {poNumber}</span>
                  </h4>
                  <span className="text-[11px] text-secondary font-medium">
                    Select a sub-order to edit independently
                  </span>
                </div>

                <div className="space-y-2">
                  {subOrders.map((sub, idx) => {
                    const sRef =
                      sub.supplierSubOrderNo ||
                      resolveSubOrderNumber(sub, idx, supplierName) ||
                      getSubOrderStableKey(sub);
                    const sQty = parseFloat(String(sub.qty ?? sub.totalQty ?? 0)) || 0;
                    const sRate =
                      parseFloat(String(sub.rate ?? sub.price ?? order.rate ?? 0)) || 0;
                    const sAmt = Math.round(sQty * sRate);
                    const sBrand = String(
                      sub.brand || sub.product || sub.variety || 'Standard Rice'
                    );
                    const isSelected = selectedSubIdx === idx;
                    const acct = inspectSubOrderAccountingState(sub, []);

                    return (
                      <div
                        key={`${sRef}-${idx}`}
                        className={cn(
                          'p-3.5 rounded-xl border transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-3',
                          isSelected
                            ? 'bg-primary/[0.06] border-primary/50 shadow-xs'
                            : 'bg-surface-container/40 border-outline-variant hover:border-primary/30'
                        )}
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-[10px] font-mono font-black px-2 py-0.5 rounded bg-surface border border-outline-variant text-primary">
                              {sRef}
                            </span>
                            <span className="text-sm font-black text-on-surface break-words">
                              {sub.buyer || sub.partyName || 'Unknown Buyer'}
                            </span>
                            {acct.isSettled && (
                              <span className="text-[9px] font-black uppercase px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                                Settled
                              </span>
                            )}
                            {acct.isArrived && !acct.isSettled && (
                              <span className="text-[9px] font-black uppercase px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/30">
                                Arrived
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-secondary font-medium">
                            Brand: <strong className="text-on-surface">{sBrand}</strong> •{' '}
                            <span className="font-mono font-bold text-primary">
                              {sQty.toFixed(2)} QTLS
                            </span>{' '}
                            @ <span className="font-mono">₹{formatINR(sRate)}</span> ={' '}
                            <strong className="font-mono text-on-surface">
                              ₹ {formatINR(sAmt)}
                            </strong>
                          </p>
                        </div>

                        <button
                          type="button"
                          onClick={() => openSubEditor(idx, actionMode)}
                          className={cn(
                            'px-3 py-1.5 rounded-lg text-[11px] font-black uppercase tracking-wider border transition-all cursor-pointer shrink-0 flex items-center gap-1.5',
                            isSelected
                              ? 'bg-primary text-on-primary border-primary'
                              : 'bg-surface hover:bg-primary/10 text-primary border-primary/30'
                          )}
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          <span>{isSelected ? 'Editing' : 'Edit'}</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Sub-order Edit Form */}
            {activeSub && !isConfirmationStep && (
              <div className="p-4 rounded-2xl border border-outline-variant bg-surface-container/30 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-outline-variant/60 pb-3">
                  <div>
                    <span className="text-[10px] font-black uppercase tracking-widest text-primary block">
                      Correction Action for {activeSubRef}
                    </span>
                    <p className="text-xs text-secondary font-medium">
                      Current Buyer: <strong className="text-on-surface">{activeCurrentBuyer}</strong>
                    </p>
                  </div>

                  {/* Distinct Action Mode Tabs */}
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setActionMode('BUYER_TRANSFERRED');
                        setErrorMsg(null);
                      }}
                      className={cn(
                        'px-3 py-1.5 rounded-lg text-[11px] font-black transition-all border cursor-pointer',
                        actionMode === 'BUYER_TRANSFERRED'
                          ? 'bg-primary text-on-primary border-primary shadow-xs'
                          : 'bg-surface text-secondary border-outline-variant hover:text-on-surface'
                      )}
                    >
                      Transfer Buyer
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setActionMode('BUYER_NAME_CORRECTED');
                        setErrorMsg(null);
                      }}
                      className={cn(
                        'px-3 py-1.5 rounded-lg text-[11px] font-black transition-all border cursor-pointer',
                        actionMode === 'BUYER_NAME_CORRECTED'
                          ? 'bg-primary text-on-primary border-primary shadow-xs'
                          : 'bg-surface text-secondary border-outline-variant hover:text-on-surface'
                      )}
                    >
                      Correct Buyer Name
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setActionMode('ORDER_DETAILS_EDITED');
                        setErrorMsg(null);
                      }}
                      className={cn(
                        'px-3 py-1.5 rounded-lg text-[11px] font-black transition-all border cursor-pointer',
                        actionMode === 'ORDER_DETAILS_EDITED'
                          ? 'bg-primary text-on-primary border-primary shadow-xs'
                          : 'bg-surface text-secondary border-outline-variant hover:text-on-surface'
                      )}
                    >
                      Edit Item / Qty / Rate
                    </button>
                  </div>
                </div>

                {/* MODE A: CORRECT BUYER NAME */}
                {actionMode === 'BUYER_NAME_CORRECTED' && (
                  <div className="space-y-3">
                    <div className="p-3 rounded-xl bg-blue-500/10 border border-blue-500/20 text-xs text-blue-800 dark:text-blue-200 flex items-start gap-2">
                      <UserCheck className="w-4 h-4 shrink-0 mt-0.5 text-blue-600" />
                      <div>
                        <strong>Correct Buyer Name (Spelling / Formatting Only):</strong>{' '}
                        Preserves this buyer's existing identity and sub-order ownership.
                        Updates the order display and linked Ledger name without altering the
                        global Buyers directory. Logged as <code>BUYER_NAME_CORRECTED</code>.
                      </div>
                    </div>

                    <div>
                      <label className="text-[11px] font-black uppercase tracking-wider text-secondary block mb-1.5">
                        Corrected Buyer Display Name
                      </label>
                      <input
                        type="text"
                        value={correctedBuyerName}
                        onChange={(e) => setCorrectedBuyerName(e.target.value)}
                        placeholder="e.g. KANIKA TRADERS"
                        className="w-full px-3.5 py-2.5 rounded-xl bg-surface border border-outline-variant text-sm font-bold text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/40"
                      />
                    </div>
                  </div>
                )}

                {/* MODE B: TRANSFER BUYER */}
                {actionMode === 'BUYER_TRANSFERRED' && (
                  <div className="space-y-3">
                    <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/25 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2">
                      <Building2 className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
                      <div>
                        <strong>Transfer Buyer Ownership:</strong> Reassign only sub-order{' '}
                        <strong className="font-mono">{activeSubRef}</strong> to another
                        registered buyer while keeping Supplier, PO#, Quantity, Rate & Amounts
                        unchanged. If the destination buyer is not listed below, register them
                        first in <strong>Users Management</strong>.
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 rounded-xl bg-surface border border-outline-variant">
                      <div>
                        <span className="text-[10px] font-black uppercase tracking-wider text-secondary block">
                          Original Buyer
                        </span>
                        <span className="text-sm font-black text-on-surface break-words">
                          {activeCurrentBuyer}
                        </span>
                      </div>
                      <div>
                        <span className="text-[10px] font-black uppercase tracking-wider text-secondary block">
                          Destination Buyer
                        </span>
                        <span className="text-sm font-black text-primary break-words">
                          {selectedDestBuyer
                            ? selectedDestBuyer.name
                            : 'Select a registered buyer below'}
                        </span>
                      </div>
                    </div>

                    <div className="space-y-2">
                      <label className="text-[11px] font-black uppercase tracking-wider text-secondary block">
                        Search Buyers Directory (Name, Code, Phone, GSTIN, Road)
                      </label>
                      <div className="relative">
                        <Search className="w-4 h-4 text-secondary absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={buyerSearchQuery}
                          onChange={(e) => setBuyerSearchQuery(e.target.value)}
                          placeholder="Search registered buyer (e.g. KANIKA TRADERS)..."
                          className="w-full pl-9 pr-3.5 py-2 rounded-xl bg-surface border border-outline-variant text-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/40"
                        />
                      </div>

                      <div className="max-h-44 overflow-y-auto rounded-xl border border-outline-variant bg-surface divide-y divide-outline-variant/50">
                        {filteredDirectoryBuyers.length === 0 ? (
                          <div className="p-4 text-xs text-secondary text-center">
                            No matching buyer found in Buyers directory. Register new buyers
                            separately in Users Management.
                          </div>
                        ) : (
                          filteredDirectoryBuyers.map((b, bIdx) => {
                            const isPicked =
                              selectedDestBuyer?.id
                                ? selectedDestBuyer.id === b.id
                                : selectedDestBuyer?.name === b.name;
                            const isCurrent =
                              b.name.trim().toLowerCase() ===
                              activeCurrentBuyer.toLowerCase();
                            return (
                              <button
                                key={`${b.id || b.name}-${bIdx}`}
                                type="button"
                                disabled={isCurrent}
                                onClick={() => setSelectedDestBuyer(b)}
                                className={cn(
                                  'w-full text-left px-3.5 py-2.5 flex items-center justify-between gap-2 transition-colors text-xs cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed',
                                  isPicked
                                    ? 'bg-primary/10 text-primary font-bold'
                                    : 'hover:bg-surface-container/70 text-on-surface'
                                )}
                              >
                                <div className="min-w-0">
                                  <div className="font-bold truncate">
                                    {b.name}
                                    {isCurrent && (
                                      <span className="ml-2 text-[10px] font-normal text-secondary">
                                        (Current)
                                      </span>
                                    )}
                                  </div>
                                  <div className="text-[10px] text-secondary truncate">
                                    {[
                                      b.id ? `ID: ${b.id}` : '',
                                      b.phone ? `Ph: ${b.phone}` : '',
                                      b.gstin ? `GSTIN: ${b.gstin}` : '',
                                      b.road || b.mandi || '',
                                    ]
                                      .filter(Boolean)
                                      .join(' • ')}
                                  </div>
                                </div>
                                {isPicked && (
                                  <CheckCircle2 className="w-4 h-4 text-primary shrink-0" />
                                )}
                              </button>
                            );
                          })
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {/* MODE C: EDIT DETAILS */}
                {actionMode === 'ORDER_DETAILS_EDITED' && (
                  <div className="space-y-3">
                    {activeAccountingState &&
                      (activeAccountingState.isArrived ||
                        activeAccountingState.isSettled ||
                        activeAccountingState.isLifted) && (
                        <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-700 dark:text-red-300 flex items-start gap-2">
                          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                          <div>
                            <strong>Accounting Protection Active:</strong> Quantity & Rate
                            cannot be altered because {activeAccountingState.reasons.join(' and ')}
                            . Brand and Remarks may still be updated.
                          </div>
                        </div>
                      )}

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div className="sm:col-span-3">
                        <label className="text-[11px] font-black uppercase tracking-wider text-secondary block mb-1">
                          Brand / Variety
                        </label>
                        <input
                          type="text"
                          value={editBrand}
                          onChange={(e) => setEditBrand(e.target.value)}
                          className="w-full px-3.5 py-2 rounded-xl bg-surface border border-outline-variant text-sm font-bold text-on-surface"
                        />
                      </div>

                      <div>
                        <label className="text-[11px] font-black uppercase tracking-wider text-secondary block mb-1">
                          Quantity (QTL)
                        </label>
                        <input
                          type="number"
                          step="0.01"
                          disabled={Boolean(
                            activeAccountingState &&
                              (activeAccountingState.isArrived ||
                                activeAccountingState.isSettled ||
                                activeAccountingState.isLifted)
                          )}
                          value={editQty}
                          onChange={(e) => setEditQty(e.target.value)}
                          className="w-full px-3.5 py-2 rounded-xl bg-surface border border-outline-variant text-sm font-mono font-bold text-on-surface disabled:opacity-50"
                        />
                      </div>

                      <div>
                        <label className="text-[11px] font-black uppercase tracking-wider text-secondary block mb-1">
                          Rate (₹ / QTL)
                        </label>
                        <input
                          type="number"
                          step="0.01"
                          disabled={Boolean(
                            activeAccountingState &&
                              (activeAccountingState.isArrived ||
                                activeAccountingState.isSettled ||
                                activeAccountingState.isLifted)
                          )}
                          value={editRate}
                          onChange={(e) => setEditRate(e.target.value)}
                          className="w-full px-3.5 py-2 rounded-xl bg-surface border border-outline-variant text-sm font-mono font-bold text-on-surface disabled:opacity-50"
                        />
                      </div>

                      <div>
                        <label className="text-[11px] font-black uppercase tracking-wider text-secondary block mb-1">
                          Recalculated Subtotal
                        </label>
                        <div className="px-3.5 py-2 rounded-xl bg-surface-container border border-outline-variant text-sm font-mono font-black text-primary">
                          ₹ {formatINR(liveCalc.nextSubAmount)}
                        </div>
                      </div>

                      <div className="sm:col-span-3">
                        <label className="text-[11px] font-black uppercase tracking-wider text-secondary block mb-1">
                          Remarks
                        </label>
                        <input
                          type="text"
                          value={editRemarks}
                          onChange={(e) => setEditRemarks(e.target.value)}
                          placeholder="Optional loading or quality remarks..."
                          className="w-full px-3.5 py-2 rounded-xl bg-surface border border-outline-variant text-sm text-on-surface"
                        />
                      </div>
                    </div>

                    <div className="p-2.5 rounded-xl bg-surface border border-outline-variant text-xs flex flex-wrap items-center justify-between gap-2 text-secondary">
                      <span>Recalculated Grouped PO Total:</span>
                      <span className="font-mono font-black text-on-surface">
                        ₹ {formatINR(liveCalc.parentCurrentTotal)} → ₹{' '}
                        {formatINR(liveCalc.nextParentTotal)}
                      </span>
                    </div>
                  </div>
                )}

                {/* Reason Input (Required for all corrections) */}
                <div>
                  <label className="text-[11px] font-black uppercase tracking-wider text-secondary block mb-1.5">
                    Reason for Change <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="e.g. Incorrect buyer selected during order placement"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-surface border border-outline-variant text-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/40"
                  />
                </div>
              </div>
            )}

            {/* Confirmation Step */}
            {activeSub && isConfirmationStep && (
              <div className="p-5 rounded-2xl border border-primary/30 bg-surface-container/40 space-y-4">
                <div className="flex items-center gap-2 text-primary font-black text-sm">
                  <ShieldCheck className="w-5 h-5" />
                  <span>
                    {actionMode === 'BUYER_TRANSFERRED'
                      ? `Transfer Buyer — ${poNumber}`
                      : actionMode === 'BUYER_NAME_CORRECTED'
                      ? `Confirm Buyer Name Correction — ${poNumber}`
                      : `Confirm Order Details Correction — ${poNumber}`}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs p-4 rounded-xl bg-surface border border-outline-variant">
                  <div>
                    <span className="text-secondary block">Supplier</span>
                    <strong className="text-on-surface">{supplierName}</strong>
                  </div>
                  <div>
                    <span className="text-secondary block">Affected Sub-Order</span>
                    <strong className="font-mono text-primary">{activeSubRef}</strong>
                  </div>

                  {actionMode !== 'ORDER_DETAILS_EDITED' && (
                    <>
                      <div>
                        <span className="text-secondary block">Original Buyer</span>
                        <strong className="text-on-surface">{activeCurrentBuyer}</strong>
                      </div>
                      <div>
                        <span className="text-secondary block">New Buyer</span>
                        <strong className="text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
                          <ArrowRight className="w-3.5 h-3.5 shrink-0" />
                          <span>
                            {actionMode === 'BUYER_TRANSFERRED'
                              ? selectedDestBuyer?.name
                              : correctedBuyerName.trim()}
                          </span>
                        </strong>
                      </div>
                    </>
                  )}

                  <div>
                    <span className="text-secondary block">Quantity & Rate</span>
                    <strong className="font-mono text-on-surface">
                      {(actionMode === 'ORDER_DETAILS_EDITED'
                        ? parseFloat(editQty) || 0
                        : parseFloat(String(activeSub.qty ?? activeSub.totalQty ?? 0)) || 0
                      ).toFixed(2)}{' '}
                      QTLS @ ₹
                      {formatINR(
                        actionMode === 'ORDER_DETAILS_EDITED'
                          ? parseFloat(editRate) || 0
                          : parseFloat(String(activeSub.rate ?? activeSub.price ?? order.rate ?? 0)) ||
                              0
                      )}
                    </strong>
                  </div>
                  <div>
                    <span className="text-secondary block">Amount</span>
                    <strong className="font-mono text-on-surface">
                      ₹{' '}
                      {formatINR(
                        actionMode === 'ORDER_DETAILS_EDITED'
                          ? liveCalc.nextSubAmount
                          : Math.round(
                              (parseFloat(String(activeSub.qty ?? activeSub.totalQty ?? 0)) || 0) *
                                (parseFloat(
                                  String(activeSub.rate ?? activeSub.price ?? order.rate ?? 0)
                                ) || 0)
                            )
                      )}
                    </strong>
                  </div>
                  <div className="sm:col-span-2">
                    <span className="text-secondary block">Reason for Change</span>
                    <strong className="text-on-surface">{reason.trim()}</strong>
                  </div>
                </div>

                {/* Directly linked records notice */}
                <div className="p-3 rounded-xl bg-surface border border-outline-variant text-[11px] text-secondary space-y-1">
                  <div className="font-bold text-on-surface flex items-center gap-1.5">
                    <FileText className="w-3.5 h-3.5 text-primary" />
                    <span>Directly linked records to update atomically in Firestore:</span>
                  </div>
                  <ul className="list-disc pl-5 space-y-0.5">
                    <li>
                      Placed Order document: <code>placed_orders/{order.id}</code> (sub-order{' '}
                      <code>{activeSubRef}</code> only; sibling buyers untouched)
                    </li>
                    <li>
                      Linked Ledger record(s) in <code>ledgers</code> (verified by authoritative
                      sub-order ID; supplier totals preserved on buyer transfers)
                    </li>
                    <li>
                      Append-only Audit Log entry in <code>placed_order_edit_logs</code>
                    </li>
                  </ul>
                </div>

                {/* Communicated PO Notification Warning (Section 5) */}
                {alreadyCommunicated && (
                  <div className="p-3.5 rounded-xl bg-amber-500/15 border border-amber-500/35 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5 font-medium">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
                    <span>
                      This order has already been communicated. This correction will update
                      internal records only. No new email or WhatsApp notification will be sent.
                    </span>
                  </div>
                )}
              </div>
            )}

            {/* Error Alert */}
            {errorMsg && (
              <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-700 dark:text-red-300 flex items-start gap-2 font-medium">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                <span>{errorMsg}</span>
              </div>
            )}
          </div>

          {/* Footer Actions */}
          <div className="p-4 border-t border-outline-variant bg-surface-container/40 flex items-center justify-end gap-2.5 shrink-0">
            {isConfirmationStep ? (
              <>
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={() => setIsConfirmationStep(false)}
                  className="px-4 py-2 rounded-xl border border-outline-variant bg-surface hover:bg-surface-container text-xs font-bold text-secondary hover:text-on-surface transition-all cursor-pointer disabled:opacity-50"
                >
                  Back
                </button>
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={handleConfirmSave}
                  className="px-4 py-2 rounded-xl bg-primary hover:bg-primary/90 text-on-primary text-xs font-black uppercase tracking-wider flex items-center gap-2 transition-all cursor-pointer shadow-sm disabled:opacity-60"
                >
                  {isSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>
                    {actionMode === 'BUYER_TRANSFERRED'
                      ? 'Confirm Transfer'
                      : 'Confirm Correction'}
                  </span>
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-xl border border-outline-variant bg-surface hover:bg-surface-container text-xs font-bold text-secondary hover:text-on-surface transition-all cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={selectedSubIdx === null}
                  onClick={handleProceedToConfirm}
                  className="px-4 py-2 rounded-xl bg-primary hover:bg-primary/90 text-on-primary text-xs font-black uppercase tracking-wider flex items-center gap-1.5 transition-all cursor-pointer shadow-sm disabled:opacity-45 disabled:cursor-not-allowed"
                >
                  <span>Review & Confirm</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </>
            )}
          </div>
        </motion.div>
      </div>
    </AnimatePresence>,
    document.body
  );
}
