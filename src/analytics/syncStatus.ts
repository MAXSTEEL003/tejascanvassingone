import type { AnalyticsSyncStatus } from './types';

export interface CloudFetchOutcome<T> {
  data: T;
  fromServer: boolean;
  timedOut: boolean;
  offline: boolean;
  errorMessage?: string;
}

export interface SyncStatusState {
  status: AnalyticsSyncStatus;
  label: string;
  lastServerSyncAt: string;
  isStaleCache: boolean;
}

/**
 * Wraps a live server fetch with an explicit timeout sentinel and offline detection
 * so stale cache or timed-out fallbacks are never reported as confirmed cloud syncs.
 */
export async function fetchWithSyncOutcome<T>(
  serverPromise: Promise<T>,
  fallbackData: T,
  timeoutMs = 5000,
  isOnline: boolean = typeof navigator !== 'undefined' ? navigator.onLine : true
): Promise<CloudFetchOutcome<T>> {
  if (!isOnline) {
    return {
      data: fallbackData,
      fromServer: false,
      timedOut: false,
      offline: true,
      errorMessage: 'Browser offline',
    };
  }

  let timerId: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race<CloudFetchOutcome<T>>([
      serverPromise.then(data => ({
        data,
        fromServer: true,
        timedOut: false,
        offline: false,
      })),
      new Promise<CloudFetchOutcome<T>>(resolve => {
        timerId = setTimeout(() => {
          resolve({
            data: fallbackData,
            fromServer: false,
            timedOut: true,
            offline: false,
            errorMessage: `Timed out after ${timeoutMs}ms`,
          });
        }, timeoutMs);
      }),
    ]);
    return result;
  } catch (err: any) {
    return {
      data: fallbackData,
      fromServer: false,
      timedOut: false,
      offline: !isOnline,
      errorMessage: err?.message || 'Cloud synchronization failed',
    };
  } finally {
    if (timerId !== undefined) clearTimeout(timerId);
  }
}

/**
 * Derives an honest user-facing sync status from all required cloud fetches.
 * Only reports 'live_synced' when every primary dataset confirmed fresh server reads.
 */
export function resolveAnalyticsSyncState(params: {
  demoMode: boolean;
  outcomes: Array<Pick<CloudFetchOutcome<unknown>, 'fromServer' | 'timedOut' | 'offline' | 'errorMessage'>>;
  previousServerSyncAt?: string;
  now?: Date;
}): SyncStatusState {
  if (params.demoMode) {
    return {
      status: 'demo',
      label: 'Explicit Demo Preview',
      lastServerSyncAt: params.previousServerSyncAt || '',
      isStaleCache: false,
    };
  }

  const anyOffline = params.outcomes.some(o => o.offline);
  const anyTimeout = params.outcomes.some(o => o.timedOut);
  const allFromServer = params.outcomes.length > 0 && params.outcomes.every(o => o.fromServer);

  if (allFromServer) {
    const syncTime = (params.now ?? new Date()).toLocaleTimeString();
    return {
      status: 'live_synced',
      label: `Cloud Synced ${syncTime}`,
      lastServerSyncAt: syncTime,
      isStaleCache: false,
    };
  }

  const prevNote = params.previousServerSyncAt ? ` (last server sync ${params.previousServerSyncAt})` : '';

  if (anyOffline) {
    return {
      status: 'cached_offline',
      label: `Cached Data Only — Offline${prevNote}`,
      lastServerSyncAt: params.previousServerSyncAt || '',
      isStaleCache: true,
    };
  }

  if (anyTimeout) {
    return {
      status: 'cached_timeout',
      label: `Cached Data Only — Cloud Timed Out${prevNote}`,
      lastServerSyncAt: params.previousServerSyncAt || '',
      isStaleCache: true,
    };
  }

  return {
    status: 'cached_error',
    label: `Cached Data Only — Cloud Sync Unavailable${prevNote}`,
    lastServerSyncAt: params.previousServerSyncAt || '',
    isStaleCache: true,
  };
}
