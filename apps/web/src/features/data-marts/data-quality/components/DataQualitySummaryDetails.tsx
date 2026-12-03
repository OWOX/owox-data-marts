import { PopoverTitle } from '@owox/ui/components/popover';
import { cn } from '@owox/ui/lib/utils';
import { LoaderCircle, Play } from 'lucide-react';
import type { MouseEvent, Ref } from 'react';
import type { DataQualityCompactSummary } from '../../shared/types';
import {
  DATA_QUALITY_STATUS_TEXT_CLASSES,
  getDataQualityStatusVisual,
} from '../../shared/utils/data-quality-status';
import { formatDateShort } from '../../../../utils/date-formatters';

interface DataQualitySummaryDetailsProps {
  dataMartTitle: string;
  summary: DataQualityCompactSummary;
  /** Owned by the popover owner, so it survives the popover closing while a run starts. */
  isStartingQuality: boolean;
  onOpenQuality: () => void;
  /** Without it, the details offer only Open. */
  onRunQuality?: () => void;
  openActionRef?: Ref<HTMLButtonElement>;
}

function pluralize(count: number, singular: string): string {
  return `${count} ${singular}${count === 1 ? '' : 's'}`;
}

/** The "Data Quality checks" summary with its Open and Run checks actions, for a popover. */
export function DataQualitySummaryDetails({
  dataMartTitle,
  summary,
  isStartingQuality,
  onOpenQuality,
  onRunQuality,
  openActionRef,
}: DataQualitySummaryDetailsProps) {
  const presentation = getDataQualityStatusVisual(summary);
  const isActive = presentation.isActive;
  const timeLabel =
    summary.state === 'QUEUED'
      ? 'Queued'
      : summary.state === 'RUNNING'
        ? 'Started'
        : 'Last checked';

  function handleOpenQualityClick(event: MouseEvent<HTMLButtonElement>) {
    event.stopPropagation();
    event.preventDefault();
    onOpenQuality();
  }

  function handleRunQualityClick(event: MouseEvent<HTMLButtonElement>) {
    event.stopPropagation();
    event.preventDefault();
    onRunQuality?.();
  }

  return (
    <>
      <div className='border-border flex items-center justify-between gap-3 border-b pb-2'>
        <PopoverTitle className='text-sm font-semibold whitespace-nowrap'>
          Data Quality checks
        </PopoverTitle>
        <span
          className={`${DATA_QUALITY_STATUS_TEXT_CLASSES[presentation.tone]} shrink-0 font-medium whitespace-nowrap`}
        >
          {presentation.label}
        </span>
      </div>
      <div className='text-muted-foreground space-y-1 py-2'>
        {summary.enabledChecks > 0 && <p>{summary.enabledChecks} enabled</p>}
        {isActive ? (
          <p>Terminal results will be available after this run finishes.</p>
        ) : (
          <>
            {summary.passedChecks > 0 && <p>{summary.passedChecks} passed</p>}
            {summary.notApplicableChecks > 0 && <p>{summary.notApplicableChecks} not applicable</p>}
            {summary.errorChecks > 0 && <p>{pluralize(summary.errorChecks, 'execution error')}</p>}
            {summary.errorFindings > 0 && (
              <p>{pluralize(summary.errorFindings, 'critical finding')}</p>
            )}
            {summary.warningFindings > 0 && (
              <p>{pluralize(summary.warningFindings, 'warning finding')}</p>
            )}
            {summary.noticeFindings > 0 && (
              <p>{pluralize(summary.noticeFindings, 'notice finding')}</p>
            )}
          </>
        )}
        {summary.lastRunAt && (
          <p className='text-foreground pt-2 pb-1 font-medium'>
            {`${timeLabel} ${formatDateShort(summary.lastRunAt)}`}
          </p>
        )}
      </div>
      <div className={cn('grid gap-2', onRunQuality && 'grid-cols-2')}>
        <button
          ref={openActionRef}
          type='button'
          className='border-input bg-background hover:bg-muted inline-flex cursor-pointer items-center justify-center rounded-md border px-3 py-1.5 font-medium transition-colors'
          aria-label={`Open Data Quality page for ${dataMartTitle}`}
          onPointerDown={event => {
            event.stopPropagation();
          }}
          onClick={handleOpenQualityClick}
        >
          Open
        </button>
        {onRunQuality && (
          <button
            type='button'
            className='bg-primary text-primary-foreground hover:bg-primary/90 inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md px-3 py-1.5 font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50'
            aria-label={`Run Quality for ${dataMartTitle}`}
            title={isActive ? 'A Data Quality run is already active' : undefined}
            disabled={isActive || isStartingQuality}
            onPointerDown={event => {
              event.stopPropagation();
            }}
            onClick={handleRunQualityClick}
          >
            {isStartingQuality ? (
              <LoaderCircle className='size-3.5 animate-spin' aria-hidden='true' />
            ) : (
              <Play className='size-3.5' aria-hidden='true' />
            )}
            {isStartingQuality ? 'Starting…' : 'Run checks'}
          </button>
        )}
      </div>
    </>
  );
}
