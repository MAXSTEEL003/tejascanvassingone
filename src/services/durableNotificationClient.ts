import { getValidAuthToken } from '../lib/auth';
import {
  resolveOrderPlacementMeta,
  type OrderPlacementTimestampMeta,
} from '../utils/orderChronology';
import {
  fetchPlacedOrderEditLogs,
  type PlacedOrderEditLog,
} from './placedOrderCorrectionService';

export interface DurableEmailRequestPayload {
  to: string;
  from?: string;
  subject: string;
  html: string;
  text?: string;
  supplierName: string;
  poNumber: string;
  cc?: string;
}

export interface DurableWhatsAppRequestPayload {
  to: string;
  buyerName: string;
  brand: string;
  qty: string;
  rate: string;
  message?: string;
  templateName?: string;
  languageCode?: string;
  subOrderId?: string;
  supplierSubOrderNo?: string;
  subOrderNo?: string;
  buyerRequestNo?: string;
  orderNo?: string;
  poNumber: string;
}

export interface DurableNotificationJobSummary {
  id: string;
  orderId: string;
  poNumber: string;
  channel: 'email' | 'whatsapp';
  targetKey: string;
  subOrderId?: string;
  supplierSubOrderNo?: string;
  recipient: string;
  recipientName: string;
  status: string;
  attemptCount: number;
  providerMessageId?: string | null;
  lastErrorCode?: string | null;
  lastErrorMessage?: string | null;
  retryable?: boolean;
  uncertain?: boolean;
  createdAt?: string;
  updatedAt?: string;
  sentAt?: string | null;
  acceptedAt?: string | null;
  deliveredAt?: string | null;
  readAt?: string | null;
  failedAt?: string | null;
}

export interface DurableNotificationLogItem {
  id: string;
  orderId: string;
  poNumber: string;
  jobId: string;
  subOrderId?: string | null;
  supplierSubOrderNo?: string | null;
  channel: 'order' | 'email' | 'whatsapp';
  eventType: string;
  status: string;
  attemptNumber?: number;
  recipient?: string | null;
  recipientName?: string | null;
  providerMessageId?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  retryable?: boolean;
  details: string;
  actorUid?: string | null;
  actorEmail?: string | null;
  actorName?: string | null;
  correlationId?: string | null;
  timestampIso: string;
}

export interface DurableNotificationDispatchResponse {
  success: boolean;
  orderId: string;
  poNumber: string;
  correlationId?: string;
  persistenceMode?: 'firestore-admin' | 'memory';
  emailResult?: {
    jobId: string;
    status: string;
    skipped?: boolean;
    skipReason?: string;
    messageId?: string | null;
    errorCode?: string | null;
    error?: string | null;
    retryable?: boolean;
    uncertain?: boolean;
  };
  whatsappResults: Array<{
    jobId: string;
    subOrderId?: string;
    supplierSubOrderNo?: string;
    recipient: string;
    buyerName: string;
    status: string;
    skipped?: boolean;
    skipReason?: string;
    messageId?: string | null;
    errorCode?: string | null;
    error?: string | null;
    retryable?: boolean;
    uncertain?: boolean;
  }>;
  overallEmailStatus?: string;
  overallWaStatus?: string;
  httpStatus?: number;
  error?: string;
}

export interface CombinedOrderAuditLogsResult {
  placementMeta: OrderPlacementTimestampMeta;
  jobs: DurableNotificationJobSummary[];
  notificationLogs: DurableNotificationLogItem[];
  editLogs: PlacedOrderEditLog[];
  notificationLoadError?: string | null;
  editLogsLoadError?: string | null;
}

