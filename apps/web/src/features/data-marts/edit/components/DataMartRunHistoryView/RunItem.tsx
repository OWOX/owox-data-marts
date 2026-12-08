import { useCallback, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router';
import { Box, ChevronDown, Download } from 'lucide-react';
import { Button } from '@owox/ui/components/button';
import { UserReference } from '../../../../../shared/components/UserReference';
import { StatusBadge } from './StatusBadge';
import { LogControls } from './LogControls';
import { StructuredLogsView } from './StructuredLogsView';
import { RawLogsView } from './RawLogsView';
import { ConfigurationView } from './ConfigurationView';
import { LoadStatusStrip } from './LoadStatusStrip';
import type { DataMartRunItem } from '../../model/types/data-mart-run';
import { CopyButton } from '@owox/ui/components/common/copy-button';
import { LogViewType, type SortDir } from './types';
import {
  getRunSummaryParts,
  parseLogEntry,
  getStartedAtDisplay,
  getTooltipContent,
  downloadLogs,
  sortLogEntries,
} from './utils';
import { getTriggerTypeIcon } from './icons';
import { categoryLabel, LogCategory } from './log-category';
import { DataMartRunStatus, isConnectorRunResuming } from '../../../shared';
import { useClipboard } from '../../../../../hooks/useClipboard';
import { TypeIcon } from './TypeIcon';
import type { ConnectorListItem } from '../../../../connectors/shared/model/types/connector';
import { Tooltip, TooltipContent, TooltipTrigger } from '@owox/ui/components/tooltip';
import { DataMartRunType } from '../../../shared';
import { DataQualityRunHistoryDetails } from './DataQualityRunHistoryDetails';
import { canCancelDataMartRun } from './cancellable-runs';
import { CancelRunButton } from './CancelRunButton';

interface RunItemProps {
  run: DataMartRunItem;
  isExpanded: boolean;
  onToggle: (runId: string) => void;
  logViewType: LogViewType;
  setLogViewType: (type: LogViewType) => void;
  searchTerm: string;
  setSearchTerm: (term: string) => void;
  cancelDataMartRun: (id: string, runId: string) => Promise<void>;
  dataMartId?: string;
  dataMartConnectorInfo: ConnectorListItem | null;
  dataMartRef?: {
    id: string;
    title: string;
    href: string;
  };
}

export function RunItem({
  run,
  isExpanded,
  onToggle,
  logViewType,
  setLogViewType,
  searchTerm,
  setSearchTerm,
  cancelDataMartRun,
  dataMartId,
  dataMartConnectorInfo,
  dataMartRef,
}: RunItemProps) {
  const { copiedSection, handleCopy } = useClipboard();
  const { projectId = '' } = useParams<{ projectId: string }>();
  const isDataQualityRun = run.type === DataMartRunType.DATA_QUALITY;

  const parsedEntries = useMemo(() => {
    if (run.logs.length === 0 && run.errors.length === 0) return [];
    const parsedLogs = run.logs.map((log, index) => parseLogEntry(log, index));
    const parsedErrors = run.errors.map((error, index) =>
      parseLogEntry(error, run.logs.length + index, true)
    );
    return [...parsedLogs, ...parsedErrors];
  }, [run.logs, run.errors]);

  const [hiddenCategories, setHiddenCategories] = useState<Set<LogCategory>>(new Set());
  const [sortDir, setSortDir] = useState<SortDir>('desc');

  const categoryFilters = useMemo(() => {
    const counts = new Map<LogCategory, number>();
    for (const entry of parsedEntries) {
      counts.set(entry.category, (counts.get(entry.category) ?? 0) + 1);
    }
    return [...counts.entries()].map(([category, count]) => ({
      category,
      label: categoryLabel(category),
      count,
    }));
  }, [parsedEntries]);

  const activeCategories = useMemo(
    () =>
      new Set(
        categoryFilters.map(f => f.category).filter(category => !hiddenCategories.has(category))
      ),
    [categoryFilters, hiddenCategories]
  );

  const toggleCategory = useCallback((category: LogCategory) => {
    setHiddenCategories(prev => {
      const next = new Set(prev);
      if (next.has(category)) {
        next.delete(category);
      } else {
        next.add(category);
      }
      return next;
    });
  }, []);

  const filteredLogs = useMemo(() => {
    // Data quality runs render their diagnostics without the search box or category chips,
    // so there is nothing to filter by.
    if (isDataQualityRun) return parsedEntries;
    return parsedEntries.filter(log => {
      const matchesSearch =
        searchTerm === '' ||
        log.message.toLowerCase().includes(searchTerm.toLowerCase()) ||
        categoryLabel(log.category).toLowerCase().includes(searchTerm.toLowerCase());
      const matchesCategory = !hiddenCategories.has(log.category);
      return matchesSearch && matchesCategory;
    });
  }, [isDataQualityRun, parsedEntries, searchTerm, hiddenCategories]);

  const sortedLogs = useMemo(() => sortLogEntries(filteredLogs, sortDir), [filteredLogs, sortDir]);

  // A connector run that waits to resume after a restart looks like a running run.
  const resuming = isConnectorRunResuming(run);
  const isLive = run.status === DataMartRunStatus.RUNNING || resuming;
  const restricted = run.status === DataMartRunStatus.RESTRICTED;

  const renderLogsContent = useCallback(() => {
    if (logViewType === LogViewType.STRUCTURED) {
      return (
        <StructuredLogsView
          logs={sortedLogs}
          isLive={isLive}
          newestFirst={sortDir === 'desc'}
          restricted={restricted}
        />
      );
    } else if (logViewType === LogViewType.RAW) {
      return <RawLogsView logs={run.logs} errors={run.errors} />;
    } else {
      return (
        <ConfigurationView
          definitionRun={run.definitionRun}
          reportDefinition={run.reportDefinition}
          insightDefinition={run.insightDefinition}
          insightTemplateDefinition={run.insightTemplateDefinition}
          additionalParams={run.additionalParams}
        />
      );
    }
  }, [
    logViewType,
    sortedLogs,
    sortDir,
    isLive,
    restricted,
    run.logs,
    run.errors,
    run.definitionRun,
    run.reportDefinition,
    run.insightDefinition,
    run.insightTemplateDefinition,
    run.additionalParams,
  ]);

  const startedAtValue = getStartedAtDisplay(run);
  const tooltipContent = getTooltipContent(run);
  const [runDescription, reportTitle] = getRunSummaryParts(run, dataMartConnectorInfo?.displayName);
  const startedAtContent = (
    <Tooltip>
      <TooltipTrigger asChild>
        <div className='text-foreground flex shrink-0 items-center font-mono text-sm font-medium whitespace-nowrap'>
          {startedAtValue}
        </div>
      </TooltipTrigger>
      <TooltipContent>
        <div className='space-y-1'>
          <div>Started At: {tooltipContent.startedAt}</div>
          <div>Finished At: {tooltipContent.finishedAt}</div>
          {tooltipContent.duration && <div>Duration: {tooltipContent.duration}</div>}
        </div>
      </TooltipContent>
    </Tooltip>
  );
  const runSummaryContent = (
    <div className='text-muted-foreground flex min-w-0 flex-1 items-center gap-2 text-sm'>
      {getTriggerTypeIcon(run.triggerType)}
      <div className='inline-flex min-w-0 items-center gap-2'>
        <span className='shrink-0'>{runDescription}</span>
        {run.createdByUser && (
          <>
            {' by '}
            <UserReference userProjection={run.createdByUser} />
          </>
        )}
        {reportTitle && (
          <>
            {' • '}
            <span className='truncate'>{reportTitle}</span>
          </>
        )}
      </div>
    </div>
  );
  const mainRowContent = dataMartRef ? (
    <div className='flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1'>
      {startedAtContent}
      {runSummaryContent}
    </div>
  ) : (
    <div className='flex min-w-0 items-center gap-3'>
      {startedAtContent}
      {runSummaryContent}
    </div>
  );

  return (
    <div className='dm-card-block !gap-1'>
      {dataMartRef && (
        <div className='h-4 min-w-0 leading-4'>
          <Tooltip>
            <TooltipTrigger asChild>
              <Link
                to={dataMartRef.href}
                onClick={event => {
                  event.stopPropagation();
                }}
                className='text-muted-foreground hover:text-primary inline-flex h-4 max-w-full items-center gap-1.5 text-xs leading-4 font-medium transition-colors'
              >
                <Box className='h-3.5 w-3.5 shrink-0' />
                <span className='truncate'>{dataMartRef.title}</span>
              </Link>
            </TooltipTrigger>
            <TooltipContent>Open Data Mart</TooltipContent>
          </Tooltip>
        </div>
      )}

      <div
        className='flex cursor-pointer items-center justify-between gap-4'
        onClick={() => {
          onToggle(run.id);
        }}
      >
        <div className='flex min-w-0 flex-1 items-center gap-3'>
          <TypeIcon type={run.type} base64Icon={dataMartConnectorInfo?.logoBase64} />
          <div className='min-w-0 flex-1'>{mainRowContent}</div>
        </div>

        <div className='flex shrink-0 items-center gap-2'>
          <StatusBadge
            status={run.status}
            type={run.type}
            startedAt={run.startedAt}
            qualitySummary={run.qualitySummary}
          />
          <ChevronDown
            className={`text-muted-foreground h-4 w-4 transition-transform ${
              isExpanded ? 'rotate-180' : ''
            }`}
          />
        </div>
      </div>

      {isExpanded && (
        <div
          className='border-border bg-muted/30 mt-4 space-y-4 border-t p-4'
          data-testid='runLogView'
        >
          <div className='flex items-center'>
            <h3 className='text-foreground mr-2 font-medium'>Run ID: {run.id}</h3>
            <CopyButton
              text={run.id}
              section='run-id'
              onCopy={handleCopy}
              copiedSection={copiedSection}
              iconOnly={true}
            />
          </div>

          {isDataQualityRun && dataMartId ? (
            <>
              {canCancelDataMartRun(run.type, run.status) && (
                <div className='flex justify-end'>
                  <CancelRunButton
                    runId={run.id}
                    dataMartId={dataMartId}
                    cancelDataMartRun={cancelDataMartRun}
                    variant='destructive'
                    className='flex items-center gap-2'
                    iconClassName='h-4 w-4'
                    labelClassName='inline'
                    isDataQuality
                  />
                </div>
              )}
              <DataQualityRunHistoryDetails
                projectId={projectId}
                dataMartId={dataMartId}
                runId={run.id}
              />
              {filteredLogs.length > 0 && (
                <section className='space-y-3' aria-labelledby={`run-diagnostics-${run.id}`}>
                  <div className='flex items-center justify-between gap-3'>
                    <h3 id={`run-diagnostics-${run.id}`} className='font-medium'>
                      Run diagnostics
                    </h3>
                    <Button
                      type='button'
                      variant='outline'
                      size='sm'
                      aria-label='Download diagnostics JSON'
                      onClick={event => {
                        event.stopPropagation();
                        downloadLogs(run);
                      }}
                    >
                      <Download className='size-4' aria-hidden='true' />
                      JSON
                    </Button>
                  </div>
                  <StructuredLogsView logs={filteredLogs} restricted={restricted} />
                </section>
              )}
            </>
          ) : (
            <>
              <LogControls
                logViewType={logViewType}
                setLogViewType={setLogViewType}
                searchTerm={searchTerm}
                setSearchTerm={setSearchTerm}
                run={run}
                cancelDataMartRun={cancelDataMartRun}
                dataMartId={dataMartId}
                categoryFilters={categoryFilters}
                activeCategories={activeCategories}
                onToggleCategory={toggleCategory}
                sortDir={sortDir}
                onToggleSort={() => {
                  setSortDir(d => (d === 'desc' ? 'asc' : 'desc'));
                }}
              />

              <LoadStatusStrip
                entries={parsedEntries}
                startedAt={run.startedAt}
                finishedAt={resuming ? null : run.finishedAt}
                isLive={isLive}
              />

              {renderLogsContent()}
            </>
          )}
        </div>
      )}
    </div>
  );
}
