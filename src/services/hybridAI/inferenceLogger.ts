import { InferenceMode, InferenceSource } from 'firebase/ai';
import { generateFirestoreId } from '../../utils/validation';
import {
  auth,
  firebaseConfig,
  getFirebaseConfigStatus
} from '../firebase/config';
import { recordAIUsageInFirestore } from '../firebase/firestoreService';
import { redactSecrets } from '../github/repoInspector';
import type {
  AIActivitySummary,
  AIExecutionLogItem,
  AIExecutionStage,
  AIFailureCategory,
  AITaskKey,
  TruthfulInferenceStatus
} from './types';

// Legacy v1 global key is intentionally never deleted or overwritten to preserve historical browser records.
export const LEGACY_DIAGNOSTICS_STORAGE_KEY = 'hackmind_ai_diagnostics_logs_v1';
const SCOPED_STORAGE_KEY_PREFIX = 'hackmind_ai_diagnostics_logs_v2';
const INCOMPLETE_CONFIG_SEGMENT = 'incomplete_config';
const MAX_LOCAL_LOGS = 50;

export interface AIActivityScope {
  userId?: string | null;
  projectId?: string | null;
  appId?: string | null;
}

export type AIStorageErrorCode =
  | 'none'
  | 'unavailable'
  | 'corrupt_json'
  | 'security'
  | 'quota'
  | 'unknown';

export interface AIStorageStatus {
  available: boolean;
  lastErrorCode: AIStorageErrorCode;
  warningMessage: string | null;
}

export interface ClearLogsResult {
  cleared: boolean;
  errorCode: AIStorageErrorCode;
  warningMessage: string | null;
}

const DEFAULT_OK_STORAGE_STATUS: AIStorageStatus = {
  available: true,
  lastErrorCode: 'none',
  warningMessage: null
};

const storageStatusByKey = new Map<string, AIStorageStatus>();

function normalizeScopePart(value: string): string {
  return value.trim().replace(/[^a-zA-Z0-9._:@()-]/g, '_');
}

