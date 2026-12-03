import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { Loader2, RotateCw, TriangleAlert, X } from 'lucide-react';
import { Button } from '@owox/ui/components/button';
import { Input } from '@owox/ui/components/input';
import type { FilterRule, SortRule } from '../../../shared/types/output-config';
import { operatorLabelFor } from '../ReportColumnPicker/output-controls-operators';
import { summarizeFilterRule } from '../ReportColumnPicker/filter-rule-summary';
import type { PreviewDataMartResponseDto } from '../../../shared/types/api';
import { PreviewResultsTable } from './PreviewResultsTable';
import type { PreviewFilterTypes } from './preview-filter-types';
import {
  PREVIEW_DEFAULT_LIMIT,
  PREVIEW_MAX_LIMIT,
  type DataMartPreviewState,
  type PreviewRequest,
} from './useDataMartPreview';

interface DataMartPreviewPanelProps {
  /** Changes identity whenever the saved schema changes — marks an older preview as outdated. */
  savedSchemaVersion: unknown;
  /** Comparison type per top-level saved field — decides which columns offer a filter. */
  filterTypes?: PreviewFilterTypes;
  preview: Omit<DataMartPreviewState, 'run'>;
  /** Why the preview cannot run right now; null when it can. */
  disabledReason: string | null;
  /** Starts a run after unsaved schema edits are saved or discarded. */
  start: (request: PreviewRequest) => void;
  /** Shown at the right of the first row, behind a separator: Re-run does not act on it. */
  status: ReactNode;
  /** Shown at the right end of the first row, after Re-run. */
  actions: ReactNode;
}

function parseLimit(value: string): number | null {
  const limit = Number(value);
  return Number.isInteger(limit) && limit >= 1 && limit <= PREVIEW_MAX_LIMIT ? limit : null;
}

/** Stands in for "an older schema" when rows were read before a save that landed mid-run. */
const SCHEMA_CHANGED_MID_RUN: unknown = Symbol('schema-changed-mid-run');

interface RowsSchemaSnapshot {
  /** The result `schema` belongs to. */
  result: PreviewDataMartResponseDto | null;
  /** The saved schema `result` was read with. */
  schema: unknown;
  /** Values seen on the previous render — to tell a mid-run save from one before the run. */
  prevSchema: unknown;
  prevLoading: boolean;
  /** The saved schema changed while the current run was in flight. */
  staleInFlight: boolean;
}

/** Returns `prev` itself when nothing changed, so the caller can skip the state update. */
function nextRowsSchemaSnapshot(
  prev: RowsSchemaSnapshot,
  result: PreviewDataMartResponseDto | null,
  savedSchemaVersion: unknown,
  isLoading: boolean
): RowsSchemaSnapshot {
  let staleInFlight = prev.staleInFlight;
  // A new run starts clean; "Save & continue" replaces the schema before or with this render.
  if (isLoading && !prev.prevLoading) staleInFlight = false;
  // The schema changed after an earlier render had already shown the run as loading.
  if (savedSchemaVersion !== prev.prevSchema && prev.prevLoading) staleInFlight = true;

  let { schema } = prev;
  if (result !== prev.result) {
    schema = staleInFlight ? SCHEMA_CHANGED_MID_RUN : savedSchemaVersion;
    staleInFlight = false;
  } else if (!isLoading) {
    // The run failed or was cancelled; its mid-run flag must not leak into the next one.
    staleInFlight = false;
  }

  if (
    result === prev.result &&
    schema === prev.schema &&
    savedSchemaVersion === prev.prevSchema &&
    isLoading === prev.prevLoading &&
    staleInFlight === prev.staleInFlight
  ) {
    return prev;
  }
  return { result, schema, prevSchema: savedSchemaVersion, prevLoading: isLoading, staleInFlight };
}

/**
 * Data Setup preview: reads a sample of the Data Mart's rows from the warehouse. Every run —
 * the first one, Re-run, a new limit or a filter change — is a new warehouse query. It is not a
 * Data Mart run: nothing is recorded in Run History and no credits are consumed. Paging through the
 * returned rows is local. Until the first run starts, the panel renders nothing.
 */
