import { Logger } from '@nestjs/common';
import { RunType } from '../../common/scheduler/shared/types';
import { DataMartRunStatus } from '../enums/data-mart-run-status.enum';
import { ConnectorLoadReportsService } from './connector-load-reports.service';

describe('ConnectorLoadReportsService', () => {
  const createService = () => {
    const reportService = { findRunAfterConnectorRunReports: jest.fn().mockResolvedValue([]) };
    const reportRunService = { enqueueReportRun: jest.fn().mockResolvedValue(null) };
    const dataMartRunService = {
      findActiveConnectorRun: jest.fn().mockResolvedValue(null),
      findLatestConnectorRun: jest.fn().mockResolvedValue(null),
    };
    const service = new ConnectorLoadReportsService(
      reportService as never,
      reportRunService as never,
      dataMartRunService as never
    );
    return { service, reportService, reportRunService, dataMartRunService };
  };

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('enqueueAfterLoad', () => {
    it('enqueues each flagged report as a scheduled run acting as the user who set the flag', async () => {
      const { service, reportService, reportRunService } = createService();
      reportService.findRunAfterConnectorRunReports.mockResolvedValue([
        { id: 'report-1', runAfterConnectorRunById: 'user-1' },
        { id: 'report-2', runAfterConnectorRunById: 'user-2' },
      ]);

      await service.enqueueAfterLoad('dm-1');

      expect(reportService.findRunAfterConnectorRunReports).toHaveBeenCalledWith('dm-1');
      expect(reportRunService.enqueueReportRun.mock.calls).toEqual([
        [{ reportId: 'report-1', userId: 'user-1', runType: RunType.scheduled }],
        [{ reportId: 'report-2', userId: 'user-2', runType: RunType.scheduled }],
      ]);
    });

    it('skips a report without the flag owner', async () => {
      const { service, reportService, reportRunService } = createService();
      reportService.findRunAfterConnectorRunReports.mockResolvedValue([
        { id: 'report-1', runAfterConnectorRunById: null },
      ]);

      await service.enqueueAfterLoad('dm-1');

      expect(reportRunService.enqueueReportRun).not.toHaveBeenCalled();
    });

    it('enqueues the other reports when one fails, and logs the failure', async () => {
      const { service, reportService, reportRunService } = createService();
      reportService.findRunAfterConnectorRunReports.mockResolvedValue([
        { id: 'report-1', runAfterConnectorRunById: 'user-1' },
        { id: 'report-2', runAfterConnectorRunById: 'user-2' },
      ]);
      reportRunService.enqueueReportRun.mockRejectedValueOnce(new Error('boom'));

      await service.enqueueAfterLoad('dm-1');

      expect(reportRunService.enqueueReportRun).toHaveBeenCalledTimes(2);
      expect(Logger.prototype.error).toHaveBeenCalled();
    });
  });

  describe('enqueueIfAlreadyLoaded', () => {
    const report = (overrides: Record<string, unknown> = {}) =>
      ({ id: 'report-1', dataMart: { id: 'dm-1' }, lastRunAt: undefined, ...overrides }) as never;

    const enqueueFor = async (
      latest: Record<string, unknown> | null,
      { active = null, reportOverrides = {} }: { active?: unknown; reportOverrides?: object } = {}
    ) => {
      const ctx = createService();
      ctx.dataMartRunService.findActiveConnectorRun.mockResolvedValue(active);
      ctx.dataMartRunService.findLatestConnectorRun.mockResolvedValue(latest);
      await ctx.service.enqueueIfAlreadyLoaded(report(reportOverrides), 'user-1');
      return ctx;
    };

    it.each([
      ['SUCCESS', { status: DataMartRunStatus.SUCCESS, loaded: true }],
      ['FAILED with loaded', { status: DataMartRunStatus.FAILED, loaded: true }],
      [
        'FAILED last segment of a chain that loaded earlier',
        {
          status: DataMartRunStatus.FAILED,
          loaded: false,
          additionalParams: {
            backfill: {
              id: 'chain-1',
              requestedStart: '2026-01-01',
              requestedEnd: '2026-03-03',
              segmentIndex: 2,
              segmentsTotal: 2,
              anyLoaded: true,
            },
          },
        },
      ],
    ])('enqueues once as the caller after a %s load', async (_name, latest) => {
      const { reportRunService, dataMartRunService } = await enqueueFor(latest);

      expect(dataMartRunService.findLatestConnectorRun).toHaveBeenCalledWith('dm-1');
      expect(reportRunService.enqueueReportRun).toHaveBeenCalledTimes(1);
      expect(reportRunService.enqueueReportRun).toHaveBeenCalledWith({
        reportId: 'report-1',
        userId: 'user-1',
        runType: RunType.scheduled,
      });
    });

    it.each([
      ['FAILED without loaded', { status: DataMartRunStatus.FAILED, loaded: false }],
      ['CANCELLED', { status: DataMartRunStatus.CANCELLED, loaded: true }],
      ['RESTRICTED', { status: DataMartRunStatus.RESTRICTED, loaded: false }],
      ['no run', null],
    ])('does not enqueue after %s', async (_name, latest) => {
      const { reportRunService } = await enqueueFor(latest);

      expect(reportRunService.enqueueReportRun).not.toHaveBeenCalled();
    });

    it.each([DataMartRunStatus.PENDING, DataMartRunStatus.RUNNING, DataMartRunStatus.INTERRUPTED])(
      'does not enqueue while a connector run is %s',
      async status => {
        const { reportRunService } = await enqueueFor(
          { status: DataMartRunStatus.SUCCESS, loaded: true },
          { active: { id: 'run-2', status } }
        );

        expect(reportRunService.enqueueReportRun).not.toHaveBeenCalled();
      }
    );

    it('does not enqueue a report that has already run', async () => {
      const { reportRunService } = await enqueueFor(
        { status: DataMartRunStatus.SUCCESS, loaded: true },
        { reportOverrides: { lastRunAt: new Date('2026-12-01') } }
      );

      expect(reportRunService.enqueueReportRun).not.toHaveBeenCalled();
    });
  });
});
