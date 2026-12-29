import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DataStorageType } from '../../data-storage/shared/model/types/data-storage-type.enum';
import {
  forgetStorageStatus,
  rememberStorage,
  useProjectStorages,
  useStorageStatus,
} from './project-storages';

const storages = vi.hoisted(() => ({ list: [] as unknown[], fail: false }));
const cache = vi.hoisted(() => ({ status: undefined as string | undefined }));
vi.mock('../../data-storage/shared/model/hooks/useDataStorage', () => ({
  useDataStorage: () => ({
    dataStorages: storages.list,
    fetchDataStorages: () =>
      storages.fail ? Promise.reject(new Error('Network Error')) : Promise.resolve(),
    loading: false,
  }),
}));
vi.mock('../../../app/store/hooks', () => ({
  useFlags: () => ({ flags: { OWOX_STORAGE_ENABLED: 'true' } }),
}));
vi.mock('../../data-storage/shared/hooks/useDuckDbStorageEnabled', () => ({
  useDuckDbStorageEnabled: () => true,
}));
vi.mock('../../data-storage/shared/services/data-storage-health-status.service', async o => ({
  ...(await o<
    typeof import('../../data-storage/shared/services/data-storage-health-status.service')
  >()),
  fetchAndCacheDataStorageHealthStatus: vi.fn(),
  getCachedDataStorageHealthStatus: () => cache.status && { status: cache.status },
  subscribeToDataStorageHealthStatusUpdates: () => () => undefined,
}));

const storage = (id: string, dataMarts: number) => ({
  id,
  type: DataStorageType.GOOGLE_BIGQUERY,
  title: id,
  publishedDataMartsCount: dataMarts,
  draftDataMartsCount: 0,
});

describe('useProjectStorages', () => {
  beforeEach(() => {
    cache.status = undefined;
    localStorage.clear();
    storages.list = [storage('few', 1), storage('most', 5)];
    storages.fail = false;
  });

  it('is not loaded but failed when the list cannot be read, and loads on a retry', async () => {
    storages.fail = true;
    const { result } = renderHook(() => useProjectStorages());
    await waitFor(() => {
      expect(result.current.error).toBe('Network Error');
    });
    expect(result.current.loaded).toBe(false);

    storages.fail = false;
    act(() => {
      result.current.retry();
    });
    await waitFor(() => {
      expect(result.current.loaded).toBe(true);
    });
    expect(result.current.error).toBeUndefined();
  });

  it('suggests the storage most Data Marts use before any status is known', () => {
    const { result } = renderHook(() => useProjectStorages());

    expect(result.current.storages.map(s => s.id)).toEqual(['most', 'few']);
    expect(result.current.suggested?.id).toBe('most');
  });

  it('suggests the storage last picked in the wizard over the most used one', () => {
    rememberStorage('few');
    const { result } = renderHook(() => useProjectStorages());

    expect(result.current.suggested?.id).toBe('few');
  });

  it('offers a new OWOX Storage only while the project has none', () => {
    expect(renderHook(() => useProjectStorages()).result.current.offersNewOwox).toBe(true);

    storages.list = [
      { ...storage('owox', 1), owoxStorage: { location: 'EU' } },
      storage('most', 5),
    ];
    const { result } = renderHook(() => useProjectStorages());

    expect(result.current.offersNewOwox).toBe(false);
    expect(result.current.connectorStorages.map(s => s.id)).toEqual(['most', 'owox']);
  });
});

it('keeps the last known status while the storage is checked again', () => {
  cache.status = 'valid';
  const { result, rerender } = renderHook(() => useStorageStatus('recheck'));
  expect(result.current).toBe('valid');

  cache.status = undefined;
  rerender();
  expect(result.current).toBe('valid');

  cache.status = 'invalid';
  rerender();
  expect(result.current).toBe('invalid');
});

it('forgets the status of a storage whose settings were just saved', () => {
  cache.status = 'unconfigured';
  const { result, rerender } = renderHook(() => useStorageStatus('saved'));
  expect(result.current).toBe('unconfigured');

  cache.status = undefined;
  forgetStorageStatus('saved');
  rerender();
  expect(result.current).toBeUndefined();
});