function isNonEmptyIdentifier(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function resolveScope(scope?: AIActivityScope): {
  projectId: string | null;
  appId: string | null;
  configComplete: boolean;
  userMode: 'uid' | 'signed_out' | 'unscoped_anonymous';
  uid: string | null;
} {
  const status = typeof getFirebaseConfigStatus === 'function' ? getFirebaseConfigStatus() : null;

  const hasExplicitProject = Boolean(scope && 'projectId' in scope);
  const rawProjectId = hasExplicitProject
    ? scope?.projectId
    : (status?.projectId ?? firebaseConfig?.projectId);

  const hasExplicitApp = Boolean(scope && 'appId' in scope);
  const rawAppId = hasExplicitApp ? scope?.appId : status?.appId;

  const projectValid = isNonEmptyIdentifier(rawProjectId);
  const appValid = isNonEmptyIdentifier(rawAppId);

  const projectId = projectValid ? normalizeScopePart(rawProjectId) : null;
  const appId = appValid ? normalizeScopePart(rawAppId) : null;
  const configComplete = Boolean(projectId && appId);

  if (scope && 'userId' in scope) {
    const cleanUid = typeof scope.userId === 'string' ? scope.userId.trim() : '';
    if (cleanUid) {
      return { projectId, appId, configComplete, userMode: 'uid', uid: cleanUid };
    }
    return { projectId, appId, configComplete, userMode: 'signed_out', uid: null };
  }

  const currentAuthUid =
    typeof auth?.currentUser?.uid === 'string' ? auth.currentUser.uid.trim() : '';
  if (currentAuthUid) {
    return { projectId, appId, configComplete, userMode: 'uid', uid: currentAuthUid };
  }

  return { projectId, appId, configComplete, userMode: 'unscoped_anonymous', uid: null };
}

export function getScopedDiagnosticsStorageKey(scope?: AIActivityScope): string | null {
  const resolved = resolveScope(scope);
  if (resolved.userMode === 'signed_out') {
    return null;
  }

  const configNamespace = resolved.configComplete
    ? `${resolved.projectId}:${resolved.appId}`
    : `${INCOMPLETE_CONFIG_SEGMENT}:${resolved.projectId ?? 'missing_project'}:${resolved.appId ?? 'missing_app'}`;

  if (resolved.userMode === 'uid' && resolved.uid) {
    return `${SCOPED_STORAGE_KEY_PREFIX}:${configNamespace}:uid:${normalizeScopePart(resolved.uid)}`;
  }
  return `${SCOPED_STORAGE_KEY_PREFIX}:${configNamespace}:unauthenticated`;
}

function classifyStorageError(err: unknown): {
  code: AIStorageErrorCode;
  available: boolean;
  message: string;
} {
  const name =
    err && typeof err === 'object' && 'name' in err ? String((err as { name?: unknown }).name) : '';
  const msg = err instanceof Error ? err.message : String(err || '');
  const lower = `${name} ${msg}`.toLowerCase();

  if (
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    lower.includes('quota')
  ) {
    return {
      code: 'quota',
      available: true,
      message:
        'Browser storage quota exceeded; the latest diagnostic log entry could not be persisted locally.'
    };
  }
  if (name === 'SecurityError' || lower.includes('security') || lower.includes('access is denied')) {
    return {
      code: 'security',
      available: false,
      message:
        'Browser localStorage access was blocked by security/privacy settings; local history could not be read or saved.'
    };
  }
  return {
    code: 'unknown',
    available: false,
    message: 'Local diagnostic storage failed unexpectedly; existing browser records were left untouched.'
  };
}

function readStoredLogs(storageKey: string | null): AIExecutionLogItem[] {
  if (!storageKey) return [];
  if (typeof localStorage === 'undefined') {
    storageStatusByKey.set(storageKey, {
      available: false,
      lastErrorCode: 'unavailable',
      warningMessage: 'Browser localStorage is unavailable in this environment; local history is disabled.'
    });
    return [];
  }

  let raw: string | null;
  try {
    raw = localStorage.getItem(storageKey);
  } catch (err) {
    const classified = classifyStorageError(err);
    storageStatusByKey.set(storageKey, {
      available: classified.available,
      lastErrorCode: classified.code,
      warningMessage: classified.message
    });
    return [];
  }

  if (!raw) {
    const prev = storageStatusByKey.get(storageKey);
    if (prev && (prev.lastErrorCode === 'corrupt_json' || prev.lastErrorCode === 'security' || prev.lastErrorCode === 'unavailable')) {
      storageStatusByKey.delete(storageKey);
    }
    return [];
  }

  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      storageStatusByKey.set(storageKey, {
        available: true,
        lastErrorCode: 'corrupt_json',
        warningMessage:
          'Stored local AI diagnostic logs contained an unexpected format and were left untouched without crashing.'
      });
      return [];
    }
    const prev = storageStatusByKey.get(storageKey);
    if (prev && (prev.lastErrorCode === 'corrupt_json' || prev.lastErrorCode === 'security' || prev.lastErrorCode === 'unavailable')) {
      storageStatusByKey.delete(storageKey);
    }
    return parsed.filter(
      (item): item is AIExecutionLogItem =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as AIExecutionLogItem).id === 'string' &&
        typeof (item as AIExecutionLogItem).statusIndicator === 'string'
    );
  } catch {
    storageStatusByKey.set(storageKey, {
      available: true,
      lastErrorCode: 'corrupt_json',
      warningMessage:
        'Stored local AI diagnostic JSON is corrupted; existing raw data was preserved untouched and is not displayed.'
    });
    return [];
  }
}

