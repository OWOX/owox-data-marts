import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AthenaFieldType,
  BigQueryFieldMode,
  BigQueryFieldType,
  DataMartSchemaFieldStatus,
  type AthenaSchemaField,
  type BigQuerySchemaField,
} from '../../shared/types/data-mart-schema.types';
import { AthenaSchemaTable } from '../../edit/components/DataMartSchemaSettings/tables/AthenaSchemaTable';
import { BigQuerySchemaTable } from '../../edit/components/DataMartSchemaSettings/tables/BigQuerySchemaTable';
import type { SchemaToolbar } from '../../edit/components/DataMartSchemaSettings/types/schema-toolbar';
import type {
  DataQualityCheckResult,
  DataQualityCompactSummary,
  DataQualityRun,
} from '../model/types';
import { dataQualityQueryKeys } from '../model/use-data-quality-workspace';
import { DataQualityFieldMarksProvider } from './DataQualityFieldMark';

const mocks = vi.hoisted(() => ({ getSummaries: vi.fn(), getRun: vi.fn() }));

vi.mock('../api/data-quality.service', () => ({
  dataQualityService: { getSummaries: mocks.getSummaries, getRun: mocks.getRun },
}));

// SchemaTable reads the schema-actualization state from the Data Mart outlet.
vi.mock('react-router', async importOriginal => ({
  ...(await importOriginal<typeof import('react-router')>()),
  useOutletContext: () => ({ isSchemaActualizationLoading: false }),
}));

const schemaToolbar: SchemaToolbar = {
  showAiHelper: false,
  refresh: { disabled: false, onClick: vi.fn() },
  ai: {
    disabled: false,
    loading: { metadata: false, aliases: false, descriptions: false },
    onGenerateMetadata: vi.fn(),
    onGenerateDescriptions: vi.fn(),
    onGenerateAliases: vi.fn(),
  },
};

/** A finished run with one failed check of three, as the backend counts it. */
function buildSummary(
  overrides: Partial<DataQualityCompactSummary> = {}
): DataQualityCompactSummary {
  return {
    dataMartRunId: 'run-1',
    lastRunAt: '2026-11-23T08:44:00.000Z',
    state: 'ISSUES',
    enabledChecks: 3,
    totalChecks: 3,
    passedChecks: 2,
    failedChecks: 1,
    notApplicableChecks: 0,
    errorChecks: 0,
    noticeFindings: 0,
    warningFindings: 1,
    errorFindings: 0,
    violationCount: 4,
    highestSeverity: 'warning',
    ...overrides,
  };
}

/** The backend counts the results of a run only when it finishes. */
function activeSummary(dataMartRunId: string): DataQualityCompactSummary {
  return buildSummary({
    dataMartRunId,
    state: 'RUNNING',
    totalChecks: 0,
    passedChecks: 0,
    failedChecks: 0,
    warningFindings: 0,
    violationCount: 0,
    highestSeverity: null,
  });
}

function buildResult(
  overrides: Pick<DataQualityCheckResult, 'category' | 'scope' | 'status'>
): DataQualityCheckResult {
  return {
    id: `${overrides.category}:${JSON.stringify(overrides.scope)}`,
    ruleKey: `${overrides.category}:${JSON.stringify(overrides.scope)}`,
    severity: 'warning',
    violationCount: overrides.status === 'FAILED' ? 4 : 0,
    description: 'Check result',
    examples: [],
    sql: null,
    error: null,
    redacted: false,
    ...overrides,
  };
}

const failedOn = (
  fieldPath: string[],
  category: DataQualityCheckResult['category'] = 'null_rate'
) => buildResult({ category, scope: { type: 'FIELD', fieldPath }, status: 'FAILED' });

function buildRun(summary: DataQualityCompactSummary, results: DataQualityCheckResult[]) {
  const run: DataQualityRun = {
    runId: summary.dataMartRunId ?? '',
    summary,
    results,
    createdAt: null,
    startedAt: null,
    finishedAt: null,
  };
  return run;
}

function athenaField(name: string, overrides: Partial<AthenaSchemaField> = {}): AthenaSchemaField {
  return {
    name,
    type: AthenaFieldType.STRING,
    isPrimaryKey: false,
    status: DataMartSchemaFieldStatus.CONNECTED,
    ...overrides,
  };
}

function bigQueryField(
  name: string,
  overrides: Partial<BigQuerySchemaField> = {}
): BigQuerySchemaField {
  return {
    name,
    type: BigQueryFieldType.STRING,
    mode: BigQueryFieldMode.NULLABLE,
    isPrimaryKey: false,
    status: DataMartSchemaFieldStatus.CONNECTED,
    ...overrides,
  };
}

const ATHENA_FIELDS = [athenaField('campaign_name'), athenaField('cost'), athenaField('date')];

function CurrentPath() {
  return <p>Path: {useLocation().pathname}</p>;
}

