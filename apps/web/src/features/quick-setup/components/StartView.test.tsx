import { fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { QuickSetupApi } from '../model/api';
import { useQuickSetupState } from '../model/state';
import type { QuickSetupState } from '../model/types';
import type { StartLock } from '../model/start-lock';
import { StartView } from './StartView';

const start = vi.hoisted(() => ({ runStart: vi.fn() }));
vi.mock('../model/start', async importOriginal => ({
  ...(await importOriginal<typeof import('../model/start')>()),
  runStart: start.runStart,
}));
const health = vi.hoisted(() => ({ invalidate: vi.fn() }));
vi.mock(
  '../../data-storage/shared/services/data-storage-health-status.service',
  async importOriginal => ({
    ...(await importOriginal<
      typeof import('../../data-storage/shared/services/data-storage-health-status.service')
    >()),
    invalidateDataStorageHealthStatus: health.invalidate,
  })
);
const trackEvent = vi.hoisted(() => vi.fn());
vi.mock('../../../utils/data-layer', () => ({ trackEvent }));
vi.mock('../../connectors/shared/utils', () => ({
  getConnectorInfoByName: async (name: string) => ({ name }),
}));

const KEY = 'owox.quick-setup.v1:p1:u1';
const stored = () => JSON.parse(localStorage.getItem(KEY) ?? '{}') as QuickSetupState;
const api = {} as QuickSetupApi;

const lock = vi.fn(<T,>(fn: () => Promise<T>) => fn() as Promise<T | 'busy'>);
const waitForLock = vi.fn(async () => undefined);
const onDone = vi.fn();

function renderStart(extra: Partial<QuickSetupState> = {}) {
  localStorage.setItem(
    KEY,
    JSON.stringify({
      goal: { sourceKind: 'connector', connectorName: 'X', storageId: 's1', destinationKinds: [] },
      ids: {
        dataMartId: 'dm1',
        credentialIds: {},
        destinationIds: {},
        reportIds: {},
        triggerIds: [],
      },
      handoffs: {},
      sourceCompletedAtMs: 1,
      ...extra,
    })
  );
  const store = renderHook(() => useQuickSetupState('p1', 'u1')).result.current;
  return render(
    <StartView
      api={api}
      store={store}
      lock={lock as unknown as StartLock}
      waitForLock={waitForLock}
      onDone={onDone}
    />
  );
}

const finish = () => {
  start.runStart.mockImplementation(
    async ({
      store,
      onStep,
    }: {
      store: { setTimes: (p: object) => void };
      onStep: (s: string) => void;
    }) => {
      onStep('publish');
      store.setTimes({ startCompletedAtMs: Date.now() });
      return { failedKinds: [] };
    }
  );
};

describe('StartView', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    lock.mockImplementation(fn => fn());
    finish();
  });

  it('launches even when Start only creates the Data Mart', () => {
    renderStart({ goal: { sourceKind: 'table', storageId: 's1', destinationKinds: [] } });

    expect(screen.getByRole('button', { name: 'Launch' })).toBeTruthy();
  });

  it('records the press, tracks it once and runs Start inside the lock', async () => {
    renderStart();
    expect(start.runStart).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Launch' }));

    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(stored().startPressedAtMs).toEqual(expect.any(Number));
    expect(lock).toHaveBeenCalledTimes(1);
    expect(start.runStart).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(trackEvent).toHaveBeenCalledTimes(1);
    });
    expect(trackEvent).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'start_pressed', context: 'dm1' })
    );
  });

  it('continues by itself when Start was pressed before the tab closed', async () => {
    renderStart({ startPressedAtMs: 5 });

    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(start.runStart).toHaveBeenCalledTimes(1);
    expect(trackEvent).not.toHaveBeenCalled();
  });

  it('shows the step in progress', async () => {
    start.runStart.mockImplementation(async ({ onStep }: { onStep: (s: string) => void }) => {
      onStep('storage');
      return new Promise(() => undefined);
    });
    renderStart({ startPressedAtMs: 5 });

    expect(await screen.findByText('Preparing your storage')).toBeInTheDocument();
    expect(screen.getByText(/Keep this tab open/)).toBeInTheDocument();
  });

  it('shows a shared-step error with Retry and leaves startCompletedAtMs unset', async () => {
    start.runStart.mockRejectedValueOnce(new Error('Publish failed'));
    renderStart({ startPressedAtMs: 5 });

    expect(await screen.findByText('Publish failed')).toBeInTheDocument();
    expect(stored().startCompletedAtMs).toBeUndefined();
    expect(onDone).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(start.runStart).toHaveBeenCalledTimes(2);
  });

  it('lets the setup be edited again after a failed Start', async () => {
    start.runStart.mockRejectedValueOnce(new Error('Storage is not ready'));
    renderStart({ startPressedAtMs: 5 });

    fireEvent.click(await screen.findByRole('button', { name: 'Edit setup' }));

    expect(stored().startPressedAtMs).toBeUndefined();
    expect(screen.getByRole('button', { name: 'Launch' })).toBeInTheDocument();
    expect(start.runStart).toHaveBeenCalledTimes(1);
  });

  it('re-routes when the Data Mart is gone', async () => {
    const { DataMartGoneError } = await import('../model/start');
    start.runStart.mockRejectedValueOnce(new DataMartGoneError());
    renderStart({ startPressedAtMs: 5 });

    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
  });

  it('sends an invalid source back to Source without auto-starting again', async () => {
    const { SourceInvalidError } = await import('../model/start');
    start.runStart.mockRejectedValueOnce(new SourceInvalidError('Bad'));
    renderStart({ startPressedAtMs: 5 });

    await waitFor(() => {
      expect(onDone).toHaveBeenCalledWith('Bad');
    });
    expect(stored().startPressedAtMs).toBeUndefined();
    expect(stored().sourceCompletedAtMs).toBeUndefined();
  });

  it('sends a storage without access back to Source without its raw message', async () => {
    const { SourceInvalidError } = await import('../model/start');
    start.runStart.mockRejectedValueOnce(
      new SourceInvalidError(
        'DataMart storage config not found',
        'DATA_MART_STORAGE_CONFIG_NOT_FOUND'
      )
    );
    renderStart({ startPressedAtMs: 5 });

    await waitFor(() => {
      expect(onDone).toHaveBeenCalledWith(undefined, true);
    });
    expect(health.invalidate).toHaveBeenCalledWith('s1');
  });

  it('waits while another tab runs Start, then follows its result', async () => {
    lock.mockResolvedValueOnce('busy');
    let release: () => void = () => undefined;
    waitForLock.mockImplementationOnce(
      () =>
        new Promise<undefined>(resolve => {
          release = () => {
            localStorage.setItem(KEY, JSON.stringify({ ...stored(), startCompletedAtMs: 9 }));
            resolve(undefined);
          };
        })
    );
    renderStart({ startPressedAtMs: 5 });

    expect(await screen.findByText('Setup is running in another tab.')).toBeInTheDocument();
    release();
    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(start.runStart).not.toHaveBeenCalled();
  });
});
