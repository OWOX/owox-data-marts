// @vitest-environment happy-dom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useOutletContext } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DataMartDetails } from './DataMartDetails';

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  showPromo: vi.fn(),
  dismissAllPromos: vi.fn(),
  registerSchemaGuard: vi.fn(),
  hasActiveRuns: false,
  qualitySummary: null as null | { state: string },
  mcpServerUrl: undefined as string | undefined,
  canEdit: true,
  dataMartId: 'data-mart-1',
  statusCode: 'PUBLISHED',
  dataMartLoaded: true,
  trackEvent: vi.fn(),
  actualizeSchema: vi.fn(),
  definitionType: 'SQL',
  runs: [] as { id: string; type: string; status: string }[],
  triggers: [] as { type: string }[],
}));

vi.mock('../../../../utils/data-layer', () => ({ trackEvent: mocks.trackEvent }));

vi.mock('../../../../app/store/hooks', () => ({
  useFlags: () => ({ flags: {} }),
}));

vi.mock('../../../../shared/hooks', () => ({
  useProjectRoute: () => ({ navigate: mocks.navigate }),
}));

vi.mock('../../../idp', () => ({
  useAuth: () => ({ user: { projectId: 'project-1', mcpServerUrl: mocks.mcpServerUrl } }),
  useRole: () => ({ canEdit: mocks.canEdit }),
}));

vi.mock('../hooks/useDataMartNextStepPromo', () => ({
  PromoStep: { SCHEDULE_DATA: 'SCHEDULE_DATA', USE_DATA: 'USE_DATA', SETUP_DATA: 'SETUP_DATA' },
  isPromoShownOnce: () => false,
  useDataMartNextStepPromo: () => ({
    showPromo: mocks.showPromo,
    dismissAllPromos: mocks.dismissAllPromos,
  }),
}));

vi.mock('../../scheduled-triggers/services', () => ({
  scheduledTriggerService: { getScheduledTriggers: () => Promise.resolve(mocks.triggers) },
}));

vi.mock('../../data-quality/model/use-data-quality-workspace', () => ({
  useDataQualitySummary: () => ({ data: mocks.qualitySummary }),
}));

vi.mock('../../shared/hooks/useSchemaActualizeTrigger', () => ({
  useSchemaActualizeTrigger: () => ({ run: mocks.actualizeSchema, isLoading: false }),
}));

vi.mock('../model', () => ({
  useAiHelper: () => ({ generateTitle: vi.fn(), pendingScope: null }),
  useAiHelperAvailability: () => ({ enabled: false }),
  useRefreshDataMartAfterConnectorRun: vi.fn(),
  useSchemaUnsavedGuard: () => ({
    registerSchemaGuard: mocks.registerSchemaGuard,
    runGuarded: vi.fn(),
    dialog: {
      open: false,
      intent: 'navigation',
      isSaving: false,
      onSaveAndContinue: vi.fn(),
      onDiscardAndContinue: vi.fn(),
      onCancel: vi.fn(),
    },
  }),
  useDataMart: () => ({
    dataMart: !mocks.dataMartLoaded
      ? null
      : {
          id: mocks.dataMartId,
          title: 'Orders',
          canPublish: false,
          canActualizeSchema: false,
          status: { code: mocks.statusCode, displayName: 'Published', description: '' },
          definition: null,
          definitionType: mocks.definitionType,
          validationErrors: [],
          storage: { id: 'storage-1', type: 'GOOGLE_BIGQUERY' },
        },
    deleteDataMart: vi.fn(),
    updateDataMartTitle: vi.fn(),
    updateDataMartDescription: vi.fn(),
    updateDataMartOwners: vi.fn(),
    updateDataMartDefinition: vi.fn(),
    actualizeDataMartSchema: vi.fn(),
    updateDataMartSchema: vi.fn(),
    publishDataMart: vi.fn(),
    runDataMart: vi.fn(),
    cancelDataMartRun: vi.fn(),
    getDataMartRuns: vi.fn(),
    loadMoreDataMartRuns: vi.fn(),
    isLoading: false,
    isLoadingMoreRuns: false,
    hasMoreRunsToLoad: false,
    hasActiveRuns: mocks.hasActiveRuns,
    error: null,
    getErrorMessage: vi.fn(),
    runs: mocks.runs,
    getDataMart: vi.fn(),
    isManualRunTriggered: false,
    manualRunId: null,
    resetManualRunTriggered: vi.fn(),
  }),
}));

