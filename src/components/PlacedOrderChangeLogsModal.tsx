import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertCircle,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  Clock,
  History,
  Loader2,
  Mail,
  MessageSquare,
  PackageCheck,
  RefreshCw,
  Search,
  ShieldCheck,
  User,
  X,
  XCircle,
} from 'lucide-react';
import { cn, formatINR, sanitizeSupplierName } from '../lib/utils';
import { resolveGroupedPoNumber } from '../utils/orderOperations';
import {
  formatTimestampISTWithSeconds,
  resolveOrderPlacementMeta,
  type OrderPlacementTimestampMeta,
} from '../utils/orderChronology';
import {
  type OrderCorrectionActionType,
  type PlacedOrderEditLog,
} from '../services/placedOrderCorrectionService';
import {
  fetchCombinedOrderAuditLogs,
  type DurableNotificationJobSummary,
  type DurableNotificationLogItem,
} from '../services/durableNotificationClient';

interface PlacedOrderChangeLogsModalProps {
  order: any | null;
  isOpen: boolean;
  onClose: () => void;
}

type LogCategoryFilter = 'all' | 'notifications' | 'edits';

type UnifiedTimelineEntry =
  | {
      kind: 'edit';
      id: string;
      sortMs: number;
      timestampIso: string;
      editLog: PlacedOrderEditLog;
    }
  | {
      kind: 'notification';
      id: string;
      sortMs: number;
      timestampIso: string;
      notifLog: DurableNotificationLogItem;
    };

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

