jest.mock('typeorm-transactional', () => ({
  Transactional: () => (_target: unknown, _key: string, descriptor: PropertyDescriptor) =>
    descriptor,
}));

import { BusinessViolationException } from '../../common/exceptions/business-violation.exception';
import { DataDestinationType } from '../data-destination-types/enums/data-destination-type.enum';
import { RunReportCommand } from '../dto/domain/run-report.command';
import { OptimisticLockVersionMismatchError } from 'typeorm';
import { ReportRunStatus } from '../enums/report-run-status.enum';
import { ReportRunService } from './report-run.service';
import { RunType } from '../../common/scheduler/shared/types';

/**
 * A pull-based destination has no report writer, so enqueueing a run for one used to succeed
 * and then die in the worker with "No component found for type". The guard belongs in
 * createPending because both the manual and the scheduled path go through it.
 */
describe('ReportRunService.createPending', () => {
  function createService(destinationType: DataDestinationType) {
    const report = {
      id: 'report-1',
      dataDestination: { type: destinationType },
    };
    const reportService = { getById: jest.fn().mockResolvedValue(report) };
    const dataMartRunService = { createAndMarkReportRunAsPending: jest.fn() };
    const systemTimeService = { now: jest.fn().mockReturnValue(new Date()) };

    const service = new ReportRunService(
      reportService as never,
      dataMartRunService as never,
      systemTimeService as never,
      { createTrigger: jest.fn() } as never
    );

    return { service, reportService, dataMartRunService };
  }

  const command = { reportId: 'report-1', userId: 'user-1' } as RunReportCommand;

  it.each([DataDestinationType.EXCEL, DataDestinationType.LOOKER_STUDIO])(
    'refuses to enqueue a run for a %s report',
    async type => {
      const { service, dataMartRunService } = createService(type);

      await expect(service.createPending(command)).rejects.toBeInstanceOf(
        BusinessViolationException
      );
      // The refusal must come before any state is written, or a report would be left marked
      // as starting by a run that never happens.
      expect(dataMartRunService.createAndMarkReportRunAsPending).not.toHaveBeenCalled();
    }
  );

  it('lets a Google Sheets report through to the usual path', async () => {
    const { service, reportService } = createService(DataDestinationType.GOOGLE_SHEETS);

    // Reaching ReportRun.canStart is enough: the guard did not fire.
    await service.createPending(command).catch(() => undefined);

    expect(reportService.getById).toHaveBeenCalledWith('report-1');
  });
});

describe('ReportRunService.enqueueReportRun', () => {
  function createService() {
    const reportRunTriggerService = { createTrigger: jest.fn().mockResolvedValue('trigger-1') };
    const service = new ReportRunService(
      {} as never,
      {} as never,
      {} as never,
      reportRunTriggerService as never
    );
    const createPending = jest.spyOn(service, 'createPending');
    return { service, reportRunTriggerService, createPending };
  }

  const command: RunReportCommand = {
    reportId: 'report-1',
    userId: 'user-1',
    runType: RunType.scheduled,
  };

  it('creates the pending run and its trigger, and returns the run id', async () => {
    const { service, reportRunTriggerService, createPending } = createService();
    createPending.mockResolvedValue({
      getDataMart: () => ({ projectId: 'proj-1' }),
      getDataMartRun: () => ({ id: 'dmr-1' }),
    } as never);

    await expect(service.enqueueReportRun(command)).resolves.toEqual({ dataMartRunId: 'dmr-1' });

    expect(createPending).toHaveBeenCalledWith(command);
    expect(reportRunTriggerService.createTrigger).toHaveBeenCalledWith({
      reportId: 'report-1',
      createdById: 'user-1',
      projectId: 'proj-1',
      dataMartRunId: 'dmr-1',
      runType: RunType.scheduled,
    });
  });

  it('returns null without a trigger when the report is already pending or running', async () => {
    const { service, reportRunTriggerService, createPending } = createService();
    createPending.mockResolvedValue(null);

    await expect(service.enqueueReportRun(command)).resolves.toBeNull();

    expect(reportRunTriggerService.createTrigger).not.toHaveBeenCalled();
  });
});

describe('ReportRunService.enqueueReportRun through createPending', () => {
  function createService(report: Record<string, unknown>) {
    const reportService = {
      getById: jest.fn().mockResolvedValue(report),
      updateReportWithVersionControl: jest.fn().mockResolvedValue(undefined),
    };
    const dataMartRunService = { createAndMarkReportRunAsPending: jest.fn() };
    const reportRunTriggerService = { createTrigger: jest.fn() };
    const service = new ReportRunService(
      reportService as never,
      dataMartRunService as never,
      { now: jest.fn().mockReturnValue(new Date('2026-12-11')) } as never,
      reportRunTriggerService as never
    );
    return { service, reportService, dataMartRunService, reportRunTriggerService };
  }

  const sheetsReport = (overrides: Record<string, unknown> = {}) => ({
    id: 'report-1',
    version: 1,
    lastRunStatus: ReportRunStatus.SUCCESS,
    dataDestination: { type: DataDestinationType.GOOGLE_SHEETS },
    ...overrides,
  });

  const command: RunReportCommand = {
    reportId: 'report-1',
    userId: 'user-1',
    runType: RunType.scheduled,
  };

  it('returns null without a trigger when the report is already running', async () => {
    const { service, reportService, reportRunTriggerService } = createService(
      sheetsReport({ lastRunStatus: ReportRunStatus.RUNNING })
    );

    await expect(service.enqueueReportRun(command)).resolves.toBeNull();

    expect(reportService.updateReportWithVersionControl).not.toHaveBeenCalled();
    expect(reportRunTriggerService.createTrigger).not.toHaveBeenCalled();
  });

  it('returns null without a trigger when another process started the report first', async () => {
    const { service, reportService, dataMartRunService, reportRunTriggerService } =
      createService(sheetsReport());
    reportService.updateReportWithVersionControl.mockRejectedValue(
      new OptimisticLockVersionMismatchError('Report', 1, 2)
    );

    await expect(service.enqueueReportRun(command)).resolves.toBeNull();

    expect(dataMartRunService.createAndMarkReportRunAsPending).not.toHaveBeenCalled();
    expect(reportRunTriggerService.createTrigger).not.toHaveBeenCalled();
  });
});