export function DataMartPreviewPanel({
  savedSchemaVersion,
  filterTypes,
  preview: { result, appliedRequest, isLoading, error, cancel },
  disabledReason,
  start,
  status,
  actions,
}: DataMartPreviewPanelProps) {
  const [limitInput, setLimitInput] = useState(String(PREVIEW_DEFAULT_LIMIT));

  // The saved schema the shown rows were read with. Taken when the rows ARRIVE, not on click: a run
  // behind "Save & continue" starts only after the save has replaced the saved schema. A save made
  // while a run is already in flight (e.g. the main Save button) still marks those rows outdated.
  const [rowsSchema, setRowsSchema] = useState<RowsSchemaSnapshot>({
    result,
    schema: savedSchemaVersion,
    prevSchema: savedSchemaVersion,
    prevLoading: isLoading,
    staleInFlight: false,
  });
  const nextRowsSchema = nextRowsSchemaSnapshot(rowsSchema, result, savedSchemaVersion, isLoading);
  if (nextRowsSchema !== rowsSchema) {
    setRowsSchema(nextRowsSchema);
  }
  const isOutdated =
    result !== null &&
    nextRowsSchema.result === result &&
    nextRowsSchema.schema !== savedSchemaVersion;

  const appliedLimit = appliedRequest?.limit ?? PREVIEW_DEFAULT_LIMIT;
  const appliedFilters = useMemo(() => appliedRequest?.filters ?? [], [appliedRequest]);
  const appliedSort = appliedRequest?.sort ?? null;
  const parsedLimit = parseLimit(limitInput);
  // The limit the Update button would apply; null while the field is unchanged or invalid.
  const pendingLimit = parsedLimit !== null && parsedLimit !== appliedLimit ? parsedLimit : null;

  // Re-runs with the applied request, changing only what the caller passes.
  const restart = useCallback(
    (change: Partial<PreviewRequest>) => {
      start({ limit: appliedLimit, filters: appliedFilters, sort: appliedSort, ...change });
    },
    [start, appliedLimit, appliedFilters, appliedSort]
  );

  const handleFilterChange = useCallback(
    (column: string, rule: FilterRule | null) => {
      const others = appliedFilters.filter(existing => existing.column !== column);
      restart({ filters: rule ? [...others, rule] : others });
    },
    [appliedFilters, restart]
  );

  const handleSortChange = useCallback(
    (sort: SortRule | null) => {
      restart({ sort });
    },
    [restart]
  );

  const isDisabled = Boolean(disabledReason);
  const hasRun = result !== null || error !== null;

  const firstRow = (
    <div className='flex flex-wrap items-center justify-between gap-2'>
      <div className='flex flex-wrap items-center gap-2'>
        <span className='text-sm font-medium'>Preview Results</span>
        {result && (
          <span className='text-muted-foreground text-sm'>
            ({result.rowCount} {result.rowCount === 1 ? 'row' : 'rows'})
          </span>
        )}
        {appliedFilters.length > 0 && (
          <button
            type='button'
            disabled={isLoading}
            onClick={() => {
              restart({ filters: [] });
            }}
            className='bg-primary/10 text-primary hover:bg-primary/15 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium disabled:opacity-50'
            aria-label='Clear all filters'
          >
            {appliedFilters.length} {appliedFilters.length === 1 ? 'filter' : 'filters'}
            <X className='size-3' />
          </button>
        )}
      </div>
      <div className='flex items-center gap-2'>
        {/* The same separator as in the schema toolbar; an absent status leaves no lone line. */}
        <div className='mr-3 flex items-center border-r pr-4 empty:hidden'>{status}</div>
        {hasRun && (
          <>
            {isLoading && (
              <Button variant='ghost' size='sm' onClick={cancel}>
                Cancel
              </Button>
            )}
            <Button
              variant='outline'
              disabled={isDisabled || isLoading}
              title={disabledReason ?? undefined}
              onClick={() => {
                restart({});
              }}
            >
              {isLoading ? (
                <Loader2 className='size-4 animate-spin' />
              ) : (
                <RotateCw className='size-4' />
              )}
              Re-run
            </Button>
          </>
        )}
        {actions}
      </div>
    </div>
  );

  if (!hasRun) {
    if (!isLoading) return null;
    return (
      <div className='space-y-3'>
        {firstRow}
        <div className='rounded-lg border border-dashed px-6 py-8 text-center'>
          <p className='text-foreground text-sm font-medium'>
            Preview real data from your Input Source.
          </p>
          <p className='text-muted-foreground mx-auto mt-1 max-w-md text-xs'>
            Running a preview executes a query in your data warehouse. Showing the first{' '}
            {PREVIEW_DEFAULT_LIMIT} rows by default.
          </p>
          <div className='mt-4 flex items-center justify-center gap-2'>
            <Button disabled>
              <Loader2 className='size-4 animate-spin' />
              Running preview…
            </Button>
            <Button variant='ghost' onClick={cancel}>
              Cancel
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className='space-y-3'>
      {firstRow}

      {appliedFilters.length > 0 && (
        <div className='flex flex-wrap gap-2'>
          {appliedFilters.map(rule => {
            const type =
              filterTypes?.get(rule.column) ??
              result?.columns.find(c => c.name === rule.column)?.type ??
              '';
            const value = summarizeFilterRule(rule);
            return (
              <span
                key={rule.column}
                className='bg-muted inline-flex items-center gap-1 rounded-md px-2 py-1 font-mono text-xs'
              >
                {rule.column} {operatorLabelFor(rule.operator, type)}
                {value && ` ${value.replace(/^"(.*)"$/, '$1')}`}
                <button
                  type='button'
                  disabled={isLoading}
                  onClick={() => {
                    handleFilterChange(rule.column, null);
                  }}
                  className='text-muted-foreground hover:text-foreground disabled:opacity-50'
                  aria-label={`Remove filter on ${rule.column}`}
                >
                  <X className='size-3' />
                </button>
              </span>
            );
          })}
        </div>
      )}

      {isOutdated && !isLoading && (
        <div className='text-muted-foreground flex items-center gap-2 text-xs'>
          <TriangleAlert className='size-3.5' />
          The schema changed since this preview. Re-run to see current data.
        </div>
      )}

      {error && (
        <div
          role='alert'
          className='border-destructive/30 bg-destructive/5 text-destructive rounded-md border px-3 py-2 text-sm'
        >
          {error}
        </div>
      )}

      {result && (
        <div className={isLoading ? 'pointer-events-none opacity-60 transition-opacity' : ''}>
          <PreviewResultsTable
            columns={result.columns}
            rows={result.rows}
            filters={appliedFilters}
            filterTypes={filterTypes}
            onFilterChange={handleFilterChange}
            sort={appliedSort}
            onSortChange={handleSortChange}
            filtersDisabled={isLoading || isDisabled}
          />
        </div>
      )}

      <div className='flex flex-wrap items-center gap-2 text-sm'>
        <label htmlFor='data-mart-preview-limit' className='text-muted-foreground'>
          Limit
        </label>
        <Input
          id='data-mart-preview-limit'
          type='number'
          min={1}
          max={PREVIEW_MAX_LIMIT}
          value={limitInput}
          onChange={e => {
            setLimitInput(e.target.value);
          }}
          onKeyDown={e => {
            if (e.key === 'Enter' && pendingLimit !== null) {
              restart({ limit: pendingLimit });
            }
          }}
          className='h-8 w-24'
        />
        {pendingLimit !== null && (
          <Button
            size='sm'
            disabled={isLoading || isDisabled}
            onClick={() => {
              restart({ limit: pendingLimit });
            }}
          >
            Update
          </Button>
        )}
        <span className='text-muted-foreground'>
          {parsedLimit === null
            ? `Enter a number from 1 to ${String(PREVIEW_MAX_LIMIT)}`
            : 'rows fetched from warehouse'}
        </span>
        {result?.truncated && pendingLimit === null && (
          <span className='text-muted-foreground text-xs'>
            · More rows match — raise the limit to see them.
          </span>
        )}
      </div>
    </div>
  );
}