vi.mock('../../../../shared/components/InlineEditTitle/InlineEditTitle.tsx', () => ({
  InlineEditTitle: ({ title }: { title: string }) => <h1>{title}</h1>,
}));

vi.mock('../../../connectors/edit/components/ConnectorRunSheet/ConnectorRunView.tsx', () => ({
  ConnectorRunView: () => null,
}));

vi.mock('./SchemaUnsavedChangesDialog', () => ({
  SchemaUnsavedChangesDialog: () => null,
}));

describe('DataMartDetails navigation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.hasActiveRuns = false;
    mocks.qualitySummary = null;
    mocks.mcpServerUrl = undefined;
    mocks.statusCode = 'PUBLISHED';
    mocks.dataMartLoaded = true;
    mocks.dataMartId = 'data-mart-1';
    mocks.definitionType = 'SQL';
    mocks.runs = [];
  });

  it('labels the quality route as Data Quality', () => {
    renderDetails();

    expect(screen.getByRole('link', { name: 'Data Quality' })).toHaveAttribute('href', '/quality');
  });

  it.each(['QUEUED', 'RUNNING'])(
    'shows Data Quality activity while the latest run is %s',
    state => {
      mocks.qualitySummary = { state };

      renderDetails();

      expect(screen.getByRole('status')).toHaveTextContent('Checking data quality');
      expect(screen.getByRole('button', { name: 'View runs' })).toBeVisible();
    }
  );

  it('preserves the data-update activity label', () => {
    mocks.hasActiveRuns = true;

    renderDetails();

    expect(screen.getByRole('status')).toHaveTextContent('Updating data');
  });

  it('uses combined copy when data and Data Quality runs are active together', () => {
    mocks.hasActiveRuns = true;
    mocks.qualitySummary = { state: 'RUNNING' };

    renderDetails();

    expect(screen.getByRole('status')).toHaveTextContent('Runs in progress');
  });

  it('does not show run activity for a terminal Data Quality run', () => {
    mocks.qualitySummary = { state: 'PASSED' };

    renderDetails();

    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'View runs' })).not.toBeInTheDocument();
  });

  it('opens Data Mart Run History from Data Quality activity', () => {
    mocks.qualitySummary = { state: 'RUNNING' };

    renderDetails();
    screen.getByRole('button', { name: 'View runs' }).click();

    expect(mocks.navigate).toHaveBeenCalledWith('/data-marts/data-mart-1/run-history');
  });
});

