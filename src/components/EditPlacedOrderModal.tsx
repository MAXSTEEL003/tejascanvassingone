import React, { useMemo, useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Building2,
  CheckCircle2,
  Edit3,
  FileText,
  Link2,
  Loader2,
  Lock,
  Pencil,
  Search,
  ShieldCheck,
  UserCheck,
  Users,
  Wrench,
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
  createRepairRequestId,
  executeLegacyLedgerLinkRepair,
  executePlacedOrderCorrection,
  fetchPoLedgerLinkageReport,
  getRegisteredBuyerDirectoryOptions,
  hasOrderBeenCommunicated,
  inspectSubOrderAccountingState,
  type CorrectionPlan,
  type OrderCorrectionActionType,
  type PoLedgerLinkageReport,
  type RegisteredBuyerOption,
} from '../services/placedOrderCorrectionService';

interface EditPlacedOrderModalProps {
  order: any | null;
  trackingRecord?: any;
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (plan: CorrectionPlan) => void;
  onOrderUpdated?: (updatedOrder: any, updatedLedgers?: any[]) => void;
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
  onOrderUpdated,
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
  const [errorCode, setErrorCode] = useState<string | null>(null);

  // Legacy PO <-> Ledger link inspection & repair state
  const [viewMode, setViewMode] = useState<'edit' | 'repair'>('edit');
  const [linkageReport, setLinkageReport] = useState<PoLedgerLinkageReport | null>(null);
  const [isLoadingLinkage, setIsLoadingLinkage] = useState(false);
  const [linkageLoadError, setLinkageLoadError] = useState<string | null>(null);
  const [buyerMappingChoices, setBuyerMappingChoices] = useState<Record<string, string>>({});
  const [supplierMappingChoices, setSupplierMappingChoices] = useState<Record<string, string>>({});
  const [repairReason, setRepairReason] = useState('');
  const [repairConfirmStep, setRepairConfirmStep] = useState(false);
  const [repairRequestId, setRepairRequestId] = useState('');
  const [isRepairSaving, setIsRepairSaving] = useState(false);
  const [repairError, setRepairError] = useState<string | null>(null);
  const [repairSuccessNotice, setRepairSuccessNotice] = useState<string | null>(null);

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

  const initializeRepairSelectionsFromReport = (rep: PoLedgerLinkageReport) => {
    const bChoices: Record<string, string> = {};
    rep.buyerLedgers
      .filter((l) => l.linkState !== 'LINKED')
      .forEach((l) => {
        const sug = rep.suggestedBuyerMappings.find((s) => s.ledgerId === l.id);
        bChoices[l.id] =
          sug && sug.confidence === 'UNIQUE_EVIDENCE' && sug.suggestedSubOrderIndex !== null
            ? String(sug.suggestedSubOrderIndex)
            : '';
      });
    setBuyerMappingChoices(bChoices);

    const sChoices: Record<string, string> = {};
    rep.supplierLedgers
      .filter((l) => l.linkState !== 'LINKED')
      .forEach((l) => {
        const sug = rep.suggestedSupplierMappings.find((s) => s.ledgerId === l.id);
        sChoices[l.id] =
          sug && sug.confidence === 'UNIQUE_EVIDENCE' && sug.suggestedSubOrderIndex !== null
            ? String(sug.suggestedSubOrderIndex)
            : '';
      });
    setSupplierMappingChoices(sChoices);
  };

  const loadLinkageReport = async (targetOrderId?: string) => {
    const idToInspect = targetOrderId || order?.id;
    if (!idToInspect) return;
    setIsLoadingLinkage(true);
    setLinkageLoadError(null);
    const res = await fetchPoLedgerLinkageReport(idToInspect);
    setIsLoadingLinkage(false);
    if (!res.success || !res.report) {
      setLinkageReport(null);
      setLinkageLoadError(res.error || 'Unable to inspect Ledger link status.');
      return;
    }
    setLinkageReport(res.report);
    initializeRepairSelectionsFromReport(res.report);
  };

