import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Clock,
  History,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
  User,
  X,
} from 'lucide-react';
import { cn, formatINR, sanitizeSupplierName } from '../lib/utils';
import { resolveGroupedPoNumber } from '../utils/orderOperations';
import {
  fetchPlacedOrderEditLogs,
  type OrderCorrectionActionType,
  type PlacedOrderEditLog,
} from '../services/placedOrderCorrectionService';

interface PlacedOrderChangeLogsModalProps {
  order: any | null;
  isOpen: boolean;
  onClose: () => void;
}

function getActionLabel(actionType: OrderCorrectionActionType | string): {
  title: string;
  badgeClass: string;
} {
  if (actionType === 'BUYER_TRANSFERRED') {
    return {
      title: 'Buyer Transferred',
      badgeClass:
        'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/30',
    };
  }
  if (actionType === 'BUYER_NAME_CORRECTED') {
    return {
      title: 'Buyer Name Corrected',
      badgeClass:
        'bg-blue-500/15 text-blue-800 dark:text-blue-300 border-blue-500/30',
    };
  }
  if (actionType === 'LEDGER_LINK_REPAIRED') {
    return {
      title: 'Ledger Links Repaired',
      badgeClass:
        'bg-cyan-500/15 text-cyan-800 dark:text-cyan-300 border-cyan-500/30',
    };
  }
  return {
    title: 'Order Details Corrected',
    badgeClass:
      'bg-purple-500/15 text-purple-800 dark:text-purple-300 border-purple-500/30',
  };
}

function formatChangeValue(field: string, value: string | number | null): string {
  if (value === null || value === undefined || value === '') return '—';
  if (field === 'rate' || field === 'amount') {
    const n = Number(value);
    if (Number.isFinite(n)) {
      return field === 'rate' ? `₹${formatINR(n)}/QTL` : `₹${formatINR(n)}`;
    }
  }
  if (field === 'qty') {
    const n = Number(value);
    if (Number.isFinite(n)) return `${n.toFixed(2)} QTLS`;
  }
  return String(value);
}