function getNotificationEventMeta(log: DurableNotificationLogItem): {
  title: string;
  badgeClass: string;
  channelLabel: string;
} {
  const status = String(log.status || '').toLowerCase();
  const ev = String(log.eventType || '').toUpperCase();
  const channelLabel =
    log.channel === 'email'
      ? 'Gmail PO'
      : log.channel === 'whatsapp'
      ? 'WhatsApp'
      : 'Order Event';

  if (ev === 'ORDER_PLACED') {
    return {
      title: 'Order Officially Placed',
      badgeClass:
        'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border-emerald-500/30',
      channelLabel,
    };
  }
  if (ev === 'MANUAL_RETRY') {
    return {
      title: 'Manual Retry Initiated',
      badgeClass:
        'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/30',
      channelLabel,
    };
  }
  if (ev === 'LEASE_RECOVERED') {
    return {
      title: 'Worker Lease Recovered',
      badgeClass:
        'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/30',
      channelLabel,
    };
  }
  if (status === 'failed' || ev.includes('FAILED')) {
    return {
      title: log.channel === 'email' ? 'PO Email Failed' : 'WhatsApp Failed',
      badgeClass:
        'bg-red-500/15 text-red-800 dark:text-red-300 border-red-500/30',
      channelLabel,
    };
  }
  if (status === 'uncertain' || ev.includes('UNCERTAIN')) {
    return {
      title: 'Timeout — Outcome Uncertain',
      badgeClass:
        'bg-orange-500/15 text-orange-800 dark:text-orange-300 border-orange-500/30',
      channelLabel,
    };
  }
  if (ev === 'WHATSAPP_READ' || status === 'read') {
    return {
      title: 'WhatsApp Read by Customer',
      badgeClass:
        'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border-emerald-500/30',
      channelLabel,
    };
  }
  if (ev === 'WHATSAPP_DELIVERED' || status === 'delivered') {
    return {
      title: 'WhatsApp Delivered',
      badgeClass:
        'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border-emerald-500/30',
      channelLabel,
    };
  }
  if (ev === 'WHATSAPP_SENT') {
    return {
      title: 'WhatsApp Dispatched by Meta',
      badgeClass:
        'bg-blue-500/15 text-blue-800 dark:text-blue-300 border-blue-500/30',
      channelLabel,
    };
  }
  if (ev === 'WHATSAPP_ACCEPTED' || status === 'accepted') {
    return {
      title: 'WhatsApp Accepted by Meta',
      badgeClass:
        'bg-blue-500/15 text-blue-800 dark:text-blue-300 border-blue-500/30',
      channelLabel,
    };
  }
  if (ev === 'EMAIL_SIMULATED' || ev === 'WHATSAPP_SIMULATED' || status === 'simulated') {
    return {
      title:
        log.channel === 'email'
          ? 'PO Email Simulated (Dry-Run)'
          : 'WhatsApp Simulated (Dry-Run)',
      badgeClass:
        'bg-violet-500/15 text-violet-800 dark:text-violet-300 border-violet-500/30',
      channelLabel,
    };
  }
  if (ev === 'EMAIL_SENT' || status === 'sent') {
    return {
      title: 'PO Email Accepted by Gmail',
      badgeClass:
        'bg-blue-500/15 text-blue-800 dark:text-blue-300 border-blue-500/30',
      channelLabel,
    };
  }
  return {
    title: `${channelLabel}: ${log.status || ev}`,
    badgeClass:
      'bg-slate-500/15 text-slate-800 dark:text-slate-300 border-slate-500/30',
    channelLabel,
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
  const [editLogs, setEditLogs] = useState<PlacedOrderEditLog[]>([]);
  const [notificationLogs, setNotificationLogs] = useState<DurableNotificationLogItem[]>([]);
  const [jobs, setJobs] = useState<DurableNotificationJobSummary[]>([]);
  const [placementMeta, setPlacementMeta] = useState<OrderPlacementTimestampMeta | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<LogCategoryFilter>('all');

  const poNumber = order ? resolveGroupedPoNumber(order) : '';
  const supplierName = order
    ? sanitizeSupplierName(order.supplier || order.seller || order.origin, 'DIRECT MILL')
    : '';

  const loadLogs = async () => {
    if (!order?.id) return;
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetchCombinedOrderAuditLogs(order, poNumber);
      setPlacementMeta(res.placementMeta);
      setJobs(res.jobs);
      setNotificationLogs(res.notificationLogs);
      setEditLogs(res.editLogs);
      if (res.editLogsLoadError && res.notificationLoadError) {
        setErrorMsg(`${res.notificationLoadError} ${res.editLogsLoadError}`);
      } else if (res.notificationLoadError && res.editLogs.length === 0) {
        setErrorMsg(res.notificationLoadError);
      }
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
      setCategoryFilter('all');
      setPlacementMeta(resolveOrderPlacementMeta(order));
      loadLogs();
    } else {
      setEditLogs([]);
      setNotificationLogs([]);
      setJobs([]);
      setPlacementMeta(null);
      setErrorMsg(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, order?.id]);

  const timelineEntries = useMemo<UnifiedTimelineEntry[]>(() => {
    const entries: UnifiedTimelineEntry[] = [];

    // Include immutable ORDER_PLACED entry only if an authentic placement timestamp exists
    // and notification_logs doesn't already record ORDER_PLACED (never fabricate legacy timestamps).
    const hasRecordedOrderPlaced = notificationLogs.some(
      (n) => n.eventType === 'ORDER_PLACED'
    );
    if (!hasRecordedOrderPlaced && placementMeta?.officialPlacedAtIso) {
      entries.push({
        kind: 'notification',
        id: `local-placed-${order?.id || poNumber}`,
        sortMs: Date.parse(placementMeta.officialPlacedAtIso) || 0,
        timestampIso: placementMeta.officialPlacedAtIso,
        notifLog: {
          id: `local-placed-${order?.id || poNumber}`,
          orderId: String(order?.id || ''),
          poNumber,
          jobId: `order_${order?.id || ''}`,
          channel: 'order',
          eventType: 'ORDER_PLACED',
          status: 'Placed',
          recipientName: supplierName,
          details: `Purchase Order #${poNumber} placed (${placementMeta.sourceField}).`,
          timestampIso: placementMeta.officialPlacedAtIso,
        },
      });
    }

    notificationLogs.forEach((n) => {
      entries.push({
        kind: 'notification',
        id: `notif-${n.id}`,
        sortMs: Date.parse(n.timestampIso || '') || 0,
        timestampIso: n.timestampIso || '',
        notifLog: n,
      });
    });

    editLogs.forEach((e) => {
      entries.push({
        kind: 'edit',
        id: `edit-${e.id}`,
        sortMs: Date.parse(e.timestampIso || '') || 0,
        timestampIso: e.timestampIso || '',
        editLog: e,
      });
    });

    return entries.sort((a, b) => b.sortMs - a.sortMs);
  }, [editLogs, notificationLogs, order?.id, placementMeta, poNumber, supplierName]);

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return timelineEntries.filter((entry) => {
      if (categoryFilter === 'edits' && entry.kind !== 'edit') return false;
      if (categoryFilter === 'notifications' && entry.kind !== 'notification') return false;
      if (!q) return true;

      if (entry.kind === 'edit') {
        const log = entry.editLog;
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
      }

      const n = entry.notifLog;
      const hay = [
        n.channel,
        n.eventType,
        n.status,
        n.recipient,
        n.recipientName,
        n.subOrderId,
        n.supplierSubOrderNo,
        n.providerMessageId,
        n.errorCode,
        n.errorMessage,
        n.actorName,
        n.actorEmail,
        n.details,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [categoryFilter, searchQuery, timelineEntries]);

  const effectivePlacementMeta = placementMeta || (order ? resolveOrderPlacementMeta(order) : null);
  const emailJob = jobs.find((j) => j.channel === 'email');
  const waJobs = jobs.filter((j) => j.channel === 'whatsapp');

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
                <h3 className="font-black text-base text-on-surface flex items-center gap-2 flex-wrap">
                  <span>Order & Notification Logs — {poNumber}</span>
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-surface-container border border-outline-variant text-secondary">
                    Chronological IST Audit Trail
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
                title="Refresh audit & notification logs"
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

          {/* Official Placement & Channel Summary Strip */}
          <div className="px-5 pt-3.5 pb-2 space-y-2.5 border-b border-outline-variant/50 bg-surface-container/25 shrink-0">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs bg-surface px-3.5 py-2.5 rounded-xl border border-outline-variant">
              <div className="flex items-center gap-2 min-w-0">
                <CalendarClock className="w-4 h-4 text-primary shrink-0" />
                <div>
                  <span className="text-[10px] font-black uppercase tracking-wider text-secondary block">
                    Official PO Placement Time (IST)
                  </span>
                  <strong className="text-on-surface font-mono text-xs">
                    {effectivePlacementMeta?.officialPlacedAtIso
                      ? formatTimestampISTWithSeconds(effectivePlacementMeta.officialPlacedAtIso)
                      : 'Unavailable (legacy record without exact placement timestamp)'}
                  </strong>
                  {!effectivePlacementMeta?.officialPlacedAtIso && order.date && (
                    <span className="text-[11px] text-secondary ml-2">
                      (Operational date: {String(order.date)})
                    </span>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className={cn(
                    'inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold border',
                    (emailJob?.status || order.poEmailStatus) === 'Sent'
                      ? 'bg-blue-500/10 text-blue-700 dark:text-blue-300 border-blue-500/30'
                      : (emailJob?.status || order.poEmailStatus) === 'Failed' || (emailJob?.status) === 'Uncertain'
                      ? 'bg-red-500/10 text-red-700 dark:text-red-300 border-red-500/30'
                      : 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30'
                  )}
                >
                  <Mail className="w-3 h-3" />
                  <span>Gmail: {emailJob?.status || order.poEmailStatus || 'Pending'}</span>
                </span>

                <span
                  className={cn(
                    'inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold border',
                    order.whatsappStatus === 'Delivered' || waJobs.some((w) => w.status === 'Delivered' || w.status === 'Read')
                      ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                      : order.whatsappStatus === 'Failed' || waJobs.some((w) => w.status === 'Failed')
                      ? 'bg-red-500/10 text-red-700 dark:text-red-300 border-red-500/30'
                      : 'bg-blue-500/10 text-blue-700 dark:text-blue-300 border-blue-500/30'
                  )}
                >
                  <MessageSquare className="w-3 h-3" />
                  <span>
                    WhatsApp:{' '}
                    {waJobs.length > 0
                      ? `${waJobs.filter((w) => ['Accepted', 'Sent', 'Delivered', 'Read'].includes(w.status)).length}/${waJobs.length} OK`
                      : order.whatsappStatus || 'Pending'}
                  </span>
                </span>
              </div>
            </div>

            {/* Category filter + search */}
            <div className="flex flex-col sm:flex-row gap-2">
              <div className="flex items-center gap-1 bg-surface-container/60 p-1 rounded-xl border border-outline-variant shrink-0">
                {(
                  [
                    { id: 'all', label: `All (${timelineEntries.length})` },
                    {
                      id: 'notifications',
                      label: `Order & Notifications (${timelineEntries.filter((e) => e.kind === 'notification').length})`,
                    },
                    { id: 'edits', label: `Edits & Repairs (${editLogs.length})` },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setCategoryFilter(tab.id)}
                    className={cn(
                      'px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors cursor-pointer',
                      categoryFilter === tab.id
                        ? 'bg-primary text-white shadow-2xs'
                        : 'text-secondary hover:text-on-surface'
                    )}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <div className="relative flex-1">
                <Search className="w-4 h-4 text-secondary absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search events by buyer, error code, message ID, admin, or reason..."
                  className="w-full pl-9 pr-3.5 py-1.5 rounded-xl bg-surface-container/50 border border-outline-variant text-xs text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/40"
                />
              </div>
            </div>
          </div>

          {/* Body */}
          <div className="p-5 pt-3 space-y-3 overflow-y-auto flex-1">
            {isLoading && (
              <div className="py-12 flex flex-col items-center justify-center gap-2 text-secondary text-xs">
                <Loader2 className="w-6 h-6 animate-spin text-primary" />
                <span>Loading order, Gmail, WhatsApp, and edit history from Firestore...</span>
              </div>
            )}

            {!isLoading && errorMsg && (
              <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-700 dark:text-red-300 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
            )}

            {!isLoading && !errorMsg && filteredEntries.length === 0 && (
              <div className="py-12 px-4 rounded-2xl border border-dashed border-outline-variant text-center space-y-1.5">
                <Clock className="w-7 h-7 text-secondary/60 mx-auto" />
                <p className="text-sm font-bold text-on-surface">
                  No recorded events match this filter.
                </p>
                <p className="text-xs text-secondary">
                  {timelineEntries.length > 0 && searchQuery
                    ? 'Try clearing your search filter.'
                    : 'Placement events, Gmail/WhatsApp dispatch attempts, webhook receipts, retries, and manual edits appear here.'}
                </p>
              </div>
            )}

            {!isLoading &&
              !errorMsg &&
              filteredEntries.map((entry) => {
                if (entry.kind === 'notification') {
                  const n = entry.notifLog;
                  const meta = getNotificationEventMeta(n);
                  const tsDisplay = formatTimestampISTWithSeconds(n.timestampIso);
                  const isError =
                    n.status === 'Failed' ||
                    n.status === 'Uncertain' ||
                    Boolean(n.errorCode || n.errorMessage);

                  return (
                    <div
                      key={entry.id}
                      className="p-4 rounded-2xl border border-outline-variant bg-surface-container/35 space-y-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-outline-variant/50 pb-2">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span
                            className={cn(
                              'inline-flex items-center gap-1 text-[10px] font-black uppercase tracking-wider px-2.5 py-0.5 rounded-full border',
                              meta.badgeClass
                            )}
                          >
                            {n.channel === 'email' && <Mail className="w-3 h-3" />}
                            {n.channel === 'whatsapp' && <MessageSquare className="w-3 h-3" />}
                            {n.channel === 'order' && <PackageCheck className="w-3 h-3" />}
                            <span>{meta.title}</span>
                          </span>
                          {n.attemptNumber !== undefined && n.attemptNumber > 0 && (
                            <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-surface border border-outline-variant text-secondary">
                              Attempt #{n.attemptNumber}
                            </span>
                          )}
                          {(n.supplierSubOrderNo || n.subOrderId) && (
                            <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-surface border border-outline-variant text-primary">
                              Sub-order: {n.supplierSubOrderNo || n.subOrderId}
                            </span>
                          )}
                        </div>

                        <span
                          className="inline-flex items-center gap-1 text-[11px] font-mono font-bold text-on-surface"
                          title={n.timestampIso ? `UTC: ${n.timestampIso}` : 'Unavailable'}
                        >
                          <Clock className="w-3 h-3 text-secondary shrink-0" />
                          <span>{tsDisplay}</span>
                        </span>
                      </div>

                      <p className="text-xs text-on-surface leading-relaxed">{n.details}</p>

                      {isError && (n.errorCode || n.errorMessage) && (
                        <div className="p-2.5 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-700 dark:text-red-300 flex items-start gap-2">
                          <XCircle className="w-4 h-4 shrink-0 mt-0.5" />
                          <div className="min-w-0 break-words">
                            {n.errorCode && (
                              <span className="font-mono font-bold mr-1.5">
                                [{n.errorCode}]
                              </span>
                            )}
                            <span>{n.errorMessage}</span>
                            {n.retryable !== undefined && (
                              <span className="ml-2 text-[10px] font-bold uppercase opacity-80">
                                ({n.retryable ? 'Retryable' : 'Requires Correction'})
                              </span>
                            )}
                          </div>
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-secondary pt-0.5">
                        <div className="flex flex-wrap items-center gap-3">
                          {(n.recipientName || n.recipient) && (
                            <span>
                              Recipient:{' '}
                              <strong className="text-on-surface">
                                {n.recipientName || n.recipient}
                              </strong>
                              {n.recipient && n.recipientName && n.recipient !== n.recipientName && (
                                <span className="ml-1 font-mono">({n.recipient})</span>
                              )}
                            </span>
                          )}
                          {n.providerMessageId && (
                            <span className="font-mono text-[10px] bg-surface px-2 py-0.5 rounded border border-outline-variant">
                              Msg ID: {n.providerMessageId}
                            </span>
                          )}
                        </div>

                        {(n.actorName || n.actorEmail) && (
                          <span className="inline-flex items-center gap-1">
                            <User className="w-3 h-3 text-primary" />
                            <span>
                              By:{' '}
                              <strong className="text-on-surface">
                                {n.actorName || n.actorEmail}
                              </strong>
                            </span>
                          </span>
                        )}
                      </div>
                    </div>
                  );
                }

                const log = entry.editLog;
                const actionMeta = getActionLabel(log.actionType);
                const subDisplay =
                  log.supplierSubOrderNo || log.subOrderId || log.poNumber;
                const tsDisplay = formatTimestampISTWithSeconds(
                  log.timestampIso,
                  'Unavailable (legacy record)'
                );

                return (
                  <div
                    key={entry.id}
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
                        <span title={log.timestampIso ? `UTC: ${log.timestampIso}` : ''}>
                          Date: <strong className="text-on-surface font-mono">{tsDisplay}</strong>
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
              {timelineEntries.length} total event{timelineEntries.length === 1 ? '' : 's'} ({notificationLogs.length} order/notification, {editLogs.length} edits)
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
