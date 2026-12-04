import { Tooltip, TooltipContent, TooltipTrigger } from '@owox/ui/components/tooltip';
import { ShieldAlert } from 'lucide-react';
import { useMemo, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { DATA_QUALITY_CATEGORY_LABELS } from '../model/data-quality.model';
import {
  DataQualityFieldMarksContext,
  useDataQualityFieldMarks,
  type DataQualityFieldMarks,
} from '../model/data-quality-field-marks';
import { useDataQualityRun, useDataQualitySummary } from '../model/use-data-quality-workspace';

interface DataQualityFieldMarksProviderProps {
  projectId: string;
  dataMartId: string;
  children: ReactNode;
}

/** Gives the schema tables the failed field checks of the latest Data Quality run. */
export function DataQualityFieldMarksProvider({
  projectId,
  dataMartId,
  children,
}: DataQualityFieldMarksProviderProps) {
  const navigate = useNavigate();
  const { data: summary } = useDataQualitySummary(projectId, dataMartId);
  // Without a failed check there is nothing to mark, so the results are not read.
  const runId = summary && summary.failedChecks > 0 ? summary.dataMartRunId : null;
  const { data: run } = useDataQualityRun(projectId, dataMartId, runId);

  const value = useMemo<DataQualityFieldMarks>(() => {
    const checksByField = new Map<string, string[]>();
    for (const result of run?.results ?? []) {
      if (result.status !== 'FAILED' || result.scope.type !== 'FIELD') continue;
      const key = JSON.stringify(result.scope.fieldPath);
      checksByField.set(key, [
        ...(checksByField.get(key) ?? []),
        DATA_QUALITY_CATEGORY_LABELS[result.category],
      ]);
    }
    return {
      failedChecksOf: fieldPath => checksByField.get(JSON.stringify(fieldPath)) ?? [],
      openDataQuality: () => {
        void navigate(`/ui/${projectId}/data-marts/${dataMartId}/quality`);
      },
    };
  }, [run, navigate, projectId, dataMartId]);

  return (
    <DataQualityFieldMarksContext.Provider value={value}>
      {children}
    </DataQualityFieldMarksContext.Provider>
  );
}

/** The mark after a field name that failed Data Quality checks. A click opens Data Quality. */
export function DataQualityFieldMark({ checks }: { checks: readonly string[] }) {
  const { openDataQuality } = useDataQualityFieldMarks();
  if (checks.length === 0) return null;

  const finding =
    checks.length === 1
      ? `${checks[0]} check found issues`
      : `${checks.length} checks found issues`;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type='button'
          aria-label={`${finding}. Open Data Quality`}
          className='text-warning hover:text-warning/80 focus-visible:ring-ring/50 ml-1.5 inline-flex shrink-0 cursor-pointer rounded-sm outline-none focus-visible:ring-[3px]'
          onClick={openDataQuality}
        >
          <ShieldAlert className='size-3.5' aria-hidden='true' />
        </button>
      </TooltipTrigger>
      <TooltipContent>{finding} · Click to open Data Quality</TooltipContent>
    </Tooltip>
  );
}
