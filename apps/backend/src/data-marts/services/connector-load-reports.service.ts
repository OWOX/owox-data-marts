import { Injectable, Logger } from '@nestjs/common';
import { castError } from '@owox/internal-helpers';
import { RunType } from '../../common/scheduler/shared/types';
import { DataMartRun } from '../entities/data-mart-run.entity';
import { Report } from '../entities/report.entity';
import { DataMartRunStatus } from '../enums/data-mart-run-status.enum';
import {
  nextBackfillChainStepAfterRun,
  readBackfillChainMeta,
} from '../utils/manual-backfill-range';
import { DataMartRunService } from './data-mart-run.service';
import { ReportRunService } from './report-run.service';
import { ReportService } from './report.service';

/** Runs the reports flagged "run after connector run" once a connector load has landed. */
@Injectable()
export class ConnectorLoadReportsService {
  private readonly logger = new Logger(ConnectorLoadReportsService.name);

  constructor(
    private readonly reportService: ReportService,
    private readonly reportRunService: ReportRunService,
    private readonly dataMartRunService: DataMartRunService
  ) {}

  async enqueueAfterLoad(dataMartId: string): Promise<void> {
    const reports = await this.reportService.findRunAfterConnectorRunReports(dataMartId);
    for (const report of reports) {
      const userId = report.runAfterConnectorRunById;
      if (!userId) continue;
      try {
        await this.reportRunService.enqueueReportRun({
          reportId: report.id,
          userId,
          runType: RunType.scheduled,
        });
      } catch (error) {
        const failure = castError(error);
        this.logger.error(
          `Failed to enqueue report ${report.id} after a connector load: ${failure.message}`,
          failure.stack,
          { dataMartId, reportId: report.id }
        );
      }
    }
  }

  /** Delivers a report created after the Data Mart's last load has already finished. */
  async enqueueIfAlreadyLoaded(report: Report, userId: string): Promise<void> {
    if (report.lastRunAt != null) return;
    const dataMartId = report.dataMart.id;
    if (await this.dataMartRunService.findActiveConnectorRun(dataMartId)) return;
    const latest = await this.dataMartRunService.findLatestConnectorRun(dataMartId);
    if (!latest || !isDeliveringLoad(latest)) return;

    await this.reportRunService.enqueueReportRun({
      reportId: report.id,
      userId,
      runType: RunType.scheduled,
    });
  }

  /** Re-runs a report once when a load landed after its last run started, so that run missed it. */
  async enqueueIfLoadedSince(report: Report, since: Date): Promise<void> {
    const dataMartId = report.dataMart.id;
    const current = (await this.reportService.findRunAfterConnectorRunReports(dataMartId)).find(
      candidate => candidate.id === report.id
    );
    const userId = current?.runAfterConnectorRunById;
    if (!userId) return;
    const latest = await this.dataMartRunService.findLatestConnectorRun(dataMartId);
    if (!latest || !isDeliveringLoad(latest)) return;
    if (!latest.finishedAt || latest.finishedAt <= since) return;

    await this.reportRunService.enqueueReportRun({
      reportId: report.id,
      userId,
      runType: RunType.scheduled,
    });
  }
}

/** A finished load whose data is complete: a backfill segment whose chain continues is not. */
function isDeliveringLoad(run: DataMartRun): boolean {
  if (!hasLoaded(run)) return false;
  const meta = readBackfillChainMeta(run.additionalParams);
  return !meta || nextBackfillChainStepAfterRun(run, meta).action !== 'continue';
}

function hasLoaded(run: DataMartRun): boolean {
  if (run.status === DataMartRunStatus.SUCCESS) return true;
  return (
    run.status === DataMartRunStatus.FAILED &&
    (run.loaded || readBackfillChainMeta(run.additionalParams)?.anyLoaded === true)
  );
}
