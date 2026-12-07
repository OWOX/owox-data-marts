// @vitest-environment happy-dom
import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { PropsWithChildren, ReactElement } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';
import toast from 'react-hot-toast';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RunItem } from './RunItem';
import { LogViewType } from './types';
import { DataMartRunStatus, DataMartRunTriggerType, DataMartRunType } from '../../../shared';
import type { DataMartRunItem } from '../../model/types/data-mart-run';

const dataMartServiceMock = vi.hoisted(() => ({
  getDataMartRunById: vi.fn(),
}));

vi.mock('../../../shared', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../shared')>();
  return {
    ...actual,
    dataMartService: dataMartServiceMock,
  };
});

vi.mock('../../../../cloud-billing/CreditConsumptionLink', () => ({
  UPGRADE_PLAN_WORDS: 'Upgrade your plan',
  CreditConsumptionText: ({ text, words, source }: Record<string, string>) => (
    <span data-testid='creditLink' data-words={words} data-source={source}>
      {text}
    </span>
  ),
}));

vi.mock('react-hot-toast', () => ({
  default: {
    error: vi.fn(),
  },
}));

const createRun = (overrides: Partial<DataMartRunItem> = {}): DataMartRunItem =>
  ({
    id: 'run-1',
    status: DataMartRunStatus.RUNNING,
    createdAt: new Date('2026-06-04T12:00:00.000Z'),
    logs: [],
    errors: [],
    definitionRun: {} as DataMartRunItem['definitionRun'],
    type: DataMartRunType.CONNECTOR,
    triggerType: DataMartRunTriggerType.MANUAL,
    startedAt: new Date('2026-06-04T12:00:00.000Z'),
    finishedAt: null,
    reportDefinition: null,
    reportId: null,
    insightDefinition: null,
    insightId: null,
    insightTemplateDefinition: null,
    insightTemplateId: null,
    aiAssistantDefinition: null,
    createdByUser: null,
    additionalParams: null,
    qualitySummary: null,
    ...overrides,
  }) as DataMartRunItem;

interface DataMartRef {
  id: string;
  title: string;
  href: string;
}

const renderRunItem = (
  run: DataMartRunItem,
  isExpanded = false,
  cancelDataMartRun = vi.fn().mockResolvedValue(undefined),
  dataMartId: string | undefined = 'dm-1',
  dataMartRef?: DataMartRef,
  searchTerm = ''
) => {
  const onToggle = vi.fn();

  renderWithProviders(
    <RunItem
      run={run}
      isExpanded={isExpanded}
      onToggle={onToggle}
      logViewType={LogViewType.STRUCTURED}
      setLogViewType={vi.fn()}
      searchTerm={searchTerm}
      setSearchTerm={vi.fn()}
      cancelDataMartRun={cancelDataMartRun}
      dataMartId={dataMartId}
      dataMartConnectorInfo={null}
      dataMartRef={dataMartRef}
    />
  );

  return { onToggle, cancelDataMartRun };
};

const createReportRun = (dataMartRef?: DataMartRef): DataMartRunItem =>
  createRun({
    type: DataMartRunType.EMAIL,
    triggerType: DataMartRunTriggerType.SCHEDULED,
    createdAt: buildRunTimestamp(),
    startedAt: buildRunTimestamp(),
    definitionRun: {
      sqlQuery: 'select 1',
    } as DataMartRunItem['definitionRun'],
    reportDefinition: {
      title: 'Campaigns Campaigns Campaigns Campaigns Campaigns Campaigns',
      destination: {
        id: 'destination-1',
        title: 'Looker Studio',
        type: 'LOOKER_STUDIO',
      },
      destinationConfig: {
        type: 'looker-studio-config',
        cacheLifetime: 3600,
      },
    },
    reportId: 'report-1',
    createdByUser: dataMartRef
      ? {
          userId: '320',
          fullName: 'Oleksandr Kalnyk',
          email: 'a.kalnik@owox.com',
          avatar: null,
        }
      : null,
  });