/** No routes: a navigation changes the path and keeps the table on screen. */
function renderWithMarks(
  table: ReactNode,
  { summary, run }: { summary: DataQualityCompactSummary; run?: DataQualityRun }
) {
  mocks.getSummaries.mockResolvedValue({ 'mart-1': summary });
  if (run) mocks.getRun.mockResolvedValue(run);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });

  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/ui/project-1/data-marts/mart-1/data-setup']}>
        <DataQualityFieldMarksProvider projectId='project-1' dataMartId='mart-1'>
          {table}
        </DataQualityFieldMarksProvider>
        <CurrentPath />
      </MemoryRouter>
    </QueryClientProvider>
  );
  return { queryClient };
}

/** The name editor trigger that shows this field name. */
function nameEditorOf(fieldName: string): HTMLElement {
  const trigger = screen.getByText(fieldName);
  expect(trigger).toHaveAttribute('data-slot', 'popover-trigger');
  return trigger;
}

function rowOf(fieldName: string): HTMLElement {
  const row = nameEditorOf(fieldName).closest('tr');
  if (!row) throw new Error(`no row for ${fieldName}`);
  return row;
}

const UNMARKED_NAME_EDITOR_CLASS = 'cursor-edit w-full min-w-[100px] font-medium';
const MARK_NAME = /found issues\. Open Data Quality$/;

