import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useBigQueryLocationSummary, useBigQueryProjects } from './useBigQuerySuggestions';

const { listStorageNamespaces, listStorageLocations } = vi.hoisted(() => ({
  listStorageNamespaces: vi.fn(),
  listStorageLocations: vi.fn(),
}));

vi.mock('../../../shared/api', () => ({
  dataStorageApiService: { listStorageNamespaces, listStorageLocations },
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe('useBigQueryProjects', () => {
  it('returns no projects and loading while the call for a new Credential runs', async () => {
    const pending = deferred<{ id: string }[]>();
    listStorageNamespaces.mockResolvedValueOnce([{ id: 'project-a' }]);
    listStorageNamespaces.mockReturnValueOnce(pending.promise);
    const { result, rerender } = renderHook(({ cred }) => useBigQueryProjects('s1', cred), {
      initialProps: { cred: 'a' },
    });
    await waitFor(() => {
      expect(result.current.projects).toEqual([{ id: 'project-a' }]);
    });

    rerender({ cred: 'b' });

    expect(result.current.projects).toBeNull();
    expect(result.current.loading).toBe(true);
  });

  it('marks a failure without a message as failed', async () => {
    listStorageNamespaces.mockRejectedValueOnce(new Error('network'));
    const { result } = renderHook(() => useBigQueryProjects('s1', 'a'));
    await waitFor(() => {
      expect(result.current.failed).toBe(true);
    });
    expect(result.current.error).toBeNull();
    expect(result.current.loading).toBe(false);
  });

  it('returns the backend message of a failure', async () => {
    listStorageNamespaces.mockRejectedValueOnce({ response: { data: { message: 'Rejected' } } });
    const { result } = renderHook(() => useBigQueryProjects('s1', 'a'));
    await waitFor(() => {
      expect(result.current.error).toBe('Rejected');
    });
    expect(result.current.failed).toBe(true);
  });

  it('ignores an answer for a previous Credential', async () => {
    const first = deferred<{ id: string }[]>();
    listStorageNamespaces.mockReturnValueOnce(first.promise);
    listStorageNamespaces.mockResolvedValueOnce([{ id: 'project-b' }]);
    const { result, rerender } = renderHook(({ cred }) => useBigQueryProjects('s1', cred), {
      initialProps: { cred: 'a' },
    });
    rerender({ cred: 'b' });
    await waitFor(() => {
      expect(result.current.projects).toEqual([{ id: 'project-b' }]);
    });

    await act(async () => {
      first.resolve([{ id: 'project-a' }]);
      await first.promise;
    });

    expect(result.current.projects).toEqual([{ id: 'project-b' }]);
  });
});

describe('useBigQueryLocationSummary', () => {
  it('returns no summary while the call for a new project runs', async () => {
    const pending = deferred<{ locations: never[] }>();
    const summary = { locations: [{ location: 'EU', datasetCount: 2 }], suggestedLocation: 'EU' };
    listStorageLocations.mockResolvedValueOnce(summary);
    listStorageLocations.mockReturnValueOnce(pending.promise);
    const { result, rerender } = renderHook(
      ({ project }) => useBigQueryLocationSummary('s1', 'a', project),
      { initialProps: { project: 'p1' } }
    );
    await waitFor(() => {
      expect(result.current).toEqual(summary);
    });

    rerender({ project: 'p2' });

    expect(result.current).toBeNull();
  });
});
