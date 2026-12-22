import { ReportStatusEnum } from '../../data-marts/reports/shared/enums/report-status.enum';
import type { ReportResponseDto } from '../../data-marts/reports/shared/services/types';
import { DataMartRunStatus } from '../../data-marts/shared/enums';
import type { DataMartRunResponseDto } from '../../data-marts/shared/types/api';
import type { QuickSetupApi } from './api';
import { RUNS_LIMIT, catchUp, latestConnectorRun } from './catch-up';
import type { QuickSetupStore } from './state';

const START_LOAD_AFTER_MS = 120_000;

export type ProgressState =
  | 'waiting'
  | 'loading'
  | 'cancelled'
  | 'restricted'
  | 'loaded'
  | 'failed';

const STATE: Record<DataMartRunStatus, ProgressState> = {
  [DataMartRunStatus.PENDING]: 'loading',
  [DataMartRunStatus.RUNNING]: 'loading',
  [DataMartRunStatus.INTERRUPTED]: 'loading',
  [DataMartRunStatus.CANCELLED]: 'cancelled',
  [DataMartRunStatus.RESTRICTED]: 'restricted',
  [DataMartRunStatus.SUCCESS]: 'loaded',
  [DataMartRunStatus.FAILED]: 'failed',
};

export function progressView(
  run: { status: string } | undefined,
  sinceStartMs: number
): { state: ProgressState; canStartLoad: boolean } {
  if (!run) return { state: 'waiting', canStartLoad: sinceStartMs >= START_LOAD_AFTER_MS };
  const state = STATE[run.status as DataMartRunStatus];
  return { state, canStartLoad: state === 'cancelled' || state === 'restricted' };
}

export async function pollProgress(ctx: {
  api: QuickSetupApi;
  store: QuickSetupStore;
  handled: Set<string>;
  nowMs: number;
}): Promise<DataMartRunResponseDto | undefined> {
  const { api, store, nowMs } = ctx;
  const dataMartId = store.current().ids.dataMartId;
  if (!dataMartId) return undefined;
  const run = latestConnectorRun((await api.getRuns(dataMartId, RUNS_LIMIT)).runs);
  if (!run) return undefined;
  if (STATE[run.status] !== 'loading' && store.current().terminalSeenAtMs?.[run.id] === undefined) {
    store.markTerminalSeen(run.id, nowMs);
  }
  await catchUp({ ...ctx, run });
  return run;
}

export function deliverySettled(
  connector: boolean,
  run: { status: string; loaded: boolean } | undefined,
  reports: Pick<ReportResponseDto, 'lastRunAt' | 'lastRunStatus'>[]
): boolean {
  if (connector) {
    const status = run?.status as DataMartRunStatus;
    if (!run || STATE[status] === 'loading') return false;
    const delivers =
      status === DataMartRunStatus.SUCCESS || (status === DataMartRunStatus.FAILED && run.loaded);
    if (!delivers) return true;
  }
  return reports.every(
    r =>
      r.lastRunStatus === ReportStatusEnum.ERROR ||
      (r.lastRunAt != null && r.lastRunStatus !== ReportStatusEnum.RUNNING)
  );
}
