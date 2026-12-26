// Development-only performance telemetry utility.
// Never records customer PII, authentication tokens, emails, phones, or secrets.

export type PerfCacheOutcome = 'hit_memory' | 'hit_local' | 'network' | 'listener' | 'deduped_inflight' | 'skipped';

export interface PerfSpanEntry {
  name: string;
  durationMs: number;
  atMs: number;
  meta?: Record<string, string | number | boolean>;
}

export interface PerfFirestoreOpEntry {
  collection: string;
  op: 'getCollectionDocs' | 'getDocsFromServer' | 'getDocs' | 'getDoc' | 'onSnapshot' | 'onSnapshotUpdate';
  outcome: PerfCacheOutcome;
  docCount: number;
  durationMs: number;
  forceFresh: boolean;
  atMs: number;
}

export interface PerfSummarySnapshot {
  enabled: boolean;
  marks: Record<string, number>;
  spans: PerfSpanEntry[];
  firestoreOps: PerfFirestoreOpEntry[];
  totals: {
    firestoreNetworkReads: number;
    firestoreForceFreshCalls: number;
    firestoreListenersAttached: number;
    firestoreDocsDownloaded: number;
    apiRequests: number;
  };
  byCollection: Record<
    string,
    {
      calls: number;
      networkReads: number;
      forceFreshCalls: number;
      listenersAttached: number;
      docsDownloaded: number;
    }
  >;
}

function getGlobalScope(): any {
  return typeof window !== 'undefined' ? (window as any) : (globalThis as any);
}

export function isPerfMonitorEnabled(): boolean {
  const scope = getGlobalScope();
  if (scope && scope.__TEJAS_PERF_ENABLED__ === true) return true;
  if (scope && scope.__TEJAS_PERF_ENABLED__ === false) return false;
  try {
    return Boolean((import.meta as any)?.env?.DEV);
  } catch {
    return false;
  }
}

const originMs = typeof performance !== 'undefined' ? performance.now() : Date.now();

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function createEmptySnapshot(): PerfSummarySnapshot {
  return {
    enabled: true,
    marks: {},
    spans: [],
    firestoreOps: [],
    totals: {
      firestoreNetworkReads: 0,
      firestoreForceFreshCalls: 0,
      firestoreListenersAttached: 0,
      firestoreDocsDownloaded: 0,
      apiRequests: 0,
    },
    byCollection: {},
  };
}

function getStore(): PerfSummarySnapshot {
  const scope = getGlobalScope();
  if (!scope.__TEJAS_PERF_METRICS__) {
    scope.__TEJAS_PERF_METRICS__ = createEmptySnapshot();
  }
  return scope.__TEJAS_PERF_METRICS__;
}

export function resetPerfMetrics(): void {
  const scope = getGlobalScope();
  scope.__TEJAS_PERF_METRICS__ = createEmptySnapshot();
}

export function perfMark(name: string): number {
  if (!isPerfMonitorEnabled()) return 0;
  const t = Math.round((nowMs() - originMs) * 100) / 100;
  const store = getStore();
  store.marks[name] = t;
  try {
    if (typeof performance !== 'undefined' && typeof performance.mark === 'function') {
      performance.mark(`tc:${name}`);
    }
  } catch {}
  return t;
}

export function perfStart(): number {
  if (!isPerfMonitorEnabled()) return 0;
  return nowMs();
}

export function perfEnd(
  name: string,
  startedAtMs: number,
  meta?: Record<string, string | number | boolean>
): number {
  if (!isPerfMonitorEnabled() || !startedAtMs) return 0;
  const durationMs = Math.round((nowMs() - startedAtMs) * 100) / 100;
  const store = getStore();
  store.spans.push({
    name,
    durationMs,
    atMs: Math.round((nowMs() - originMs) * 100) / 100,
    ...(meta ? { meta } : {}),
  });
  if (store.spans.length > 500) {
    store.spans.splice(0, store.spans.length - 500);
  }
  if (name.startsWith('api:')) {
    store.totals.apiRequests += 1;
  }
  return durationMs;
}

export function perfRecordFirestoreOp(entry: Omit<PerfFirestoreOpEntry, 'atMs'>): void {
  if (!isPerfMonitorEnabled()) return;
  const store = getStore();
  const full: PerfFirestoreOpEntry = {
    ...entry,
    durationMs: Math.round(entry.durationMs * 100) / 100,
    atMs: Math.round((nowMs() - originMs) * 100) / 100,
  };
  store.firestoreOps.push(full);
  if (store.firestoreOps.length > 500) {
    store.firestoreOps.splice(0, store.firestoreOps.length - 500);
  }

  if (!store.byCollection[entry.collection]) {
    store.byCollection[entry.collection] = {
      calls: 0,
      networkReads: 0,
      forceFreshCalls: 0,
      listenersAttached: 0,
      docsDownloaded: 0,
    };
  }
  const col = store.byCollection[entry.collection];
  col.calls += 1;

  if (entry.forceFresh) {
    store.totals.firestoreForceFreshCalls += 1;
    col.forceFreshCalls += 1;
  }
  if (entry.op === 'onSnapshot') {
    store.totals.firestoreListenersAttached += 1;
    col.listenersAttached += 1;
  }
  if (entry.outcome === 'network' || entry.outcome === 'listener') {
    if (entry.op !== 'onSnapshot') {
      store.totals.firestoreNetworkReads += 1;
      col.networkReads += 1;
    }
    store.totals.firestoreDocsDownloaded += entry.docCount;
    col.docsDownloaded += entry.docCount;
  }
}

export function getPerfSnapshot(): PerfSummarySnapshot {
  return getStore();
}