describe('Data Quality marks in the Output Schema', () => {
  beforeEach(() => {
    mocks.getSummaries.mockReset();
    mocks.getRun.mockReset();
  });

  it('marks a field with one failed check beside its name editor and keeps the hidden mark', async () => {
    const summary = buildSummary();
    renderWithMarks(
      <AthenaSchemaTable
        fields={[athenaField('campaign_name', { isHiddenForReporting: true }), athenaField('cost')]}
        schemaToolbar={schemaToolbar}
      />,
      { summary, run: buildRun(summary, [failedOn(['campaign_name'])]) }
    );

    const mark = await within(rowOf('campaign_name')).findByRole('button', {
      name: 'Null rate check found issues. Open Data Quality',
    });
    expect(mark.querySelector('svg')).toHaveClass('lucide-shield-alert', 'size-3.5');
    expect(mark).toHaveClass('text-warning');
    const nameEditor = nameEditorOf('campaign_name');
    expect(nameEditor.contains(mark)).toBe(false);
    expect(nameEditor.nextElementSibling).toBe(mark);
    expect(nameEditor).toHaveClass('w-auto', 'min-w-0');
    // The hidden mark sits in the row's actions now, not beside the name.
    expect(
      within(rowOf('campaign_name')).getByRole('img', { name: 'Hidden from reports' })
    ).toBeInTheDocument();
    expect(mocks.getRun).toHaveBeenCalledTimes(1);
    expect(mocks.getRun).toHaveBeenCalledWith('mart-1', 'run-1', expect.anything());

    fireEvent.focus(mark);

    const tooltips = await screen.findAllByRole('tooltip');
    expect(tooltips.find(tooltip => tooltip.dataset.slot === 'tooltip-content')).toHaveTextContent(
      'Null rate check found issues · Click to open Data Quality'
    );
  });

  it('opens Data Quality on a click and leaves the name editor closed on a click or Enter', async () => {
    const summary = buildSummary();
    renderWithMarks(<AthenaSchemaTable fields={ATHENA_FIELDS} schemaToolbar={schemaToolbar} />, {
      summary,
      run: buildRun(summary, [failedOn(['cost'])]),
    });
    const mark = await screen.findByRole('button', { name: MARK_NAME });

    fireEvent.keyDown(mark, { key: 'Enter' });
    expect(screen.queryByRole('button', { name: 'Apply' })).not.toBeInTheDocument();

    fireEvent.click(mark);
    expect(screen.getByText('Path: /ui/project-1/data-marts/mart-1/quality')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Apply' })).not.toBeInTheDocument();

    // The same click on the name opens its editor, so the checks above can fail.
    fireEvent.click(nameEditorOf('cost'));
    expect(screen.getByRole('button', { name: 'Apply' })).toBeInTheDocument();
  });

  it('shows the count when more than one check failed on a field', async () => {
    const summary = buildSummary({
      passedChecks: 1,
      failedChecks: 2,
      warningFindings: 2,
      violationCount: 8,
    });
    renderWithMarks(<AthenaSchemaTable fields={ATHENA_FIELDS} schemaToolbar={schemaToolbar} />, {
      summary,
      run: buildRun(summary, [failedOn(['cost']), failedOn(['cost'], 'negative_values')]),
    });

    const mark = await within(rowOf('cost')).findByRole('button', {
      name: '2 checks found issues. Open Data Quality',
    });

    fireEvent.focus(mark);

    const tooltips = await screen.findAllByRole('tooltip');
    expect(tooltips.find(tooltip => tooltip.dataset.slot === 'tooltip-content')).toHaveTextContent(
      '2 checks found issues · Click to open Data Quality'
    );
  });

  it('keeps the name cell of a field without a mark as it was', async () => {
    const summary = buildSummary();
    renderWithMarks(<AthenaSchemaTable fields={ATHENA_FIELDS} schemaToolbar={schemaToolbar} />, {
      summary,
      run: buildRun(summary, [failedOn(['cost'])]),
    });
    await within(rowOf('cost')).findByRole('button', { name: MARK_NAME });

    const nameEditor = nameEditorOf('campaign_name');
    expect(nameEditor.className).toBe(UNMARKED_NAME_EDITOR_CLASS);
    expect(nameEditor.parentElement?.tagName).toBe('TD');
    expect(nameEditor.parentElement?.childElementCount).toBe(1);
  });

  it('marks no passed field, no field of a check that could not run and no table-scoped failure', async () => {
    const summary = buildSummary({
      state: 'EXECUTION_FAILED',
      enabledChecks: 4,
      totalChecks: 4,
      passedChecks: 1,
      failedChecks: 2,
      errorChecks: 1,
      warningFindings: 2,
      violationCount: 8,
    });
    renderWithMarks(<AthenaSchemaTable fields={ATHENA_FIELDS} schemaToolbar={schemaToolbar} />, {
      summary,
      run: buildRun(summary, [
        failedOn(['campaign_name']),
        buildResult({
          category: 'column_uniqueness',
          scope: { type: 'FIELD', fieldPath: ['cost'] },
          status: 'PASSED',
        }),
        buildResult({
          category: 'negative_values',
          scope: { type: 'FIELD', fieldPath: ['date'] },
          status: 'ERROR',
        }),
        buildResult({ category: 'empty_table', scope: { type: 'DATA_MART' }, status: 'FAILED' }),
      ]),
    });

    await within(rowOf('campaign_name')).findByRole('button', { name: MARK_NAME });
    expect(screen.getAllByRole('button', { name: MARK_NAME })).toHaveLength(1);
  });

  it('does not read the results of a run without failed checks', async () => {
    const { queryClient } = renderWithMarks(
      <AthenaSchemaTable fields={ATHENA_FIELDS} schemaToolbar={schemaToolbar} />,
      {
        summary: buildSummary({
          state: 'PASSED',
          passedChecks: 3,
          failedChecks: 0,
          warningFindings: 0,
          violationCount: 0,
          highestSeverity: null,
        }),
      }
    );

    await waitFor(() => {
      expect(
        queryClient.getQueryState(dataQualityQueryKeys.summary('project-1', 'mart-1'))?.status
      ).toBe('success');
    });
    expect(mocks.getRun).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: MARK_NAME })).not.toBeInTheDocument();
  });

  it('shows no mark and reads no results while the latest run is active', async () => {
    const { queryClient } = renderWithMarks(
      <AthenaSchemaTable fields={ATHENA_FIELDS} schemaToolbar={schemaToolbar} />,
      { summary: activeSummary('run-2') }
    );

    await waitFor(() => {
      expect(
        queryClient.getQueryState(dataQualityQueryKeys.summary('project-1', 'mart-1'))?.status
      ).toBe('success');
    });
    expect(mocks.getRun).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: MARK_NAME })).not.toBeInTheDocument();
  });

  it('drops the marks of an older run when a new run starts', async () => {
    const summary = buildSummary();
    const { queryClient } = renderWithMarks(
      <AthenaSchemaTable fields={ATHENA_FIELDS} schemaToolbar={schemaToolbar} />,
      { summary, run: buildRun(summary, [failedOn(['cost'])]) }
    );
    await screen.findByRole('button', { name: MARK_NAME });

    act(() => {
      queryClient.setQueryData(
        dataQualityQueryKeys.summary('project-1', 'mart-1'),
        activeSummary('run-2')
      );
    });

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: MARK_NAME })).not.toBeInTheDocument();
    });
    expect(mocks.getRun).toHaveBeenCalledTimes(1);
  });

  it('marks a nested BigQuery field by its full path, beside its name editor', async () => {
    const summary = buildSummary();
    renderWithMarks(
      <BigQuerySchemaTable
        fields={[
          bigQueryField('value'),
          bigQueryField('payload', {
            type: BigQueryFieldType.RECORD,
            fields: [bigQueryField('value')],
          }),
        ]}
        schemaToolbar={schemaToolbar}
      />,
      { summary, run: buildRun(summary, [failedOn(['payload', 'value'])]) }
    );
    await waitFor(() => {
      expect(mocks.getRun).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Expand nested fields' }));

    const [topLevelValue, nestedValue] = screen.getAllByText('value');
    const nestedRow = nestedValue.closest('tr');
    if (!nestedRow) throw new Error('no row for payload.value');
    const mark = await within(nestedRow).findByRole('button', {
      name: 'Null rate check found issues. Open Data Quality',
    });
    expect(nestedValue.contains(mark)).toBe(false);
    expect(nestedValue.nextElementSibling).toBe(mark);

    expect(topLevelValue.className).toBe(UNMARKED_NAME_EDITOR_CLASS);
    expect(topLevelValue.nextElementSibling).toBeNull();
    expect(
      within(rowOf('payload')).queryByRole('button', { name: MARK_NAME })
    ).not.toBeInTheDocument();
  });
});