  useEffect(() => {
    if (!isOpen || !order) {
      setSelectedSubIdx(null);
      setIsConfirmationStep(false);
      setErrorMsg(null);
      setErrorCode(null);
      setReason('');
      setBuyerSearchQuery('');
      setSelectedDestBuyer(null);
      setViewMode('edit');
      setLinkageReport(null);
      setLinkageLoadError(null);
      setRepairConfirmStep(false);
      setRepairError(null);
      setRepairSuccessNotice(null);
      setRepairReason('');
      return;
    }
    setViewMode('edit');
    setRepairConfirmStep(false);
    setRepairError(null);
    setErrorCode(null);
    loadLinkageReport(order.id);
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

  const openRepairView = async () => {
    setViewMode('repair');
    setRepairConfirmStep(false);
    setRepairError(null);
    setRepairRequestId(createRepairRequestId(order?.id || poNumber));
    if (!repairReason.trim()) {
      setRepairReason('Link historical PO sub-orders to matching Buyer/Supplier Ledger records');
    }
    if (!linkageReport || linkageLoadError) {
      await loadLinkageReport(order?.id);
    } else {
      initializeRepairSelectionsFromReport(linkageReport);
    }
  };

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
    setErrorCode(null);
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
            subOrderId: activeSub.subOrderId,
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
        setErrorCode(result.code || null);
        if (
          result.code === 'LEDGER_LINK_MISSING' ||
          result.code === 'LEDGER_LINK_AMBIGUOUS'
        ) {
          loadLinkageReport(order?.id);
        }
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

  const buildSubTargetForRepair = (subIdx: number) => {
    const rawSub = subOrders[subIdx] || {};
    const repSub = linkageReport?.subOrders[subIdx];
    return {
      targetKey: repSub?.targetKey || getSubOrderStableKey(rawSub),
      id: rawSub.id,
      subOrderId: rawSub.subOrderId || repSub?.existingSubOrderId || undefined,
      supplierSubOrderNo: rawSub.supplierSubOrderNo,
      subOrderNo: rawSub.subOrderNo,
      buyerRequestNo: rawSub.buyerRequestNo,
      orderNo: rawSub.orderNo,
      fallbackSubIndex: subIdx,
    };
  };

  const validateRepairMappingsBeforeConfirm = (): string | null => {
    if (!linkageReport) {
      return 'Ledger link report is not loaded yet. Wait a moment or reload.';
    }
    if (repairReason.trim().length < 3) {
      return 'Please enter an audit reason (at least 3 characters) for repairing links.';
    }

    const unlinkedBuyers = linkageReport.buyerLedgers.filter(
      (l) => l.linkState !== 'LINKED'
    );
    const claimedBuyerSubIndices = new Set<number>(
      linkageReport.subOrders
        .filter((s) => s.linkedBuyerLedgerIds.length > 0)
        .map((s) => s.index)
    );

    for (const l of unlinkedBuyers) {
      const picked = buyerMappingChoices[l.id];
      if (picked === undefined || picked === '') {
        return `Please select a matching Sub-Order for Buyer Ledger ${l.id} (${l.partyName}).`;
      }
      const idx = Number(picked);
      if (!Number.isInteger(idx) || idx < 0 || idx >= linkageReport.subOrders.length) {
        return `Invalid Sub-Order selection for Buyer Ledger ${l.id}.`;
      }
      if (claimedBuyerSubIndices.has(idx)) {
        const subRef = linkageReport.subOrders[idx]?.displayRef || `Row ${idx + 1}`;
        return `Duplicate mapping: Sub-Order ${subRef} cannot be linked to more than one Buyer Ledger.`;
      }
      claimedBuyerSubIndices.add(idx);
    }

    const unlinkedSuppliers = linkageReport.supplierLedgers.filter(
      (l) => l.linkState !== 'LINKED'
    );
    const claimedSupplierSubIndices = new Set<number>(
      linkageReport.subOrders
        .filter((s) => s.linkedSupplierLedgerIds.length > 0)
        .map((s) => s.index)
    );

    for (const l of unlinkedSuppliers) {
      const picked = supplierMappingChoices[l.id];
      if (picked !== undefined && picked !== '') {
        const idx = Number(picked);
        if (!Number.isInteger(idx) || idx < 0 || idx >= linkageReport.subOrders.length) {
          return `Invalid Sub-Order selection for Supplier Ledger ${l.id}.`;
        }
        if (claimedSupplierSubIndices.has(idx)) {
          const subRef = linkageReport.subOrders[idx]?.displayRef || `Row ${idx + 1}`;
          return `Duplicate mapping: Sub-Order ${subRef} cannot be linked to more than one Supplier Ledger.`;
        }
        claimedSupplierSubIndices.add(idx);
      }
    }

    if (unlinkedBuyers.length === 0 && Object.values(supplierMappingChoices).every((v) => !v)) {
      const hasAnyMissingOrderSubId = linkageReport.subOrders.some((s) => !s.existingSubOrderId);
      if (!hasAnyMissingOrderSubId) {
        return 'All Buyer and Supplier Ledger records are already permanently linked.';
      }
    }

    return null;
  };

  const handleProceedRepairConfirm = () => {
    const err = validateRepairMappingsBeforeConfirm();
    if (err) {
      setRepairError(err);
      return;
    }
    setRepairError(null);
    setRepairRequestId(createRepairRequestId(order?.id || poNumber));
    setRepairConfirmStep(true);
  };

  const handleConfirmRepairSave = async () => {
    if (!order || !linkageReport || isRepairSaving) return;
    setIsRepairSaving(true);
    setRepairError(null);

    try {
      const unlinkedBuyers = linkageReport.buyerLedgers.filter(
        (l) => l.linkState !== 'LINKED'
      );
      const buyerMappings = unlinkedBuyers.map((l) => ({
        ledgerId: l.id,
        subOrderTarget: buildSubTargetForRepair(Number(buyerMappingChoices[l.id])),
      }));

      const supplierMappings = linkageReport.supplierLedgers
        .filter((l) => l.linkState !== 'LINKED')
        .filter((l) => {
          const v = supplierMappingChoices[l.id];
          return v !== undefined && v !== '';
        })
        .map((l) => ({
          ledgerId: l.id,
          subOrderTarget: buildSubTargetForRepair(Number(supplierMappingChoices[l.id])),
        }));

      const res = await executeLegacyLedgerLinkRepair({
        orderId: String(order.id || poNumber).replace(/^#/, ''),
        reason: repairReason.trim(),
        buyerMappings,
        supplierMappings,
        expectedEditVersion: Number(order.editVersion ?? 0),
        requestId: repairRequestId,
      });

      if (!res.success || !res.order) {
        setRepairError(res.error || 'Failed to repair legacy Ledger links.');
        setIsRepairSaving(false);
        return;
      }

      onOrderUpdated?.(res.order, res.updatedLedgers);
      await loadLinkageReport(res.order.id || order.id);
      setViewMode('edit');
      setRepairConfirmStep(false);
      setIsConfirmationStep(false);
      setErrorMsg(null);
      setErrorCode(null);
      setRepairSuccessNotice(
        `Permanent subOrderId links saved atomically (${res.plan?.affectedLedgerDocIds?.length || 0} Ledger record(s) updated & audited). You can now edit or transfer the buyer.`
      );
    } catch (err: any) {
      setRepairError(
        err?.message || 'Unexpected error while repairing legacy Ledger links.'
      );
    } finally {
      setIsRepairSaving(false);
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
                      {viewMode === 'repair'
                        ? repairConfirmStep
                          ? `Confirm Legacy Link Repair — ${poNumber}`
                          : `Repair Legacy Ledger Links — ${poNumber}`
                        : isConfirmationStep && actionMode === 'BUYER_TRANSFERRED'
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
              {viewMode === 'edit' && (
                <button
                  type="button"
                  onClick={openRepairView}
                  className="px-2.5 py-1 rounded-lg border border-outline-variant bg-surface hover:bg-primary/10 text-[10px] font-black uppercase tracking-wider text-primary flex items-center gap-1 cursor-pointer"
                >
                  <Link2 className="w-3 h-3" />
                  <span>{linkageReport?.needsRepair ? 'Repair Ledger Links' : 'Inspect Links'}</span>
                </button>
              )}
            </div>

            {viewMode === 'edit' && repairSuccessNotice && (
              <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-800 dark:text-emerald-200 flex items-start gap-2 font-medium">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
                <span>{repairSuccessNotice}</span>
              </div>
            )}

            {viewMode === 'edit' && linkageReport?.needsBuyerRepair && (
              <div className="p-3.5 rounded-xl bg-amber-500/15 border border-amber-500/35 text-xs text-amber-950 dark:text-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-start gap-2">
                  <Wrench className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
                  <div>
                    <strong className="block font-black">
                      Historical PO Missing Permanent Ledger Links
                    </strong>
                    <span>
                      {linkageReport.blockingReason ||
                        'Buyer Ledger records lack stable non-positional subOrderId links across multiple buyers.'}{' '}
                      Repair links with explicit verification before transferring or editing.
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={openRepairView}
                  className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-black uppercase tracking-wider shrink-0 flex items-center gap-1.5 cursor-pointer"
                >
                  <Link2 className="w-3.5 h-3.5" />
                  <span>Repair Legacy Links</span>
                </button>
              </div>
            )}

            {/* LEGACY LEDGER LINK REPAIR WORKFLOW */}
            {viewMode === 'repair' && (
              <div className="space-y-4">
                <div className="p-3.5 rounded-xl bg-blue-500/10 border border-blue-500/25 text-xs text-blue-900 dark:text-blue-200 flex items-start gap-2.5">
                  <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5 text-blue-600" />
                  <div>
                    <strong className="block font-black">
                      Safe One-to-One Permanent Link Repair
                    </strong>
                    <span>
                      Assigns immutable non-positional <code>subOrderId</code> identifiers to
                      connect each PO sub-order with its exact Buyer (and optional Supplier)
                      Ledger record. Financial amounts, quantities, rates, payment statuses,
                      buyer names, and suppliers are never altered during link repair.
                    </span>
                  </div>
                </div>

                {isLoadingLinkage ? (
                  <div className="p-6 rounded-xl border border-outline-variant bg-surface-container/30 flex items-center justify-center gap-2 text-xs text-secondary">
                    <Loader2 className="w-4 h-4 animate-spin text-primary" />
                    <span>Inspecting placed_orders & ledgers linkage in Firestore...</span>
                  </div>
                ) : linkageLoadError ? (
                  <div className="p-4 rounded-xl border border-red-500/30 bg-red-500/10 text-xs text-red-700 dark:text-red-300 space-y-2">
                    <div className="font-bold flex items-center gap-1.5">
                      <AlertCircle className="w-4 h-4 shrink-0" />
                      <span>{linkageLoadError}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => loadLinkageReport(order?.id)}
                      className="px-3 py-1.5 rounded-lg bg-surface border border-outline-variant text-xs font-bold text-on-surface cursor-pointer"
                    >
                      Retry Inspection
                    </button>
                  </div>
                ) : linkageReport && !repairConfirmStep ? (
                  <div className="space-y-4">
                    {/* Sub-orders reference list */}
                    <div className="space-y-2">
                      <h4 className="text-[11px] font-black uppercase tracking-widest text-secondary">
                        1. Purchase Order Sub-Orders ({linkageReport.subOrders.length})
                      </h4>
                      <div className="grid grid-cols-1 gap-2">
                        {linkageReport.subOrders.map((so) => (
                          <div
                            key={`${so.displayRef}-${so.index}`}
                            className="p-3 rounded-xl border border-outline-variant bg-surface-container/30 flex flex-wrap items-center justify-between gap-2 text-xs"
                          >
                            <div className="space-y-0.5 min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="px-2 py-0.5 rounded bg-surface border border-outline-variant font-mono font-black text-[10px] text-primary">
                                  {so.displayRef}
                                </span>
                                <strong className="text-on-surface">{so.buyer}</strong>
                                <span
                                  className={cn(
                                    'text-[10px] font-black uppercase px-2 py-0.5 rounded-full border',
                                    so.buyerLinkState === 'LINKED'
                                      ? 'bg-emerald-500/10 text-emerald-700 border-emerald-500/30'
                                      : 'bg-amber-500/15 text-amber-800 border-amber-500/35'
                                  )}
                                >
                                  {so.buyerLinkState}
                                </span>
                              </div>
                              <p className="text-[11px] text-secondary">
                                {so.brand} • {so.qty.toFixed(2)} QTLS @ ₹{formatINR(so.rate)} ={' '}
                                <strong className="font-mono text-on-surface">
                                  ₹{formatINR(so.amount)}
                                </strong>
                              </p>
                            </div>
                            <div className="text-right text-[10px] font-mono text-secondary">
                              <div>
                                Permanent ID:{' '}
                                <strong className="text-primary">{so.proposedSubOrderId}</strong>
                              </div>
                              {so.linkedBuyerLedgerIds.length > 0 && (
                                <div className="text-emerald-700 dark:text-emerald-300">
                                  Linked: {so.linkedBuyerLedgerIds.join(', ')}
                                </div>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Buyer Ledger Mapping Selector */}
                    <div className="space-y-2">
                      <h4 className="text-[11px] font-black uppercase tracking-widest text-secondary">
                        2. Buyer Ledger Records ({linkageReport.buyerLedgers.length})
                      </h4>
                      {linkageReport.buyerLedgers.length === 0 ? (
                        <div className="p-3 rounded-xl border border-outline-variant bg-surface text-xs text-secondary">
                          No Buyer Ledger records were found for PO {linkageReport.poNumber}.
                        </div>
                      ) : (
                        <div className="space-y-2.5">
                          {linkageReport.buyerLedgers.map((l) => {
                            const sug = linkageReport.suggestedBuyerMappings.find(
                              (s) => s.ledgerId === l.id
                            );
                            const isLinkedAlready = l.linkState === 'LINKED';
                            const linkedSub =
                              l.linkedSubOrderIndex !== null
                                ? linkageReport.subOrders[l.linkedSubOrderIndex]
                                : null;

                            return (
                              <div
                                key={l.id}
                                className="p-3.5 rounded-xl border border-outline-variant bg-surface space-y-2 text-xs"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <span className="font-mono font-black text-[11px] px-2 py-0.5 rounded bg-surface-container border border-outline-variant text-on-surface">
                                      {l.id}
                                    </span>
                                    <strong className="text-on-surface">{l.partyName}</strong>
                                    <span className="text-[11px] text-secondary">
                                      {l.qty.toFixed(2)} QTLS • ₹{formatINR(l.amount)} • {l.date}
                                    </span>
                                  </div>
                                  <span
                                    className={cn(
                                      'text-[10px] font-black uppercase px-2 py-0.5 rounded-full border',
                                      isLinkedAlready
                                        ? 'bg-emerald-500/10 text-emerald-700 border-emerald-500/30'
                                        : l.isPositional
                                        ? 'bg-red-500/10 text-red-700 border-red-500/30'
                                        : 'bg-amber-500/15 text-amber-800 border-amber-500/35'
                                    )}
                                  >
                                    {isLinkedAlready
                                      ? `Linked (${l.currentSubOrderId})`
                                      : l.isPositional
                                      ? `Positional (${l.currentSubOrderId})`
                                      : 'Missing Link'}
                                  </span>
                                </div>

                                {isLinkedAlready && linkedSub ? (
                                  <div className="text-[11px] text-emerald-700 dark:text-emerald-300 font-medium">
                                    Already permanently linked to {linkedSub.displayRef} ({linkedSub.buyer}).
                                  </div>
                                ) : (
                                  <div className="space-y-1.5">
                                    {sug && (
                                      <div
                                        className={cn(
                                          'text-[11px] px-2.5 py-1 rounded-lg border',
                                          sug.confidence === 'UNIQUE_EVIDENCE'
                                            ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-800 dark:text-emerald-200'
                                            : 'bg-amber-500/10 border-amber-500/25 text-amber-800 dark:text-amber-200'
                                        )}
                                      >
                                        {sug.explanation}
                                      </div>
                                    )}
                                    <label className="block text-[10px] font-black uppercase tracking-wider text-secondary">
                                      Map to Sub-Order:
                                    </label>
                                    <select
                                      value={buyerMappingChoices[l.id] ?? ''}
                                      onChange={(e) =>
                                        setBuyerMappingChoices((prev) => ({
                                          ...prev,
                                          [l.id]: e.target.value,
                                        }))
                                      }
                                      className="w-full px-3 py-2 rounded-xl border border-outline-variant bg-surface-container/40 text-xs font-bold text-on-surface"
                                    >
                                      <option value="">-- Select exact Sub-Order (1-to-1) --</option>
                                      {linkageReport.subOrders.map((so) => (
                                        <option key={so.index} value={String(so.index)}>
                                          {so.displayRef} — {so.buyer} — {so.qty.toFixed(2)} QTLS @ ₹
                                          {formatINR(so.rate)} (₹{formatINR(so.amount)}) [ID:{' '}
                                          {so.proposedSubOrderId}]
                                        </option>
                                      ))}
                                    </select>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {/* Optional Unlinked Supplier Ledger Mapping */}
                    {linkageReport.supplierLedgers.some((l) => l.linkState !== 'LINKED') && (
                      <div className="space-y-2">
                        <h4 className="text-[11px] font-black uppercase tracking-widest text-secondary">
                          3. Supplier Ledger Records (Optional — Enables Qty/Rate Edits Later)
                        </h4>
                        <div className="space-y-2">
                          {linkageReport.supplierLedgers
                            .filter((l) => l.linkState !== 'LINKED')
                            .map((l) => {
                              const sug = linkageReport.suggestedSupplierMappings.find(
                                (s) => s.ledgerId === l.id
                              );
                              return (
                                <div
                                  key={l.id}
                                  className="p-3 rounded-xl border border-outline-variant bg-surface space-y-1.5 text-xs"
                                >
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <span className="font-mono font-black text-[11px]">
                                      {l.id}
                                    </span>
                                    <span className="text-[11px] text-secondary">
                                      {l.qty.toFixed(2)} QTLS • ₹{formatINR(l.amount)} • {l.date}
                                    </span>
                                  </div>
                                  {sug && (
                                    <div className="text-[11px] text-secondary">
                                      {sug.explanation}
                                    </div>
                                  )}
                                  <select
                                    value={supplierMappingChoices[l.id] ?? ''}
                                    onChange={(e) =>
                                      setSupplierMappingChoices((prev) => ({
                                        ...prev,
                                        [l.id]: e.target.value,
                                      }))
                                    }
                                    className="w-full px-3 py-2 rounded-xl border border-outline-variant bg-surface-container/40 text-xs font-bold text-on-surface"
                                  >
                                    <option value="">-- Skip Supplier Ledger or select Sub-Order --</option>
                                    {linkageReport.subOrders.map((so) => (
                                      <option key={so.index} value={String(so.index)}>
                                        {so.displayRef} — {so.buyer} — {so.qty.toFixed(2)} QTLS (₹
                                        {formatINR(so.amount)})
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              );
                            })}
                        </div>
                      </div>
                    )}

                    {/* Audit Reason */}
                    <div>
                      <label className="text-[11px] font-black uppercase tracking-wider text-secondary block mb-1.5">
                        Reason for Link Repair <span className="text-red-500">*</span>
                      </label>
                      <input
                        type="text"
                        value={repairReason}
                        onChange={(e) => setRepairReason(e.target.value)}
                        placeholder="e.g. Establish permanent subOrderId links for legacy grouped PO"
                        className="w-full px-3.5 py-2.5 rounded-xl bg-surface border border-outline-variant text-sm text-on-surface"
                      />
                    </div>
                  </div>
                ) : linkageReport && repairConfirmStep ? (
                  <div className="p-4 rounded-2xl border border-primary/30 bg-surface-container/40 space-y-3 text-xs">
                    <div className="font-black text-sm text-primary flex items-center gap-2">
                      <ShieldCheck className="w-5 h-5" />
                      <span>Confirm Permanent Identifiers Assignment — {poNumber}</span>
                    </div>
                    <p className="text-secondary">
                      The following records in <code>placed_orders/{order.id}</code> and{' '}
                      <code>ledgers</code> will receive immutable <code>subOrderId</code> links in
                      one atomic Firestore transaction, logged as <code>LEDGER_LINK_REPAIRED</code>:
                    </p>
                    <div className="space-y-1.5">
                      {linkageReport.buyerLedgers
                        .filter((l) => l.linkState !== 'LINKED')
                        .map((l) => {
                          const so = linkageReport.subOrders[Number(buyerMappingChoices[l.id])];
                          return (
                            <div
                              key={l.id}
                              className="p-2.5 rounded-xl bg-surface border border-outline-variant flex flex-wrap items-center justify-between gap-2"
                            >
                              <span>
                                Buyer Ledger <strong className="font-mono">{l.id}</strong> (
                                {l.partyName}, {l.qty} QTL, ₹{formatINR(l.amount)})
                              </span>
                              <span className="font-mono font-black text-primary">
                                → {so?.displayRef} ({so?.proposedSubOrderId})
                              </span>
                            </div>
                          );
                        })}
                      {linkageReport.supplierLedgers
                        .filter(
                          (l) =>
                            l.linkState !== 'LINKED' &&
                            supplierMappingChoices[l.id] !== undefined &&
                            supplierMappingChoices[l.id] !== ''
                        )
                        .map((l) => {
                          const so =
                            linkageReport.subOrders[Number(supplierMappingChoices[l.id])];
                          return (
                            <div
                              key={l.id}
                              className="p-2.5 rounded-xl bg-surface border border-outline-variant flex flex-wrap items-center justify-between gap-2"
                            >
                              <span>
                                Supplier Ledger <strong className="font-mono">{l.id}</strong> (
                                {l.qty} QTL, ₹{formatINR(l.amount)})
                              </span>
                              <span className="font-mono font-black text-primary">
                                → {so?.displayRef} ({so?.proposedSubOrderId})
                              </span>
                            </div>
                          );
                        })}
                    </div>
                    <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-emerald-900 dark:text-emerald-200 font-medium">
                      Confirmed invariant: buyer names, suppliers, quantities, rates, amounts,
                      cleared payment statuses, and notifications remain untouched.
                    </div>
                  </div>
                ) : null}

                {repairError && (
                  <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-700 dark:text-red-300 flex items-start gap-2 font-medium">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                    <span>{repairError}</span>
                  </div>
                )}
              </div>
            )}

            {/* Sub-order selector list */}
            {viewMode === 'edit' && !isConfirmationStep && (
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
            {viewMode === 'edit' && activeSub && !isConfirmationStep && (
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
            {viewMode === 'edit' && activeSub && isConfirmationStep && (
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
            {viewMode === 'edit' && errorMsg && (
              <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-700 dark:text-red-300 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 font-medium">
                <div className="flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                  <span>{errorMsg}</span>
                </div>
                {(errorCode === 'LEDGER_LINK_MISSING' ||
                  errorCode === 'LEDGER_LINK_AMBIGUOUS') && (
                  <button
                    type="button"
                    onClick={openRepairView}
                    className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-black uppercase tracking-wider shrink-0 flex items-center gap-1.5 cursor-pointer"
                  >
                    <Link2 className="w-3.5 h-3.5" />
                    <span>Repair Legacy Ledger Links</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Footer Actions */}
          <div className="p-4 border-t border-outline-variant bg-surface-container/40 flex items-center justify-end gap-2.5 shrink-0">
            {viewMode === 'repair' ? (
              repairConfirmStep ? (
                <>
                  <button
                    type="button"
                    disabled={isRepairSaving}
                    onClick={() => setRepairConfirmStep(false)}
                    className="px-4 py-2 rounded-xl border border-outline-variant bg-surface hover:bg-surface-container text-xs font-bold text-secondary hover:text-on-surface transition-all cursor-pointer disabled:opacity-50"
                  >
                    Back
                  </button>
                  <button
                    type="button"
                    disabled={isRepairSaving}
                    onClick={handleConfirmRepairSave}
                    className="px-4 py-2 rounded-xl bg-primary hover:bg-primary/90 text-on-primary text-xs font-black uppercase tracking-wider flex items-center gap-2 transition-all cursor-pointer shadow-sm disabled:opacity-60"
                  >
                    {isRepairSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>Confirm & Repair Links</span>
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setViewMode('edit');
                      setRepairError(null);
                    }}
                    className="px-4 py-2 rounded-xl border border-outline-variant bg-surface hover:bg-surface-container text-xs font-bold text-secondary hover:text-on-surface transition-all cursor-pointer flex items-center gap-1.5"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>Back to Edit Order</span>
                  </button>
                  <button
                    type="button"
                    disabled={isLoadingLinkage || !linkageReport}
                    onClick={handleProceedRepairConfirm}
                    className="px-4 py-2 rounded-xl bg-primary hover:bg-primary/90 text-on-primary text-xs font-black uppercase tracking-wider flex items-center gap-1.5 transition-all cursor-pointer shadow-sm disabled:opacity-45 disabled:cursor-not-allowed"
                  >
                    <span>Review Repair Mapping</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </>
              )
            ) : isConfirmationStep ? (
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
