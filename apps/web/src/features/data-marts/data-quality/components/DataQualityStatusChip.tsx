import { Badge } from '@owox/ui/components/badge';
import { Popover, PopoverContent, PopoverTrigger } from '@owox/ui/components/popover';
import { cn } from '@owox/ui/lib/utils';
import { Loader2, Shield, ShieldAlert, ShieldCheck, ShieldX } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useNavigate } from 'react-router';
import type { DataQualityCompactSummary } from '../../shared/types';
import {
  getDataQualityStatusVisual,
  hasNoApplicableChecks,
} from '../../shared/utils/data-quality-status';
import { useDataQualityConfig, useDataQualitySummary } from '../model/use-data-quality-workspace';
import { useStartDataQualityRun } from '../model/use-start-data-quality-run';
import { DataQualitySummaryDetails } from './DataQualitySummaryDetails';

interface DataQualityStatusChipProps {
  projectId: string;
  dataMartId: string;
  dataMartTitle: string;
}

function getChipStatus(summary: DataQualityCompactSummary): {
  label: string;
  icon: LucideIcon;
  className: string;
} {
  // A run where no check could apply ends PASSED. Show it as the status utilities do.
  if (!hasNoApplicableChecks(summary)) {
    switch (summary.state) {
      case 'PASSED':
        return {
          label: 'All checks passed',
          icon: ShieldCheck,
          className: 'border-success/40 bg-success/10 text-success',
        };
      case 'ISSUES':
        return {
          label: summary.failedChecks === 1 ? '1 issue' : `${summary.failedChecks} issues`,
          icon: ShieldAlert,
          className: 'border-warning/40 bg-warning/10 text-warning',
        };
      case 'EXECUTION_FAILED':
        return {
          label: 'Failed',
          icon: ShieldX,
          className: 'border-destructive/40 bg-destructive/10 text-destructive',
        };
      case 'QUEUED':
      case 'RUNNING':
        return {
          label: 'Running',
          icon: Loader2,
          className: 'border-primary/40 bg-primary/10 text-primary',
        };
      case 'NEVER_RUN':
        return { label: 'Not checked', icon: Shield, className: 'text-muted-foreground' };
    }
  }
  return {
    label: getDataQualityStatusVisual(summary).label,
    icon: Shield,
    className: 'text-muted-foreground',
  };
}

/** The Data Quality status of a Data Mart; a click opens the checks summary. */
export function DataQualityStatusChip({
  projectId,
  dataMartId,
  dataMartTitle,
}: DataQualityStatusChipProps) {
  const { data: summary } = useDataQualitySummary(projectId, dataMartId);
  const { startRun, isStarting } = useStartDataQualityRun(projectId);

  if (!summary) return null;

  const { label, icon: Icon, className } = getChipStatus(summary);
  const isActive = getDataQualityStatusVisual(summary).isActive;

  function runQuality() {
    if (isActive || isStarting) return;
    void startRun(dataMartId);
  }

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Badge asChild variant='outline' className={cn('cursor-pointer', className)}>
          <button type='button' aria-label={`Data Quality: ${label}. Show details`}>
            <Icon className={cn(Icon === Loader2 && 'animate-spin')} aria-hidden='true' />
            {label}
          </button>
        </Badge>
      </PopoverTrigger>
      <PopoverContent
        align='start'
        aria-label={`Data Quality checks for ${dataMartTitle}`}
        className='p-3 text-xs'
      >
        <ChipSummary
          projectId={projectId}
          dataMartId={dataMartId}
          dataMartTitle={dataMartTitle}
          summary={summary}
          isStarting={isStarting}
          onRun={runQuality}
        />
      </PopoverContent>
    </Popover>
  );
}

/** Mounts with the open popover, so the run permission loads only when the summary shows. */
function ChipSummary({
  projectId,
  dataMartId,
  dataMartTitle,
  summary,
  isStarting,
  onRun,
}: {
  projectId: string;
  dataMartId: string;
  dataMartTitle: string;
  summary: DataQualityCompactSummary;
  isStarting: boolean;
  onRun: () => void;
}) {
  const navigate = useNavigate();
  const { data: config } = useDataQualityConfig(projectId, dataMartId);
  // An active run makes the Data Mart not eligible for a moment; the action stays, disabled.
  const canRun =
    config !== undefined &&
    (config.permissions.canRun ||
      (config.permissions.canEdit && config.runEligibility.code === 'ACTIVE_RUN'));

  return (
    <DataQualitySummaryDetails
      dataMartTitle={dataMartTitle}
      summary={summary}
      isStartingQuality={isStarting}
      onOpenQuality={() => {
        void navigate(`/ui/${projectId}/data-marts/${dataMartId}/quality`);
      }}
      onRunQuality={canRun ? onRun : undefined}
    />
  );
}
