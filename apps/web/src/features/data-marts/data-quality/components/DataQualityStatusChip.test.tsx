import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { formatDateShort } from '../../../../utils/date-formatters';
import type {
  DataQualityCompactSummary,
  DataQualityConfigResponse,
  DataQualityRunEligibility,
  DataQualitySummaryState,
} from '../model/types';
import { dataQualityQueryKeys } from '../model/use-data-quality-workspace';
import { DataQualityStatusChip } from './DataQualityStatusChip';

const mocks = vi.hoisted(() => ({
  getConfig: vi.fn(),
  getSummaries: vi.fn(),
  startRun: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('../api/data-quality.service', () => ({
  dataQualityService: {
    getConfig: mocks.getConfig,
    getSummaries: mocks.getSummaries,
    startRun: mocks.startRun,
  },
}));

vi.mock('react-hot-toast', () => ({
  default: { success: mocks.toastSuccess, error: mocks.toastError },
}));

const CHIP_CASES: {
  state: DataQualitySummaryState;
  failedChecks?: number;
  label: string;
  tone: string;
  icon: string;
}[] = [
  {
    state: 'PASSED',
    label: 'All checks passed',
    tone: 'text-success',
    icon: 'lucide-shield-check',
  },
  {
    state: 'ISSUES',
    failedChecks: 1,
    label: '1 issue',
    tone: 'text-warning',
    icon: 'lucide-shield-alert',
  },
  {
    state: 'ISSUES',
    failedChecks: 3,
    label: '3 issues',
    tone: 'text-warning',
    icon: 'lucide-shield-alert',
  },
  { state: 'EXECUTION_FAILED', label: 'Failed', tone: 'text-destructive', icon: 'lucide-shield-x' },
  {
    state: 'QUEUED',
    label: 'Running',
    tone: 'text-primary',
    icon: 'lucide-loader-circle animate-spin',
  },
  {
    state: 'RUNNING',
    label: 'Running',
    tone: 'text-primary',
    icon: 'lucide-loader-circle animate-spin',
  },
  {
    state: 'NEVER_RUN',
    label: 'Not checked',
    tone: 'text-muted-foreground',
    icon: 'lucide-shield',
  },
  {
    state: 'RESTRICTED',
    label: 'Restricted',
    tone: 'text-muted-foreground',
    icon: 'lucide-shield',
  },
  { state: 'CANCELLED', label: 'Cancelled', tone: 'text-muted-foreground', icon: 'lucide-shield' },
  {
    state: 'ALL_DISABLED',
    label: 'All checks disabled',
    tone: 'text-muted-foreground',
    icon: 'lucide-shield',
  },
];

describe('DataQualityStatusChip', () => {
  beforeEach(() => {
    mocks.getConfig.mockReset();
    mocks.getSummaries.mockReset();
    mocks.startRun.mockReset();
    mocks.toastSuccess.mockReset();
    mocks.toastError.mockReset();
  });

  it.each(CHIP_CASES)(
    'shows $state as "$label"',
    ({ state, failedChecks = 0, label, tone, icon }) => {
      renderChip({ summary: buildSummary({ state, failedChecks }) });

      const chip = screen.getByRole('button', { name: `Data Quality: ${label}. Show details` });
      expect(chip).toHaveTextContent(label);
      expect(chip).toHaveClass(tone);
      expect(chip.querySelector('svg')).toHaveClass(icon);
    }
  );

  it('shows a run where no check could apply as "No applicable checks", not as passed', () => {
    renderChip({
      summary: buildSummary({ state: 'PASSED', passedChecks: 0, notApplicableChecks: 2 }),
    });

    const chip = screen.getByRole('button', {
      name: 'Data Quality: No applicable checks. Show details',
    });
    expect(chip).toHaveClass('text-muted-foreground');
    expect(chip).not.toHaveClass('text-success');
    expect(chip.querySelector('svg')).toHaveClass('lucide-shield');
  });

  it('renders no chip while the summary loads', () => {
    mocks.getSummaries.mockReturnValue(new Promise(() => undefined));
    renderChip({ summary: null });

    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('renders no chip when the summary failed to load', async () => {
    mocks.getSummaries.mockRejectedValue(new Error('Unavailable'));
    const { queryClient } = renderChip({ summary: null });

    await waitFor(() => {
      expect(
        queryClient.getQueryState(dataQualityQueryKeys.summary('project-1', 'mart-1'))?.status
      ).toBe('error');
    });
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('opens the checks summary of an ISSUES run', async () => {
    const summary = buildSummary({
      state: 'ISSUES',
      enabledChecks: 3,
      passedChecks: 2,
      failedChecks: 1,
      warningFindings: 1,
      highestSeverity: 'warning',
    });
    renderChip({ summary });

    fireEvent.click(screen.getByRole('button', { name: 'Data Quality: 1 issue. Show details' }));

    const details = await screen.findByRole('dialog', { name: 'Data Quality checks for Orders' });
    // The chip stands in the left part of its row; the summary opens to the right of it.
    expect(details).toHaveAttribute('data-align', 'start');
    expect(details).toHaveTextContent('Data Quality checks');
    expect(details).toHaveTextContent('Issues found');
    expect(details).toHaveTextContent('3 enabled');
    expect(details).toHaveTextContent('2 passed');
    expect(details).toHaveTextContent('1 warning finding');
    expect(details).toHaveTextContent(`Last checked ${formatDateShort(summary.lastRunAt)}`);
  });

  it('opens the Data Quality tab of this Data Mart', async () => {
    renderChip({});

    fireEvent.click(
      screen.getByRole('button', { name: 'Data Quality: All checks passed. Show details' })
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Open Data Quality page for Orders' })
    );

    expect(await screen.findByText('Data Quality tab of mart-1')).toBeInTheDocument();
  });

  it('starts a run and rereads the Data Quality status', async () => {
    mocks.startRun.mockResolvedValue({});
    const { queryClient } = renderChip({});
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');

    fireEvent.click(
      screen.getByRole('button', { name: 'Data Quality: All checks passed. Show details' })
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Run Quality for Orders' }));

    await waitFor(() => {
      expect(invalidate).toHaveBeenCalledWith({
        queryKey: dataQualityQueryKeys.root('project-1', 'mart-1'),
      });
    });
    expect(mocks.startRun).toHaveBeenCalledWith('mart-1');
    expect(mocks.toastSuccess).toHaveBeenCalledWith('Data Quality run queued');
  });

  it('keeps Run checks starting after the summary closes and opens again', async () => {
    let finishStart: (response: object) => void = () => undefined;
    mocks.startRun.mockReturnValue(
      new Promise(resolve => {
        finishStart = resolve;
      })
    );
    renderChip({});
    const chip = screen.getByRole('button', {
      name: 'Data Quality: All checks passed. Show details',
    });

    fireEvent.click(chip);
    fireEvent.click(await screen.findByRole('button', { name: 'Run Quality for Orders' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Run Quality for Orders' })).toBeDisabled();
    });

    fireEvent.click(chip);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(chip);

    const runAction = await screen.findByRole('button', { name: 'Run Quality for Orders' });
    expect(runAction).toBeDisabled();
    expect(runAction).toHaveTextContent('Starting…');
    fireEvent.click(runAction);
    expect(mocks.startRun).toHaveBeenCalledOnce();

    finishStart({});
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Run Quality for Orders' })).toBeEnabled();
    });
  });

  it.each<[string, boolean, DataQualityRunEligibility['code']]>([
    ['a member who cannot edit this Data Mart', false, null],
    ['a draft', true, 'NOT_PUBLISHED'],
    ['a Data Mart with no applicable checks', true, 'NO_APPLICABLE_CHECKS'],
  ])('offers only Open to %s', async (_, canEdit, code) => {
    renderChip({ config: buildConfig({ canEdit, canRun: false, code }) });

    fireEvent.click(
      screen.getByRole('button', { name: 'Data Quality: All checks passed. Show details' })
    );

    expect(
      await screen.findByRole('button', { name: 'Open Data Quality page for Orders' })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Run Quality for Orders' })
    ).not.toBeInTheDocument();
  });

  it('offers only Open while the run permission loads', async () => {
    mocks.getConfig.mockReturnValue(new Promise(() => undefined));
    renderChip({ config: null });

    fireEvent.click(
      screen.getByRole('button', { name: 'Data Quality: All checks passed. Show details' })
    );

    expect(
      await screen.findByRole('button', { name: 'Open Data Quality page for Orders' })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Run Quality for Orders' })
    ).not.toBeInTheDocument();
  });

  it('keeps Run checks, disabled, while a run is active', async () => {
    renderChip({
      summary: buildSummary({ state: 'RUNNING' }),
      config: buildConfig({ canEdit: true, canRun: false, code: 'ACTIVE_RUN' }),
    });

    fireEvent.click(screen.getByRole('button', { name: 'Data Quality: Running. Show details' }));

    expect(await screen.findByRole('button', { name: 'Run Quality for Orders' })).toBeDisabled();
  });

  it('loads the run permission only when the summary opens', async () => {
    renderChip({ config: null });
    mocks.getConfig.mockResolvedValue(buildConfig());

    expect(mocks.getConfig).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole('button', { name: 'Data Quality: All checks passed. Show details' })
    );

    expect(await screen.findByRole('button', { name: 'Run Quality for Orders' })).toBeEnabled();
    expect(mocks.getConfig).toHaveBeenCalledOnce();
  });
});

function buildConfig({
  canEdit = true,
  canRun = true,
  code = null,
}: {
  canEdit?: boolean;
  canRun?: boolean;
  code?: DataQualityRunEligibility['code'];
} = {}): DataQualityConfigResponse {
  return {
    savedConfig: null,
    effectiveConfig: { rules: [] },
    configRevision: 'a'.repeat(64),
    source: 'DEFAULT',
    permissions: { canEdit, canRun },
    runEligibility: { eligible: canRun, code, activeRunId: code === 'ACTIVE_RUN' ? 'run-2' : null },
    relationships: [],
  };
}

function buildSummary(
  overrides: Partial<DataQualityCompactSummary> = {}
): DataQualityCompactSummary {
  return {
    dataMartRunId: 'run-1',
    lastRunAt: '2026-07-15T12:00:00.000Z',
    state: 'PASSED',
    enabledChecks: 2,
    totalChecks: 2,
    passedChecks: 2,
    failedChecks: 0,
    notApplicableChecks: 0,
    errorChecks: 0,
    noticeFindings: 0,
    warningFindings: 0,
    errorFindings: 0,
    violationCount: 0,
    highestSeverity: null,
    ...overrides,
  };
}

function renderChip({
  summary = buildSummary(),
  config = buildConfig(),
}: {
  summary?: DataQualityCompactSummary | null;
  config?: DataQualityConfigResponse | null;
}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  if (summary) {
    queryClient.setQueryData(dataQualityQueryKeys.summary('project-1', 'mart-1'), summary);
    mocks.getSummaries.mockResolvedValue({ 'mart-1': summary });
  }
  if (config) {
    queryClient.setQueryData(dataQualityQueryKeys.config('project-1', 'mart-1'), config);
    mocks.getConfig.mockResolvedValue(config);
  }

  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/ui/project-1/data-marts/mart-1/data-setup']}>
        <Routes>
          <Route
            path='/ui/:projectId/data-marts/:dataMartId/data-setup'
            element={
              <DataQualityStatusChip
                projectId='project-1'
                dataMartId='mart-1'
                dataMartTitle='Orders'
              />
            }
          />
          <Route
            path='/ui/:projectId/data-marts/:dataMartId/quality'
            element={<p>Data Quality tab of mart-1</p>}
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
  return { queryClient };
}