describe('DataMartDetails setup promo', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.hasActiveRuns = false;
    mocks.qualitySummary = null;
    mocks.mcpServerUrl = 'https://mcp.example.com';
    mocks.canEdit = true;
    mocks.statusCode = 'DRAFT';
    mocks.dataMartLoaded = true;
    mocks.dataMartId = 'data-mart-1';
  });

  const setupCalls = () => mocks.showPromo.mock.calls.filter(([arg]) => arg.step === 'SETUP_DATA');

  it('shows the setup promo for the freshly created draft and consumes only its marker', async () => {
    renderDetails({ createdDataMartId: 'data-mart-1', other: 'keep' });

    expect(mocks.showPromo).toHaveBeenCalledExactlyOnceWith({
      step: 'SETUP_DATA',
      projectId: 'project-1',
      dataMartId: 'data-mart-1',
    });
    await waitFor(() => {
      expect(screen.getByTestId('location')).toHaveTextContent('"state":{"other":"keep"}');
    });
    expect(screen.getByTestId('location')).not.toHaveTextContent('createdDataMartId');
    expect(screen.getByTestId('location')).toHaveTextContent('"hash":"#setup"');
  });

  it.each(['?preset=sql', '?preset=blank', '?preset=SQL'])(
    'shows the setup toast when the preset opens no modal: %s',
    async search => {
      renderDetails({ createdDataMartId: 'data-mart-1' }, search);

      await waitFor(() => {
        expect(screen.getByTestId('location')).not.toHaveTextContent('createdDataMartId');
      });
      expect(setupCalls()).toHaveLength(1);
    }
  );

  it.each([
    '?preset=connector&connectorName=GoogleSheets',
    '?connectorName=GoogleSheets',
    '?preset=facebook',
    '?preset=connector',
    '?preset=Table',
  ])('skips the setup toast while a modal opens by itself: %s', async search => {
    renderDetails({ createdDataMartId: 'data-mart-1' }, search);

    await waitFor(() => {
      expect(screen.getByTestId('location')).not.toHaveTextContent('createdDataMartId');
    });
    expect(setupCalls()).toHaveLength(0);
    expect(screen.getByTestId('location')).toHaveTextContent(`"search":"${search}"`);
  });

  it('dismisses the promos when it moves to another Data Mart in place', () => {
    const view = renderDetails();
    mocks.dismissAllPromos.mockClear();
    mocks.dataMartId = 'data-mart-2';

    view.rerender(detailsTree(undefined, '', 'data-mart-2'));

    expect(mocks.dismissAllPromos).toHaveBeenCalledOnce();
  });

  it.each([undefined, { createdDataMartId: 'another-mart' }, { other: 'keep' }])(
    'does not show the setup promo on an ordinary or unrelated entry: %j',
    state => {
      renderDetails(state);

      expect(setupCalls()).toHaveLength(0);
    }
  );

  it('does not show the setup promo without an MCP server', () => {
    mocks.mcpServerUrl = undefined;

    renderDetails({ createdDataMartId: 'data-mart-1' });

    expect(setupCalls()).toHaveLength(0);
  });

  it('does not show the setup promo to a viewer', () => {
    mocks.canEdit = false;

    renderDetails({ createdDataMartId: 'data-mart-1' });

    expect(setupCalls()).toHaveLength(0);
  });

  it('waits for the created draft to load before consuming the marker', async () => {
    mocks.dataMartLoaded = false;
    const view = renderDetails({ createdDataMartId: 'data-mart-1' });
    expect(mocks.showPromo).not.toHaveBeenCalled();
    expect(screen.getByTestId('location')).toHaveTextContent('createdDataMartId');

    mocks.dataMartLoaded = true;
    view.rerender(detailsTree({ createdDataMartId: 'data-mart-1' }));
    await waitFor(() => {
      expect(setupCalls()).toHaveLength(1);
    });
  });

  it('keeps the publication promo when a creation marker is stale on a published Data Mart', () => {
    mocks.statusCode = 'PUBLISHED';

    renderDetails({ createdDataMartId: 'data-mart-1' });

    expect(setupCalls()).toHaveLength(0);
    expect(mocks.showPromo).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ step: 'USE_DATA', showOnce: true })
    );
  });
});

describe('DataMartDetails AI assistant button', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.hasActiveRuns = false;
    mocks.qualitySummary = null;
    mocks.mcpServerUrl = 'https://mcp.example.com';
    mocks.canEdit = true;
    mocks.statusCode = 'DRAFT';
    mocks.dataMartLoaded = true;
    mocks.dataMartId = 'data-mart-1';
  });

  const shownPlacements = () =>
    mocks.trackEvent.mock.calls
      .map(([payload]) => payload)
      .filter(payload => payload.event === 'mcp_promo_shown')
      .map(payload => payload.label);

  it('shows the button to an editor with an MCP server', () => {
    renderDetails();

    expect(screen.getByRole('button', { name: 'AI assistant' })).toBeInTheDocument();
  });

  it('hides the button without an MCP server', () => {
    mocks.mcpServerUrl = undefined;

    renderDetails();

    expect(screen.queryByRole('button', { name: 'AI assistant' })).not.toBeInTheDocument();
  });

  it('hides the button from a viewer', () => {
    mocks.canEdit = false;

    renderDetails();

    expect(screen.queryByRole('button', { name: 'AI assistant' })).not.toBeInTheDocument();
  });

  it.each([
    [
      'DRAFT',
      'Set it up with your AI assistant',
      'help me finish the setup of Data Mart data-mart-1 in project project-1.',
    ],
    [
      'PUBLISHED',
      'Maintain it with your AI assistant',
      'help me maintain Data Mart data-mart-1 in project project-1.',
    ],
  ])('opens the dialog of a %s Data Mart with its title and prompt', (statusCode, title, task) => {
    mocks.statusCode = statusCode;

    renderDetails();
    fireEvent.click(screen.getByRole('button', { name: 'AI assistant' }));

    expect(screen.getByRole('dialog', { name: title })).toHaveTextContent(task);
  });

  it('sends shown once with the header placement and again after a publish', () => {
    const view = renderDetails();
    view.rerender(detailsTree());

    expect(shownPlacements()).toEqual(['data_mart_header']);

    mocks.statusCode = 'PUBLISHED';
    view.rerender(detailsTree());

    expect(shownPlacements()).toEqual(['data_mart_header', 'data_mart_header_maintain']);
  });

  it('sends shown again for another Data Mart that opens in place', () => {
    const view = renderDetails();
    mocks.dataMartId = 'data-mart-2';

    view.rerender(detailsTree(undefined, '', 'data-mart-2'));

    expect(shownPlacements()).toEqual(['data_mart_header', 'data_mart_header']);
  });
});

