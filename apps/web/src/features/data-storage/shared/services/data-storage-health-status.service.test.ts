import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Credential } from '../../../credentials/types';

const mocks = vi.hoisted(() => ({
  saved: null as null | ((saved: Credential) => void),
  validateAccess: vi.fn(),
}));

vi.mock('../../../credentials/useCredentials', () => ({
  onCredentialSaved: (listener: (saved: Credential) => void) => {
    mocks.saved = listener;
    return () => undefined;
  },
}));
vi.mock('../api/data-storage-api.service', () => ({
  dataStorageApiService: { validateAccess: mocks.validateAccess },
}));

const consumer = (consumerType: string, consumerId: string) => ({ consumerType, consumerId });

describe('data storage health status cache', () => {
  beforeEach(() => {
    mocks.validateAccess.mockResolvedValue({ valid: true });
  });

  it('drops the cached health of the Storages using a saved Credential, and only those', async () => {
    const { fetchAndCacheDataStorageHealthStatus, getCachedDataStorageHealthStatus } =
      await import('./data-storage-health-status.service');
    fetchAndCacheDataStorageHealthStatus('storage-1');
    fetchAndCacheDataStorageHealthStatus('storage-2');
    await vi.waitFor(() => {
      expect(getCachedDataStorageHealthStatus('storage-2')).toBeDefined();
    });
    expect(getCachedDataStorageHealthStatus('storage-1')).toBeDefined();

    mocks.saved?.({
      usedBy: [consumer('storage', 'storage-1'), consumer('plugin', 'storage-2')],
    } as unknown as Credential);

    expect(getCachedDataStorageHealthStatus('storage-1')).toBeUndefined();
    expect(getCachedDataStorageHealthStatus('storage-2')).toBeDefined();
  });

  it('rechecks a storage that is setting up its access every 15 s without a gap, and stops when it is valid', async () => {
    vi.useFakeTimers();
    try {
      const {
        fetchAndCacheDataStorageHealthStatus,
        getCachedDataStorageHealthStatus,
        subscribeToDataStorageHealthStatusUpdates,
        DataStorageHealthStatus,
      } = await import('./data-storage-health-status.service');
      mocks.validateAccess.mockReset();
      mocks.validateAccess
        .mockResolvedValueOnce({
          valid: false,
          code: 'OWOX_STORAGE_SETTING_UP',
          errorMessage: 'This OWOX Storage is still setting up access.',
        })
        .mockResolvedValueOnce({ valid: true });

      fetchAndCacheDataStorageHealthStatus('storage-new');
      await vi.advanceTimersByTimeAsync(0);
      expect(getCachedDataStorageHealthStatus('storage-new')).toEqual({
        status: DataStorageHealthStatus.SETTING_UP,
        errorMessage: 'This OWOX Storage is still setting up access.',
      });

      // The indicator keeps its status while it asks again: no grey "Validating" gap.
      const seen: unknown[] = [];
      const stop = subscribeToDataStorageHealthStatusUpdates(() => {
        seen.push(getCachedDataStorageHealthStatus('storage-new')?.status);
      });
      await vi.advanceTimersByTimeAsync(14_999);
      expect(mocks.validateAccess).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(mocks.validateAccess).toHaveBeenCalledTimes(2);
      expect(getCachedDataStorageHealthStatus('storage-new')?.status).toBe(
        DataStorageHealthStatus.VALID
      );
      expect(seen).not.toContain(undefined);

      await vi.advanceTimersByTimeAsync(60_000);
      expect(mocks.validateAccess).toHaveBeenCalledTimes(2);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
