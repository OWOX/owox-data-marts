import { capitalizeFirstLetter } from '../../../../../utils';
import {
  formatDateTime,
  formatDuration,
  formatTimestamp,
} from '../../../../../utils/date-formatters';
import { DataMartRunType, isConnectorRunResuming } from '../../../shared';
import type { DataMartRunItem } from '../../model';
import type { DataMartDefinitionConfig } from '../../model/types/data-mart-definition-config';
import type { LogEntry, SortDir } from './types';
import { LogLevel } from './types';
import { LogCategory, categorize, severityOf, relabelStatusMessage } from './log-category';
import { BACKFILL_SEGMENT_METRIC } from './load-status';

const toSortTime = (iso: string | null | undefined): number => {
  if (!iso) return 0;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? 0 : t;
};

/**
 * Sort log entries by `sortTime` in the requested direction, breaking ties by the
 * original emission order (array position). Consecutively-emitted events — e.g. a
 * storage "MERGE completed" log and the `rows_written` analytic emitted right after
 * it — routinely share an identical millisecond `at`. A plain stable sort leaves
 * such ties in insertion order, so newest-first would wrongly show the
 * earlier-emitted entry on top. Applying the direction to the position tiebreaker
 * keeps ties ordered consistently with the primary sort. Returns a new array;
 * the input is not mutated.
 */
export const sortLogEntries = (entries: LogEntry[], sortDir: SortDir): LogEntry[] => {
  const dir = sortDir === 'desc' ? -1 : 1;
  return entries
    .map((entry, index) => ({ entry, index }))
    .sort(
      (a, b) =>
        dir * ((a.entry.sortTime ?? 0) - (b.entry.sortTime ?? 0)) || dir * (a.index - b.index)
    )
    .map(x => x.entry);
};

// Attach the display category/severity derived from the parsed metadata + message.
const withCategory = (entry: Omit<LogEntry, 'category' | 'severity'>): LogEntry => {
  const type = (entry.metadata?.type as string | null | undefined) ?? null;
  const eventType = (entry.metadata?.eventType as string | null | undefined) ?? null;
  // A plain-text entry of the run's errors has no message type to categorize it by (HTTP data
  // and Excel runs record errors that way); it is still an error.
  const typed = categorize(type, eventType, entry.message);
  const category =
    typed === LogCategory.UNKNOWN && entry.level === LogLevel.ERROR ? LogCategory.ERROR : typed;
  const message = relabelStatusMessage(type, entry.message);
  return { ...entry, message, category, severity: severityOf(category) };
};

// Mirrors ConnectorMessageType.WARNING ('addWarningToCurrentStatus') from the backend enum —
// the web app has no shared reference to it, since logs/errors arrive as raw JSON strings.
const WARNING_MESSAGE_TYPE = 'addWarningToCurrentStatus';

/**
 * Whether a persisted entry from the run's `errors` array is a classified warning
 * rather than a genuine failure. Both share that array, so any view rendering it has
 * to partition them or it will present warnings as errors.
 */
export const isPersistedWarning = (raw: string): boolean => {
  try {
    return (JSON.parse(raw) as { type?: unknown }).type === WARNING_MESSAGE_TYPE;
  } catch {
    return false;
  }
};

const resolveLogLevel = (isError: boolean, messageType?: string | null): LogLevel => {
  if (messageType === WARNING_MESSAGE_TYPE) {
    return LogLevel.WARNING;
  }
  return isError ? LogLevel.ERROR : LogLevel.INFO;
};

