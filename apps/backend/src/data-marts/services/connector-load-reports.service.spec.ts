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
      findConnectorRunsFinishedSince: jest.fn().mockResolvedValue([]),
    };
    const service = new ConnectorLoadReportsService(
      reportService as never,
      reportRunService as never,
      dataMartRunService as never
    );
    return { service, reportService, reportRunService, dataMartRunService };
  };

  const failedSegment = (chainOverrides: Record<string, unknown>, loaded: boolean) => ({
    status: DataMartRunStatus.FAILED,
    loaded,
    additionalParams: {
      backfill: {
        id: 'chain-1',
        requestedStart: '2026-01-01',
        requestedEnd: '2026-03-03',
        segmentIndex: 1,
        segmentsTotal: 3,
        ...chainOverrides,
      },
    },
  });

  const failedContinuingSegments = [
    ['FAILED loaded segment', failedSegment({}, true)],
    ['FAILED segment of a chain that loaded earlier', failedSegment({ anyLoaded: true }, false)],
  ] as const;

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

    const segment = (segmentIndex: number, overrides: Record<string, unknown> = {}) => ({
      status: DataMartRunStatus.SUCCESS,
      loaded: true,
      additionalParams: {
        backfill: {
          id: 'chain-1',
          requestedStart: '2026-01-01',
          requestedEnd: '2026-03-03',
          segmentIndex,
          segmentsTotal: 3,
        },
        backfillProgress: { 'config-1': '2026-01-31' },
      },
      ...overrides,
    });

    const enqueueFor = async (
      latest: Record<string, unknown> | null,
      {
        active = null,
        reportOverrides = {},
      }: { active?: unknown; reportOverrides?: Record<string, unknown> } = {}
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

    it('does not enqueue after a segment whose chain continues, with its successor missing', async () => {
      const { reportRunService } = await enqueueFor(segment(1));

      expect(reportRunService.enqueueReportRun).not.toHaveBeenCalled();
    });

    it.each([
      ['the last segment', segment(3)],
      [
        'a successful segment that advanced no progress',
        segment(1, { additionalParams: { backfill: segment(1).additionalParams.backfill } }),
      ],
    ])('enqueues after %s', async (_name, latest) => {
      const { reportRunService } = await enqueueFor(latest);

      expect(reportRunService.enqueueReportRun).toHaveBeenCalledTimes(1);
    });

    it.each(failedContinuingSegments)(
      'does not enqueue after a %s whose chain continues',
      async (_name, latest) => {
        const { reportRunService } = await enqueueFor(latest);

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

  describe('enqueueIfLoadedSince', () => {
    const since = new Date('2026-06-01T10:00:00.000Z');
    const report = { id: 'report-1', dataMart: { id: 'dm-1' } } as never;
    const loaded = (overrides: Record<string, unknown> = {}) => ({
      status: DataMartRunStatus.SUCCESS,
      loaded: true,
      finishedAt: new Date('2026-06-01T10:30:00.000Z'),
      ...overrides,
    });
    const noData = loaded({ status: DataMartRunStatus.FAILED, loaded: false });
    const continuingSegment = loaded({
      additionalParams: {
        backfill: {
          id: 'chain-1',
          requestedStart: '2026-01-01',
          requestedEnd: '2026-03-03',
          segmentIndex: 1,
          segmentsTotal: 3,
        },
        backfillProgress: { 'config-1': '2026-01-31' },
      },
    });

    const run = async (
      finishedSince: Record<string, unknown>[],
      flagged: Record<string, unknown>[] = [{ id: 'report-1', runAfterConnectorRunById: 'owner-1' }]
    ) => {
      const ctx = createService();
      ctx.reportService.findRunAfterConnectorRunReports.mockResolvedValue(flagged);
      ctx.dataMartRunService.findConnectorRunsFinishedSince.mockResolvedValue(finishedSince);
      await ctx.service.enqueueIfLoadedSince(report, since);
      return ctx;
    };

    it('enqueues once as the flag owner when a load finished after the run started', async () => {
      const { reportRunService, reportService, dataMartRunService } = await run([loaded()]);

      expect(reportService.findRunAfterConnectorRunReports).toHaveBeenCalledWith('dm-1');
      expect(dataMartRunService.findConnectorRunsFinishedSince).toHaveBeenCalledWith('dm-1', since);
      expect(reportRunService.enqueueReportRun).toHaveBeenCalledTimes(1);
      expect(reportRunService.enqueueReportRun).toHaveBeenCalledWith({
        reportId: 'report-1',
        userId: 'owner-1',
        runType: RunType.scheduled,
      });
    });

    it('enqueues when a newer run finished without data after the delivering load', async () => {
      const { reportRunService } = await run([noData, loaded()]);

      expect(reportRunService.enqueueReportRun).toHaveBeenCalledTimes(1);
    });

    it('enqueues when a newer run is still active, as only finished runs are listed', async () => {
      const { reportRunService } = await run([loaded()]);

      expect(reportRunService.enqueueReportRun).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['no run finished since', []],
      ['only a FAILED run without data', [noData]],
      ['only a CANCELLED run', [loaded({ status: DataMartRunStatus.CANCELLED })]],
      ['only a segment whose chain continues', [continuingSegment]],
      ['a continuing segment and a run without data', [continuingSegment, noData]],
      ...failedContinuingSegments.map(([name, segment]) => [
        `only a ${name} whose chain continues`,
        [{ ...segment, finishedAt: new Date('2026-06-01T10:30:00.000Z') }],
      ]),
    ] as [string, Record<string, unknown>[]][])(
      'does not enqueue when %s',
      async (_name, finishedSince) => {
        const { reportRunService } = await run(finishedSince);

        expect(reportRunService.enqueueReportRun).not.toHaveBeenCalled();
      }
    );

    it.each([
      ['the flag was turned off, deleted or the destination is pull-based', []],
      ['the flag has no owner', [{ id: 'report-1', runAfterConnectorRunById: null }]],
    ])('does not enqueue when %s', async (_name, flagged) => {
      const { reportRunService, dataMartRunService } = await run([loaded()], flagged);

      expect(dataMartRunService.findConnectorRunsFinishedSince).not.toHaveBeenCalled();
      expect(reportRunService.enqueueReportRun).not.toHaveBeenCalled();
    });
  });
});
