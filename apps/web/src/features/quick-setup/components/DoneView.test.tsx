import { AxiosError } from 'axios';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildMcpPrompt, claudeNewChatUrl } from '../../mcp-promo/prompts';
import type { QuickSetupApi } from '../model/api';
import type { StartLock } from '../model/start-lock';
import { useQuickSetupState } from '../model/state';
import type { QuickSetupState } from '../model/types';
import { DoneView } from './DoneView';

const start = vi.hoisted(() => ({ runStart: vi.fn() }));
vi.mock('../model/start', async importOriginal => ({
  ...(await importOriginal<typeof import('../model/start')>()),
  runStart: start.runStart,
}));
const trackEvent = vi.hoisted(() => vi.fn());
vi.mock('../../../utils/data-layer', () => ({ trackEvent }));
vi.mock('../../../shared/hooks', () => ({
  useProjectRoute: () => ({ scope: (path: string) => `/ui/p1${path}`, navigate: vi.fn() }),
}));
vi.mock('../../cloud-billing/CreditConsumptionLink', () => ({
  UpgradePlanText: ({ text }: { text: string }) => <>{text}</>,
}));
vi.mock('./FailedLoad', () => ({
  FailedLoad: () => <div>The load failed</div>,
}));
vi.mock('./DataPreview', () => ({
  DataPreview: ({ actions }: { actions?: ReactNode }) => <>{actions}</>,
}));
vi.mock('./CreateSheetsReport', () => ({
  CreateSheetsReport: ({ onCreated }: { onCreated: () => void }) => (
    <button onClick={onCreated}>Save report</button>
  ),
}));
const mcp = vi.hoisted(() => ({ available: true }));
vi.mock('../../mcp-promo/hooks', async importOriginal => ({
  ...(await importOriginal<typeof import('../../mcp-promo/hooks')>()),
  useIsMcpPromoAvailable: () => mcp.available,
}));
vi.mock('../../idp', async importOriginal => ({
  ...(await importOriginal<typeof import('../../idp')>()),
  useAuth: () => ({ user: { mcpServerUrl: 'https://mcp.example.com' } }),
}));
vi.mock('../../../shared/components/ConfirmationDialog', () => ({
  ConfirmationDialog: (p: {
    open: boolean;
    title: string;
    description: ReactNode;
    confirmLabel: string;
    onConfirm: () => void;
  }) =>
    p.open ? (
      <div role='dialog'>
        <p>{p.title}</p>
        <p>{p.description}</p>
        <button onClick={p.onConfirm}>{p.confirmLabel}</button>
      </div>
    ) : null,
}));