export const parseLogEntry = (log: string, index: number, isError = false): LogEntry => {
  // Split log into lines for multiline format
  const lines = log.split('\n').filter(line => line.trim() !== '');

  if (lines.length >= 3) {
    // Format: timestamp\ntype\nmessage
    const timestamp = lines[0];
    const type = lines[1];
    const message = lines.slice(2).join('\n');

    // Check if timestamp looks like ISO format
    if (timestamp.includes('T') && timestamp.includes('Z')) {
      // Try to parse message as JSON to extract type and at
      const processedMessage = processJSONMessage(message);

      return withCategory({
        id: `log-${index.toString()}`,
        timestamp: formatTimestamp(timestamp),
        level: resolveLogLevel(isError, processedMessage.metadata?.type as string | undefined),
        message: processedMessage.message,
        // Spread the parsed metadata first so analytics fields (metric/value/node/date)
        // survive; only at/type/eventType need the multiline format's own fallbacks.
        metadata: {
          ...processedMessage.metadata,
          at: processedMessage.metadata?.at
            ? formatTimestamp(processedMessage.metadata.at as string)
            : formatTimestamp(timestamp),
          type: processedMessage.metadata?.type ?? (type !== 'unknown' ? type : null),
          eventType: processedMessage.metadata?.eventType ?? null,
        },
        sortTime: toSortTime((processedMessage.metadata?.at as string | undefined) ?? timestamp),
      });
    }
  }

  const structuredMatch = /^\[(.*?)\]\s*\[(.*?)\]\s*(.*)$/.exec(log);
  if (structuredMatch) {
    const processedMessage = processJSONMessage(structuredMatch[3]);

    return withCategory({
      id: `log-${index.toString()}`,
      timestamp: formatTimestamp(structuredMatch[1]),
      level:
        processedMessage.metadata?.type === WARNING_MESSAGE_TYPE
          ? LogLevel.WARNING
          : isError
            ? LogLevel.ERROR
            : (structuredMatch[2] as LogLevel),
      message: processedMessage.message,
      metadata: processedMessage.metadata?.at
        ? {
            ...processedMessage.metadata,
            at: formatTimestamp(processedMessage.metadata.at as string),
          }
        : processedMessage.metadata,
      sortTime: toSortTime(
        (processedMessage.metadata?.at as string | undefined) ?? structuredMatch[1]
      ),
    });
  }

  // Fallback for simple logs
  const processedMessage = processJSONMessage(log);
  return withCategory({
    id: `log-${index.toString()}`,
    timestamp: 'N/A',
    level: resolveLogLevel(isError, processedMessage.metadata?.type as string | undefined),
    message: processedMessage.message,
    metadata: processedMessage.metadata?.at
      ? {
          ...processedMessage.metadata,
          at: formatTimestamp(processedMessage.metadata.at as string),
        }
      : processedMessage.metadata,
    sortTime: toSortTime(processedMessage.metadata?.at as string | undefined),
  });
};

/** Tags of a `backfill_segment` marker that the load status strip reads. */
const BACKFILL_SEGMENT_TAG_KEYS = [
  'phase',
  'segmentStart',
  'segmentEnd',
  'backfillStart',
  'backfillEnd',
  'segmentsTotal',
  'loadedThrough',
  'chainContinues',
  'chainEnd',
] as const;

export const processJSONMessage = (
  message: string
): { message: string; metadata?: Record<string, string | number | boolean | null> } => {
  try {
    const parsed = JSON.parse(message) as Record<string, string | number | boolean | null>;

    if (typeof parsed === 'object') {
      const metadata: Record<string, string | number | boolean | null> = {};
      const processedObj = { ...parsed } as Record<string, string | number | boolean | null>;

      // Extract type and at fields
      if ('type' in processedObj) {
        metadata.type = processedObj.type as string;
        delete processedObj.type;
      }

      if ('at' in processedObj) {
        metadata.at = processedObj.at as string;
        delete processedObj.at;
      }

      if ('eventType' in processedObj) {
        metadata.eventType = processedObj.eventType as string;
        delete processedObj.eventType;
      }

      if ('metric' in processedObj) {
        metadata.metric = processedObj.metric as string;
        delete processedObj.metric;
      }

      if ('value' in processedObj) {
        metadata.value = processedObj.value as string | number;
        delete processedObj.value;
      }

      if ('tags' in processedObj) {
        const tags = processedObj.tags as unknown;
        if (tags && typeof tags === 'object' && 'node' in tags) {
          metadata.node = (tags as Record<string, unknown>).node as string;
        }
        // Only the segment marker's tags are lifted: other tagged entries (request traces, row
        // counts) carry unrelated keys that must not surface as backfill state.
        if (tags && typeof tags === 'object' && metadata.metric === BACKFILL_SEGMENT_METRIC) {
          for (const key of BACKFILL_SEGMENT_TAG_KEYS) {
            const value = (tags as Record<string, unknown>)[key];
            if (
              typeof value === 'string' ||
              typeof value === 'number' ||
              typeof value === 'boolean'
            ) {
              metadata[key] = value;
            }
          }
        }
        delete processedObj.tags;
      }

      if ('date' in processedObj) {
        metadata.date = processedObj.date as string;
        delete processedObj.date;
      }

      // If only one field remains, show it as plain text
      const remainingKeys = Object.keys(processedObj);
      if (remainingKeys.length === 0) {
        // e.g. REQUESTED_DATE messages carry only type/at/date — surface the date itself.
        return {
          message: typeof metadata.date === 'string' ? metadata.date : '',
          metadata: Object.keys(metadata).length > 0 ? metadata : undefined,
        };
      }
      if (remainingKeys.length === 1) {
        const key = remainingKeys[0];
        const value = processedObj[key] as string;
        return {
          message: typeof value === 'string' ? value : JSON.stringify(value),
          metadata: Object.keys(metadata).length > 0 ? metadata : undefined,
        };
      }

      // If multiple fields remain, show as JSON
      return {
        message: JSON.stringify(processedObj, null, 2),
        metadata: Object.keys(metadata).length > 0 ? metadata : undefined,
      };
    }
  } catch {
    // Not valid JSON, return as is
  }

  return { message };
};

