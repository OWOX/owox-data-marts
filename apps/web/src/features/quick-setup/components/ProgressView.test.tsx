import { fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { AxiosError } from 'axios';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { QuickSetupApi } from '../model/api';
import { useQuickSetupState } from '../model/state';
import { ProgressView } from './ProgressView';

const api = {
  getRuns: vi.fn(),
  getDataMart: vi.fn(),
  listReports: vi.fn(),
  getReport: vi.fn(),
  runReport: vi.fn(),
  runDataMart: vi.fn(),
  previewDataMart: vi.fn(),
};
vi.mock('../../../shared/hooks', () => ({
  useProjectRoute: () => ({ scope: (path: string) => `/ui/p1${path}` }),
}));
vi.mock('../../cloud-billing/CreditConsumptionLink', () => ({
  UpgradePlanText: ({ text, source }: Record<string, string>) => (
    <span data-testid='upgradePlan' data-source={source}>
      {text}
    </span>
  ),
}));

const connector = (id: string, status: string) => ({
  id,
  type: 'CONNECTOR',
  status,
  loaded: false,
});

const onTerminal = vi.fn();
const onGone = vi.fn();

function renderView(startedAtMs = Date.now()) {
  localStorage.setItem(
    'owox.quick-setup.v1:p1:u1',
    JSON.stringify({
      goal: { sourceKind: 'connector', destinationKinds: ['email'] },
      ids: { dataMartId: 'dm1', reportIds: {} },
      handoffs: {},
      startedAtMs,
    })
  );
  const store = renderHook(() => useQuickSetupState('p1', 'u1')).result.current;
  return render(
    <MemoryRouter>
      <ProgressView
        api={api as unknown as QuickSetupApi}
        store={store}
        onTerminal={onTerminal}
        onGone={onGone}
      />
    </MemoryRouter>
  );
}

const startLoad = () => screen.getByRole('button', { name: 'Start load' });

describe('ProgressView', () => {
  beforeEach(() => {
    localStorage.clear();
    Object.values(api).forEach(m => m.mockReset());
    onTerminal.mockReset();
    onGone.mockReset();
    api.getRuns.mockResolvedValue({ runs: [] });
    api.getDataMart.mockResolvedValue({ schema: null });
    api.listReports.mockResolvedValue([]);
    api.runDataMart.mockResolvedValue({ runId: 'x' });
  });

  it('keeps Start load disabled for the first 2 minutes without a connector run', async () => {
    renderView(Date.now() - 60_000);
    await waitFor(() => {
      expect(api.getRuns).toHaveBeenCalled();
    });
    expect(startLoad()).toBeDisabled();
  });

  it('counts the rows loaded so far and links to the run logs and the Data Mart', async () => {
    api.getRuns.mockResolvedValue({
      runs: [
        {
          ...connector('c1', 'RUNNING'),
          startedAt: new Date().toISOString(),
          logs: [
            JSON.stringify({
              type: 'log',
              at: '2026-12-16T10:00:00.000Z',
              eventType: 'ANALYTICS',
              metric: 'rows_written',
              value: 6536,
              tags: { node: 'rates' },
              message: '[ANALYTICS] rows_written=6536',
            }),
          ],
        },
      ],
    });
    renderView();

    expect(await screen.findByTestId('load-status-strip')).toHaveTextContent('6,536');
    expect(screen.getByRole('link', { name: 'Open run logs' })).toHaveAttribute(
      'href',
      '/ui/p1/data-marts/dm1/run-history'
    );
    expect(screen.getByRole('link', { name: 'Open Data Mart' })).toHaveAttribute(
      'href',
      '/ui/p1/data-marts/dm1/data-setup'
    );
  });

  it('enables Start load 2 minutes after start, also after a reload', async () => {
    renderView(Date.now() - 121_000);
    await waitFor(() => {
      expect(startLoad()).toBeEnabled();
    });
    fireEvent.click(startLoad());
    await waitFor(() => {
      expect(api.runDataMart).toHaveBeenCalledWith('dm1', { runType: 'INCREMENTAL' });
    });
  });

  it('stays restricted after Start load ends restricted again', async () => {
    api.getRuns.mockResolvedValue({ runs: [connector('c1', 'RESTRICTED')] });
    renderView();
    await waitFor(() => {
      expect(startLoad()).toBeEnabled();
    });
    expect(screen.getByTestId('upgradePlan')).toHaveAttribute('data-source', 'quick_setup');
    api.getRuns.mockResolvedValue({
      runs: [connector('c2', 'RESTRICTED'), connector('c1', 'RESTRICTED')],
    });
    fireEvent.click(startLoad());
    await waitFor(() => {
      expect(api.getRuns).toHaveBeenCalledTimes(2);
    });
    await waitFor(() => {
      expect(startLoad()).toBeEnabled();
    });
    expect(api.runDataMart).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('upgradePlan')).toBeInTheDocument();
  });

  it('stops polling and re-routes when the Data Mart is gone', async () => {
    api.getRuns.mockRejectedValue(
      new AxiosError('x', 'E', undefined, undefined, { status: 404 } as never)
    );
    renderView();

    await waitFor(() => {
      expect(onGone).toHaveBeenCalledTimes(1);
    });
  });

  it('shows a rejected Start load and keeps the button usable', async () => {
    api.getRuns.mockResolvedValue({ runs: [connector('c1', 'CANCELLED')] });
    api.runDataMart.mockRejectedValueOnce(
      new AxiosError('x', 'E', undefined, undefined, {
        status: 409,
        data: { message: 'A run is already in progress.' },
      } as never)
    );
    renderView();
    await waitFor(() => {
      expect(startLoad()).toBeEnabled();
    });
    fireEvent.click(startLoad());
    expect(await screen.findByText('A run is already in progress.')).toBeInTheDocument();
    expect(startLoad()).toBeEnabled();

    fireEvent.click(startLoad());
    await waitFor(() => {
      expect(screen.queryByText('A run is already in progress.')).not.toBeInTheDocument();
    });
    expect(api.runDataMart).toHaveBeenCalledTimes(2);
  });

  it('shows a cancelled load with Start load', async () => {
    api.getRuns.mockResolvedValue({ runs: [connector('c1', 'CANCELLED')] });
    renderView();
    expect(await screen.findByText('Load was cancelled')).toBeInTheDocument();
    expect(startLoad()).toBeEnabled();
  });

  it('shows an interrupted load as still loading with Start load disabled', async () => {
    api.getRuns.mockResolvedValue({ runs: [connector('c1', 'INTERRUPTED')] });
    renderView(Date.now() - 600_000);
    expect(await screen.findByText(/Loading your data/)).toBeInTheDocument();
    expect(startLoad()).toBeDisabled();
  });

  it('asks for a preview only once the schema exists and shows its rows', async () => {
    api.getRuns.mockResolvedValue({ runs: [connector('c1', 'RUNNING')] });
    const first = renderView();
    await waitFor(() => {
      expect(api.getDataMart).toHaveBeenCalled();
    });
    expect(api.previewDataMart).not.toHaveBeenCalled();
    first.unmount();

    api.getDataMart.mockResolvedValue({ schema: { fields: [{ name: 'campaign' }] } });
    api.previewDataMart.mockResolvedValue({
      columns: [{ name: 'campaign' }],
      rows: [['Spring sale']],
      rowCount: 1,
      limit: 10,
      truncated: false,
    });
    api.getRuns.mockResolvedValue({ runs: [connector('c1', 'SUCCESS')] });
    renderView();
    expect(await screen.findByText('Spring sale')).toBeInTheDocument();
  });

  it('shows a restricted preview as a note', async () => {
    api.getRuns.mockResolvedValue({ runs: [connector('c1', 'SUCCESS')] });
    api.getDataMart.mockResolvedValue({ schema: { fields: [{ name: 'a' }] } });
    api.previewDataMart.mockRejectedValue(
      new AxiosError('x', 'E', undefined, undefined, {
        status: 403,
        data: { message: 'Credit limit reached. Upgrade your plan to get more credits.' },
      } as never)
    );
    renderView();
    expect(await screen.findByText(/Credit limit reached/)).toBeInTheDocument();
    expect(screen.getByText('Your data is loaded')).toBeInTheDocument();
  });

  it.each(['SUCCESS', 'FAILED'])('hands a %s run to the shell', async status => {
    api.getRuns.mockResolvedValue({ runs: [connector('c1', status)] });
    renderView();
    await waitFor(() => {
      expect(onTerminal).toHaveBeenCalledWith(expect.objectContaining({ id: 'c1', status }));
    });
  });

  it.each(['RUNNING', 'CANCELLED', 'RESTRICTED'])('keeps a %s run on progress', async status => {
    api.getRuns.mockResolvedValue({ runs: [connector('c1', status)] });
    renderView();
    await waitFor(() => {
      expect(api.getRuns).toHaveBeenCalled();
    });
    await screen.findByRole('button', { name: 'Start load' });
    expect(onTerminal).not.toHaveBeenCalled();
  });
});