const connectorHook = vi.hoisted(() => ({
  specification: [{ name: 'StartDate', attributes: ['MANUAL_BACKFILL'] }],
  fields: [{ name: 'insights', isFetchedByDate: true as boolean }],
}));
vi.mock('../../connectors/shared/model/hooks/useConnector', () => ({
  useConnector: () => ({
    connectorSpecification: connectorHook.specification,
    connectorFields: connectorHook.fields,
    loadingSpecification: false,
    loadingFields: false,
    fetchConnectorSpecification: async () => undefined,
    fetchConnectorFields: async () => undefined,
  }),
}));
vi.mock('../../connectors/shared/model/context', () => ({
  ConnectorContextProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
const connectorInfo = vi.hoisted(() => vi.fn());
vi.mock('../../connectors/shared/utils', async importOriginal => ({
  ...(await importOriginal<typeof import('../../connectors/shared/utils')>()),
  getConnectorInfoByName: connectorInfo,
}));

const api = {
  getRuns: vi.fn(),
  getDataMart: vi.fn(),
  listReports: vi.fn(),
  getReport: vi.fn(),
  runReport: vi.fn(),
  runDataMart: vi.fn(),
  listTriggers: vi.fn(),
  createTrigger: vi.fn(),
  getDestination: vi.fn(),
  previewDataMart: vi.fn(),
};

const KEY = 'owox.quick-setup.v1:p1:u1';
const stored = () => JSON.parse(localStorage.getItem(KEY) ?? '{}') as QuickSetupState;
const lock = vi.fn(<T,>(fn: () => Promise<T>) => fn() as Promise<T | 'busy'>);
const onSetUpAnother = vi.fn();
const onRun = vi.fn();
const onGone = vi.fn();

const DAILY = { cron: '0 9 * * *', timezone: 'Europe/Kyiv', enabled: true };

function renderDone(state: Partial<QuickSetupState> & { goal: QuickSetupState['goal'] }) {
  localStorage.setItem(
    KEY,
    JSON.stringify({
      handoffs: {},
      startCompletedAtMs: 1,
      ...state,
      ids: {
        dataMartId: 'dm1',
        credentialIds: {},
        destinationIds: {},
        reportIds: {},
        triggerIds: [],
        ...state.ids,
      },
    })
  );
  return render(
    <MemoryRouter>
      <Harness />
    </MemoryRouter>
  );
}

function Harness() {
  const store = useQuickSetupState('p1', 'u1');
  return (
    <DoneView
      api={api as unknown as QuickSetupApi}
      projectId='p1'
      store={store}
      lock={lock as unknown as StartLock}
      waitForLock={async () => undefined}
      onSetUpAnother={onSetUpAnother}
      onRun={onRun}
      onGone={onGone}
    />
  );
}

const rowOf = (title: string) => screen.getByTestId(`quickSetupDone-${title}`);
const connectorRun = (status: string, extra = {}) => ({
  id: 'c1',
  type: 'CONNECTOR',
  status,
  loaded: false,
  ...extra,
});

const EMAIL_CONFIG = { type: 'email-config' };

describe('DoneView', () => {
  beforeEach(() => {
    mcp.available = true;
    localStorage.clear();
    vi.clearAllMocks();
    lock.mockImplementation(fn => fn());
    api.getRuns.mockResolvedValue({ runs: [connectorRun('SUCCESS')] });
    api.listReports.mockResolvedValue([]);
    api.listTriggers.mockResolvedValue([]);
    api.getDataMart.mockResolvedValue({
      schema: null,
      definitionType: 'CONNECTOR',
      definition: { connector: { source: { name: 'Fb', node: 'insights' } } },
    });
    connectorInfo.mockResolvedValue({ name: 'Fb', version: 1 });
    connectorHook.fields = [{ name: 'insights', isFetchedByDate: true }];
    api.runDataMart.mockResolvedValue({ runId: 'r9' });
  });

  it('shows Slack whose trigger failed as Failed, and Retry runs Start once in the lock', async () => {
    start.runStart.mockImplementation(
      async ({ store }: { store: { setFailedKinds: (k: string[]) => void } }) => {
        store.setFailedKinds([]);
        return { failedKinds: [] };
      }
    );
    renderDone({
      goal: {
        sourceKind: 'sql',
        storageId: 's1',
        destinationKinds: ['slack'],
        schedules: [DAILY],
      },
      ids: { destinationIds: { slack: 'd1' }, reportIds: { slack: 'r1' } } as never,
      failedKinds: ['slack'],
    });

    const slack = rowOf('slack');
    expect(slack).toHaveTextContent('Slack failed.');
    fireEvent.click(within(slack).getByRole('button', { name: 'Retry' }));
    // Set up another waits for the Retry, which still writes into this setup
    fireEvent.click(screen.getByText('Set up another'));
    expect(onSetUpAnother).not.toHaveBeenCalled();

    await waitFor(() => {
      expect(screen.queryByTestId('quickSetupDone-slack')).not.toBeInTheDocument();
    });
    expect(lock).toHaveBeenCalledTimes(1);
    expect(start.runStart).toHaveBeenCalledTimes(1);
  });

  it('shows why a destination failed during Start', () => {
    renderDone({
      goal: { sourceKind: 'sql', storageId: 's1', destinationKinds: ['email'] },
      ids: { destinationIds: {}, reportIds: {} } as never,
      failedKinds: ['email'],
      failedReasons: { email: 'Recipient is not allowed' },
    });

    expect(rowOf('email')).toHaveTextContent('Email failed: Recipient is not allowed');
  });

  it('shows a destination missing after Start as Failed', () => {
    renderDone({
      goal: { sourceKind: 'connector', storageId: 's1', destinationKinds: ['email', 'excel'] },
      ids: { destinationIds: { excel: 'd2' } } as never,
    });

    expect(rowOf('email')).toHaveTextContent('failed');
    expect(screen.queryByTestId('quickSetupDone-excel')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Get the Excel add-in' })).toBeInTheDocument();
  });

  it('shows a push report that failed with its error and nothing for the rest', async () => {
    api.listReports.mockResolvedValue([
      {
        id: 'r1',
        destinationConfig: EMAIL_CONFIG,
        lastRunAt: '2026-12-15',
        lastRunStatus: 'ERROR',
        lastRunError: 'No access',
      },
      { id: 'r2', destinationConfig: EMAIL_CONFIG, lastRunAt: null, lastRunStatus: null },
    ]);
    renderDone({
      goal: { sourceKind: 'connector', storageId: 's1', destinationKinds: ['email', 'slack'] },
      ids: {
        destinationIds: { email: 'd1', slack: 'd2' },
        reportIds: { email: 'r1', slack: 'r2' },
      } as never,
    });

    expect(await screen.findByText(/failed: No access/)).toBeInTheDocument();
    expect(screen.queryByTestId('quickSetupDone-slack')).not.toBeInTheDocument();
  });

  it.each(['RESTRICTED', 'CANCELLED'])('shows a %s push report as not sent', async status => {
    api.listReports.mockResolvedValue([
      {
        id: 'r1',
        destinationConfig: EMAIL_CONFIG,
        lastRunAt: '2026-12-15',
        lastRunStatus: status,
        lastRunError: 'Limit reached',
      },
    ]);
    renderDone({
      goal: { sourceKind: 'sql', storageId: 's1', destinationKinds: ['email'] },
      ids: { destinationIds: { email: 'd1' }, reportIds: { email: 'r1' } } as never,
    });

    expect(await screen.findByText(/not sent: Limit reached/i)).toBeInTheDocument();
  });

  it('passes a finished connector run up, for the page title', async () => {
    renderDone({ goal: { sourceKind: 'connector', storageId: 's1', destinationKinds: [] } });

    await waitFor(() => {
      expect(onRun).toHaveBeenCalledWith(expect.objectContaining({ status: 'SUCCESS' }));
    });
  });

  it('stops polling and re-routes when the Data Mart is gone', async () => {
    api.listReports.mockRejectedValue(
      new AxiosError('x', 'E', undefined, undefined, { status: 403 } as never)
    );
    renderDone({ goal: { sourceKind: 'connector', storageId: 's1', destinationKinds: [] } });

    await waitFor(() => {
      expect(onGone).toHaveBeenCalledTimes(1);
    });
  });

  it('keeps calling the catch-up on Done', async () => {
    api.getRuns.mockResolvedValue({ runs: [connectorRun('SUCCESS')] });
    api.listReports.mockResolvedValue([
      { id: 'r1', destinationConfig: EMAIL_CONFIG, lastRunAt: null, runAfterConnectorRun: true },
    ]);
    api.getReport.mockResolvedValue({ id: 'r1', lastRunAt: null, runAfterConnectorRun: true });
    renderDone({
      goal: { sourceKind: 'connector', storageId: 's1', destinationKinds: ['email'] },
      ids: { destinationIds: { email: 'd1' }, reportIds: { email: 'r1' } } as never,
      terminalSeenAtMs: { c1: Date.now() - 60_000 },
    });

    await waitFor(() => {
      expect(api.runReport).toHaveBeenCalledWith('r1');
    });
  });

  it('stops polling once every push report has run, and Add history polls again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      api.listReports.mockResolvedValue([
        {
          id: 'r1',
          destinationConfig: EMAIL_CONFIG,
          lastRunAt: '2026-12-15',
          lastRunStatus: 'SUCCESS',
          runAfterConnectorRun: true,
        },
      ]);
      renderDone({
        goal: { sourceKind: 'connector', storageId: 's1', destinationKinds: ['email'] },
        ids: { destinationIds: { email: 'd1' }, reportIds: { email: 'r1' } } as never,
      });
      await waitFor(() => {
        expect(api.listReports).toHaveBeenCalled();
      });
      await vi.advanceTimersByTimeAsync(0);
      const runs = api.getRuns.mock.calls.length;
      await vi.advanceTimersByTimeAsync(20_000);
      expect(api.getRuns).toHaveBeenCalledTimes(runs);

      const add = await screen.findByRole('button', { name: 'Add history' });
      await waitFor(() => {
        expect(add).toBeEnabled();
      });
      fireEvent.click(add);
      fireEvent.click(
        within(screen.getByRole('dialog')).getByRole('button', { name: 'Add history' })
      );
      await waitFor(() => {
        expect(api.getRuns).toHaveBeenCalledTimes(runs + 1);
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps polling while a push report waits for the load', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      api.listReports.mockResolvedValue([
        { id: 'r1', destinationConfig: EMAIL_CONFIG, lastRunAt: null, lastRunStatus: null },
      ]);
      renderDone({
        goal: { sourceKind: 'connector', storageId: 's1', destinationKinds: ['email'] },
        ids: { destinationIds: { email: 'd1' }, reportIds: { email: 'r1' } } as never,
      });
      await waitFor(() => {
        expect(api.listReports).toHaveBeenCalled();
      });
      const listed = api.listReports.mock.calls.length;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(api.listReports.mock.calls.length).toBeGreaterThan(listed);
    } finally {
      vi.useRealTimers();
    }
  });

  it('disables Add history while a run is active', async () => {
    api.getRuns.mockResolvedValue({ runs: [connectorRun('RUNNING')] });
    renderDone({
      goal: { sourceKind: 'connector', storageId: 's1', destinationKinds: ['email'] },
    });

    await waitFor(() => {
      expect(api.getRuns).toHaveBeenCalled();
    });
    expect(await screen.findByRole('button', { name: 'Add history' })).toBeDisabled();
  });

  it('hides Add history when the node has no date filter', async () => {
    connectorHook.fields = [{ name: 'insights', isFetchedByDate: false }];
    renderDone({
      goal: { sourceKind: 'connector', storageId: 's1', destinationKinds: ['email'] },
    });

    await waitFor(() => {
      expect(connectorInfo).toHaveBeenCalledWith('Fb');
    });
    await waitFor(() => {
      expect(api.listReports).toHaveBeenCalled();
    });
    expect(screen.queryByRole('button', { name: 'Add history' })).not.toBeInTheDocument();
  });

  it('confirms Add history of 90 days by default with the number of monthly loads and runs a backfill', async () => {
    renderDone({
      goal: { sourceKind: 'connector', storageId: 's1', destinationKinds: ['email'] },
    });
    const add = await screen.findByRole('button', { name: 'Add history' });
    await waitFor(() => {
      expect(add).toBeEnabled();
    });

    fireEvent.click(add);

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Add 90 days of history?')).toBeInTheDocument();
    expect(within(dialog).getByText(/in [34] monthly loads/)).toBeInTheDocument();
    expect(within(dialog).getByText(/run once, when the history load ends/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add history' }));

    await waitFor(() => {
      expect(api.runDataMart).toHaveBeenCalledWith('dm1', {
        runType: 'MANUAL_BACKFILL',
        data: { StartDate: expect.any(String), EndDate: expect.any(String) },
      });
    });
  });

  it.each([
    ['RESTRICTED', 'The load did not run'],
    ['CANCELLED', 'The load was cancelled'],
  ])('says a %s load did not finish and starts it again', async (status, title) => {
    api.getRuns.mockResolvedValue({ runs: [connectorRun(status)] });
    renderDone({
      goal: { sourceKind: 'connector', storageId: 's1', destinationKinds: ['email'] },
    });

    expect(await screen.findByText(title)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start load' }));
    await waitFor(() => {
      expect(api.runDataMart).toHaveBeenCalledWith('dm1', { runType: 'INCREMENTAL' });
    });
  });

  it('shows the failed load, with no history to add and the next steps waiting for the fix', async () => {
    api.getRuns.mockResolvedValue({ runs: [connectorRun('FAILED')] });
    renderDone({
      goal: { sourceKind: 'connector', storageId: 's1', destinationKinds: ['email'] },
    });

    expect(await screen.findByText('The load failed')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add history' })).not.toBeInTheDocument();
    expect(screen.getByText('Set up another').closest('[inert]')).not.toBeNull();
  });

  it('marks Excel done when the add-in link is clicked and tracks it', () => {
    renderDone({ goal: { sourceKind: 'sql', storageId: 's1', destinationKinds: ['excel'] } });

    fireEvent.click(screen.getByRole('link', { name: 'Get the Excel add-in' }));

    expect(stored().handoffs.excel).toBe(true);
    expect(trackEvent).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'handoff_clicked', label: 'excel', context: 'dm1' })
    );
  });

  describe('Looker Studio hand-off', () => {
    const LOOKER = {
      goal: {
        sourceKind: 'sql' as const,
        storageId: 's1',
        destinationKinds: ['looker-studio' as const],
      },
      ids: {
        destinationIds: { 'looker-studio': 'd1' },
        reportIds: { 'looker-studio': 'r1' },
      } as never,
    };
    const credentials = {
      type: 'looker-studio-credentials',
      deploymentUrl: 'https://x',
      destinationId: 'd1',
      destinationSecretKey: 'k',
    };
    const writeText = vi.fn();
    const openWindow = vi.spyOn(window, 'open');
    const button = () => screen.getByRole('button', { name: 'Open Looker Studio' });

    beforeEach(() => {
      writeText.mockReset();
      openWindow.mockReset();
      openWindow.mockReturnValue(null);
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    });

    it('copies the prefetched config, opens Looker Studio in the click and then marks it done', async () => {
      writeText.mockResolvedValue(undefined);
      api.getDestination.mockResolvedValue({ credentials });
      renderDone(LOOKER);
      expect(button()).toHaveAttribute('aria-disabled', 'true');
      await waitFor(() => {
        expect(button()).not.toHaveAttribute('aria-disabled');
      });

      fireEvent.click(button());

      expect(openWindow).toHaveBeenCalledWith(
        expect.stringContaining('datastudio.google.com'),
        '_blank',
        'noopener,noreferrer'
      );
      expect(writeText).toHaveBeenCalledWith(
        JSON.stringify(
          { deploymentUrl: 'https://x', destinationId: 'd1', destinationSecretKey: 'k' },
          null,
          2
        )
      );
      // The copy runs while the page still has focus, before the new tab opens
      expect(writeText.mock.invocationCallOrder[0]).toBeLessThan(
        openWindow.mock.invocationCallOrder[0]
      );
      await waitFor(() => {
        expect(stored().handoffs['looker-studio']).toBe(true);
      });
    });

    it('loads the config once Retry creates the Looker Studio destination', async () => {
      api.getDestination.mockResolvedValue({ credentials });
      start.runStart.mockImplementation(
        async ({
          store,
        }: {
          store: {
            recordId: (path: string, id: string) => void;
            setFailedKinds: (k: string[]) => void;
          };
        }) => {
          store.recordId('destinationIds.looker-studio', 'd1');
          store.recordId('reportIds.looker-studio', 'r1');
          store.setFailedKinds([]);
          return { failedKinds: [] };
        }
      );
      renderDone({ ...LOOKER, ids: {} as never, failedKinds: ['looker-studio'] });
      expect(api.getDestination).not.toHaveBeenCalled();

      fireEvent.click(within(rowOf('looker-studio')).getByRole('button', { name: 'Retry' }));

      await waitFor(() => {
        expect(button()).not.toHaveAttribute('aria-disabled');
      });
      expect(api.getDestination).toHaveBeenCalledWith('d1');
    });

    it('keeps the button disabled and shows the error when the config cannot be loaded', async () => {
      api.getDestination.mockRejectedValue(new Error('down'));
      renderDone(LOOKER);

      expect(
        await screen.findByText(/Could not load the Looker Studio connection settings/)
      ).toBeInTheDocument();
      expect(button()).toHaveAttribute('aria-disabled', 'true');
    });

    it('does not mark the hand-off done when the copy fails', async () => {
      writeText.mockRejectedValue(new Error('denied'));
      api.getDestination.mockResolvedValue({ credentials });
      renderDone(LOOKER);
      await waitFor(() => {
        expect(button()).not.toHaveAttribute('aria-disabled');
      });

      fireEvent.click(button());

      expect(
        await screen.findByText(/Could not copy the Looker Studio connection settings/)
      ).toBeInTheDocument();
      expect(stored().handoffs['looker-studio']).toBeUndefined();
    });

    it('shows the copy error when the browser has no clipboard', async () => {
      Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
      api.getDestination.mockResolvedValue({ credentials });
      renderDone(LOOKER);
      await waitFor(() => {
        expect(button()).not.toHaveAttribute('aria-disabled');
      });

      fireEvent.click(button());

      expect(
        await screen.findByText(/Could not copy the Looker Studio connection settings/)
      ).toBeInTheDocument();
      expect(stored().handoffs['looker-studio']).toBeUndefined();
    });
  });

  it('leads with what to do next when there is no destination', () => {
    renderDone({ goal: { sourceKind: 'sql', storageId: 's1', destinationKinds: [] } });

    expect(screen.getByText('Open Data Mart')).toBeInTheDocument();
  });

  it('offers a schedule for a setup left to manual runs and saves it as a connector trigger', async () => {
    api.createTrigger.mockResolvedValue({ id: 't1' });
    renderDone({
      goal: {
        sourceKind: 'connector',
        storageId: 's1',
        destinationKinds: ['email'],
        schedules: [],
      },
    });

    expect(screen.getByText(/Nothing updates until you run it yourself/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save schedule' }));

    await waitFor(() => {
      expect(screen.queryByText('Keep it up to date')).not.toBeInTheDocument();
    });
    expect(api.createTrigger).toHaveBeenCalledWith(
      'dm1',
      expect.objectContaining({ type: 'CONNECTOR_RUN', triggerConfig: null })
    );
  });

  it.each([
    [
      'chosen schedules',
      { sourceKind: 'connector', destinationKinds: ['email'], schedules: [DAILY] },
    ],
    ['the default schedule', { sourceKind: 'connector', destinationKinds: ['email'] }],
    ['nothing to schedule', { sourceKind: 'sql', destinationKinds: ['excel'] }],
  ])('offers no schedule with %s', (_, goal) => {
    renderDone({ goal: { storageId: 's1', ...goal } as never });

    expect(screen.queryByText('Keep it up to date')).not.toBeInTheDocument();
  });

  it('offers no schedule when the connector already loads on its own one', async () => {
    api.listTriggers.mockResolvedValue([
      {
        id: 't9',
        type: 'CONNECTOR_RUN',
        cronExpression: '0 7 * * *',
        timeZone: 'UTC',
        isActive: true,
      },
    ]);
    renderDone({
      goal: {
        sourceKind: 'connector',
        storageId: 's1',
        destinationKinds: ['email'],
        schedules: [],
      },
    });

    await waitFor(() => {
      expect(screen.queryByText('Keep it up to date')).not.toBeInTheDocument();
    });
  });

  it('links to the created spreadsheet and warns that it was not shared or placed', () => {
    renderDone({
      goal: { sourceKind: 'sql', storageId: 's1', destinationKinds: ['google-sheets'] },
      ids: {
        destinationIds: { 'google-sheets': 'dS' },
        reportIds: { 'google-sheets': 'rS' },
        spreadsheet: {
          spreadsheetId: 'ss1',
          sheetId: 7,
          placedInRoot: true,
          sharedWithRequester: false,
        },
      } as never,
    });
    expect(screen.getByRole('link', { name: 'Open report in Google Sheets' })).toHaveAttribute(
      'href',
      'https://docs.google.com/spreadsheets/d/ss1/edit#gid=7'
    );
    expect(screen.getByText(/Drive root/)).toBeInTheDocument();
    expect(screen.getByText(/was not shared with you/)).toBeInTheDocument();
  });

  it('shows no sharing warning for a spreadsheet the backend did not flag', () => {
    renderDone({
      goal: { sourceKind: 'sql', storageId: 's1', destinationKinds: ['google-sheets'] },
      ids: {
        destinationIds: { 'google-sheets': 'dS' },
        reportIds: { 'google-sheets': 'rS' },
        spreadsheet: { spreadsheetId: 'ss1', sheetId: 7 },
      } as never,
    });

    expect(screen.getByRole('link', { name: 'Open report in Google Sheets' })).toBeInTheDocument();
    expect(screen.queryByText(/Google Sheet created, but/)).not.toBeInTheDocument();
  });

  it('makes a Google Sheets report from the preview and opens it once its run ends', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderDone({ goal: { sourceKind: 'sql', storageId: 's1', destinationKinds: ['email'] } });
      fireEvent.click(await screen.findByRole('button', { name: 'Create report' }));
      const report = {
        id: 'r9',
        lastRunAt: null,
        lastRunStatus: 'RUNNING',
        destinationConfig: { type: 'google-sheets-config', spreadsheetId: 'ss', sheetId: 0 },
      };
      api.listReports.mockResolvedValue([report]);
      fireEvent.click(screen.getByRole('button', { name: 'Save report' }));

      expect(screen.queryByRole('button', { name: 'Create report' })).not.toBeInTheDocument();
      await vi.advanceTimersByTimeAsync(0);
      expect(screen.queryByRole('link', { name: 'Open report in Google Sheets' })).toBeNull();

      api.listReports.mockResolvedValue([{ ...report, lastRunStatus: 'SUCCESS' }]);
      await vi.advanceTimersByTimeAsync(5000);
      expect(
        await screen.findByRole('link', { name: 'Open report in Google Sheets' })
      ).toHaveAttribute('href', 'https://docs.google.com/spreadsheets/d/ss/edit#gid=0');
    } finally {
      vi.useRealTimers();
    }
  });

  it('offers no report from the preview when Google Sheets is a destination', async () => {
    renderDone({
      goal: { sourceKind: 'sql', storageId: 's1', destinationKinds: ['google-sheets'] },
    });
    await waitFor(() => {
      expect(api.listReports).toHaveBeenCalled();
    });
    expect(screen.queryByRole('button', { name: 'Create report' })).not.toBeInTheDocument();
  });

  it('sets up another', () => {
    renderDone({ goal: { sourceKind: 'sql', storageId: 's1', destinationKinds: [] } });

    fireEvent.click(screen.getByRole('button', { name: 'Set up another' }));

    expect(onSetUpAnother).toHaveBeenCalled();
  });

  it('hands an AI assistant over with the prompt about this Data Mart', async () => {
    renderDone({ goal: { sourceKind: 'sql', storageId: 's1', destinationKinds: ['claude'] } });

    expect(screen.queryByTestId('quickSetupDone-claude')).not.toBeInTheDocument();
    const prompt = buildMcpPrompt('overview_card', { projectId: 'p1', dataMartId: 'dm1' });
    expect(screen.getByRole('link', { name: 'Open in Claude' })).toHaveAttribute(
      'href',
      claudeNewChatUrl(prompt)
    );
    expect(screen.getByRole('link', { name: 'MCP setup guide' })).toBeInTheDocument();
    await waitFor(() => {
      expect(trackEvent).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'mcp_promo_shown', label: 'quick_setup_done' })
      );
    });
  });

  it('offers the AI assistant for a Data Mart sent elsewhere too', () => {
    renderDone({ goal: { sourceKind: 'sql', storageId: 's1', destinationKinds: ['excel'] } });

    expect(screen.getByRole('link', { name: 'Open in Claude' })).toBeInTheDocument();
  });

  it('shows no handoff where MCP is not offered', () => {
    mcp.available = false;
    renderDone({ goal: { sourceKind: 'sql', storageId: 's1', destinationKinds: ['chatgpt'] } });

    expect(screen.queryByRole('link', { name: 'Open in ChatGPT' })).not.toBeInTheDocument();
  });
});
