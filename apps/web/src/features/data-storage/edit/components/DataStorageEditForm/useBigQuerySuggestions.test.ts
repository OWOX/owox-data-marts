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

  it('sends a signal and skips the page loading bar', () => {
    listStorageNamespaces.mockReturnValueOnce(new Promise(() => undefined));
    renderHook(() => useBigQueryProjects('s1', 'a'));

    expect(listStorageNamespaces).toHaveBeenCalledWith('s1', 'a', {
      signal: expect.any(AbortSignal),
      skipLoadingIndicator: true,
    });
  });

  it('aborts the previous request on a Credential change and on unmount', () => {
    listStorageNamespaces.mockReturnValue(new Promise(() => undefined));
    const { rerender, unmount } = renderHook(({ cred }) => useBigQueryProjects('s1', cred), {
      initialProps: { cred: 'a' },
    });
    const first = listStorageNamespaces.mock.calls[0][2].signal as AbortSignal;
    rerender({ cred: 'b' });
    const second = listStorageNamespaces.mock.calls[1][2].signal as AbortSignal;

    expect(first.aborted).toBe(true);
    expect(second.aborted).toBe(false);
    unmount();
    expect(second.aborted).toBe(true);
  });

  it('ignores a rejection of a stale call that shares the current key', async () => {
    const first = deferred<{ id: string }[]>();
    listStorageNamespaces.mockReturnValueOnce(first.promise);
    listStorageNamespaces.mockReturnValue(new Promise(() => undefined));
    const { result, rerender } = renderHook(({ cred }) => useBigQueryProjects('s1', cred), {
      initialProps: { cred: 'a' },
    });
    rerender({ cred: 'b' });
    rerender({ cred: 'a' });
    await act(async () => {
      first.reject(new Error('canceled'));
      await first.promise.catch(() => undefined);
    });

    expect(result.current.loading).toBe(true);
    expect(result.current.failed).toBe(false);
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

  it('sends a signal, skips the loading bar and aborts on a project change', () => {
    listStorageLocations.mockReturnValue(new Promise(() => undefined));
    const { rerender, unmount } = renderHook(
      ({ project }) => useBigQueryLocationSummary('s1', 'a', project),
      { initialProps: { project: 'p1' } }
    );
    expect(listStorageLocations).toHaveBeenCalledWith('s1', 'p1', 'a', {
      signal: expect.any(AbortSignal),
      skipLoadingIndicator: true,
    });
    const first = listStorageLocations.mock.calls[0][3].signal as AbortSignal;
    rerender({ project: 'p2' });
    const second = listStorageLocations.mock.calls[1][3].signal as AbortSignal;

    expect(first.aborted).toBe(true);
    unmount();
    expect(second.aborted).toBe(true);
  });

  it('ignores an answer of a stale call that shares the current key', async () => {
    const first = deferred<{ locations: never[] }>();
    listStorageLocations.mockReturnValueOnce(first.promise);
    listStorageLocations.mockReturnValue(new Promise(() => undefined));
    const { result, rerender } = renderHook(
      ({ project }) => useBigQueryLocationSummary('s1', 'a', project),
      { initialProps: { project: 'p1' } }
    );
    rerender({ project: 'p2' });
    rerender({ project: 'p1' });
    await act(async () => {
      first.resolve({ locations: [] });
      await first.promise;
    });

    expect(result.current).toBeNull();
  });
});