function stripHash(val: any): string {
  return String(val || '').trim().replace(/^#/, '');
}

/**
 * Triggers backend-controlled durable dispatch for Email + WhatsApp in a single request.
 * Once the server receives this request after the PO is saved, both channels finish on the backend
 * even if the user closes the browser tab or navigates away immediately.
 */
export async function triggerDurableOrderNotifications(params: {
  orderId: string;
  poNumber?: string;
  orderSnapshot?: Record<string, any>;
  emailRequest?: DurableEmailRequestPayload;
  whatsappRequests?: DurableWhatsAppRequestPayload[];
  authToken?: string;
}): Promise<DurableNotificationDispatchResponse> {
  const cleanId = stripHash(params.orderId || params.poNumber);
  const token = params.authToken || (await getValidAuthToken(true).catch(() => null));
  if (!token) {
    return {
      success: false,
      orderId: cleanId,
      poNumber: stripHash(params.poNumber || cleanId),
      whatsappResults: [],
      httpStatus: 401,
      error: 'Admin authentication required. Please sign in with an authorized Admin account to dispatch notifications.',
    };
  }

  try {
    const res = await fetch(
      `/api/orders/${encodeURIComponent(cleanId)}/dispatch-notifications`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          orderId: cleanId,
          poNumber: stripHash(params.poNumber || cleanId),
          orderSnapshot: params.orderSnapshot,
          emailRequest: params.emailRequest,
          whatsappRequests: params.whatsappRequests || [],
        }),
      }
    );

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        success: false,
        orderId: cleanId,
        poNumber: stripHash(params.poNumber || cleanId),
        whatsappResults: Array.isArray(data?.whatsappResults) ? data.whatsappResults : [],
        emailResult: data?.emailResult,
        overallEmailStatus: data?.overallEmailStatus,
        overallWaStatus: data?.overallWaStatus,
        httpStatus: res.status,
        error: data?.error || `Notification dispatch failed (HTTP ${res.status}).`,
      };
    }

    return {
      ...(data as DurableNotificationDispatchResponse),
      whatsappResults: Array.isArray(data?.whatsappResults) ? data.whatsappResults : [],
      httpStatus: res.status,
    };
  } catch (err: any) {
    return {
      success: false,
      orderId: cleanId,
      poNumber: stripHash(params.poNumber || cleanId),
      whatsappResults: [],
      error: err?.message || 'Network error dispatching order notifications.',
    };
  }
}

/**
 * Retries failed/pending/uncertain notification channel(s) on the durable backend
 * without repeating successful sends unless explicitly requested for that channel.
 */
export async function retryDurableOrderNotifications(params: {
  orderId: string;
  poNumber?: string;
  channel: 'email' | 'whatsapp' | 'all';
  targetSubOrderKey?: string;
  forceResendEmail?: boolean;
  forceResendWhatsApp?: boolean;
  emailRequest?: DurableEmailRequestPayload;
  whatsappRequests?: DurableWhatsAppRequestPayload[];
  authToken?: string;
}): Promise<DurableNotificationDispatchResponse> {
  const cleanId = stripHash(params.orderId || params.poNumber);
  const token = params.authToken || (await getValidAuthToken(true).catch(() => null));
  if (!token) {
    return {
      success: false,
      orderId: cleanId,
      poNumber: stripHash(params.poNumber || cleanId),
      whatsappResults: [],
      httpStatus: 401,
      error: 'Admin authentication required. Please sign in with an authorized Admin account to retry notifications.',
    };
  }

  try {
    const res = await fetch(
      `/api/orders/${encodeURIComponent(cleanId)}/notifications/retry`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          poNumber: stripHash(params.poNumber || cleanId),
          channel: params.channel,
          targetSubOrderKey: params.targetSubOrderKey,
          forceResendEmail: Boolean(params.forceResendEmail),
          forceResendWhatsApp: params.channel === 'whatsapp' && Boolean(params.forceResendWhatsApp),
          emailRequest: params.emailRequest,
          whatsappRequests: params.whatsappRequests || [],
        }),
      }
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        success: false,
        orderId: cleanId,
        poNumber: stripHash(params.poNumber || cleanId),
        whatsappResults: Array.isArray(data?.whatsappResults) ? data.whatsappResults : [],
        emailResult: data?.emailResult,
        httpStatus: res.status,
        error: data?.error || `Notification retry failed (HTTP ${res.status}).`,
      };
    }

    return {
      ...(data as DurableNotificationDispatchResponse),
      whatsappResults: Array.isArray(data?.whatsappResults) ? data.whatsappResults : [],
      httpStatus: res.status,
    };
  } catch (err: any) {
    return {
      success: false,
      orderId: cleanId,
      poNumber: stripHash(params.poNumber || cleanId),
      whatsappResults: [],
      error: err?.message || 'Network error retrying order notifications.',
    };
  }
}