export default function PlacedOrderChangeLogsModal({
  order,
  isOpen,
  onClose,
}: PlacedOrderChangeLogsModalProps) {
  const [logs, setLogs] = useState<PlacedOrderEditLog[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  const poNumber = order ? resolveGroupedPoNumber(order) : '';
  const supplierName = order
    ? sanitizeSupplierName(order.supplier || order.seller || order.origin, 'DIRECT MILL')
    : '';

  const loadLogs = async () => {
    if (!order?.id) return;
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const records = await fetchPlacedOrderEditLogs(order.id, poNumber);
      setLogs(records);
    } catch (err: any) {
      setErrorMsg(
        err?.message || 'Unable to load order audit logs from Firestore.'
      );
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen && order?.id) {
      setSearchQuery('');
      loadLogs();
    } else {
      setLogs([]);
      setErrorMsg(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, order?.id]);

  const filteredLogs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return logs;
    return logs.filter((log) => {
      const hay = [
        log.actionType,
        log.subOrderId,
        log.supplierSubOrderNo,
        log.previousBuyer,
        log.newBuyer,
        log.editorName,
        log.editorEmail,
        log.reason,
        ...(log.changes || []).map(
          (c) => `${c.label} ${c.oldValue} ${c.newValue}`
        ),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [logs, searchQuery]);

  if (!isOpen || !order || typeof document === 'undefined') return null;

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
          className="bg-surface border border-outline-variant w-full max-w-2xl rounded-2xl overflow-hidden shadow-2xl flex flex-col max-h-[88vh]"
        >
          {/* Header */}
          <div className="p-5 border-b border-outline-variant bg-surface-container/50 flex items-center justify-between gap-3 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="p-2 rounded-xl bg-slate-500/10 text-on-surface border border-outline-variant">
                <History className="w-4 h-4 text-primary" />
              </span>
              <div className="min-w-0">
                <h3 className="font-black text-base text-on-surface flex items-center gap-2">
                  <span>Change Logs — {poNumber}</span>
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-surface-container border border-outline-variant text-secondary">
                    Read-Only Audit Trail
                  </span>
                </h3>
                <p className="text-xs text-secondary font-medium truncate">
                  Supplier: <strong className="text-on-surface">{supplierName}</strong>
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={loadLogs}
                disabled={isLoading}
                className="p-1.5 hover:bg-surface-container rounded-lg transition-colors text-secondary hover:text-on-surface cursor-pointer disabled:opacity-50"
                title="Refresh change logs"
              >
                <RefreshCw
                  className={cn('w-4 h-4', isLoading && 'animate-spin')}
                />
              </button>
              <button
                type="button"
                onClick={onClose}
                className="p-1.5 hover:bg-surface-container rounded-lg transition-colors text-secondary hover:text-on-surface cursor-pointer"
                aria-label="Close Change Logs modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>

          {/* Search bar */}
          <div className="px-5 pt-4 pb-2 shrink-0">
            <div className="relative">
              <Search className="w-4 h-4 text-secondary absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search changes by buyer, field, editor, or reason..."
                className="w-full pl-9 pr-3.5 py-2 rounded-xl bg-surface-container/50 border border-outline-variant text-xs text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
          </div>

          {/* Body */}
          <div className="p-5 pt-2 space-y-3 overflow-y-auto flex-1">
            {isLoading && (
              <div className="py-12 flex flex-col items-center justify-center gap-2 text-secondary text-xs">
                <Loader2 className="w-6 h-6 animate-spin text-primary" />
                <span>Loading audit history from Firestore...</span>
              </div>
            )}

            {!isLoading && errorMsg && (
              <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-700 dark:text-red-300 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
            )}

            {!isLoading && !errorMsg && filteredLogs.length === 0 && (
              <div className="py-12 px-4 rounded-2xl border border-dashed border-outline-variant text-center space-y-1.5">
                <Clock className="w-7 h-7 text-secondary/60 mx-auto" />
                <p className="text-sm font-bold text-on-surface">
                  No recorded changes for this order.
                </p>
                <p className="text-xs text-secondary">
                  {logs.length > 0 && searchQuery
                    ? 'Try clearing your search filter.'
                    : 'Manual edits and buyer transfers made via Edit Order are permanently logged here.'}
                </p>
              </div>
            )}

            {!isLoading &&
              !errorMsg &&
              filteredLogs.map((log) => {
                const actionMeta = getActionLabel(log.actionType);
                const subDisplay =
                  log.supplierSubOrderNo || log.subOrderId || log.poNumber;
                const tsDisplay = log.timestampIso
                  ? new Date(log.timestampIso).toLocaleString()
                  : 'Server timestamp pending';

                return (
                  <div
                    key={log.id}
                    className="p-4 rounded-2xl border border-outline-variant bg-surface-container/35 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-outline-variant/50 pb-2.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span
                          className={cn(
                            'text-[10px] font-black uppercase tracking-wider px-2.5 py-0.5 rounded-full border',
                            actionMeta.badgeClass
                          )}
                        >
                          {actionMeta.title}
                        </span>
                        <span className="text-[11px] font-mono font-bold px-2 py-0.5 rounded bg-surface border border-outline-variant text-primary">
                          Sub-order: {subDisplay}
                        </span>
                      </div>

                      <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 px-2 py-0.5 rounded-full">
                        <CheckCircle2 className="w-3 h-3" />
                        <span>
                          Ledger Sync:{' '}
                          {log.ledgerSyncOutcome === 'Synced'
                            ? 'Successful'
                            : log.ledgerSyncOutcome}
                        </span>
                      </span>
                    </div>

                    {/* Buyer Transfer / Name Correction summary */}
                    {(log.previousBuyer || log.newBuyer) && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 p-3 rounded-xl bg-surface border border-outline-variant text-xs">
                        <div>
                          <span className="text-[10px] font-black uppercase text-secondary block">
                            Previous Buyer
                          </span>
                          <span className="font-bold text-on-surface break-words">
                            {log.previousBuyer || '—'}
                          </span>
                        </div>
                        <div>
                          <span className="text-[10px] font-black uppercase text-secondary block">
                            New Buyer
                          </span>
                          <span className="font-bold text-primary flex items-center gap-1 break-words">
                            <ArrowRight className="w-3.5 h-3.5 shrink-0" />
                            <span>{log.newBuyer || '—'}</span>
                          </span>
                        </div>
                      </div>
                    )}

                    {/* Field-level diffs */}
                    {Array.isArray(log.changes) && log.changes.length > 0 && (
                      <div className="space-y-1.5 text-xs">
                        {log.changes
                          .filter(
                            (c) =>
                              !(
                                c.field === 'buyer' &&
                                (log.previousBuyer || log.newBuyer)
                              )
                          )
                          .map((c, cIdx) => (
                            <div
                              key={`${c.field}-${cIdx}`}
                              className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-surface border border-outline-variant/60"
                            >
                              <span className="font-bold text-secondary">
                                {c.label}:
                              </span>
                              <span className="font-mono text-on-surface flex items-center gap-1.5">
                                <span className="line-through text-secondary/75">
                                  {formatChangeValue(c.field, c.oldValue)}
                                </span>
                                <ArrowRight className="w-3 h-3 text-primary" />
                                <strong className="text-on-surface">
                                  {formatChangeValue(c.field, c.newValue)}
                                </strong>
                              </span>
                            </div>
                          ))}
                      </div>
                    )}

                    {/* Metadata & Attribution */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] text-secondary pt-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <User className="w-3.5 h-3.5 text-primary shrink-0" />
                        <span className="truncate">
                          Edited By:{' '}
                          <strong className="text-on-surface">
                            {log.editorName || log.editorEmail}
                          </strong>{' '}
                          {log.editorEmail &&
                            log.editorName !== log.editorEmail && (
                              <span>({log.editorEmail})</span>
                            )}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 sm:justify-end">
                        <Clock className="w-3.5 h-3.5 text-secondary shrink-0" />
                        <span title={log.timestampIso || ''}>
                          Date: <strong className="text-on-surface">{tsDisplay}</strong>
                        </span>
                      </div>
                      <div className="sm:col-span-2 bg-surface px-3 py-2 rounded-lg border border-outline-variant/60">
                        <span className="font-bold text-on-surface">Reason: </span>
                        <span>{log.reason}</span>
                      </div>
                      {Array.isArray(log.affectedLedgerDocIds) &&
                        log.affectedLedgerDocIds.length > 0 && (
                          <div className="sm:col-span-2 flex items-center gap-1.5 text-[10px] font-mono text-secondary/80">
                            <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                            <span>
                              Updated Ledger Docs:{' '}
                              {log.affectedLedgerDocIds.join(', ')}
                            </span>
                          </div>
                        )}
                    </div>
                  </div>
                );
              })}
          </div>

          {/* Footer */}
          <div className="p-4 border-t border-outline-variant bg-surface-container/40 flex items-center justify-between gap-2 shrink-0">
            <span className="text-[11px] text-secondary font-medium">
              {logs.length} audit event{logs.length === 1 ? '' : 's'} recorded
            </span>
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-outline-variant bg-surface hover:bg-surface-container text-xs font-bold text-on-surface transition-all cursor-pointer"
            >
              Close
            </button>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>,
    document.body
  );
}