function writeStoredLogs(
  storageKey: string | null,
  logs: AIExecutionLogItem[]
): { saved: boolean; status: AIStorageStatus } {
  if (!storageKey) {
    return { saved: false, status: DEFAULT_OK_STORAGE_STATUS };
  }
  if (typeof localStorage === 'undefined') {
    const status: AIStorageStatus = {
      available: false,
      lastErrorCode: 'unavailable',
      warningMessage:
        'Browser localStorage is unavailable; the latest diagnostic entry could not be persisted locally.'
    };
    storageStatusByKey.set(storageKey, status);
    return { saved: false, status };
  }

  try {
    localStorage.setItem(storageKey, JSON.stringify(logs.slice(0, MAX_LOCAL_LOGS)));
    storageStatusByKey.set(storageKey, DEFAULT_OK_STORAGE_STATUS);
    return { saved: true, status: DEFAULT_OK_STORAGE_STATUS };
  } catch (err) {
    const classified = classifyStorageError(err);
    const status: AIStorageStatus = {
      available: classified.available,
      lastErrorCode: classified.code,
      warningMessage: classified.message
    };
    storageStatusByKey.set(storageKey, status);
    return { saved: false, status };
  }
}

export function getAIStorageStatus(scope?: AIActivityScope): AIStorageStatus {
  const storageKey = getScopedDiagnosticsStorageKey(scope);
  if (!storageKey) {
    return DEFAULT_OK_STORAGE_STATUS;
  }
  if (typeof localStorage === 'undefined') {
    return {
      available: false,
      lastErrorCode: 'unavailable',
      warningMessage: 'Browser localStorage is unavailable in this environment; local history is disabled.'
    };
  }
  return storageStatusByKey.get(storageKey) ?? DEFAULT_OK_STORAGE_STATUS;
}

const listeners = new Set<() => void>();

