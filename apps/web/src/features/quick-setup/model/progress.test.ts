import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { QuickSetupApi } from './api';
import { latestConnectorRun } from './catch-up';
import { deliverySettled, pollProgress, progressView } from './progress';
import { useQuickSetupState } from './state';

describe('latestConnectorRun', () => {
  it('finds the connector run behind 7 report runs, fetching 50 runs', async () => {
    localStorage.setItem(
      'owox.quick-setup.v1:p1:u1',
      JSON.stringify({ ids: { dataMartId: 'dm1' }, handoffs: {} })
    );
    const runs = [
      ...Array.from({ length: 7 }, (_, i) => ({ id: `r${String(i)}`, type: 'EMAIL' })),
      { id: 'c1', type: 'CONNECTOR', status: 'RUNNING', loaded: false },
      { id: 'c0', type: 'CONNECTOR', status: 'SUCCESS', loaded: true },
    ];
    expect(latestConnectorRun(runs)?.id).toBe('c1');
    const api = { getRuns: vi.fn(async () => ({ runs })) };
    const store = renderHook(() => useQuickSetupState('p1', 'u1')).result.current;
    const run = await pollProgress({
      api: api as unknown as QuickSetupApi,
      store,
      handled: new Set(),
      nowMs: 0,
    });
    expect(run?.id).toBe('c1');
    expect(api.getRuns).toHaveBeenCalledWith('dm1', 50);
  });
});

describe('progressView', () => {
  it.each<[string, string | undefined, number, string, boolean]>([
    ['no run before 2 min', undefined, 119_999, 'waiting', false],
    ['no run after 2 min', undefined, 120_000, 'waiting', true],
    ['PENDING', 'PENDING', 300_000, 'loading', false],
    ['RUNNING', 'RUNNING', 300_000, 'loading', false],
    ['INTERRUPTED', 'INTERRUPTED', 300_000, 'loading', false],
    ['CANCELLED', 'CANCELLED', 0, 'cancelled', true],
    ['RESTRICTED', 'RESTRICTED', 0, 'restricted', true],
    ['SUCCESS', 'SUCCESS', 0, 'loaded', false],
    ['FAILED', 'FAILED', 0, 'failed', false],
  ])('%s', (_, status, waited, state, canStartLoad) => {
    expect(progressView(status ? { status } : undefined, waited)).toEqual({
      state,
      canStartLoad,
    });
  });
});

describe('deliverySettled', () => {
  const sent = { lastRunAt: '2026-12-15', lastRunStatus: 'SUCCESS' };
  const waiting = { lastRunAt: null, lastRunStatus: null };
  const run = (status: string, loaded = false) => ({ status, loaded });
  it.each<[string, boolean, { status: string; loaded: boolean } | undefined, object[], boolean]>([
    ['connector without a run yet', true, undefined, [], false],
    ['connector run still loading', true, run('RUNNING'), [sent], false],
    ['loaded, a report still waiting', true, run('SUCCESS'), [sent, waiting], false],
    [
      'loaded, a report running',
      true,
      run('SUCCESS'),
      [{ ...sent, lastRunStatus: 'RUNNING' }],
      false,
    ],
    [
      'loaded, every report sent or failed',
      true,
      run('SUCCESS'),
      [sent, { lastRunAt: null, lastRunStatus: 'ERROR' }],
      true,
    ],
    ['failed with data, a report waiting', true, run('FAILED', true), [waiting], false],
    ['failed without data', true, run('FAILED'), [waiting], true],
    ['cancelled', true, run('CANCELLED'), [waiting], true],
    ['existing data, a report waiting', false, undefined, [waiting], false],
    ['existing data, every report sent', false, undefined, [sent], true],
    ['no push reports', false, undefined, [], true],
  ])('%s', (_, connector, latest, reports, expected) => {
    expect(deliverySettled(connector, latest, reports as never)).toBe(expected);
  });
});