/**
 * Fetches combined Order Placement + Durable Notification Logs + Buyer Transfer / Ledger Repair Logs.
 * Used by PlacedOrderChangeLogsModal to render a unified chronological IST timeline.
 */
export async function fetchCombinedOrderAuditLogs(
  order: any,
  poNumber?: string
): Promise<CombinedOrderAuditLogsResult> {
  const cleanId = stripHash(order?.id || poNumber);
  const cleanPo = stripHash(poNumber || order?.id);
  const localPlacementMeta = resolveOrderPlacementMeta(order || {});

  if (!cleanId && !cleanPo) {
    return {
      placementMeta: localPlacementMeta,
      jobs: [],
      notificationLogs: [],
      editLogs: [],
    };
  }

  const token = await getValidAuthToken(true).catch(() => null);

  const editLogsPromise: Promise<
    { ok: true; logs: PlacedOrderEditLog[] } | { ok: false; error: string }
  > = fetchPlacedOrderEditLogs(cleanId, cleanPo)
    .then((logs) => ({ ok: true as const, logs }))
    .catch((err: any) => ({ ok: false as const, error: err?.message || 'Failed to load edit logs.' }));

  const notificationLogsPromise: Promise<
    | {
        ok: true;
        placementMeta: OrderPlacementTimestampMeta;
        jobs: DurableNotificationJobSummary[];
        logs: DurableNotificationLogItem[];
      }
    | { ok: false; error: string }
  > = (async () => {
    if (!token) {
      return {
        ok: false as const,
        error: 'Authenticated Admin or Staff session required to load notification logs.',
      };
    }
    try {
      const qs = cleanPo ? `?poNumber=${encodeURIComponent(cleanPo)}` : '';
      const res = await fetch(
        `/api/orders/${encodeURIComponent(cleanId)}/notification-logs${qs}`,
        {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
          },
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        return {
          ok: false as const,
          error: data?.error || `Failed to load notification logs (HTTP ${res.status}).`,
        };
      }
      return {
        ok: true as const,
        placementMeta: data.placementMeta || localPlacementMeta,
        jobs: Array.isArray(data.jobs) ? data.jobs : [],
        logs: Array.isArray(data.logs) ? data.logs : [],
      };
    } catch (err: any) {
      return {
        ok: false as const,
        error: err?.message || 'Network error loading notification logs.',
      };
    }
  })();

  const [editRes, notifRes] = await Promise.all([editLogsPromise, notificationLogsPromise]);

  const editLogsLoadError = !editRes.ok && 'error' in editRes ? editRes.error : null;
  const notificationLoadError = !notifRes.ok && 'error' in notifRes ? notifRes.error : null;

  return {
    placementMeta:
      notifRes.ok && 'placementMeta' in notifRes && notifRes.placementMeta?.officialPlacedAtIso
        ? notifRes.placementMeta
        : localPlacementMeta,
    jobs: notifRes.ok && 'jobs' in notifRes ? notifRes.jobs : [],
    notificationLogs: notifRes.ok && 'logs' in notifRes ? notifRes.logs : [],
    editLogs: editRes.ok && 'logs' in editRes ? editRes.logs : [],
    notificationLoadError,
    editLogsLoadError,
  };
}
