import { DataMartRunStatus } from '../enums/data-mart-run-status.enum';
import { DataMartRunType } from '../enums/data-mart-run-type.enum';

export const CANCELLABLE_DATA_MART_RUN_STATUSES = [
  DataMartRunStatus.PENDING,
  DataMartRunStatus.RUNNING,
];

/**
 * Statuses an executor may still write over. An interrupted connector run is not in this
 * set: only the retry sweep or a cancel moves it.
 */
export const NON_TERMINAL_DATA_MART_RUN_STATUSES = CANCELLABLE_DATA_MART_RUN_STATUSES;

export const STANDARD_REPORT_RUN_TYPES = [
  DataMartRunType.GOOGLE_SHEETS_EXPORT,
  DataMartRunType.EMAIL,
  DataMartRunType.SLACK,
  DataMartRunType.MS_TEAMS,
  DataMartRunType.GOOGLE_CHAT,
];

const STANDARD_REPORT_RUN_TYPE_SET = new Set<DataMartRunType>(STANDARD_REPORT_RUN_TYPES);

/**
 * The statuses in which a run of this type can be cancelled. An interrupted connector run
 * waits for the retry sweep to resume it, so it is still active; an interrupted HTTP Data or
 * Excel run is final.
 */
export function cancellableDataMartRunStatuses(type: DataMartRunType): DataMartRunStatus[] {
  return type === DataMartRunType.CONNECTOR
    ? [...CANCELLABLE_DATA_MART_RUN_STATUSES, DataMartRunStatus.INTERRUPTED]
    : CANCELLABLE_DATA_MART_RUN_STATUSES;
}

export function isCancellableDataMartRunStatus(
  status: DataMartRunStatus,
  type: DataMartRunType
): boolean {
  return cancellableDataMartRunStatuses(type).includes(status);
}

export function isStandardReportRunType(type: DataMartRunType): boolean {
  return STANDARD_REPORT_RUN_TYPE_SET.has(type);
}
