import type { AxiosRequestConfig } from '../../../../app/api';
import { onCredentialSaved } from '../../../credentials/useCredentials';
import {
  dataStorageApiService,
  type DataStorageValidationCode,
} from '../api/data-storage-api.service';

/**
 * Health status for a data storage.
 */
export enum DataStorageHealthStatus {
  VALID = 'valid',
  INVALID = 'invalid',
  UNCONFIGURED = 'unconfigured',
  REAUTH_REQUIRED = 'reauth_required',
  SETTING_UP = 'setting_up',
}

/**
 * Must match ValidationResultCode values on the backend.
 * If backend enum values change, update these constants accordingly.
 */
const UNCONFIGURED_CODE: DataStorageValidationCode = 'UNCONFIGURED';
const OAUTH_REAUTH_REQUIRED_CODE: DataStorageValidationCode = 'OAUTH_REAUTH_REQUIRED';
const OWOX_STORAGE_SETTING_UP_CODE: DataStorageValidationCode = 'OWOX_STORAGE_SETTING_UP';
// IAM applies the grants of a new OWOX Storage in 1 to 5 minutes: ask again until it is valid.
export const SETTING_UP_RECHECK_MS = 15_000;

export const UNCONFIGURED_STATUS_LABEL = 'Complete setup to activate Storage';
export const SETTING_UP_STATUS_LABEL = 'Setting up access… This usually takes 1 to 5 minutes.';
export const OAUTH_REAUTH_REQUIRED_STATUS_LABEL =
  'Google authorization could not be refreshed. Reconnect the Credential on the Credentials page to restore access.';

export interface CachedDataStorageHealthStatus {
  status: DataStorageHealthStatus;
  errorMessage?: string;
}

/**
 * Maximum number of concurrent validation requests.
 */
const MAX_CONCURRENT_REQUESTS = 5;

/**
 * In-memory cache (session scoped)
 */
const healthStatusCache = new Map<string, CachedDataStorageHealthStatus>();

/**
 * Prevents duplicate concurrent requests per Data Storage
 */
const inFlightRequests = new Set<string>();

/**
 * Queue of pending storage IDs waiting to be fetched
 */
const pendingQueue: string[] = [];

/**
 * Number of currently active requests
 */
let activeRequestCount = 0;

/**
 * Simple pub/sub for cache updates
 */
const listeners = new Set<() => void>();

export function subscribeToDataStorageHealthStatusUpdates(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notifySubscribers() {
  listeners.forEach(listener => {
    listener();
  });
}

export function getCachedDataStorageHealthStatus(
  storageId: string
): CachedDataStorageHealthStatus | undefined {
  return healthStatusCache.get(storageId);
}

/**
 * Invalidates cached health status for a specific storage.
 * After invalidation, the next render of DataStorageHealthIndicator
 * will trigger a fresh validation request.
 */
export function invalidateDataStorageHealthStatus(storageId: string): void {
  if (!storageId) return;
  healthStatusCache.delete(storageId);
  notifySubscribers();
}

// Storages that are setting up their access: asked again while their entry stays in the cache.
const rechecking = new Set<string>();
const recheckTimers = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * Asks again for a storage that is setting up its access. The SETTING_UP entry stays until the
 * answer replaces it, so the indicator does not flicker. One timer per storage; the server
 * stops answering SETTING_UP after its setup window, which ends the rechecks.
 */
function scheduleRecheck(storageId: string): void {
  clearTimeout(recheckTimers.get(storageId));
  recheckTimers.set(
    storageId,
    setTimeout(() => {
      recheckTimers.delete(storageId);
      rechecking.add(storageId);
      if (!pendingQueue.includes(storageId)) pendingQueue.push(storageId);
      processQueue();
    }, SETTING_UP_RECHECK_MS)
  );
}

/**
 * Processes the next items in the pending queue, respecting concurrency limit.
 */
function processQueue(): void {
  while (activeRequestCount < MAX_CONCURRENT_REQUESTS && pendingQueue.length > 0) {
    const storageId = pendingQueue.shift();

    if (!storageId) {
      break;
    }

    if (
      (healthStatusCache.has(storageId) && !rechecking.has(storageId)) ||
      inFlightRequests.has(storageId)
    ) {
      continue;
    }

    inFlightRequests.add(storageId);
    activeRequestCount++;

    const config: AxiosRequestConfig = {
      skipLoadingIndicator: true,
    };

    dataStorageApiService
      .validateAccess(storageId, config)
      .then(response => {
        let status: DataStorageHealthStatus;
        if (response.valid) {
          status = DataStorageHealthStatus.VALID;
        } else if (response.code === UNCONFIGURED_CODE) {
          status = DataStorageHealthStatus.UNCONFIGURED;
        } else if (response.code === OAUTH_REAUTH_REQUIRED_CODE) {
          status = DataStorageHealthStatus.REAUTH_REQUIRED;
        } else if (response.code === OWOX_STORAGE_SETTING_UP_CODE) {
          status = DataStorageHealthStatus.SETTING_UP;
          scheduleRecheck(storageId);
        } else {
          status = DataStorageHealthStatus.INVALID;
        }

        const cached: CachedDataStorageHealthStatus = {
          status,
          errorMessage: response.errorMessage,
        };

        healthStatusCache.set(storageId, cached);
        notifySubscribers();
      })
      .catch((error: unknown) => {
        console.error(`[DataStorageHealthStatus] Failed to validate storage ${storageId}:`, error);
        healthStatusCache.set(storageId, {
          status: DataStorageHealthStatus.INVALID,
          errorMessage: 'Unable to validate storage access',
        });
        notifySubscribers();
      })
      .finally(() => {
        inFlightRequests.delete(storageId);
        rechecking.delete(storageId);
        activeRequestCount--;
        processQueue();
      });
  }
}

/**
 * Enqueues a storage ID for health status fetching.
 * Respects concurrency limit of MAX_CONCURRENT_REQUESTS.
 */
export function fetchAndCacheDataStorageHealthStatus(storageId: string): void {
  if (!storageId) return;

  if (healthStatusCache.has(storageId) || inFlightRequests.has(storageId)) {
    return;
  }

  if (!pendingQueue.includes(storageId)) {
    pendingQueue.push(storageId);
  }

  processQueue();
}

// A changed Credential changes the health of the Storages that use it.
onCredentialSaved(saved => {
  saved.usedBy.forEach(consumer => {
    if (consumer.consumerType === 'storage') invalidateDataStorageHealthStatus(consumer.consumerId);
  });
});
