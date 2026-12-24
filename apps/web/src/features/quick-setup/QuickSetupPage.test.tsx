import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError } from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import QuickSetupPage from './QuickSetupPage';

const auth = vi.hoisted(() => ({ user: { id: 'u1', projectId: 'p1' } as unknown }));
const api = vi.hoisted(() => ({
  getDataMart: vi.fn(),
  getRuns: vi.fn(),
  listReports: vi.fn(),
  listTriggers: vi.fn(),
  getDestination: vi.fn(),
  listDestinations: vi.fn(),
  getReport: vi.fn(),
  getStorage: vi.fn(),
  getCredential: vi.fn(),
  listStorages: vi.fn(),
  createOwoxStorage: vi.fn(),
}));
const flags = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock('../../app/store/hooks', () => ({ useFlags: () => ({ flags: flags.value }) }));
vi.mock('../connectors/shared/model/hooks/useConnector', () => ({
  useConnector: () => ({
    connectors: [{ name: 'FacebookMarketing', displayName: 'Facebook Ads', logoBase64: null }],
    fetchAvailableConnectors: vi.fn(),
  }),
}));

vi.mock('../idp/hooks/useAuthState', () => ({ useUser: () => auth.user }));
vi.mock('./model/api', () => ({ quickSetupApi: api }));
vi.mock('../mcp-promo', async importOriginal => ({
  ...(await importOriginal<typeof import('../mcp-promo')>()),
  McpPromoCard: ({ prompt }: { prompt: string }) => <p data-testid='aiPrompt'>{prompt}</p>,
}));
const views = vi.hoisted(() => ({
  props: {} as Record<string, Record<string, (...a: unknown[]) => void>>,
  stub:
    (name: string, callbacks: string[]) => (props: Record<string, (...a: unknown[]) => void>) => {
      views.props[name] = props;
      return callbacks.map(c => (
        <button
          key={c}
          onClick={() => {
            props[c]();
          }}
        >
          {`${name}.${c}`}
        </button>
      ));
    },
}));
vi.mock('./components/GoalStep', () => ({ GoalStep: views.stub('goal', []) }));
vi.mock('./components/SourceStep', () => ({ SourceStep: views.stub('source', ['onDone']) }));
vi.mock('./components/DestinationsStep', () => ({
  DestinationsStep: views.stub('destinations', ['onDone']),
}));
vi.mock('./components/ScheduleStep', () => ({ ScheduleStep: views.stub('schedule', []) }));
vi.mock('./components/RecoveryView', () => ({
  RecoveryView: views.stub('recovery', ['onStartNew', 'onContinued']),
}));
vi.mock('./components/StartView', () => ({ StartView: views.stub('start', ['onDone']) }));
vi.mock('./components/DoneView', () => ({ DoneView: views.stub('done', ['onSetUpAnother']) }));
vi.mock('./components/ProgressView', () => ({ ProgressView: views.stub('progress', []) }));
const trackEvent = vi.hoisted(() => vi.fn());
vi.mock('../../utils/data-layer', () => ({ trackEvent }));
const step = async (name: string) => {
  await waitFor(() => {
    expect(screen.getByTestId('quickSetupPage')).toHaveAttribute('data-step', name);
  });
};
const KEY = (p: string, u: string) => `owox.quick-setup.v1:${p}:${u}`;
const save = (p: string, state: object) => {
  localStorage.setItem(
    KEY(p, 'u1'),
    JSON.stringify({
      goal: { sourceKind: 'connector', storageId: 's1', destinationKinds: ['google-sheets'] },
      handoffs: {},
      ...state,
    })
  );
};
const otherTabWrites = () => {
  act(() => {
    window.dispatchEvent(new StorageEvent('storage', { key: KEY('p1', 'u1') }));
  });
};
const stored = (p = 'p1') => JSON.parse(localStorage.getItem(KEY(p, 'u1')) ?? '{}');
const http = (status: number) =>
  new AxiosError('x', 'E', undefined, undefined, { status } as never);