export const getDisplayType = (logEntry: LogEntry): string => {
  if (logEntry.metadata?.type === WARNING_MESSAGE_TYPE) {
    return 'Warning';
  }
  if (logEntry.metadata?.type) {
    return logEntry.metadata.type as string;
  }
  return logEntry.level;
};

export const getRunSummaryParts = (
  run: DataMartRunItem,
  connectorDisplayName: string | null | undefined
) => {
  let title = '';
  let runType = '';
  switch (run.type) {
    case DataMartRunType.CONNECTOR:
      title = connectorDisplayName ?? '';
      runType = 'connector';
      break;
    case DataMartRunType.LOOKER_STUDIO:
      title = 'Data Studio data fetching';
      runType = 'report';
      break;
    case DataMartRunType.GOOGLE_SHEETS_EXPORT:
    case DataMartRunType.EXCEL:
    case DataMartRunType.EMAIL:
    case DataMartRunType.SLACK:
    case DataMartRunType.MS_TEAMS:
    case DataMartRunType.GOOGLE_CHAT:
      title = run.reportDefinition?.title ?? '';
      runType = 'report';
      break;
    case DataMartRunType.INSIGHT:
      title = run.insightDefinition?.title ?? '';
      runType = 'insight';
      break;
    case DataMartRunType.INSIGHT_TEMPLATE:
      title = run.insightTemplateDefinition?.title ?? '';
      runType = 'insight template';
      break;
    case DataMartRunType.AI_ASSISTANT:
      title = run.aiAssistantDefinition?.route ?? '';
      runType = 'ai assistant';
      break;
    case DataMartRunType.HTTP_DATA:
      runType = 'HTTP Data';
      break;
    case DataMartRunType.MCP_QUERY:
      runType = 'MCP query';
      break;
    case DataMartRunType.DATA_QUALITY:
      runType = 'data quality';
      title = getDataQualitySummaryLabel(run);
      break;
    default:
      break;
  }

  const runDescription = capitalizeFirstLetter(`${run.triggerType} ${runType} run`.trim());

  return [runDescription, title];
};

function getDataQualitySummaryLabel(run: DataMartRunItem): string {
  const summary = run.qualitySummary;
  if (!summary) return '';
  if (summary.totalChecks > 0 && summary.notApplicableChecks === summary.totalChecks) {
    return 'Nothing to check · all not applicable';
  }

  const findingCount = summary.errorFindings + summary.warningFindings + summary.noticeFindings;
  if (findingCount > 0) {
    return `${String(findingCount)} finding${findingCount === 1 ? '' : 's'}`;
  }
  switch (summary.state) {
    case 'PASSED':
      return summary.totalChecks > 0
        ? `${String(summary.passedChecks)} of ${String(summary.totalChecks)} checks`
        : 'All checks passed';
    case 'QUEUED':
      return 'Queued';
    case 'RUNNING':
      return 'Running';
    case 'EXECUTION_FAILED':
      return 'Partial results';
    case 'RESTRICTED':
      return 'Restricted';
    case 'CANCELLED':
      return 'Partial results kept';
    case 'ALL_DISABLED':
      return 'Nothing to check · all checks disabled';
    case 'NEVER_RUN':
      return 'Never run';
    default:
      return '';
  }
}

export const downloadLogs = (run: {
  id: string;
  logs: string[];
  errors: string[];
  definitionRun: DataMartDefinitionConfig | null;
}) => {
  const blob = new Blob([JSON.stringify(run, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `datamart-run-${run.id.slice(0, 8)}-logs.json`;
  a.click();
  URL.revokeObjectURL(url);
};

export const getStartedAtDisplay = (run: DataMartRunItem): string => {
  const resolvedDate = run.startedAt ?? run.createdAt;
  return formatDateTime(resolvedDate.toISOString());
};

export const getTooltipContent = (run: DataMartRunItem) => {
  // A resuming run keeps the time of its interruption, which is not its finish.
  const finished = isConnectorRunResuming(run) ? null : run.finishedAt;
  const startedAt = formatDateForTooltipContent(run.startedAt);
  const finishedAt = formatDateForTooltipContent(finished);

  let duration = '';
  if (run.startedAt && finished) {
    duration = formatDuration(run.startedAt, finished);
  }

  return {
    startedAt,
    finishedAt,
    duration,
  };
};

export const formatDateForTooltipContent = (date: Date | null): string => {
  return date ? formatDateTime(date.toISOString()) : 'N/A';
};