describe('DataMartDetails schema refresh', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.statusCode = 'PUBLISHED';
    mocks.dataMartLoaded = true;
    mocks.dataMartId = 'data-mart-1';
    mocks.definitionType = 'CONNECTOR';
    mocks.runs = [];
  });

  it('refreshes the schema of a connector Data Mart after a successful run', async () => {
    mocks.runs = [{ id: 'run-1', type: 'CONNECTOR', status: 'SUCCESS' }];
    renderWithSchemaRefreshProbe();

    fireEvent.click(screen.getByRole('button', { name: 'Refresh schema' }));

    await waitFor(() => {
      expect(mocks.actualizeSchema).toHaveBeenCalledTimes(1);
    });
  });

  it('does not refresh the schema of a connector Data Mart without a successful run', async () => {
    mocks.runs = [{ id: 'run-1', type: 'CONNECTOR', status: 'FAILED' }];
    renderWithSchemaRefreshProbe();

    fireEvent.click(screen.getByRole('button', { name: 'Refresh schema' }));

    await Promise.resolve();
    expect(mocks.actualizeSchema).not.toHaveBeenCalled();
  });

  it('keeps an automatic schema refresh blocked without connected fields', async () => {
    mocks.runs = [{ id: 'run-1', type: 'CONNECTOR', status: 'SUCCESS' }];
    renderWithSchemaRefreshProbe();

    fireEvent.click(screen.getByRole('button', { name: 'Refresh schema automatically' }));

    await Promise.resolve();
    expect(mocks.actualizeSchema).not.toHaveBeenCalled();
  });
});

function SchemaRefreshProbe() {
  const { runSchemaActualization } = useOutletContext<{
    runSchemaActualization: (options?: { manual?: boolean }) => Promise<void>;
  }>();
  return (
    <>
      <button type='button' onClick={() => void runSchemaActualization({ manual: true })}>
        Refresh schema
      </button>
      <button type='button' onClick={() => void runSchemaActualization()}>
        Refresh schema automatically
      </button>
    </>
  );
}

function renderWithSchemaRefreshProbe() {
  return render(
    <MemoryRouter initialEntries={['/data-marts/data-mart-1/data-setup']}>
      <Routes>
        <Route path='/data-marts/:id' element={<DataMartDetails id='data-mart-1' />}>
          <Route path='data-setup' element={<SchemaRefreshProbe />} />
        </Route>
      </Routes>
    </MemoryRouter>
  );
}

function LocationProbe() {
  const location = useLocation();
  return <div data-testid='location'>{JSON.stringify(location)}</div>;
}

function detailsTree(state?: Record<string, unknown>, search = '', id = 'data-mart-1') {
  return (
    <MemoryRouter
      initialEntries={[
        {
          pathname: '/data-marts/data-mart-1/data-setup',
          search,
          hash: '#setup',
          state,
        },
      ]}
    >
      <DataMartDetails id={id} />
      <LocationProbe />
    </MemoryRouter>
  );
}

function renderDetails(state?: Record<string, unknown>, search = '') {
  return render(detailsTree(state, search));
}

describe('DataMartDetails schedule promo', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.statusCode = 'PUBLISHED';
    mocks.dataMartLoaded = true;
    mocks.dataMartId = 'data-mart-1';
    mocks.definitionType = 'CONNECTOR';
    mocks.runs = [];
    mocks.triggers = [];
  });

  it('offers to schedule a published connector Data Mart without a schedule', async () => {
    mocks.triggers = [{ type: 'REPORT_RUN' }];
    renderDetails();

    await waitFor(() => {
      expect(mocks.showPromo).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ step: 'SCHEDULE_DATA', alreadyDone: false })
      );
    });
  });

  it('skips the schedule promo when the connector setup already scheduled the imports', async () => {
    mocks.triggers = [{ type: 'CONNECTOR_RUN' }];
    renderDetails();

    await waitFor(() => {
      expect(mocks.showPromo).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ step: 'SCHEDULE_DATA', alreadyDone: true })
      );
    });
  });

  it('shows no promo once the user has left before the schedules loaded', async () => {
    const { unmount } = renderDetails();
    unmount();

    await act(async () => {
      await Promise.resolve();
    });

    expect(mocks.showPromo).not.toHaveBeenCalled();
  });
});
