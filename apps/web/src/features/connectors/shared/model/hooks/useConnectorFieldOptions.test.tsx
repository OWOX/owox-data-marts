import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConnectorFieldOptionResponseApiDto } from '../../api';
import { ConnectorApiService } from '../../api';
import { getDynamicOptionsDependencyKey } from '../../utils/dynamic-options.utils';
import { createRequestQueue, useConnectorFieldOptions } from './useConnectorFieldOptions';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, resolve, reject };
}

const sheets: ConnectorFieldOptionResponseApiDto[] = [
  { value: 'Summary', label: 'Summary' },
  { value: 'Data', label: 'Data' },
];
const loaded = (options: ConnectorFieldOptionResponseApiDto[], truncated = false) => ({
  options,
  truncated,
});
type Loaded = ReturnType<typeof loaded>;

const refusal = (code: string) => ({
  response: { status: 400, data: { code, message: 'Busy' } },
});

describe('useConnectorFieldOptions', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('waits until every dependency is filled and then loads the options once', async () => {
    const previewSpy = vi
      .spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions')
      .mockResolvedValue(loaded(sheets));

    const { result, rerender } = renderHook(
      ({ configuration }: { configuration: Record<string, unknown> }) =>
        useConnectorFieldOptions({
          connectorName: 'GoogleSheets',
          field: 'SheetName',
          configuration,
          dependsOn: ['SpreadsheetId'],
        }),
      { initialProps: { configuration: { SpreadsheetId: '' } as Record<string, unknown> } }
    );

    expect(result.current.status).toBe('waiting');
    expect(previewSpy).not.toHaveBeenCalled();

    rerender({ configuration: { SpreadsheetId: 'sheet-1', HeaderRow: 1 } });
    expect(result.current.status).toBe('loading');

    await waitFor(() => {
      expect(result.current.status).toBe('loaded');
    });
    expect(result.current.options).toEqual(sheets);
    expect(previewSpy).toHaveBeenCalledTimes(1);
    expect(previewSpy).toHaveBeenCalledWith(
      'GoogleSheets',
      'SheetName',
      { SpreadsheetId: 'sheet-1', HeaderRow: 1 },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
      undefined,
      undefined
    );

    rerender({ configuration: { SpreadsheetId: 'sheet-1', HeaderRow: 2 } });
    await new Promise(resolve => setTimeout(resolve, 500));
    expect(previewSpy).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe('loaded');
  });

  it('drops the stale response when a dependency changes while loading', async () => {
    const first = deferred<Loaded>();
    const second = deferred<Loaded>();
    vi.spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions')
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    const { result, rerender } = renderHook(
      ({ configuration }: { configuration: Record<string, unknown> }) =>
        useConnectorFieldOptions({
          connectorName: 'GoogleSheets',
          field: 'SheetName',
          configuration,
          dependsOn: ['SpreadsheetId'],
        }),
      { initialProps: { configuration: { SpreadsheetId: 'sheet-1' } as Record<string, unknown> } }
    );

    await new Promise(resolve => setTimeout(resolve, 500));
    rerender({ configuration: { SpreadsheetId: 'sheet-2' } });
    await new Promise(resolve => setTimeout(resolve, 500));

    await act(async () => {
      first.resolve(loaded([{ value: 'Old', label: 'Old' }]));
      await Promise.resolve();
    });
    expect(result.current.status).toBe('loading');

    await act(async () => {
      second.resolve(loaded(sheets));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(result.current.status).toBe('loaded');
    });
    expect(result.current.options).toEqual(sheets);
  });

  it('prefers the backend message and opts out of the global error toast', async () => {
    const previewSpy = vi
      .spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions')
      .mockRejectedValue({
        response: {
          status: 400,
          data: { message: 'Connector credentials are invalid or expired' },
        },
      });

    const { result } = renderHook(() =>
      useConnectorFieldOptions({
        connectorName: 'GoogleSheets',
        field: 'SheetName',
        configuration: { SpreadsheetId: 'sheet-1' },
        dependsOn: ['SpreadsheetId'],
      })
    );

    await waitFor(() => {
      expect(result.current.status).toBe('error');
    });
    expect(result.current.error).toBe('Connector credentials are invalid or expired');
    expect(previewSpy).toHaveBeenCalledWith(
      'GoogleSheets',
      'SheetName',
      { SpreadsheetId: 'sheet-1' },
      expect.objectContaining({ skipErrorToast: true, skipLoadingIndicator: true }),
      undefined,
      undefined
    );
  });

  it('exposes the failure and reloads on demand', async () => {
    const previewSpy = vi
      .spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions')
      .mockRejectedValueOnce(new Error('Google Sheets access denied'))
      .mockResolvedValueOnce(loaded(sheets));

    const { result } = renderHook(() =>
      useConnectorFieldOptions({
        connectorName: 'GoogleSheets',
        field: 'SheetName',
        configuration: { SpreadsheetId: 'sheet-1' },
        dependsOn: ['SpreadsheetId'],
      })
    );

    await waitFor(() => {
      expect(result.current.status).toBe('error');
    });
    expect(result.current.error).toBe('Google Sheets access denied');
    expect(result.current.options).toEqual([]);

    act(() => {
      result.current.reload();
    });
    await waitFor(() => {
      expect(result.current.status).toBe('loaded');
    });
    expect(result.current.options).toEqual(sheets);
    expect(previewSpy).toHaveBeenCalledTimes(2);
  });

  it('exposes a truncated list', async () => {
    vi.spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions').mockResolvedValue(
      loaded(sheets, true)
    );

    const { result } = renderHook(() =>
      useConnectorFieldOptions({ connectorName: 'MyApi', field: 'Account', configuration: {} })
    );

    await waitFor(() => {
      expect(result.current.status).toBe('loaded');
    });
    expect(result.current.truncated).toBe(true);
    expect(result.current.errorKind).toBeNull();
  });

  it('waits for a Credential and only for the required dependencies', async () => {
    const previewSpy = vi
      .spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions')
      .mockResolvedValue(loaded(sheets));

    const { result, rerender } = renderHook(
      ({ configuration }: { configuration: Record<string, unknown> }) =>
        useConnectorFieldOptions({
          connectorName: 'MyApi',
          field: 'Account',
          configuration,
          dependsOn: ['Region', 'Filter'],
          waitFor: { required: ['Region'], needsCredential: true },
        }),
      { initialProps: { configuration: { Region: 'eu' } as Record<string, unknown> } }
    );

    // Past the debounce, so a list that ignored the wait would have sent its request.
    await act(() => new Promise(resolve => setTimeout(resolve, 500)));
    expect(result.current.status).toBe('waiting');
    expect(previewSpy).not.toHaveBeenCalled();
    rerender({ configuration: { Region: 'eu', _credential_id: 'cred-1' } });
    await waitFor(() => {
      expect(result.current.status).toBe('loaded');
    });
    expect(previewSpy).toHaveBeenCalledTimes(1);

    rerender({ configuration: { Region: 'eu', Filter: 'x', _credential_id: 'cred-1' } });
    await waitFor(() => {
      expect(previewSpy).toHaveBeenCalledTimes(2);
    });
  });

  it('sends the pinned version and reloads the list when the version changes', async () => {
    const previewSpy = vi
      .spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions')
      .mockResolvedValue(loaded(sheets));

    const { result, rerender } = renderHook(
      ({ version }: { version: number }) =>
        useConnectorFieldOptions({
          connectorName: 'MyApi',
          field: 'Account',
          configuration: {},
          version,
        }),
      { initialProps: { version: 2 } }
    );

    await waitFor(() => {
      expect(result.current.status).toBe('loaded');
    });
    expect(previewSpy).toHaveBeenLastCalledWith(
      'MyApi',
      'Account',
      {},
      expect.anything(),
      undefined,
      2
    );

    rerender({ version: 3 });
    await waitFor(() => {
      expect(previewSpy).toHaveBeenCalledTimes(2);
    });
    expect(previewSpy).toHaveBeenLastCalledWith(
      'MyApi',
      'Account',
      {},
      expect.anything(),
      undefined,
      3
    );
  });

  it('puts the pinned version in the key of the loaded list', async () => {
    vi.spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions').mockResolvedValue(
      loaded(sheets)
    );

    const { result } = renderHook(() =>
      useConnectorFieldOptions({
        connectorName: 'MyApi',
        field: 'Account',
        configuration: { Region: 'eu' },
        dependsOn: ['Region'],
        version: 2,
      })
    );

    await waitFor(() => {
      expect(result.current.status).toBe('loaded');
    });
    expect(result.current.loadedKey).toBe(
      getDynamicOptionsDependencyKey({ Region: 'eu' }, ['Region'], 2)
    );
    expect(JSON.parse(result.current.loadedKey ?? '{}')).toMatchObject({ _version: 2 });
  });

  it('skips a queued request whose list changed while it waited', async () => {
    const first = deferred<Loaded>();
    const previewSpy = vi
      .spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions')
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue(loaded(sheets));
    const queue = createRequestQueue();

    const { result, rerender } = renderHook(
      ({ region }: { region: string }) => ({
        account: useConnectorFieldOptions({
          connectorName: 'MyApi',
          field: 'Account',
          configuration: {},
          queue,
        }),
        project: useConnectorFieldOptions({
          connectorName: 'MyApi',
          field: 'Project',
          configuration: { Region: region },
          dependsOn: ['Region'],
          queue,
        }),
      }),
      { initialProps: { region: 'eu' } }
    );

    // Both requests are queued; the Project request waits behind the Account request.
    await act(() => new Promise(resolve => setTimeout(resolve, 500)));
    expect(previewSpy).toHaveBeenCalledTimes(1);

    rerender({ region: 'us' });
    await act(() => new Promise(resolve => setTimeout(resolve, 500)));

    await act(async () => {
      first.resolve(loaded(sheets));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(result.current.project.status).toBe('loaded');
    });
    expect(previewSpy).toHaveBeenCalledTimes(2);
    expect(previewSpy).toHaveBeenLastCalledWith(
      'MyApi',
      'Project',
      { Region: 'us' },
      expect.anything(),
      undefined,
      undefined
    );
    expect(result.current.project.loadedKey).toBe(
      getDynamicOptionsDependencyKey({ Region: 'us' }, ['Region'])
    );
  });

  it('loads the lists of one queue one at a time', async () => {
    const first = deferred<Loaded>();
    const previewSpy = vi
      .spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions')
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(loaded(sheets));
    const queue = createRequestQueue();

    const { result } = renderHook(() => ({
      account: useConnectorFieldOptions({
        connectorName: 'MyApi',
        field: 'Account',
        configuration: {},
        queue,
      }),
      region: useConnectorFieldOptions({
        connectorName: 'MyApi',
        field: 'Region',
        configuration: {},
        queue,
      }),
    }));

    await new Promise(resolve => setTimeout(resolve, 500));
    expect(previewSpy).toHaveBeenCalledTimes(1);
    expect(result.current.region.status).toBe('loading');

    await act(async () => {
      first.resolve(loaded(sheets));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(result.current.region.status).toBe('loaded');
    });
    expect(previewSpy).toHaveBeenCalledTimes(2);
    expect(result.current.account.status).toBe('loaded');
  });

  describe('a limit or lease-busy refusal', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    function renderList() {
      return renderHook(() =>
        useConnectorFieldOptions({ connectorName: 'MyApi', field: 'Account', configuration: {} })
      );
    }

    it.each(['CONNECTOR_TEST_CONCURRENCY_LIMIT', 'SOURCE_CREDENTIAL_BUSY'])(
      'is tried once more after 2 s (%s)',
      async code => {
        vi.useFakeTimers();
        const previewSpy = vi
          .spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions')
          .mockRejectedValueOnce(refusal(code))
          .mockResolvedValueOnce(loaded(sheets));

        const { result } = renderList();
        await act(async () => {
          await vi.advanceTimersByTimeAsync(400);
        });
        expect(previewSpy).toHaveBeenCalledTimes(1);

        await act(async () => {
          await vi.advanceTimersByTimeAsync(1999);
        });
        expect(previewSpy).toHaveBeenCalledTimes(1);
        expect(result.current.status).toBe('loading');

        await act(async () => {
          await vi.advanceTimersByTimeAsync(1);
        });
        expect(previewSpy).toHaveBeenCalledTimes(2);
        expect(result.current.status).toBe('loaded');
        expect(result.current.options).toEqual(sheets);
      }
    );

    it('shows a retryable error when the second try is refused too', async () => {
      vi.useFakeTimers();
      const previewSpy = vi
        .spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions')
        .mockRejectedValue(refusal('SOURCE_CREDENTIAL_BUSY'));

      const { result } = renderList();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });

      expect(previewSpy).toHaveBeenCalledTimes(2);
      expect(result.current.status).toBe('error');
      expect(result.current.errorKind).toBe('retryable');
    });

    it('clears the 2 s timer on unmount', async () => {
      vi.useFakeTimers();
      const previewSpy = vi
        .spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions')
        .mockRejectedValue(refusal('SOURCE_CREDENTIAL_BUSY'));

      const { unmount } = renderList();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(400);
      });
      expect(previewSpy).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(1);

      unmount();
      expect(vi.getTimerCount()).toBe(0);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(previewSpy).toHaveBeenCalledTimes(1);
    });

    it('clears the 2 s timer when a dependency changes', async () => {
      vi.useFakeTimers();
      const previewSpy = vi
        .spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions')
        .mockRejectedValueOnce(refusal('SOURCE_CREDENTIAL_BUSY'))
        .mockResolvedValue(loaded(sheets));

      const { result, rerender } = renderHook(
        ({ region }: { region: string }) =>
          useConnectorFieldOptions({
            connectorName: 'MyApi',
            field: 'Account',
            configuration: { Region: region },
            dependsOn: ['Region'],
          }),
        { initialProps: { region: 'eu' } }
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(400);
      });
      expect(previewSpy).toHaveBeenCalledTimes(1);

      rerender({ region: 'us' });
      // Only the debounce of the new list is left.
      expect(vi.getTimerCount()).toBe(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });

      expect(previewSpy).toHaveBeenCalledTimes(2);
      expect(previewSpy).toHaveBeenLastCalledWith(
        'MyApi',
        'Account',
        { Region: 'us' },
        expect.anything(),
        undefined,
        undefined
      );
      expect(result.current.status).toBe('loaded');
    });

    it('is not retried for another error', async () => {
      vi.useFakeTimers();
      const previewSpy = vi
        .spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions')
        .mockRejectedValue(refusal('CONNECTOR_CREDENTIALS_INVALID'));

      const { result } = renderList();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });

      expect(previewSpy).toHaveBeenCalledTimes(1);
      expect(result.current.status).toBe('error');
      expect(result.current.errorKind).toBe('other');
    });
  });
});
