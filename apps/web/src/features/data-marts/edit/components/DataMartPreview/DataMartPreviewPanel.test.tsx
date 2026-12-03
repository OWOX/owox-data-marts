import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect, useLayoutEffect, useState, type ComponentProps } from 'react';
import { DataMartPreviewPanel } from './DataMartPreviewPanel';
import type { PreviewDataMartResponseDto } from '../../../shared/types/api';
import type { DataMartSchema } from '../../../shared/types/data-mart-schema.types';
import { previewFilterTypesFromSchema } from './preview-filter-types';
import {
  PREVIEW_DEFAULT_LIMIT,
  type PreviewRequest,
  useDataMartPreview,
} from './useDataMartPreview';

vi.mock('@owox/ui/components/popover', () => ({
  Popover: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  PopoverTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  PopoverContent: ({ children }: { children: React.ReactNode }) => (
    <div data-testid='popover-content'>{children}</div>
  ),
}));

const trackEvent = vi.fn();
vi.mock('../../../../../utils/data-layer', () => ({
  trackEvent: (...args: unknown[]) => trackEvent(...args) as unknown,
}));

const previewDataMart = vi.fn();
vi.mock('../../../shared/services/data-mart.service', () => ({
  dataMartService: {
    previewDataMart: (...args: unknown[]) => previewDataMart(...args) as unknown,
  },
}));

const response = (rowCount: number): PreviewDataMartResponseDto => ({
  columns: [
    { name: 'id', type: 'INTEGER' },
    { name: 'country', type: 'STRING' },
  ],
  rows: Array.from({ length: rowCount }, (_, i) => [i + 1, i % 2 ? 'US' : 'UA']),
  rowCount,
  limit: rowCount,
  truncated: false,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => {
    resolve = r;
  });
  return { promise, resolve };
}

const OUTDATED_NOTE = /The schema changed since this preview/;

type RunGuarded = (action: () => void | Promise<void>) => void;

const runImmediately: RunGuarded = action => {
  void action();
};

/**
 * The panel with a run of its own, keyed by Data Mart like the Output Schema section keys it.
 * "Start preview" stands in for the section's "Preview data" button.
 */
function Preview({
  dataMartId = 'dm1',
  runGuarded = runImmediately,
  ...props
}: Partial<ComponentProps<typeof DataMartPreviewPanel>> & {
  dataMartId?: string;
  runGuarded?: RunGuarded;
}) {
  const { run, ...preview } = useDataMartPreview(dataMartId);
  const start = (request: PreviewRequest) => {
    runGuarded(() => run(request));
  };
  return (
    <>
      <button
        type='button'
        onClick={() => {
          start({ limit: PREVIEW_DEFAULT_LIMIT, filters: [], sort: null });
        }}
      >
        Start preview
      </button>
      <DataMartPreviewPanel
        key={dataMartId}
        savedSchemaVersion={1}
        preview={preview}
        disabledReason={null}
        start={start}
        status={<span>Section status</span>}
        actions={<span>Section actions</span>}
        {...props}
      />
    </>
  );
}

const RUNNING_TEXT = 'Preview real data from your Input Source.';