describe('QuickSetupPage', () => {
  beforeEach(() => {
    localStorage.clear();
    views.props = {};
    auth.user = { id: 'u1', projectId: 'p1' };
    Object.values(api).forEach(m => m.mockReset());
    api.getDataMart.mockResolvedValue({ status: 'DRAFT', definition: {} });
    api.getRuns.mockResolvedValue({ runs: [] });
    api.listReports.mockResolvedValue([]);
    api.listTriggers.mockResolvedValue([]);
    api.getStorage.mockResolvedValue({ id: 's1', type: 'GOOGLE_BIGQUERY', title: 'Warehouse' });
    api.listStorages.mockResolvedValue([]);
    api.listDestinations.mockResolvedValue([]);
    api.createOwoxStorage.mockResolvedValue({ id: 'owox-new' });
    flags.value = {};
    trackEvent.mockReset();
  });

  const cards = (entity: string) => screen.queryAllByText(entity, { selector: 'h3' });

  it('shows a connector goal as source, storage and destination cards once Goal is done', async () => {
    save('p1', {
      goal: {
        sourceKind: 'connector',
        connectorName: 'FacebookMarketing',
        storageId: 's1',
        destinationKinds: ['google-sheets', 'email'],
      },
      ids: { dataMartId: 'dm1' },
    });
    render(<QuickSetupPage />);
    await step('source');

    expect(await screen.findByText('Warehouse')).toBeInTheDocument();
    expect(screen.getByText('Facebook Ads')).toBeInTheDocument();
    expect(cards('Source')).toHaveLength(1);
    expect(cards('Storage')).toHaveLength(1);
    expect(cards('Destination')).toHaveLength(2);
    expect(screen.getByLabelText('Connect the account and pick the fields in Source')).toBeTruthy();
    expect(screen.getByLabelText('Ready')).toBeTruthy();
    expect(screen.getByLabelText('Sign in with Google in Destinations')).toBeTruthy();
    expect(screen.getByLabelText('Add the recipients in Destinations')).toBeTruthy();
    expect(screen.queryByText('Done')).toBeNull();
  });

  it('marks a missing destination as optional', async () => {
    save('p1', {
      goal: {
        sourceKind: 'connector',
        connectorName: 'FacebookMarketing',
        storageId: 's1',
        destinationKinds: [],
      },
      ids: { dataMartId: 'dm1' },
      sourceCompletedAtMs: 1,
    });
    render(<QuickSetupPage />);

    expect(
      await screen.findByLabelText('Optional: add one to get the data delivered')
    ).toBeTruthy();
    expect(screen.getAllByLabelText('Ready')).toHaveLength(2);
  });

  it('hands the setup to an AI assistant with the choices made so far and its Data Mart', async () => {
    save('p1', {
      goal: {
        sourceKind: 'connector',
        connectorName: 'FacebookMarketing',
        storageId: 's1',
        destinationKinds: ['email'],
      },
      ids: { dataMartId: 'dm1' },
    });
    render(<QuickSetupPage />);
    await step('source');

    await waitFor(() => {
      expect(screen.getByTestId('aiPrompt')).toHaveTextContent(
        'finish the setup of Data Mart dm1 in project p1. Do not create another Data Mart. I have started quick setup: I want to load Facebook Ads data into Storage s1 and use it in Email.'
      );
    });
  });

  it('shows existing data as one source card before its destination', async () => {
    save('p1', {
      goal: { sourceKind: 'table', storageId: 's1', destinationKinds: ['email'] },
      ids: { dataMartId: 'dm1' },
    });
    render(<QuickSetupPage />);
    await step('source');

    expect(await screen.findByText('Warehouse')).toBeInTheDocument();
    expect(cards('Source')).toHaveLength(1);
    expect(cards('Storage')).toHaveLength(0);
    expect(cards('Destination')).toHaveLength(1);
  });

  it('shows the empty destination card for a goal without destinations', async () => {
    save('p1', {
      goal: { sourceKind: 'table', storageId: 's1', destinationKinds: [] },
      ids: { dataMartId: 'dm1' },
    });
    render(<QuickSetupPage />);
    await step('source');

    expect(await screen.findByText('No destination')).toBeInTheDocument();
    expect(cards('Destination')).toHaveLength(1);
  });

  it('does not create OWOX Storage when the setup opens', async () => {
    flags.value = { OWOX_STORAGE_ENABLED: 'true' };
    render(<QuickSetupPage />);
    await step('recovery');
    fireEvent.click(screen.getByRole('button', { name: 'recovery.onContinued' }));
    await step('recovery');

    expect(api.listStorages).not.toHaveBeenCalled();
    expect(api.createOwoxStorage).not.toHaveBeenCalled();
    expect(stored().ids?.storageId).toBeUndefined();
  });

  it('goes past Schedule to Start with the default schedule done, and reopens it from there', async () => {
    save('p1', {
      ids: { dataMartId: 'dm1' },
      sourceCompletedAtMs: 1,
      destinationsCompletedAtMs: 2,
    });
    render(<QuickSetupPage />);
    await step('start');

    const summary = await screen.findByRole('button', { name: /^Change Daily at 09:00/ });
    fireEvent.click(summary);

    await step('schedule');
  });

  it('shows the connector schedule the Data Mart already has instead of the default', async () => {
    api.listTriggers.mockResolvedValue([
      {
        id: 'tX',
        type: 'CONNECTOR_RUN',
        cronExpression: '0 7 * * *',
        timeZone: 'UTC',
        isActive: true,
      },
    ]);
    save('p1', {
      ids: { dataMartId: 'dm1' },
      sourceCompletedAtMs: 1,
      destinationsCompletedAtMs: 2,
    });
    render(<QuickSetupPage />);
    await step('start');

    expect(await screen.findByText('Already set on this Data Mart')).toBeInTheDocument();
    expect(screen.getByText(/07:00/)).toBeInTheDocument();
    expect(screen.queryByText(/09:00/)).not.toBeInTheDocument();
  });

  describe('destinations that need no input', () => {
    const sourceDone = (destinationKinds: string[]) => {
      save('p1', {
        goal: { sourceKind: 'connector', storageId: 's1', destinationKinds },
        ids: { dataMartId: 'dm1', credentialIds: {}, destinationIds: {} },
        sourceCompletedAtMs: 1,
      });
    };
    const teamSheets = {
      id: 'dS',
      title: 'Team Sheets',
      type: 'GOOGLE_SHEETS',
      ownerUsers: [{ userId: 'u1' }],
      reusableCredential: { state: 'ready', definitionId: 'google-sheets-oauth' },
    };

    it('goes past Destinations with the user as the Email recipient, and reopens it', async () => {
      auth.user = { id: 'u1', projectId: 'p1', email: 'me@x.com' };
      sourceDone(['looker-studio', 'excel', 'email']);
      render(<QuickSetupPage />);
      await step('start');

      const email = await screen.findByRole('button', { name: 'Change Email' });
      expect(email).toHaveTextContent('me@x.com');
      expect(stored().destinationsCompletedAtMs).toBeUndefined();
      fireEvent.click(email);

      await step('destinations');
    });

    it('asks for Email when the user has no address', async () => {
      sourceDone(['email']);
      render(<QuickSetupPage />);

      await step('destinations');
    });

    it('chooses no step while the destinations load, then goes past it for a reusable sheet', async () => {
      api.getDestination.mockResolvedValue({ title: 'Team Sheets' });
      let resolve: (value: unknown[]) => void = () => undefined;
      api.listDestinations.mockReturnValue(
        new Promise(r => {
          resolve = r;
        })
      );
      sourceDone(['google-sheets']);
      render(<QuickSetupPage />);

      await waitFor(() => {
        expect(api.listTriggers).toHaveBeenCalled();
      });
      await act(async () => {
        await new Promise(r => setTimeout(r, 20));
      });
      expect(screen.queryByTestId('quickSetupPage')).not.toBeInTheDocument();
      expect(views.props.destinations).toBeUndefined();
      await act(async () => {
        resolve([teamSheets]);
      });

      await step('start');
      expect(await screen.findByRole('button', { name: 'Change Team Sheets' })).toBeInTheDocument();
      expect(api.getDestination).toHaveBeenCalledWith('dS');
    });

    it('asks for Sheets without a credential, and for a Slack channel', async () => {
      sourceDone(['google-sheets']);
      const { unmount } = render(<QuickSetupPage />);
      await step('destinations');
      await waitFor(() => {
        expect(views.props.destinations.destinations).toMatchObject({ listed: [] });
      });
      expect(screen.getByTestId('quickSetupPage')).toHaveAttribute('data-step', 'destinations');
      unmount();

      sourceDone(['looker-studio', 'slack']);
      render(<QuickSetupPage />);
      await step('destinations');
    });

    it('keeps Destinations open when a Google sign-in makes it ready', async () => {
      api.getDestination.mockResolvedValue({ title: 'Google Sheets' });
      sourceDone(['google-sheets']);
      render(<QuickSetupPage />);
      await step('destinations');

      const store = views.props.destinations.store as unknown as {
        recordId: (path: string, id: string) => void;
      };
      act(() => {
        store.recordId('destinationIds.google-sheets', 'dS');
      });

      expect(screen.getByTestId('quickSetupPage')).toHaveAttribute('data-step', 'destinations');
      fireEvent.click(screen.getByRole('button', { name: 'destinations.onDone' }));
      await step('start');
    });

    it('asks for the step when the destinations cannot be listed', async () => {
      api.listDestinations.mockRejectedValue(http(500));
      sourceDone(['google-sheets']);
      render(<QuickSetupPage />);

      await waitFor(() => {
        expect(views.props.destinations.destinations).toHaveProperty('error');
      });
      expect(screen.getByTestId('quickSetupPage')).toHaveAttribute('data-step', 'destinations');
    });

    it('goes past Google Chat with its saved webhook', async () => {
      save('p1', {
        goal: {
          sourceKind: 'connector',
          storageId: 's1',
          destinationKinds: ['google-chat'],
          googleChatMode: 'webhook',
        },
        ids: { dataMartId: 'dm1', credentialIds: { 'google-chat': 'c1' }, destinationIds: {} },
        sourceCompletedAtMs: 1,
      });
      api.getCredential.mockResolvedValue({ id: 'c1' });
      render(<QuickSetupPage />);

      await step('start');
    });
  });

  it('starts over from a link with ?new and drops the parameter', async () => {
    save('p1', {
      goal: { sourceKind: 'table', storageId: 's1', destinationKinds: ['email'] },
      ids: { dataMartId: 'dm1' },
    });
    window.history.replaceState(null, '', '/quick-setup?new');
    try {
      render(<QuickSetupPage />);
      await step('goal');

      expect(stored().goal).toBeUndefined();
      expect(stored().skipRecovery).toBe(true);
      expect(window.location.search).toBe('');
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });

  it('starts a new setup from recovery with skipRecovery and one started event', async () => {
    render(<QuickSetupPage />);
    await step('recovery');

    fireEvent.click(screen.getByRole('button', { name: 'recovery.onStartNew' }));

    await step('goal');
    expect(stored().skipRecovery).toBe(true);
    expect(trackEvent).toHaveBeenCalledTimes(1);
    expect(trackEvent).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'quick_setup', action: 'started' })
    );
  });

  it('routes a continued published Data Mart to destinations without starting', async () => {
    render(<QuickSetupPage />);
    await step('recovery');
    api.getDataMart.mockResolvedValue({ status: 'PUBLISHED', definition: {} });
    save('p1', { ids: { dataMartId: 'dm1' }, adoptedDraft: true, sourceCompletedAtMs: 1 });
    const { onContinued } = views.props.recovery;
    otherTabWrites();

    act(() => {
      onContinued();
    });

    await step('destinations');
  });

  it('opens Goal for a draft continued without a definition', async () => {
    render(<QuickSetupPage />);
    await step('recovery');
    localStorage.setItem(
      KEY('p1', 'u1'),
      JSON.stringify({ handoffs: {}, adoptedDraft: true, ids: { dataMartId: 'dm1' } })
    );

    fireEvent.click(screen.getByRole('button', { name: 'recovery.onContinued' }));

    await step('goal');
  });

  it('moves from progress to done when the load ends', async () => {
    save('p1', { ids: { dataMartId: 'dm1' }, startCompletedAtMs: 2 });
    api.getRuns.mockResolvedValue({ runs: [{ status: 'RUNNING' }] });
    render(<QuickSetupPage />);
    await step('progress');

    act(() => {
      views.props.progress.onTerminal({ status: 'FAILED' });
    });

    await step('done');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'Almost there — fix the load'
    );
  });

  it('shows Start without Change and re-reads the server when Start completes', async () => {
    save('p1', { ids: { dataMartId: 'dm1' }, sourceCompletedAtMs: 1, startPressedAtMs: 2 });
    render(<QuickSetupPage />);
    await step('start');
    expect(screen.queryAllByRole('button', { name: 'Change' })).toHaveLength(0);
    save('p1', {
      goal: { sourceKind: 'sql', storageId: 's1', destinationKinds: [] },
      ids: { dataMartId: 'dm1' },
      startPressedAtMs: 2,
      startCompletedAtMs: 3,
    });
    const { onDone } = views.props.start;
    otherTabWrites();
    api.getDataMart.mockClear();

    act(() => {
      onDone();
    });

    await step('done');
    expect(api.getDataMart).toHaveBeenCalledTimes(1);
  });

  it('shows the reason Start sent the setup back to Source until Source is saved', async () => {
    save('p1', { ids: { dataMartId: 'dm1' }, sourceCompletedAtMs: 1, startPressedAtMs: 2 });
    render(<QuickSetupPage />);
    await step('start');
    const { onDone } = views.props.start;
    save('p1', { ids: { dataMartId: 'dm1' } });
    otherTabWrites();

    act(() => {
      onDone('Account 123 is not accessible');
    });

    await step('source');
    expect(views.props.source.reason).toBe('Account 123 is not accessible');
    fireEvent.click(screen.getByRole('button', { name: 'source.onDone' }));
    await waitFor(() => {
      expect(views.props.source.reason).toBeUndefined();
    });
  });

  it('opens Source on its storage access when Start lost it', async () => {
    save('p1', { ids: { dataMartId: 'dm1' }, sourceCompletedAtMs: 1, startPressedAtMs: 2 });
    render(<QuickSetupPage />);
    await step('start');
    const { onDone } = views.props.start;
    save('p1', { ids: { dataMartId: 'dm1' } });
    otherTabWrites();

    act(() => {
      (onDone as (reason?: string, accessLost?: boolean) => void)(undefined, true);
    });

    await step('source');
    expect(views.props.source.accessLost).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'source.onDone' }));
    await waitFor(() => {
      expect(views.props.source.accessLost).toBe(false);
    });
  });

  it('sets up another from Done', async () => {
    save('p1', {
      goal: { sourceKind: 'sql', storageId: 's1', destinationKinds: [] },
      ids: { dataMartId: 'dm1' },
      startCompletedAtMs: 3,
    });
    render(<QuickSetupPage />);
    await step('done');

    fireEvent.click(screen.getByRole('button', { name: 'done.onSetUpAnother' }));

    await step('goal');
    expect(stored().skipRecovery).toBe(true);
    expect(stored().ids.dataMartId).toBeUndefined();
    expect(stored().goal).toBeUndefined();
  });

  it('drops the pick that opened the first setup when another is set up', async () => {
    save('p1', {
      goal: { sourceKind: 'sql', storageId: 's1', destinationKinds: [] },
      ids: { dataMartId: 'dm1' },
      startCompletedAtMs: 3,
    });
    window.history.replaceState(
      null,
      '',
      '/quick-setup?preset=sql&connector=Shopify&from=connectors_page'
    );
    try {
      render(<QuickSetupPage />);
      await step('done');

      fireEvent.click(screen.getByRole('button', { name: 'done.onSetUpAnother' }));

      await step('goal');
      expect(window.location.search).toBe('');
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });

  it('lists the destinations again for a setup started from Done', async () => {
    const sqlToSheets = { sourceKind: 'sql', storageId: 's1', destinationKinds: ['google-sheets'] };
    save('p1', { goal: sqlToSheets, ids: { dataMartId: 'dm1' }, startCompletedAtMs: 3 });
    render(<QuickSetupPage />);
    await step('done');
    await waitFor(() => {
      expect(api.listDestinations).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByRole('button', { name: 'done.onSetUpAnother' }));
    await step('goal');
    save('p1', { goal: sqlToSheets, ids: {} });
    otherTabWrites();

    await waitFor(() => {
      expect(api.listDestinations).toHaveBeenCalledTimes(2);
    });
  });

  it('tracks a completed step once with the goal', async () => {
    save('p1', { ids: { dataMartId: 'dm1' }, sourceCompletedAtMs: 1 });
    render(<QuickSetupPage />);
    await step('destinations');

    fireEvent.click(screen.getByRole('button', { name: 'destinations.onDone' }));

    await waitFor(() => {
      expect(trackEvent).toHaveBeenCalledTimes(1);
    });
    expect(trackEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'step_completed',
        label: 'destinations',
        context: 'dm1',
        details: JSON.stringify({
          sourceKind: 'connector',
          destinationKinds: ['google-sheets'],
          dataMartId: 'dm1',
          step: 'destinations',
        }),
      })
    );
  });

  it('drops a Data Mart that is gone, keeps the goal and opens the source step', async () => {
    save('p1', { ids: { dataMartId: 'dm1', reportIds: { email: 'r1' }, triggerIds: [] } });
    api.getDataMart.mockRejectedValue(http(404));
    render(<QuickSetupPage />);

    await step('source');
    expect(stored().ids.dataMartId).toBeUndefined();
    expect(stored().goal).toBeDefined();
    expect(api.getReport).not.toHaveBeenCalled();
  });

  it('drops a storage that is gone from the goal and opens the goal step', async () => {
    save('p1', { ids: { storageId: 's1', dataMartId: 'dm1' } });
    api.getStorage.mockRejectedValue(http(404));
    api.getDataMart.mockRejectedValue(http(404));
    render(<QuickSetupPage />);

    await step('goal');
    expect(stored().ids.storageId).toBeUndefined();
    expect(stored().goal.storageId).toBeUndefined();
    expect(stored().goal.sourceKind).toBe('connector');
  });

  it.each([403, 404])('drops a destination id answered with %s', async status => {
    save('p1', {
      ids: { dataMartId: 'dm1', destinationIds: { email: 'd1' } },
      sourceCompletedAtMs: 1,
    });
    api.getDestination.mockRejectedValue(http(status));
    render(<QuickSetupPage />);

    await step('destinations');
    expect(stored().ids.destinationIds).toEqual({});
  });

  it('keeps ids on other errors', async () => {
    save('p1', {
      ids: { dataMartId: 'dm1', destinationIds: { email: 'd1' } },
      sourceCompletedAtMs: 1,
    });
    api.getDestination.mockRejectedValue(http(500));
    api.getDataMart.mockRejectedValue(http(500));
    render(<QuickSetupPage />);

    await step('destinations');
    expect(stored().ids.dataMartId).toBe('dm1');
    expect(stored().ids.destinationIds).toEqual({ email: 'd1' });
  });

  it('opens the goal step for a goal whose storage was never recorded', async () => {
    save('p1', {
      goal: { sourceKind: 'connector', owoxRegion: 'US', destinationKinds: [] },
      ids: {},
    });
    render(<QuickSetupPage />);

    await step('goal');
  });

  it('leaves out Destinations and Schedule for existing data sent to Claude', async () => {
    save('p1', {
      goal: { sourceKind: 'table', storageId: 's1', destinationKinds: ['claude'] },
      ids: { dataMartId: 'dm1' },
      sourceCompletedAtMs: 1,
    });
    render(<QuickSetupPage />);
    await step('start');

    expect(screen.queryByText('Choose where the data goes')).toBeNull();
    expect(screen.queryByText('Keep it up to date')).toBeNull();
    expect(api.listDestinations).not.toHaveBeenCalled();
  });

  it('leaves out Destinations and Schedule and only creates for existing data without destinations', async () => {
    save('p1', {
      goal: { sourceKind: 'table', storageId: 's1', destinationKinds: [] },
      ids: { dataMartId: 'dm1' },
      sourceCompletedAtMs: 1,
    });
    render(<QuickSetupPage />);
    await step('start');

    expect(screen.queryByText('Choose where the data goes')).toBeNull();
    expect(screen.queryByText('Keep it up to date')).toBeNull();
    expect(screen.getByText('start.onDone')).toBeTruthy();
  });

  it('reopens a done source step from its card', async () => {
    save('p1', { ids: { dataMartId: 'dm1' }, sourceCompletedAtMs: 1 });
    render(<QuickSetupPage />);
    await step('destinations');

    fireEvent.click(within(screen.getByTestId('quickSetupSourceSummary')).getByRole('button'));

    await step('source');
  });

  it('opens the goal at the clicked card instead of a Change button', async () => {
    save('p1', { ids: { dataMartId: 'dm1' }, sourceCompletedAtMs: 1 });
    render(<QuickSetupPage />);
    await step('destinations');

    fireEvent.click(await screen.findByRole('button', { name: /^Change destination/ }));

    await step('goal');
    expect(views.props.goal.focus).toMatchObject({ slot: 'destination' });
  });

  it('leaves a reopened goal unchanged with Cancel', async () => {
    save('p1', { ids: { dataMartId: 'dm1' }, sourceCompletedAtMs: 1 });
    render(<QuickSetupPage />);
    await step('destinations');
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();

    fireEvent.click(await screen.findByRole('button', { name: /^Change destination/ }));
    await step('goal');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    await step('destinations');
  });

  it.each([
    [
      'a reopened step',
      () =>
        fireEvent.click(within(screen.getByTestId('quickSetupSourceSummary')).getByRole('button')),
    ],
    ['Goal', () => fireEvent.click(screen.getAllByRole('button', { name: /^Change source/ })[0])],
  ])('follows another tab to Start from %s', async (_, reopen) => {
    save('p1', { ids: { dataMartId: 'dm1' }, sourceCompletedAtMs: 1 });
    render(<QuickSetupPage />);
    await step('destinations');
    reopen();
    await waitFor(() => {
      expect(screen.getByTestId('quickSetupPage').getAttribute('data-step')).not.toBe(
        'destinations'
      );
    });

    save('p1', {
      ids: { dataMartId: 'dm1' },
      sourceCompletedAtMs: 1,
      destinationsCompletedAtMs: 2,
      scheduleCompletedAtMs: 3,
      startPressedAtMs: 4,
    });
    otherTabWrites();

    await step('start');
  });

  it('does not route from the previous project state after a switch', async () => {
    save('p1', { ids: { dataMartId: 'dm1' }, sourceCompletedAtMs: 1 });
    const { rerender } = render(<QuickSetupPage />);
    await step('destinations');
    api.getDataMart.mockClear();

    auth.user = { id: 'u1', projectId: 'p2' };
    rerender(<QuickSetupPage />);

    await step('recovery');
    expect(api.getDataMart).not.toHaveBeenCalled();
    expect(stored('p1').ids.dataMartId).toBe('dm1');
  });
});