function buildRunTimestamp(): Date {
  // Keep the expected local display stable across developer and CI time zones.
  return new Date(2026, 5, 7, 18, 35, 0);
}

describe('RunItem', () => {
  const creditsError = JSON.stringify({
    type: 'error',
    at: '2026-06-04T12:01:00.000Z',
    error:
      'You’ve reached the credit limit for this OWOX Data Marts project. Upgrade your plan to get more credits.',
  });

  it('links "Upgrade your plan" in the error of an expanded restricted run', () => {
    renderRunItem(
      createRun({
        status: DataMartRunStatus.RESTRICTED,
        finishedAt: new Date('2026-06-04T12:01:00.000Z'),
        errors: [creditsError],
      }),
      true
    );

    const message = within(screen.getByTestId('runLogView')).getByTestId('creditLink');
    expect(message).toHaveTextContent(/Upgrade your plan to get more credits\./);
    expect(message).toHaveAttribute('data-source', 'run_history');
  });

  it('does not link the words for a failed run', () => {
    renderRunItem(createRun({ status: DataMartRunStatus.FAILED, errors: [creditsError] }), true);

    expect(screen.getByText(/Upgrade your plan/)).toBeInTheDocument();
    expect(screen.queryByTestId('creditLink')).not.toBeInTheDocument();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    dataMartServiceMock.getDataMartRunById.mockResolvedValue(
      buildGenericQualityRunDetail('run-1', 'Expanded run finding')
    );
  });

  it('requires confirmation before cancelling a running connector run', async () => {
    const { cancelDataMartRun, onToggle } = renderRunItem(createRun(), true);
    const cancelButton = screen.getByRole('button', { name: 'Cancel run' });

    expect(cancelButton).toHaveClass('cursor-pointer');
    expect(cancelButton).toHaveClass('bg-destructive');

    fireEvent.click(cancelButton);

    expect(cancelDataMartRun).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText('Cancel run?')).toBeInTheDocument();
    expect(screen.getByText(/may result in incomplete data/i)).toBeInTheDocument();

    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel run' }));

    await waitFor(() => {
      expect(cancelDataMartRun).toHaveBeenCalledWith('dm-1', 'run-1');
    });
    expect(onToggle).not.toHaveBeenCalled();
  });

  it('keeps confirmation open and shows an error when cancellation fails', async () => {
    const cancelDataMartRun = vi.fn().mockRejectedValue({
      response: {
        data: {
          message: 'Cannot cancel data mart run in SUCCESS status',
        },
      },
    });
    renderRunItem(createRun(), true, cancelDataMartRun);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel run' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel run' }));

    await waitFor(() => {
      expect(cancelDataMartRun).toHaveBeenCalledWith('dm-1', 'run-1');
    });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(toast.error).toHaveBeenCalledWith('Cannot cancel data mart run in SUCCESS status');
  });

  it('disables the dialog confirmation while cancellation is in progress', async () => {
    const cancelDataMartRun = vi.fn(
      () =>
        new Promise<void>(() => {
          // Keep request pending to inspect the in-flight UI state.
        })
    );
    renderRunItem(createRun(), true, cancelDataMartRun);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel run' }));
    const dialog = screen.getByRole('dialog');
    const confirmButton = within(dialog).getByRole('button', { name: 'Cancel run' });
    fireEvent.click(confirmButton);

    await waitFor(() => {
      expect(confirmButton).toBeDisabled();
    });
    expect(cancelDataMartRun).toHaveBeenCalledTimes(1);
  });

  it('shows the expanded controls cancel button for a pending standard report run', () => {
    renderRunItem(
      createRun({
        type: DataMartRunType.GOOGLE_SHEETS_EXPORT,
        status: DataMartRunStatus.PENDING,
        reportId: 'report-1',
      }),
      true
    );

    expect(screen.getByRole('button', { name: 'Cancel run' })).toBeInTheDocument();
  });

  it('uses Data Quality-specific cancellation copy for an active quality run', () => {
    renderRunItem(
      createRun({
        type: DataMartRunType.DATA_QUALITY,
        status: DataMartRunStatus.RUNNING,
        qualitySummary: {
          ...createQualityRun().qualitySummary!,
          state: 'RUNNING',
        },
      }),
      true
    );

    fireEvent.click(screen.getByRole('button', { name: 'Cancel run' }));

    expect(
      screen.getByText(
        'This stops the Data Quality run between checks. Results already completed will remain available.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/may result in incomplete data/i)).not.toBeInTheDocument();
  });

  it('does not show a cancel button when data mart id is unavailable', () => {
    renderWithProviders(
      <RunItem
        run={createRun()}
        isExpanded={true}
        onToggle={vi.fn()}
        logViewType={LogViewType.STRUCTURED}
        setLogViewType={vi.fn()}
        searchTerm=''
        setSearchTerm={vi.fn()}
        cancelDataMartRun={vi.fn()}
        dataMartConnectorInfo={null}
      />
    );

    expect(screen.queryByRole('button', { name: 'Cancel run' })).not.toBeInTheDocument();
  });

  it('does not show a cancel button in the collapsed row', () => {
    renderRunItem(createRun());

    expect(screen.queryByRole('button', { name: 'Cancel run' })).not.toBeInTheDocument();
  });

  it('does not show a cancel button for Looker Studio or HTTP Data runs', () => {
    const { rerender } = renderWithProviders(
      <RunItem
        run={createRun({ type: DataMartRunType.LOOKER_STUDIO })}
        isExpanded={true}
        onToggle={vi.fn()}
        logViewType={LogViewType.STRUCTURED}
        setLogViewType={vi.fn()}
        searchTerm=''
        setSearchTerm={vi.fn()}
        cancelDataMartRun={vi.fn()}
        dataMartId='dm-1'
        dataMartConnectorInfo={null}
      />
    );

    expect(screen.queryByRole('button', { name: /cancel/i })).not.toBeInTheDocument();

    rerender(
      <RunItem
        run={createRun({ type: DataMartRunType.HTTP_DATA })}
        isExpanded={true}
        onToggle={vi.fn()}
        logViewType={LogViewType.STRUCTURED}
        setLogViewType={vi.fn()}
        searchTerm=''
        setSearchTerm={vi.fn()}
        cancelDataMartRun={vi.fn()}
        dataMartId='dm-1'
        dataMartConnectorInfo={null}
      />
    );

    expect(screen.queryByRole('button', { name: /cancel/i })).not.toBeInTheDocument();
  });

  it('keeps the Data Mart tab row on one line when no Data Mart reference is shown', () => {
    renderRunItem(createReportRun());

    expect(screen.queryByRole('link', { name: 'Campaigns' })).not.toBeInTheDocument();

    const startedAt = screen.getByText('2026-06-07 18:35:00');
    const summary = screen.getByText('Scheduled report run');
    expect(startedAt).toHaveClass('shrink-0', 'whitespace-nowrap');
    expect(startedAt.closest('.flex-wrap')).toBeNull();
    expect(summary.closest('.flex-wrap')).toBeNull();
  });

  it('uses the wrapped two-line layout when a project-wide Data Mart reference is shown', () => {
    const dataMartRef = {
      id: 'dm-1',
      title: 'Campaigns',
      href: '/ui/project-1/data-marts/dm-1/run-history',
    };

    renderRunItem(createReportRun(dataMartRef), false, undefined, 'dm-1', dataMartRef);

    expect(screen.getByRole('link', { name: 'Campaigns' })).toHaveAttribute(
      'href',
      '/ui/project-1/data-marts/dm-1/run-history'
    );
    expect(screen.getByText('2026-06-07 18:35:00').closest('.flex-wrap')).not.toBeNull();
  });

  it('shows the lightweight Quality summary without requesting full details while collapsed', () => {
    renderRunItem(createQualityRun(), false);

    expect(screen.getByText('1 finding')).toBeInTheDocument();
    expect(screen.getByText('Issues found')).toBeInTheDocument();
    expect(screen.queryByTestId('data-quality-run-details')).not.toBeInTheDocument();
    expect(dataMartServiceMock.getDataMartRunById).not.toHaveBeenCalled();
  });

  it('requests the exact Quality run through generic detail only when expanded', async () => {
    renderRunItem(createQualityRun(), true);

    expect(await screen.findByTestId('quality-result-result-run-1')).toBeInTheDocument();
    expect(dataMartServiceMock.getDataMartRunById).toHaveBeenCalledTimes(1);
    expect(dataMartServiceMock.getDataMartRunById).toHaveBeenCalledWith(
      'dm-1',
      'run-1',
      expect.objectContaining({ signal: expect.anything() })
    );
    expect(screen.queryByText('Structured')).not.toBeInTheDocument();
  });

  it('keeps generic infrastructure diagnostics reachable for a failed Quality run', async () => {
    renderRunItem(
      createRun({
        ...createQualityRun(),
        status: DataMartRunStatus.FAILED,
        errors: ['Data Quality execution failed before every check completed'],
      }),
      true
    );

    expect(await screen.findByText('Run diagnostics')).toBeInTheDocument();
    expect(
      screen.getByText('Data Quality execution failed before every check completed')
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download diagnostics JSON' })).toBeInTheDocument();
  });

  it('does not hide Quality diagnostics behind the shared log search', async () => {
    renderRunItem(
      createRun({
        ...createQualityRun(),
        status: DataMartRunStatus.FAILED,
        errors: ['Data Quality execution failed before every check completed'],
      }),
      true,
      undefined,
      'dm-1',
      undefined,
      'nonmatching connector log search'
    );

    expect(await screen.findByText('Run diagnostics')).toBeInTheDocument();
    expect(
      screen.getByText('Data Quality execution failed before every check completed')
    ).toBeInTheDocument();
  });

  it('uses the same exact Quality detail in project-wide history context', async () => {
    const dataMartRef = {
      id: 'dm-1',
      title: 'Campaigns',
      href: '/ui/project-1/data-marts/dm-1/run-history',
    };

    renderRunItem(createQualityRun(), true, undefined, dataMartRef.id, dataMartRef);

    expect(await screen.findByTestId('quality-result-result-run-1')).toBeInTheDocument();
    expect(dataMartServiceMock.getDataMartRunById).toHaveBeenCalledWith(
      'dm-1',
      'run-1',
      expect.objectContaining({ signal: expect.anything() })
    );
  });

  describe('category filter chips', () => {
    const at = '2026-06-04T12:00:00.000Z';
    const runWithLogs = () =>
      createRun({
        status: DataMartRunStatus.SUCCESS,
        logs: [
          JSON.stringify({ type: 'log', at, eventType: 'LOG', message: 'hello world' }),
          JSON.stringify({ type: 'log', at, eventType: 'TRACE', message: '[TRACE] http.request' }),
        ],
        errors: [JSON.stringify({ type: 'error', at, error: 'boom failure' })],
      });

    it('renders one chip per present category with counts and shows all rows by default', () => {
      renderRunItem(runWithLogs(), true);

      expect(screen.getByRole('button', { name: /Log 1/i })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Trace 1/i })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Error 1/i })).toBeInTheDocument();

      expect(screen.getByText('hello world')).toBeInTheDocument();
      expect(screen.getByText('[TRACE] http.request')).toBeInTheDocument();
      expect(screen.getByText('boom failure')).toBeInTheDocument();
    });

    it('hides a category’s rows when its chip is toggled off', () => {
      renderRunItem(runWithLogs(), true);

      fireEvent.click(screen.getByRole('button', { name: /Trace 1/i }));

      expect(screen.queryByText('[TRACE] http.request')).not.toBeInTheDocument();
      expect(screen.getByText('hello world')).toBeInTheDocument();
      expect(screen.getByText('boom failure')).toBeInTheDocument();
    });
  });

  it('renders logs newest-first by default', () => {
    renderRunItem(
      createRun({
        status: DataMartRunStatus.SUCCESS,
        logs: [
          JSON.stringify({
            type: 'log',
            at: '2026-06-04T12:00:00.000Z',
            eventType: 'LOG',
            message: 'older line',
          }),
          JSON.stringify({
            type: 'log',
            at: '2026-06-04T12:05:00.000Z',
            eventType: 'LOG',
            message: 'newer line',
          }),
        ],
      }),
      true
    );
    const older = screen.getByText('older line');
    const newer = screen.getByText('newer line');
    // newest-first: 'newer line' comes BEFORE 'older line' in DOM order
    expect(newer.compareDocumentPosition(older) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('renders the load-status strip after the log controls', () => {
    const at = '2026-06-04T12:00:00.000Z';
    renderRunItem(
      createRun({
        status: DataMartRunStatus.SUCCESS,
        logs: [
          JSON.stringify({
            type: 'log',
            at,
            eventType: 'ANALYTICS',
            metric: 'rows_written',
            value: 250,
            tags: { node: 'coins' },
            message: '[ANALYTICS] rows_written=250',
          }),
        ],
      }),
      true
    );
    const strip = screen.getByTestId('load-status-strip');
    const search = screen.getByPlaceholderText('Search logs...');
    // strip must come AFTER the controls' search box in DOM order
    expect(search.compareDocumentPosition(strip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

function createQualityRun(): DataMartRunItem {
  return createRun({
    type: DataMartRunType.DATA_QUALITY,
    status: DataMartRunStatus.SUCCESS,
    finishedAt: new Date('2026-06-04T12:01:00.000Z'),
    qualitySummary: {
      state: 'ISSUES',
      enabledChecks: 2,
      totalChecks: 2,
      passedChecks: 1,
      failedChecks: 1,
      notApplicableChecks: 0,
      errorChecks: 0,
      noticeFindings: 0,
      warningFindings: 1,
      errorFindings: 0,
      violationCount: 3,
      highestSeverity: 'warning',
      dataMartRunId: 'run-1',
      lastRunAt: '2026-06-04T12:01:00.000Z',
    },
  });
}

function renderWithProviders(ui: ReactElement) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const Wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/ui/project-1/data-marts/dm-1/run-history']}>
        <Routes>
          <Route path='/ui/:projectId/*' element={children} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );

  return render(ui, { wrapper: Wrapper });
}

function buildGenericQualityRunDetail(runId: string, description: string) {
  return {
    id: runId,
    type: DataMartRunType.DATA_QUALITY,
    createdAt: '2026-06-04T12:00:00.000Z',
    startedAt: '2026-06-04T12:00:00.000Z',
    finishedAt: '2026-06-04T12:01:00.000Z',
    dataQuality: {
      snapshot: {
        config: { rules: [] },
        schema: { fields: [] },
        relationships: [],
        definitionType: 'SQL',
      },
      summary: {
        state: 'ISSUES',
        enabledChecks: 1,
        totalChecks: 1,
        passedChecks: 0,
        failedChecks: 1,
        notApplicableChecks: 0,
        errorChecks: 0,
        noticeFindings: 0,
        warningFindings: 1,
        errorFindings: 0,
        violationCount: 1,
        highestSeverity: 'warning',
      },
      results: [
        {
          id: `result-${runId}`,
          ruleKey: 'negative_values:field:["amount"]',
          category: 'negative_values',
          scope: { type: 'FIELD', fieldPath: ['amount'] },
          severity: 'warning',
          status: 'FAILED',
          violationCount: 1,
          description,
          examples: [],
          sql: null,
          error: null,
          redacted: false,
          createdAt: '2026-06-04T12:01:00.000Z',
        },
      ],
    },
  };
}