describe('DataMartPreviewPanel', () => {
  beforeEach(() => {
    previewDataMart.mockReset();
    trackEvent.mockReset();
  });

  it('renders nothing before a run', () => {
    const { container } = render(
      <DataMartPreviewPanel
        savedSchemaVersion={1}
        preview={{
          result: null,
          appliedRequest: null,
          isLoading: false,
          error: null,
          cancel: vi.fn(),
        }}
        disabledReason={null}
        start={vi.fn()}
        status={<span>Section status</span>}
        actions={<span>Section actions</span>}
      />
    );

    expect(container).toBeEmptyDOMElement();
  });

  it('shows the rows of a run', async () => {
    previewDataMart.mockResolvedValue(response(2));
    render(<Preview />);

    fireEvent.click(screen.getByRole('button', { name: 'Start preview' }));

    expect(await screen.findByText('(2 rows)')).toBeInTheDocument();
    expect(previewDataMart).toHaveBeenCalledWith('dm1', { limit: 10 }, expect.any(AbortSignal));
  });

  it('shows the running block of the first run under the first row and its actions', async () => {
    previewDataMart.mockReturnValue(deferred<PreviewDataMartResponseDto>().promise);
    render(<Preview />);

    fireEvent.click(screen.getByRole('button', { name: 'Start preview' }));

    expect(await screen.findByText(RUNNING_TEXT)).toBeInTheDocument();
    expect(screen.getByText('Preview Results')).toBeInTheDocument();
    expect(screen.getByText('Section actions')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Re-run' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Running preview…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
  });

  it('returns to nothing when the first run is cancelled', async () => {
    previewDataMart.mockReturnValue(deferred<PreviewDataMartResponseDto>().promise);
    render(<Preview />);

    fireEvent.click(screen.getByRole('button', { name: 'Start preview' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));

    expect(screen.queryByText(RUNNING_TEXT)).not.toBeInTheDocument();
    expect(screen.queryByText('Preview Results')).not.toBeInTheDocument();
    expect(screen.queryByText('Section actions')).not.toBeInTheDocument();
  });

  it('ends the first row with Re-run and then the actions', async () => {
    previewDataMart.mockResolvedValue(response(2));
    render(<Preview />);
    fireEvent.click(screen.getByRole('button', { name: 'Start preview' }));
    await screen.findByText('(2 rows)');

    const reRun = screen.getByRole('button', { name: 'Re-run' });
    const actions = screen.getByText('Section actions');
    expect(reRun.parentElement).toBe(actions.parentElement);
    expect(actions.parentElement?.lastElementChild).toBe(actions);
    expect(actions.previousElementSibling).toBe(reRun);
  });

  it('puts the status on the right, behind a separator, before Re-run', async () => {
    previewDataMart.mockResolvedValue(response(2));
    render(<Preview />);
    fireEvent.click(screen.getByRole('button', { name: 'Start preview' }));
    await screen.findByText('(2 rows)');

    const statusGroup = screen.getByText('Section status').parentElement;
    const reRun = screen.getByRole('button', { name: 'Re-run' });
    expect(statusGroup).toHaveClass('border-r');
    expect(statusGroup?.parentElement).toBe(reRun.parentElement);
    expect(statusGroup?.parentElement?.firstElementChild).toBe(statusGroup);
  });

  it('reports a successful preview to product analytics', async () => {
    previewDataMart.mockResolvedValue(response(2));
    render(<Preview />);

    fireEvent.click(screen.getByRole('button', { name: 'Start preview' }));

    await screen.findByText('(2 rows)');
    expect(trackEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'data_mart_preview',
        category: 'DataMart',
        action: 'Preview',
        label: 'dm1',
        limit: 10,
        filterCount: 0,
        rowCount: 2,
        truncated: false,
      })
    );
  });

  it('reports a failed preview to product analytics', async () => {
    previewDataMart.mockRejectedValue({ response: { data: { message: 'boom' } } });
    render(<Preview />);

    fireEvent.click(screen.getByRole('button', { name: 'Start preview' }));

    await screen.findByRole('alert');
    expect(trackEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'data_mart_error',
        action: 'PreviewError',
        label: 'dm1',
        error: 'boom',
      })
    );
  });

  it('does not report a cancelled preview', async () => {
    previewDataMart.mockImplementation(
      (_id: string, _body: unknown, signal: AbortSignal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            reject(Object.assign(new Error('canceled'), { name: 'CanceledError' }));
          });
        })
    );
    render(<Preview />);

    fireEvent.click(screen.getByRole('button', { name: 'Start preview' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));

    await waitFor(() => {
      expect(screen.queryByText(RUNNING_TEXT)).not.toBeInTheDocument();
    });
    expect(trackEvent).not.toHaveBeenCalled();
  });

  it('re-queries the warehouse with the new limit on Update', async () => {
    previewDataMart.mockResolvedValue(response(2));
    render(<Preview />);
    fireEvent.click(screen.getByRole('button', { name: 'Start preview' }));
    await screen.findByText('(2 rows)');

    fireEvent.change(screen.getByLabelText('Limit'), { target: { value: '30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));

    await waitFor(() => {
      expect(previewDataMart).toHaveBeenLastCalledWith(
        'dm1',
        { limit: 30 },
        expect.any(AbortSignal)
      );
    });
  });

  it('keeps a filter being typed when the parent re-renders, then applies it as a WHERE filter', async () => {
    previewDataMart.mockResolvedValue(response(2));
    const { rerender } = render(<Preview />);
    fireEvent.click(screen.getByRole('button', { name: 'Start preview' }));
    await screen.findByText('(2 rows)');

    const countryPopover = screen
      .getAllByTestId('popover-content')
      .find(el => el.textContent.includes('Filter · country'));
    if (!countryPopover) throw new Error('country filter popover not rendered');
    const valueInput = countryPopover.querySelector('input[type="text"]');
    if (!valueInput) throw new Error('value input not rendered');
    fireEvent.change(valueInput, { target: { value: 'US' } });

    // A parent re-render hands a new callback identity; the headers must not remount.
    rerender(
      <Preview
        runGuarded={action => {
          void action();
        }}
      />
    );

    const applyButton = Array.from(countryPopover.querySelectorAll('button')).find(
      b => b.textContent === 'Apply'
    );
    if (!applyButton) throw new Error('Apply button not rendered');
    fireEvent.click(applyButton);

    await waitFor(() => {
      expect(previewDataMart).toHaveBeenLastCalledWith(
        'dm1',
        { limit: 10, filters: [{ column: 'country', operator: 'eq', value: 'US' }] },
        expect.any(AbortSignal)
      );
    });
    expect(await screen.findByText('1 filter')).toBeInTheDocument();
  });

  it('shows the server error message', async () => {
    previewDataMart.mockRejectedValue({
      response: { data: { message: 'The data warehouse could not run the preview query: boom' } },
    });
    render(<Preview />);

    fireEvent.click(screen.getByRole('button', { name: 'Start preview' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The data warehouse could not run the preview query: boom'
    );
  });

  it('does not flag a preview run behind Save & continue as outdated', async () => {
    previewDataMart.mockResolvedValue(response(2));
    // The guard holds the action while the dialog saves the edits, then runs it.
    const held: { action?: () => void | Promise<void> } = {};
    const holdAction: RunGuarded = action => {
      held.action = action;
    };
    const { rerender } = render(<Preview runGuarded={holdAction} />);

    fireEvent.click(screen.getByRole('button', { name: 'Start preview' }));
    // "Save & continue": the save replaces the saved schema, and only then does the run start.
    rerender(<Preview runGuarded={holdAction} savedSchemaVersion={2} />);
    const { action } = held;
    if (!action) throw new Error('guarded action not captured');
    act(() => {
      void action();
    });

    expect(await screen.findByText('(2 rows)')).toBeInTheDocument();
    expect(screen.queryByText(OUTDATED_NOTE)).not.toBeInTheDocument();

    rerender(<Preview runGuarded={holdAction} savedSchemaVersion={3} />);
    expect(screen.getByText(OUTDATED_NOTE)).toBeInTheDocument();
  });

  it('flags a preview as outdated when the schema is saved while it is in flight', async () => {
    const pending = deferred<PreviewDataMartResponseDto>();
    previewDataMart.mockReturnValue(pending.promise);
    const { rerender } = render(<Preview />);

    fireEvent.click(screen.getByRole('button', { name: 'Start preview' }));
    expect(await screen.findByText('Running preview…')).toBeInTheDocument();
    // The main Save button lands while the warehouse query is still running.
    rerender(<Preview savedSchemaVersion={2} />);
    pending.resolve(response(2));

    expect(await screen.findByText('(2 rows)')).toBeInTheDocument();
    expect(screen.getByText(OUTDATED_NOTE)).toBeInTheDocument();
  });

  it('drops the previous Data Mart rows and aborts its query when another Data Mart opens', async () => {
    previewDataMart.mockResolvedValueOnce(response(2));
    const { rerender } = render(<Preview dataMartId='dm1' />);
    fireEvent.click(screen.getByRole('button', { name: 'Start preview' }));
    await screen.findByText('(2 rows)');

    // A Re-run still in flight when the user navigates to another Data Mart.
    const pending = deferred<PreviewDataMartResponseDto>();
    previewDataMart.mockReturnValueOnce(pending.promise);
    fireEvent.click(screen.getByRole('button', { name: 'Re-run' }));
    const signal = previewDataMart.mock.calls[1][2] as AbortSignal;

    rerender(<Preview dataMartId='dm2' />);
    expect(signal.aborted).toBe(true);
    await act(async () => {
      pending.resolve(response(5));
      await pending.promise;
    });

    expect(screen.queryByText('Preview Results')).not.toBeInTheDocument();
    expect(screen.queryByText('(2 rows)')).not.toBeInTheDocument();
    expect(screen.queryByText('(5 rows)')).not.toBeInTheDocument();
  });

  it('keeps a late response of the previous Data Mart out of the next one', async () => {
    const pending = deferred<PreviewDataMartResponseDto>();
    previewDataMart.mockReturnValueOnce(pending.promise);
    const dataMartLoaded = deferred<undefined>();
    // On the page the next Data Mart comes from a fetch result, not from a click. React commits
    // that render at once and can run passive effects a task later. The old response lands
    // right after the commit.
    function Page() {
      const [dataMartId, setDataMartId] = useState('dm1');
      useEffect(() => {
        void dataMartLoaded.promise.then(() => {
          setDataMartId('dm2');
        });
      }, []);
      useLayoutEffect(() => {
        if (dataMartId === 'dm2') pending.resolve(response(5));
      }, [dataMartId]);
      return <Preview dataMartId={dataMartId} />;
    }
    render(<Page />);
    fireEvent.click(screen.getByRole('button', { name: 'Start preview' }));
    const signal = previewDataMart.mock.calls[0][2] as AbortSignal;

    // Outside act, React schedules the update as it does for a real fetch result.
    const environment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const actEnvironment = environment.IS_REACT_ACT_ENVIRONMENT;
    environment.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      dataMartLoaded.resolve(undefined);
      // Resolves when the next Data Mart has committed.
      await pending.promise;
      // Time for passive effects and a late state update to run.
      await new Promise(resolve => setTimeout(resolve, 20));
    } finally {
      environment.IS_REACT_ACT_ENVIRONMENT = actEnvironment;
    }

    expect(screen.queryByText('Preview Results')).not.toBeInTheDocument();
    expect(screen.queryByText('(5 rows)')).not.toBeInTheDocument();
    expect(signal.aborted).toBe(true);
  });

  it('offers filters by the saved field type: none for REPEATED fields', async () => {
    const schema = {
      type: 'bigquery-data-mart-schema',
      fields: [
        { name: 'country', type: 'STRING', mode: 'NULLABLE' },
        { name: 'tags', type: 'STRING', mode: 'REPEATED' },
        {
          name: 'items',
          type: 'RECORD',
          mode: 'REPEATED',
          fields: [{ name: 'sku', type: 'STRING', mode: 'NULLABLE' }],
        },
      ],
    } as unknown as DataMartSchema;
    previewDataMart.mockResolvedValue({
      ...response(1),
      // The warehouse reports a REPEATED field by its element type.
      columns: [
        { name: 'country', type: 'STRING' },
        { name: 'tags', type: 'STRING' },
        { name: 'items', type: 'RECORD' },
      ],
      rows: [['UA', '["a"]', '[{"sku":"x"}]']],
    });
    render(
      <Preview savedSchemaVersion={schema} filterTypes={previewFilterTypesFromSchema(schema)} />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Start preview' }));
    await screen.findByText('(1 row)');

    expect(screen.getByRole('button', { name: 'Filter country' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Filter tags' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Filter items' })).not.toBeInTheDocument();
  });

  it('falls back to the reported column type for a field missing from the saved schema', async () => {
    previewDataMart.mockResolvedValue(response(2));
    render(<Preview filterTypes={new Map([['id', 'ARRAY<INTEGER>']])} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start preview' }));
    await screen.findByText('(2 rows)');

    expect(screen.queryByRole('button', { name: 'Filter id' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Filter country' })).toBeInTheDocument();
  });

  it('sorts in the warehouse: asc, then desc, then no sort, keeping filters and limit', async () => {
    previewDataMart.mockResolvedValue(response(2));
    render(<Preview />);
    fireEvent.click(screen.getByRole('button', { name: 'Start preview' }));
    await screen.findByText('(2 rows)');

    const sortCountry = () => screen.getByRole('button', { name: 'Sort by country' });

    fireEvent.click(sortCountry());
    await waitFor(() => {
      expect(previewDataMart).toHaveBeenLastCalledWith(
        'dm1',
        { limit: 10, sort: [{ column: 'country', direction: 'asc' }] },
        expect.any(AbortSignal)
      );
    });
    await waitFor(() => {
      expect(sortCountry()).toHaveAttribute('aria-sort', 'ascending');
    });

    fireEvent.click(sortCountry());
    await waitFor(() => {
      expect(previewDataMart).toHaveBeenLastCalledWith(
        'dm1',
        { limit: 10, sort: [{ column: 'country', direction: 'desc' }] },
        expect.any(AbortSignal)
      );
    });
    await waitFor(() => {
      expect(sortCountry()).toHaveAttribute('aria-sort', 'descending');
    });

    fireEvent.click(sortCountry());
    await waitFor(() => {
      expect(previewDataMart).toHaveBeenLastCalledWith(
        'dm1',
        { limit: 10 },
        expect.any(AbortSignal)
      );
    });
  });

  it('keeps the sort when the limit changes', async () => {
    previewDataMart.mockResolvedValue(response(2));
    render(<Preview />);
    fireEvent.click(screen.getByRole('button', { name: 'Start preview' }));
    await screen.findByText('(2 rows)');
    fireEvent.click(screen.getByRole('button', { name: 'Sort by id' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Sort by id' })).toHaveAttribute(
        'aria-sort',
        'ascending'
      );
    });

    fireEvent.change(screen.getByLabelText('Limit'), { target: { value: '30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));

    await waitFor(() => {
      expect(previewDataMart).toHaveBeenLastCalledWith(
        'dm1',
        { limit: 30, sort: [{ column: 'id', direction: 'asc' }] },
        expect.any(AbortSignal)
      );
    });
  });

  it('offers no sort for REPEATED and RECORD fields', async () => {
    const schema = {
      type: 'bigquery-data-mart-schema',
      fields: [
        { name: 'country', type: 'STRING', mode: 'NULLABLE' },
        { name: 'tags', type: 'STRING', mode: 'REPEATED' },
        { name: 'device', type: 'RECORD', mode: 'NULLABLE', fields: [] },
      ],
    } as unknown as DataMartSchema;
    previewDataMart.mockResolvedValue({
      ...response(1),
      columns: [
        { name: 'country', type: 'STRING' },
        { name: 'tags', type: 'STRING' },
        { name: 'device', type: 'RECORD' },
      ],
      rows: [['UA', '["a"]', '{"isBot":false}']],
    });
    render(
      <Preview savedSchemaVersion={schema} filterTypes={previewFilterTypesFromSchema(schema)} />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Start preview' }));
    await screen.findByText('(1 row)');

    expect(screen.getByRole('button', { name: 'Sort by country' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sort by tags' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sort by device' })).not.toBeInTheDocument();
  });
});
