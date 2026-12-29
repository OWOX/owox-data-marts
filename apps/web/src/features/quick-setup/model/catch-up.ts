import type { ReportResponseDto } from '../../data-marts/reports/shared/services/types';
import { DataMartRunStatus, DataMartRunType } from '../../data-marts/shared/enums';
import type { DataMartRunResponseDto } from '../../data-marts/shared/types/api';
import type { QuickSetupApi } from './api';
import type { QuickSetupStore } from './state';

export const FINISHED = new Set<string>([DataMartRunStatus.SUCCESS, DataMartRunStatus.FAILED]);

const CATCH_UP_GRACE_MS = 20_000;
export const RUNS_LIMIT = 50;

type Run = Pick<DataMartRunResponseDto, 'status' | 'loaded'>;
type FlaggedReport = Partial<Pick<ReportResponseDto, 'lastRunAt' | 'runAfterConnectorRun'>>;

export function shouldCatchUp(
  run: { status: string; loaded: boolean },
  report: FlaggedReport,
  firstSeenTerminalAtMs: number,
  nowMs: number
): boolean {
  const status = run.status as DataMartRunStatus;
  return (
    (status === DataMartRunStatus.SUCCESS || (status === DataMartRunStatus.FAILED && run.loaded)) &&
    nowMs - firstSeenTerminalAtMs >= CATCH_UP_GRACE_MS &&
    report.runAfterConnectorRun === true &&
    report.lastRunAt == null
  );
}

export const latestConnectorRun = <T extends { type: string }>(runs: T[]): T | undefined =>
  runs.find(r => (r.type as DataMartRunType) === DataMartRunType.CONNECTOR);

export async function catchUp(ctx: {
  api: QuickSetupApi;
  store: QuickSetupStore;
  run: Run & { id: string };
  handled: Set<string>;
  nowMs: number;
}): Promise<void> {
  const { api, store, run, handled, nowMs } = ctx;
  const { ids, terminalSeenAtMs } = store.current();
  const seenAtMs = terminalSeenAtMs?.[run.id];
  const dataMartId = ids.dataMartId;
  if (seenAtMs === undefined || !dataMartId) return;
  const due = (report: FlaggedReport) => shouldCatchUp(run, report, seenAtMs, nowMs);
  if (!due({ lastRunAt: null, runAfterConnectorRun: true })) return;

  const own = Object.values(ids.reportIds);
  if (own.every(id => handled.has(id))) return;
  const listed = (await api.listReports(dataMartId)).filter(r => own.includes(r.id));
  listed
    .filter(r => r.lastRunAt != null || r.runAfterConnectorRun !== true)
    .forEach(r => handled.add(r.id));
  const reports = listed.filter(r => !handled.has(r.id) && due(r));
  await Promise.allSettled(
    reports.map(async ({ id }) => {
      handled.add(id);
      try {
        const [report, { runs }] = await Promise.all([
          api.getReport(id),
          api.getRuns(dataMartId, RUNS_LIMIT),
        ]);
        if (latestConnectorRun(runs)?.id !== run.id || !due(report)) return;
        await api.runReport(id);
        await api.getReport(id);
      } finally {
        handled.delete(id);
      }
    })
  );
}
