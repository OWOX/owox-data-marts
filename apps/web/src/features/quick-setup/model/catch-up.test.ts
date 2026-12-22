import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { QuickSetupApi } from './api';
import { shouldCatchUp } from './catch-up';
import { pollProgress } from './progress';
import { useQuickSetupState } from './state';

const KEY = 'owox.quick-setup.v1:p1:u1';

describe('shouldCatchUp', () => {
  const flagged = { lastRunAt: null, runAfterConnectorRun: true };
  const success = { status: 'SUCCESS', loaded: false };
  it.each<
    [
      string,
      { status: string; loaded: boolean },
      { lastRunAt?: string | null; runAfterConnectorRun?: boolean },
      number,
      boolean,
    ]
  >([
    ['SUCCESS after 19 s', success, flagged, 19_000, false],
    ['SUCCESS after 20 s', success, flagged, 20_000, true],
    ['FAILED with loaded', { status: 'FAILED', loaded: true }, flagged, 20_000, true],
    ['FAILED without loaded', { status: 'FAILED', loaded: false }, flagged, 20_000, false],
    ['CANCELLED', { status: 'CANCELLED', loaded: true }, flagged, 20_000, false],
    ['RESTRICTED', { status: 'RESTRICTED', loaded: true }, flagged, 20_000, false],
    ['lastRunAt set', success, { ...flagged, lastRunAt: '2026-12-01' }, 20_000, false],
    ['lastRunAt undefined', success, { runAfterConnectorRun: true }, 20_000, true],
    ['not flagged', success, { ...flagged, runAfterConnectorRun: false }, 20_000, false],
    ['flag undefined', success, { lastRunAt: null }, 20_000, false],
  ])('%s', (_, run, report, waited, expected) => {
    expect(shouldCatchUp(run, report, 1_000, 1_000 + waited)).toBe(expected);
  });
});

interface Run {
  id: string;
  type: string;
  status: string;
  loaded: boolean;
}
interface Report {
  id: string;
  lastRunAt: string | null;
  runAfterConnectorRun?: boolean;
}

function setup() {
  localStorage.setItem(
    KEY,
    JSON.stringify({
      goal: { sourceKind: 'connector', destinationKinds: ['email'] },
      ids: {
        dataMartId: 'dm1',
        credentialIds: {},
        destinationIds: {},
        reportIds: { email: 'r1' },
        triggerIds: [],
      },
      handoffs: {},
    })
  );
  const store = renderHook(() => useQuickSetupState('p1', 'u1')).result.current;
  const db = {
    runs: [{ id: 'c1', type: 'CONNECTOR', status: 'SUCCESS', loaded: true }] as Run[],
    report: { id: 'r1', lastRunAt: null, runAfterConnectorRun: true } as Report,
  };
  const api = {
    getRuns: vi.fn(async () => ({ runs: structuredClone(db.runs) })),
    listReports: vi.fn(async () => [{ ...db.report }]),
    getReport: vi.fn(async () => ({ ...db.report })),
    runReport: vi.fn(async () => {
      db.report.lastRunAt = '2026-12-15T10:00:00Z';
    }),
  };
  const handled = new Set<string>();
  const tick = (nowMs: number) =>
    pollProgress({ api: api as unknown as QuickSetupApi, store, handled, nowMs });
  return { db, api, tick };
}

describe('pollProgress catch-up', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('runs a report created after the load ended once, 20 s after the end was seen', async () => {
    const { api, tick } = setup();
    await tick(0);
    await tick(19_999);
    expect(api.runReport).not.toHaveBeenCalled();
    await tick(20_000);
    await tick(25_000);
    expect(api.runReport).toHaveBeenCalledTimes(1);
    expect(api.runReport).toHaveBeenCalledWith('r1');
    expect(api.getReport).toHaveBeenCalledTimes(2);
  });

  it('stops listing reports once every own report has run', async () => {
    const { api, tick } = setup();
    await tick(0);
    await tick(20_000);
    await tick(25_000);
    const listed = api.listReports.mock.calls.length;
    await tick(30_000);
    await tick(35_000);
    expect(api.listReports).toHaveBeenCalledTimes(listed);
  });

  it('stops listing reports that are not run after the load', async () => {
    const { db, api, tick } = setup();
    db.report.runAfterConnectorRun = false;
    await tick(0);
    await tick(20_000);
    await tick(25_000);
    expect(api.listReports).toHaveBeenCalledTimes(1);
    expect(api.runReport).not.toHaveBeenCalled();
  });

  it('measures the 20 s from a stored first sighting, so it survives a reload', async () => {
    const { api, tick } = setup();
    const state = JSON.parse(localStorage.getItem(KEY) ?? '{}') as object;
    localStorage.setItem(KEY, JSON.stringify({ ...state, terminalSeenAtMs: { c1: 0 } }));
    await tick(20_000);
    expect(api.runReport).toHaveBeenCalledTimes(1);
  });

  it('sends one request for two ticks during an in-flight catch-up', async () => {
    const { api, tick } = setup();
    await tick(0);
    let release!: () => void;
    api.runReport.mockImplementationOnce(() => new Promise<void>(r => (release = r)));
    const a = tick(20_000);
    const b = tick(21_000);
    await b;
    await vi.waitFor(() => {
      expect(api.runReport).toHaveBeenCalledTimes(1);
    });
    release();
    await a;
    expect(api.runReport).toHaveBeenCalledTimes(1);
  });

  it('sends nothing when the re-fetched report has already run', async () => {
    const { db, api, tick } = setup();
    api.getReport.mockImplementationOnce(async () => ({ ...db.report, lastRunAt: '2026-12-15' }));
    await tick(0);
    await tick(20_000);
    expect(api.getReport).toHaveBeenCalledTimes(1);
    expect(api.runReport).not.toHaveBeenCalled();
  });

  it('sends nothing while a newer connector run is pending', async () => {
    const { db, api, tick } = setup();
    await tick(0);
    const older = db.runs[0];
    api.getRuns.mockResolvedValueOnce({ runs: [older] });
    db.runs = [{ id: 'c2', type: 'CONNECTOR', status: 'PENDING', loaded: false }, older];
    await tick(20_000);
    expect(api.runReport).not.toHaveBeenCalled();
    await tick(40_000);
    expect(api.runReport).not.toHaveBeenCalled();
  });

  it('retries a rejected catch-up request on the next tick', async () => {
    const { api, tick } = setup();
    await tick(0);
    api.runReport.mockRejectedValueOnce(new Error('boom'));
    await tick(20_000);
    await tick(25_000);
    expect(api.runReport).toHaveBeenCalledTimes(2);
  });

  it('runs only reports of this setup', async () => {
    const { db, api, tick } = setup();
    api.listReports.mockResolvedValue([{ ...db.report, id: 'other' }]);
    await tick(0);
    await tick(20_000);
    expect(api.runReport).not.toHaveBeenCalled();
  });
});