export function subscribeAIActivity(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getAIActivitySummary(scope?: AIActivityScope): AIActivitySummary {
  const storageKey = getScopedDiagnosticsStorageKey(scope);
  const logs = readStoredLogs(storageKey);
  let totalLocalExecutions = 0;
  let totalCloudExecutions = 0;
  let totalFallbacks = 0;
  let failedRequests = 0;
  let durationSum = 0;
  let durationCount = 0;

  for (const item of logs) {
    if (item.statusIndicator === 'ON-DEVICE') {
      totalLocalExecutions += 1;
    } else if (item.statusIndicator === 'CLOUD' || item.statusIndicator === 'FALLBACK TO CLOUD') {
      totalCloudExecutions += 1;
    } else if (
      item.statusIndicator === 'FAILED' ||
      item.statusIndicator === 'LOCAL MODEL UNAVAILABLE'
    ) {
      failedRequests += 1;
    }
    if (item.fallbackOccurred) {
      totalFallbacks += 1;
    }
    if (
      typeof item.durationMs === 'number' &&
      Number.isFinite(item.durationMs) &&
      item.durationMs >= 0
    ) {
      durationSum += item.durationMs;
      durationCount += 1;
    }
  }

  return {
    totalLocalExecutions,
    totalCloudExecutions,
    totalFallbacks,
    failedRequests,
    averageResponseMs: durationCount > 0 ? Math.round(durationSum / durationCount) : 0,
    lastInferenceStatus: logs.length > 0 ? logs[0].statusIndicator : 'NONE',
    lastExecutedAt: logs.length > 0 ? logs[0].executedAt : null,
    recentLogs: logs
  };
}

export async function logAIExecution(params: {
  userId?: string;
  emailVerified?: boolean;
  taskKey: AITaskKey;
  statusIndicator: TruthfulInferenceStatus;
  sdkInferenceSource?: InferenceSource | null;
  requestedMode: InferenceMode;
  modelIdentifier: string;
  durationMs: number;
  fallbackOccurred: boolean;
  fallbackReason?: string;
  failureCategory?: AIFailureCategory;
  failurePhase?: AIExecutionStage;
  errorMessage?: string;
  resultPreview?: string;
}): Promise<void> {
  const safePreview = params.resultPreview
    ? redactSecrets(params.resultPreview).sanitized.replace(/\s+/g, ' ').trim().slice(0, 220)
    : undefined;

  const entry: AIExecutionLogItem = {
    id: generateFirestoreId('ai'),
    taskKey: params.taskKey,
    statusIndicator: params.statusIndicator,
    sdkInferenceSource: params.sdkInferenceSource ?? null,
    requestedMode: params.requestedMode,
    modelIdentifier: params.modelIdentifier,
    durationMs: Number.isFinite(params.durationMs) ? Math.max(0, Math.round(params.durationMs)) : 0,
    fallbackOccurred: params.fallbackOccurred,
    fallbackReason: params.fallbackReason,
    ...(params.failureCategory ? { failureCategory: params.failureCategory } : {}),
    ...(params.failurePhase ? { failurePhase: params.failurePhase } : {}),
    errorMessage: params.errorMessage,
    ...(safePreview ? { resultPreview: safePreview } : {}),
    executedAt: new Date().toISOString()
  };

  const storageKey = getScopedDiagnosticsStorageKey(
    params.userId !== undefined ? { userId: params.userId } : undefined
  );
  const existing = readStoredLogs(storageKey);
  const prevReadStatus = storageKey ? storageStatusByKey.get(storageKey) : undefined;
  if (prevReadStatus?.lastErrorCode === 'corrupt_json') {
    // Preserve corrupted raw record untouched instead of silently overwriting it.
    storageStatusByKey.set(storageKey!, {
      ...prevReadStatus,
      warningMessage:
        'Stored local AI diagnostic JSON is corrupted; existing data was preserved untouched and new entries cannot be appended locally.'
    });
  } else {
    writeStoredLogs(storageKey, [entry, ...existing]);
  }
  listeners.forEach((fn) => fn());

  if (params.userId && params.emailVerified) {
    try {
      await recordAIUsageInFirestore({
        id: entry.id,
        userId: params.userId,
        taskName: params.taskKey,
        inferenceSource: params.statusIndicator,
        requestedMode: params.requestedMode,
        modelId: params.modelIdentifier.slice(0, 120),
        durationMs: entry.durationMs,
        fallbackOccurred: entry.fallbackOccurred,
        status:
          params.statusIndicator === 'FAILED' ||
          params.statusIndicator === 'LOCAL MODEL UNAVAILABLE'
            ? 'failed'
            : 'success'
      });
    } catch {
      // Non-blocking telemetry persistence
    }
  }
}

export function clearLocalAILogs(scope?: AIActivityScope): ClearLogsResult {
  const storageKey = getScopedDiagnosticsStorageKey(scope);
  if (!storageKey) {
    return { cleared: false, errorCode: 'none', warningMessage: null };
  }
  if (typeof localStorage === 'undefined') {
    const status: AIStorageStatus = {
      available: false,
      lastErrorCode: 'unavailable',
      warningMessage: 'Browser localStorage is unavailable; local history could not be cleared.'
    };
    storageStatusByKey.set(storageKey, status);
    listeners.forEach((fn) => fn());
    return { cleared: false, errorCode: 'unavailable', warningMessage: status.warningMessage };
  }

  try {
    localStorage.removeItem(storageKey);
    storageStatusByKey.set(storageKey, DEFAULT_OK_STORAGE_STATUS);
    listeners.forEach((fn) => fn());
    return { cleared: true, errorCode: 'none', warningMessage: null };
  } catch (err) {
    const classified = classifyStorageError(err);
    const status: AIStorageStatus = {
      available: classified.available,
      lastErrorCode: classified.code,
      warningMessage: classified.message
    };
    storageStatusByKey.set(storageKey, status);
    listeners.forEach((fn) => fn());
    return {
      cleared: false,
      errorCode: classified.code,
      warningMessage: classified.message
    };
  }
}
