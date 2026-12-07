import {
  DataMartRunStatus,
  DataMartRunTriggerType,
  DataMartRunType,
  isDataMartRunActive,
} from '../../../shared';
import type { DataMartRunItem } from '../types';

export function findTerminalTrackedManualConnectorRun(
  runs: readonly DataMartRunItem[],
  trackedRunId: string | null
): DataMartRunItem | null {
  if (!trackedRunId) return null;

  const trackedRun = runs.find(run => run.id === trackedRunId);
  if (
    trackedRun?.type !== DataMartRunType.CONNECTOR ||
    trackedRun.triggerType !== DataMartRunTriggerType.MANUAL ||
    isDataMartRunActive(trackedRun)
  ) {
    return null;
  }

  return trackedRun;
}

export function countSuccessfulManualConnectorRuns(runs: readonly DataMartRunItem[]): number {
  return runs.filter(
    run =>
      run.status === DataMartRunStatus.SUCCESS &&
      run.triggerType === DataMartRunTriggerType.MANUAL &&
      run.type === DataMartRunType.CONNECTOR
  ).length;
}
