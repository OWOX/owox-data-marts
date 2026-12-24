jest.mock('../../idp/facades/idp-projections.facade', () => ({
  IdpProjectionsFacade: jest.fn(),
}));

jest.mock('typeorm-transactional', () => ({
  Transactional: () => (_target: unknown, _key: string, descriptor: PropertyDescriptor) =>
    descriptor,
}));

jest.mock('../report-run-logging/log-blended-sql', () => ({
  logBlendedSqlIfNeeded: jest.fn(),
}));

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Logger } from '@nestjs/common';
import { logBlendedSqlIfNeeded } from '../report-run-logging/log-blended-sql';
import { DataDestinationType } from '../data-destination-types/enums/data-destination-type.enum';
import { DataStorageType } from '../data-storage-types/enums/data-storage-type.enum';
import { ReportDataBatch } from '../dto/domain/report-data-batch.dto';
import { ReportDataDescription } from '../dto/domain/report-data-description.dto';
import { ReportDataHeader } from '../dto/domain/report-data-header.dto';
import { DataMartRun } from '../entities/data-mart-run.entity';
import { DataDestination } from '../entities/data-destination.entity';
import { Report } from '../entities/report.entity';
import { DataMartRunStatus } from '../enums/data-mart-run-status.enum';
import { DataMartRunType } from '../enums/data-mart-run-type.enum';
import { ProjectBlockedReason } from '../enums/project-blocked-reason.enum';
import { ProjectOperationBlockedException } from '../../common/exceptions/project-operation-blocked.exception';
import { ReportRunStatus } from '../enums/report-run-status.enum';
import { RunKind } from '../services/project-billing/project-billing.service';
import { ReportExecutionPolicyResolver } from './report-execution-policy.resolver';
import { RunReportService } from './run-report.service';
import { RunType } from '../../common/scheduler/shared/types';
import { ReportRun } from '../models/report-run.model';
import { serializeFormulaReference } from '../calculated-fields/formula-reference';
import { passThroughSqlReferenceResolver } from '../sql-references/__fixtures__/pass-through-sql-reference-resolver';
import { DataMartSchemaFieldStatus } from '../data-storage-types/enums/data-mart-schema-field-status.enum';
import { createProductionDuckDbInstance } from '../data-storage-types/duckdb/__fixtures__/production-duckdb-instance';
import { DuckDbApiAdapterFactory } from '../data-storage-types/duckdb/adapters/duckdb-api-adapter.factory';
import { DuckdbFieldType } from '../data-storage-types/duckdb/enums/duckdb-field-type.enum';
import { DuckDbDataMartSchemaType } from '../data-storage-types/duckdb/schemas/duckdb-data-mart-schema.schema';
import { DuckDbClauseRenderer } from '../data-storage-types/duckdb/services/duckdb-clause-renderer';
import { DuckDbQueryBuilder } from '../data-storage-types/duckdb/services/duckdb-query.builder';
import { DuckDbReportHeadersGenerator } from '../data-storage-types/duckdb/services/duckdb-report-headers-generator.service';
import { DuckDbReportReader } from '../data-storage-types/duckdb/services/duckdb-report-reader.service';

jest.mock('../data-destination-types/data-destination-providers', () => ({
  DATA_DESTINATION_REPORT_WRITER_RESOLVER: 'DATA_DESTINATION_REPORT_WRITER_RESOLVER',
}));

jest.mock('../data-storage-types/data-storage-providers', () => ({
  DATA_STORAGE_REPORT_READER_RESOLVER: 'DATA_STORAGE_REPORT_READER_RESOLVER',
}));

describe('RunReportService', () => {
  const createService = () => {
    const reportReaderResolver = {
      resolve: jest.fn(),
    };
    const reportWriterResolver = {
      resolve: jest.fn(),
    };
    const blendedReportDataService = {
      // Default: no columnConfig -> no blending, no filter.
      resolveBlendingDecision: jest.fn().mockResolvedValue({ needsBlending: false }),
      joinedMetricNamesFor: jest.fn().mockResolvedValue({ names: new Set<string>() }),
    };
    const dataMartService = {
      actualizeSchemaInEntity: jest.fn().mockResolvedValue(undefined),
      saveActualizedSchema: jest.fn().mockResolvedValue(undefined),
      save: jest.fn().mockResolvedValue(undefined),
      updateDataLastUpdated: jest.fn().mockResolvedValue(true),
    };
    const sourceDataLastUpdatedService = {
      resolveForSql: jest.fn().mockResolvedValue({
        dataLastUpdatedAt: null,
        computedAt: '2026-07-31T00:00:00.000Z',
        coverage: 'unavailable',
        sources: [],
      }),
      resolveForDefinition: jest.fn().mockResolvedValue({
        dataLastUpdatedAt: null,
        computedAt: '2026-07-31T00:00:00.000Z',
        coverage: 'unavailable',
        sources: [],
      }),
    };
    const reportRunService = {
      enqueueReportRun: jest.fn(),
      loadByDataMartRunId: jest.fn(),
      markAsStarted: jest.fn().mockResolvedValue(undefined),
      finish: jest.fn().mockResolvedValue(undefined),
    };
    const connectorLoadReportsService = {
      enqueueIfLoadedSince: jest.fn().mockResolvedValue(undefined),
    };
    const reportAccessService = {
      checkOperateAccess: jest.fn().mockResolvedValue(undefined),
      checkMutateAccess: jest.fn().mockResolvedValue(undefined),
    };
    const gracefulShutdownService = {
      isInShutdownMode: jest.fn().mockReturnValue(false),
      registerActiveProcess: jest.fn(),
      unregisterActiveProcess: jest.fn(),
    };
    const systemTimeService = {
      now: jest.fn().mockReturnValue(new Date('2026-06-01T10:00:00.000Z')),
    };
    const projectBilling = {
      verifyCanPerformOperations: jest.fn().mockResolvedValue(undefined),
      registerSheetsReportRunConsumption: jest.fn().mockResolvedValue(undefined),
      registerEmailBasedReportRunConsumption: jest.fn().mockResolvedValue(undefined),
    };
    const idpProjectionsFacade = {
      getProjectMemberOrThrow: jest.fn().mockResolvedValue({ role: 'admin' }),
    };

    const reportSqlComposerService = {
      compose: jest.fn().mockResolvedValue({ sql: 'SELECT 1' }),
      inlineStaticSql: jest.fn().mockReturnValue('SELECT 1'),
    };

    const service = new RunReportService(
      reportReaderResolver as never,
      reportWriterResolver as never,
      dataMartService as never,
      gracefulShutdownService as never,
      systemTimeService as never,
      reportRunService as never,
      projectBilling as never,
      new ReportExecutionPolicyResolver(),
      reportAccessService as never,
      blendedReportDataService as never,
      reportSqlComposerService as never,
      idpProjectionsFacade as never,
      sourceDataLastUpdatedService as never,
      passThroughSqlReferenceResolver as never,
      connectorLoadReportsService as never
    );

    return {
      service,
      reportReaderResolver,
      reportWriterResolver,
      projectBilling,
      idpProjectionsFacade,
      blendedReportDataService,
      dataMartService,
      sourceDataLastUpdatedService,
      reportRunService,
      connectorLoadReportsService,
      reportAccessService,
      gracefulShutdownService,
      reportSqlComposerService,
    };
  };

  const createReport = (destinationType: DataDestinationType): Report => {
    const report = new Report();
    report.id = 'report-1';
    report.title = 'Report';
    report.createdById = 'user-1';
    report.dataMart = {
      id: 'data-mart-1',
      projectId: 'project-1',
      storage: {
        type: DataStorageType.GOOGLE_BIGQUERY,
      },
    } as never;
    const dataDestination = new DataDestination();
    dataDestination.type = destinationType;
    report.dataDestination = dataDestination;
    return report;
  };

  const createDataMartRun = (report: Report): DataMartRun => {
    const dataMartRun = new DataMartRun();
    dataMartRun.id = 'data-mart-run-1';
    dataMartRun.dataMartId = report.dataMart.id;
    dataMartRun.reportId = report.id;
    dataMartRun.status = DataMartRunStatus.PENDING;
    dataMartRun.type = DataMartRunType.GOOGLE_SHEETS_EXPORT;
    dataMartRun.createdById = report.createdById;
    dataMartRun.runType = RunType.manual;
    dataMartRun.definitionRun = {} as never;
    return dataMartRun;
  };

  const createReader = () => ({
    type: DataStorageType.GOOGLE_BIGQUERY,
    prepareReportData: jest
      .fn()
      .mockResolvedValue(new ReportDataDescription([new ReportDataHeader('col_1')])),
    readReportDataBatch: jest.fn(),
    finalize: jest.fn().mockResolvedValue(undefined),
    getState: jest.fn(),
    initFromState: jest.fn(),
  });

  const createWriter = (destinationType: DataDestinationType) => ({
    type: destinationType,
    setExecutionContext: jest.fn(),
    prepareToWriteReport: jest.fn().mockResolvedValue(undefined),
    writeReportDataBatch: jest.fn().mockResolvedValue(undefined),
    finalize: jest.fn().mockResolvedValue(undefined),
  });

  it('limits email-based report reads to 101 rows and truncates overflowing batch', async () => {
    const { service, reportReaderResolver, reportWriterResolver } = createService();
    const report = createReport(DataDestinationType.EMAIL);
    const reader = createReader();
    const writer = createWriter(DataDestinationType.EMAIL);

    reader.readReportDataBatch
      .mockResolvedValueOnce(
        new ReportDataBatch(
          Array.from({ length: 70 }, (_, i) => [i]),
          'b2'
        )
      )
      .mockResolvedValueOnce(
        new ReportDataBatch(
          Array.from({ length: 70 }, (_, i) => [i + 70]),
          'b3'
        )
      );

    reportReaderResolver.resolve.mockResolvedValue(reader);
    reportWriterResolver.resolve.mockResolvedValue(writer);

    await (
      service as unknown as {
        executeReport: (
          report: Report,
          accessor: { userId: string; roles: string[] }
        ) => Promise<void>;
      }
    ).executeReport(report, { userId: 'user-1', roles: ['admin'] });

    expect(reader.readReportDataBatch).toHaveBeenNthCalledWith(1, undefined, 101);
    expect(reader.readReportDataBatch).toHaveBeenNthCalledWith(2, 'b2', 31);
    expect(reader.readReportDataBatch).toHaveBeenCalledTimes(2);

    expect(writer.writeReportDataBatch).toHaveBeenCalledTimes(2);
    const firstBatch = writer.writeReportDataBatch.mock.calls[0][0] as ReportDataBatch;
    const secondBatch = writer.writeReportDataBatch.mock.calls[1][0] as ReportDataBatch;
    expect(firstBatch.dataRows).toHaveLength(70);
    expect(firstBatch.nextDataBatchId).toBe('b2');
    expect(secondBatch.dataRows).toHaveLength(30);
    expect(secondBatch.nextDataBatchId).toBe('b3');
    expect(writer.finalize).toHaveBeenCalledWith(undefined, {
      mainRowsTruncationInfo: {
        rowsLimit: 100,
        hasMoreRowsThanLimit: true,
      },
    });
    expect(reader.finalize).toHaveBeenCalled();
  });

  it('forwards blending decision and run logger to logBlendedSqlIfNeeded helper', async () => {
    const { service, reportReaderResolver, reportWriterResolver, blendedReportDataService } =
      createService();
    const report = createReport(DataDestinationType.GOOGLE_SHEETS);
    const reader = createReader();
    const writer = createWriter(DataDestinationType.GOOGLE_SHEETS);

    reader.readReportDataBatch.mockResolvedValue(new ReportDataBatch([], undefined));

    reportReaderResolver.resolve.mockResolvedValue(reader);
    reportWriterResolver.resolve.mockResolvedValue(writer);

    const decision = { needsBlending: true, blendedSql: 'SELECT 1' };
    blendedReportDataService.resolveBlendingDecision.mockResolvedValue(decision);

    (logBlendedSqlIfNeeded as jest.Mock).mockReset();

    const mockLogger = {
      log: jest.fn(),
      error: jest.fn(),
      asArrays: jest.fn().mockReturnValue({ logs: [], errors: [] }),
    };

    await (
      service as unknown as {
        executeReport: (
          report: Report,
          accessor: { userId: string; roles: string[] },
          signal?: AbortSignal,
          logger?: unknown
        ) => Promise<void>;
      }
    ).executeReport(report, { userId: 'user-1', roles: ['admin'] }, undefined, mockLogger);

    expect(logBlendedSqlIfNeeded).toHaveBeenCalledWith(decision, mockLogger);
  });

  it('cancels a run before execution when the report was deleted', async () => {
    const { service, reportRunService, reportReaderResolver, projectBilling } = createService();
    const report = createReport(DataDestinationType.GOOGLE_SHEETS);
    report.deletedAt = new Date();
    const reportRun = ReportRun.create(report, createDataMartRun(report));
    reportRunService.loadByDataMartRunId.mockResolvedValue(reportRun);

    await service.executeExistingRun('data-mart-run-1', 'project-1', 'user-1');

    expect(reportRun.getDataMartRun().status).toBe(DataMartRunStatus.CANCELLED);
    expect(reportRunService.finish).toHaveBeenCalledWith(reportRun);
    expect(reportRunService.markAsStarted).not.toHaveBeenCalled();
    expect(reportReaderResolver.resolve).not.toHaveBeenCalled();
    expect(projectBilling.verifyCanPerformOperations).not.toHaveBeenCalled();
  });

  it('lets execution finish when the report is deleted after it starts', async () => {
    const { service, reportRunService, reportReaderResolver, reportWriterResolver } =
      createService();
    const report = createReport(DataDestinationType.GOOGLE_SHEETS);
    const reportRun = ReportRun.create(report, createDataMartRun(report));
    const reader = createReader();
    const writer = createWriter(DataDestinationType.GOOGLE_SHEETS);
    reader.readReportDataBatch.mockImplementation(async () => {
      report.deletedAt = new Date();
      return new ReportDataBatch([], null);
    });
    reportReaderResolver.resolve.mockResolvedValue(reader);
    reportWriterResolver.resolve.mockResolvedValue(writer);
    reportRunService.loadByDataMartRunId.mockResolvedValue(reportRun);

    await service.executeExistingRun('data-mart-run-1', 'project-1', 'user-1');

    expect(report.deletedAt).toEqual(expect.any(Date));
    expect(reportRun.getDataMartRun().status).toBe(DataMartRunStatus.SUCCESS);
    expect(reportRunService.finish).toHaveBeenCalled();
    expect(writer.finalize).toHaveBeenCalled();
  });

  it('saves a run as Cancelled when the storage stops its query with its own error', async () => {
    const { service, reportReaderResolver, reportWriterResolver, reportRunService } =
      createService();
    const report = createReport(DataDestinationType.GOOGLE_SHEETS);
    const reportRun = ReportRun.create(report, createDataMartRun(report));
    const controller = new AbortController();
    const reader = createReader();
    reader.readReportDataBatch.mockImplementation(async () => {
      controller.abort();
      throw new Error('INTERRUPT Error: Interrupted!');
    });
    reportReaderResolver.resolve.mockResolvedValue(reader);
    reportWriterResolver.resolve.mockResolvedValue(createWriter(DataDestinationType.GOOGLE_SHEETS));
    reportRunService.loadByDataMartRunId.mockResolvedValue(reportRun);

    await service.executeExistingRun('data-mart-run-1', 'project-1', 'user-1', controller.signal);

    expect(reportRun.getDataMartRun().status).toBe(DataMartRunStatus.CANCELLED);
    expect(reportRunService.finish).toHaveBeenCalled();
  });

  describe('re-run after a missed connector load', () => {
    const setup = () => {
      const ctx = createService();
      const report = createReport(DataDestinationType.GOOGLE_SHEETS);
      const dataMartRun = createDataMartRun(report);
      dataMartRun.createdAt = new Date('2026-06-01T09:00:00.000Z');
      dataMartRun.startedAt = new Date('2026-06-01T09:05:00.000Z');
      const reportRun = ReportRun.create(report, dataMartRun);
      const reader = createReader();
      reader.readReportDataBatch.mockResolvedValue(new ReportDataBatch([], null));
      ctx.reportReaderResolver.resolve.mockResolvedValue(reader);
      ctx.reportWriterResolver.resolve.mockResolvedValue(
        createWriter(DataDestinationType.GOOGLE_SHEETS)
      );
      ctx.reportRunService.loadByDataMartRunId.mockResolvedValue(reportRun);
      return { ...ctx, report, dataMartRun, reader };
    };

    it('checks for a load that landed since the run started only after the result is saved', async () => {
      const { service, connectorLoadReportsService, reportRunService, report, dataMartRun } =
        setup();
      const order: string[] = [];
      reportRunService.finish.mockImplementation(async () => {
        await Promise.resolve();
        order.push('finish');
      });
      connectorLoadReportsService.enqueueIfLoadedSince.mockImplementation(async () => {
        order.push('enqueueIfLoadedSince');
      });

      await service.executeExistingRun('data-mart-run-1', 'project-1', 'user-1');

      expect(order).toEqual(['finish', 'enqueueIfLoadedSince']);
      expect(connectorLoadReportsService.enqueueIfLoadedSince).toHaveBeenCalledWith(
        report,
        dataMartRun.startedAt
      );
    });

    it('checks after a failed run too', async () => {
      const { service, connectorLoadReportsService, reader, dataMartRun } = setup();
      reader.readReportDataBatch.mockRejectedValue(new Error('read failed'));

      await service.executeExistingRun('data-mart-run-1', 'project-1', 'user-1');

      expect(dataMartRun.status).toBe(DataMartRunStatus.FAILED);
      expect(connectorLoadReportsService.enqueueIfLoadedSince).toHaveBeenCalledWith(
        expect.anything(),
        dataMartRun.startedAt
      );
    });

    it('does not check when the run never started', async () => {
      const { service, connectorLoadReportsService, reportRunService, dataMartRun } = setup();
      dataMartRun.startedAt = null;
      reportRunService.markAsStarted.mockRejectedValue(new Error('billing'));

      await service.executeExistingRun('data-mart-run-1', 'project-1', 'user-1');

      expect(connectorLoadReportsService.enqueueIfLoadedSince).not.toHaveBeenCalled();
    });

    it('does not check after a cancelled run', async () => {
      const { service, connectorLoadReportsService, reader } = setup();
      const controller = new AbortController();
      reader.readReportDataBatch.mockImplementation(async () => {
        controller.abort();
        throw new Error('INTERRUPT Error: Interrupted!');
      });

      await service.executeExistingRun('data-mart-run-1', 'project-1', 'user-1', controller.signal);

      expect(connectorLoadReportsService.enqueueIfLoadedSince).not.toHaveBeenCalled();
    });

    it('does not check when the final status could not be saved', async () => {
      const { service, connectorLoadReportsService, reportRunService } = setup();
      reportRunService.finish.mockRejectedValue(new Error('db down'));

      await service.executeExistingRun('data-mart-run-1', 'project-1', 'user-1');

      expect(connectorLoadReportsService.enqueueIfLoadedSince).not.toHaveBeenCalled();
    });

    it('logs and resolves when the follow-up fails', async () => {
      const { service, connectorLoadReportsService } = setup();
      connectorLoadReportsService.enqueueIfLoadedSince.mockRejectedValue(new Error('boom'));
      const logError = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

      await expect(
        service.executeExistingRun('data-mart-run-1', 'project-1', 'user-1')
      ).resolves.toBeUndefined();

      expect(logError).toHaveBeenCalled();
      logError.mockRestore();
    });
  });

  it('registers Google Sheets consumption only after final report success is persisted', async () => {
    const {
      service,
      reportReaderResolver,
      reportWriterResolver,
      reportRunService,
      projectBilling,
      idpProjectionsFacade,
      dataMartService,
    } = createService();
    const report = createReport(DataDestinationType.GOOGLE_SHEETS);
    const reader = createReader();
    const writer = createWriter(DataDestinationType.GOOGLE_SHEETS);
    const reportRun = ReportRun.create(report, createDataMartRun(report));

    reader.readReportDataBatch.mockResolvedValue(new ReportDataBatch([], null));
    writer.finalize.mockResolvedValue({
      consumption: {
        googleSheets: {
          googleSheetsDocumentTitle: 'Test Spreadsheet',
          googleSheetsListTitle: 'Sheet1',
        },
      },
    });
    reportReaderResolver.resolve.mockResolvedValue(reader);
    reportWriterResolver.resolve.mockResolvedValue(writer);
    reportRunService.loadByDataMartRunId.mockResolvedValue(reportRun);

    await service.executeExistingRun('data-mart-run-1', 'project-1', 'user-1');

    expect(reportRunService.finish).toHaveBeenCalled();
    expect(projectBilling.verifyCanPerformOperations).toHaveBeenCalledWith(
      'project-1',
      RunKind.SHEETS_REPORT_RUN
    );
    expect(projectBilling.verifyCanPerformOperations.mock.invocationCallOrder[0]).toBeLessThan(
      reportReaderResolver.resolve.mock.invocationCallOrder[0]
    );
    expect(projectBilling.verifyCanPerformOperations.mock.invocationCallOrder[0]).toBeLessThan(
      idpProjectionsFacade.getProjectMemberOrThrow.mock.invocationCallOrder[0]
    );
    expect(projectBilling.verifyCanPerformOperations.mock.invocationCallOrder[0]).toBeLessThan(
      dataMartService.actualizeSchemaInEntity.mock.invocationCallOrder[0]
    );
    expect(projectBilling.verifyCanPerformOperations.mock.invocationCallOrder[0]).toBeLessThan(
      reportRunService.markAsStarted.mock.invocationCallOrder[0]
    );
    expect(projectBilling.registerSheetsReportRunConsumption).toHaveBeenCalledWith(report, {
      googleSheetsDocumentTitle: 'Test Spreadsheet',
      googleSheetsListTitle: 'Sheet1',
    });
    expect(reportRunService.finish.mock.invocationCallOrder[0]).toBeLessThan(
      projectBilling.registerSheetsReportRunConsumption.mock.invocationCallOrder[0]
    );
  });

  it.each([
    DataDestinationType.EMAIL,
    DataDestinationType.SLACK,
    DataDestinationType.MS_TEAMS,
    DataDestinationType.GOOGLE_CHAT,
  ])(
    'registers %s consumption only after final report success is persisted',
    async destinationType => {
      const {
        service,
        reportReaderResolver,
        reportWriterResolver,
        reportRunService,
        projectBilling,
      } = createService();
      const report = createReport(destinationType);
      const reader = createReader();
      const writer = createWriter(destinationType);
      const reportRun = ReportRun.create(report, createDataMartRun(report));

      reader.readReportDataBatch.mockResolvedValue(new ReportDataBatch([], null));
      reportReaderResolver.resolve.mockResolvedValue(reader);
      reportWriterResolver.resolve.mockResolvedValue(writer);
      reportRunService.loadByDataMartRunId.mockResolvedValue(reportRun);

      await service.executeExistingRun('data-mart-run-1', 'project-1', 'user-1');

      expect(reportRunService.finish).toHaveBeenCalled();
      expect(projectBilling.registerEmailBasedReportRunConsumption).toHaveBeenCalledWith(report);
      expect(reportRunService.finish.mock.invocationCallOrder[0]).toBeLessThan(
        projectBilling.registerEmailBasedReportRunConsumption.mock.invocationCallOrder[0]
      );
    }
  );

  it.each([
    DataDestinationType.GOOGLE_SHEETS,
    DataDestinationType.EMAIL,
    DataDestinationType.SLACK,
    DataDestinationType.MS_TEAMS,
    DataDestinationType.GOOGLE_CHAT,
  ])(
    'keeps successful %s report status when consumption registration fails',
    async destinationType => {
      const {
        service,
        reportReaderResolver,
        reportWriterResolver,
        reportRunService,
        projectBilling,
      } = createService();
      const report = createReport(destinationType);
      const reader = createReader();
      const writer = createWriter(destinationType);
      const reportRun = ReportRun.create(report, createDataMartRun(report));

      reader.readReportDataBatch.mockResolvedValue(new ReportDataBatch([], null));
      if (destinationType === DataDestinationType.GOOGLE_SHEETS) {
        writer.finalize.mockResolvedValue({
          consumption: {
            googleSheets: {
              googleSheetsDocumentTitle: 'Test Spreadsheet',
              googleSheetsListTitle: 'Sheet1',
            },
          },
        });
      }
      projectBilling.registerSheetsReportRunConsumption.mockRejectedValueOnce(
        new Error('pubsub unavailable')
      );
      projectBilling.registerEmailBasedReportRunConsumption.mockRejectedValueOnce(
        new Error('pubsub unavailable')
      );
      reportReaderResolver.resolve.mockResolvedValue(reader);
      reportWriterResolver.resolve.mockResolvedValue(writer);
      reportRunService.loadByDataMartRunId.mockResolvedValue(reportRun);

      await service.executeExistingRun('data-mart-run-1', 'project-1', 'user-1');

      expect(reportRunService.finish).toHaveBeenCalled();
      const consumptionMock =
        destinationType === DataDestinationType.GOOGLE_SHEETS
          ? projectBilling.registerSheetsReportRunConsumption
          : projectBilling.registerEmailBasedReportRunConsumption;
      expect(consumptionMock).toHaveBeenCalled();
      expect(reportRun.getDataMartRun().status).toBe(DataMartRunStatus.SUCCESS);
    }
  );

  it.each([
    [DataDestinationType.GOOGLE_SHEETS, RunKind.SHEETS_REPORT_RUN],
    [DataDestinationType.EMAIL, RunKind.EMAIL_BASED_REPORT_RUN],
    [DataDestinationType.SLACK, RunKind.EMAIL_BASED_REPORT_RUN],
  ])(
    'finishes a %s run as RESTRICTED when billing blocks the %s kind',
    async (destinationType, runKind) => {
      const { service, reportReaderResolver, reportRunService, projectBilling } = createService();
      const report = createReport(destinationType);
      const reportRun = ReportRun.create(report, createDataMartRun(report));

      projectBilling.verifyCanPerformOperations.mockRejectedValue(
        new ProjectOperationBlockedException([ProjectBlockedReason.LICENSE_REQUIRED])
      );
      reportRunService.loadByDataMartRunId.mockResolvedValue(reportRun);

      await service.executeExistingRun('data-mart-run-1', 'project-1', 'user-1');

      expect(projectBilling.verifyCanPerformOperations).toHaveBeenCalledWith('project-1', runKind);
      expect(reportReaderResolver.resolve).not.toHaveBeenCalled();
      expect(report.lastRunStatus).toBe(ReportRunStatus.RESTRICTED);
      expect(reportRun.getDataMartRun().status).toBe(DataMartRunStatus.RESTRICTED);
      expect(reportRun.getDataMartRun().errors).toEqual([
        expect.stringContaining('https://app.owox.com'),
      ]);
      expect(reportRunService.finish).toHaveBeenCalled();
    }
  );

  it('skips Google Sheets consumption when writer finalization returns no metadata', async () => {
    const {
      service,
      reportReaderResolver,
      reportWriterResolver,
      reportRunService,
      projectBilling,
    } = createService();
    const report = createReport(DataDestinationType.GOOGLE_SHEETS);
    const reader = createReader();
    const writer = createWriter(DataDestinationType.GOOGLE_SHEETS);
    const reportRun = ReportRun.create(report, createDataMartRun(report));

    reader.readReportDataBatch.mockResolvedValue(new ReportDataBatch([], null));
    reportReaderResolver.resolve.mockResolvedValue(reader);
    reportWriterResolver.resolve.mockResolvedValue(writer);
    reportRunService.loadByDataMartRunId.mockResolvedValue(reportRun);

    await service.executeExistingRun('data-mart-run-1', 'project-1', 'user-1');

    expect(reportRunService.finish).toHaveBeenCalled();
    expect(projectBilling.registerSheetsReportRunConsumption).not.toHaveBeenCalled();
    expect(reportRun.getDataMartRun().status).toBe(DataMartRunStatus.SUCCESS);
  });

  it('finalizes the reader when the writer finalization fails, and fails with the writer error', async () => {
    const { service, reportReaderResolver, reportWriterResolver, reportRunService } =
      createService();
    const report = createReport(DataDestinationType.GOOGLE_SHEETS);
    const reader = createReader();
    const writer = createWriter(DataDestinationType.GOOGLE_SHEETS);
    const reportRun = ReportRun.create(report, createDataMartRun(report));

    reader.readReportDataBatch.mockResolvedValue(new ReportDataBatch([], null));
    writer.finalize.mockRejectedValue(new Error('writer finalize failed'));
    reportReaderResolver.resolve.mockResolvedValue(reader);
    reportWriterResolver.resolve.mockResolvedValue(writer);
    reportRunService.loadByDataMartRunId.mockResolvedValue(reportRun);

    await service.executeExistingRun('data-mart-run-1', 'project-1', 'user-1');

    expect(reader.finalize).toHaveBeenCalledTimes(1);
    expect(reportRun.getDataMartRun().status).toBe(DataMartRunStatus.FAILED);
    expect(reportRun.getDataMartRun().errors).toEqual([
      expect.stringContaining('writer finalize failed'),
    ]);
  });

  it('fails with the writer error and warns of the reader error when both finalizations fail', async () => {
    const { service, reportReaderResolver, reportWriterResolver, reportRunService } =
      createService();
    const report = createReport(DataDestinationType.GOOGLE_SHEETS);
    const reader = createReader();
    const writer = createWriter(DataDestinationType.GOOGLE_SHEETS);
    const reportRun = ReportRun.create(report, createDataMartRun(report));
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    reader.readReportDataBatch.mockResolvedValue(new ReportDataBatch([], null));
    writer.finalize.mockRejectedValue(new Error('writer finalize failed'));
    reader.finalize.mockRejectedValue(new Error('reader finalize failed'));
    reportReaderResolver.resolve.mockResolvedValue(reader);
    reportWriterResolver.resolve.mockResolvedValue(writer);
    reportRunService.loadByDataMartRunId.mockResolvedValue(reportRun);

    await service.executeExistingRun('data-mart-run-1', 'project-1', 'user-1');

    expect(reader.finalize).toHaveBeenCalledTimes(1);
    expect(reportRun.getDataMartRun().status).toBe(DataMartRunStatus.FAILED);
    expect(reportRun.getDataMartRun().errors).toEqual([
      expect.stringContaining('writer finalize failed'),
    ]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('reader finalize failed'));
    warn.mockRestore();
  });

  it('does not register Google Sheets consumption when reader finalization fails after writer finalization', async () => {
    const {
      service,
      reportReaderResolver,
      reportWriterResolver,
      reportRunService,
      projectBilling,
    } = createService();
    const report = createReport(DataDestinationType.GOOGLE_SHEETS);
    const reader = createReader();
    const writer = createWriter(DataDestinationType.GOOGLE_SHEETS);
    const reportRun = ReportRun.create(report, createDataMartRun(report));

    reader.readReportDataBatch.mockResolvedValue(new ReportDataBatch([], null));
    reader.finalize.mockRejectedValue(new Error('reader cleanup failed'));
    writer.finalize.mockResolvedValue({
      consumption: {
        googleSheets: {
          googleSheetsDocumentTitle: 'Test Spreadsheet',
          googleSheetsListTitle: 'Sheet1',
        },
      },
    });
    reportReaderResolver.resolve.mockResolvedValue(reader);
    reportWriterResolver.resolve.mockResolvedValue(writer);
    reportRunService.loadByDataMartRunId.mockResolvedValue(reportRun);

    await service.executeExistingRun('data-mart-run-1', 'project-1', 'user-1');

    expect(writer.finalize).toHaveBeenCalled();
    expect(reader.finalize).toHaveBeenCalled();
    expect(reportRun.getDataMartRun().status).toBe(DataMartRunStatus.FAILED);
    expect(projectBilling.registerSheetsReportRunConsumption).not.toHaveBeenCalled();
  });

  it.each([
    DataDestinationType.GOOGLE_SHEETS,
    DataDestinationType.EMAIL,
    DataDestinationType.SLACK,
    DataDestinationType.MS_TEAMS,
    DataDestinationType.GOOGLE_CHAT,
  ])(
    'does not register %s consumption when final report success is not persisted',
    async destinationType => {
      const {
        service,
        reportReaderResolver,
        reportWriterResolver,
        reportRunService,
        projectBilling,
      } = createService();
      const report = createReport(destinationType);
      const reader = createReader();
      const writer = createWriter(destinationType);
      const reportRun = ReportRun.create(report, createDataMartRun(report));

      reader.readReportDataBatch.mockResolvedValue(new ReportDataBatch([], null));
      if (destinationType === DataDestinationType.GOOGLE_SHEETS) {
        writer.finalize.mockResolvedValue({
          consumption: {
            googleSheets: {
              googleSheetsDocumentTitle: 'Test Spreadsheet',
              googleSheetsListTitle: 'Sheet1',
            },
          },
        });
      }
      reportReaderResolver.resolve.mockResolvedValue(reader);
      reportWriterResolver.resolve.mockResolvedValue(writer);
      reportRunService.loadByDataMartRunId.mockResolvedValue(reportRun);
      reportRunService.finish.mockRejectedValueOnce(new Error('db unavailable'));

      await service.executeExistingRun('data-mart-run-1', 'project-1', 'user-1');

      expect(reportRunService.finish).toHaveBeenCalled();
      expect(projectBilling.registerSheetsReportRunConsumption).not.toHaveBeenCalled();
      expect(projectBilling.registerEmailBasedReportRunConsumption).not.toHaveBeenCalled();
    }
  );

  describe('manual runs', () => {
    const manualCommand = {
      reportId: 'report-1',
      userId: 'user-1',
      roles: ['viewer'],
      runType: RunType.manual as const,
      projectId: 'proj-1',
    };

    it('uses checkOperateAccess (not checkMutateAccess) for manual runs', async () => {
      const { service, reportAccessService, reportRunService } = createService();
      reportRunService.enqueueReportRun.mockResolvedValue({ dataMartRunId: 'dmr-1' });

      await service.run(manualCommand);

      expect(reportAccessService.checkOperateAccess).toHaveBeenCalledWith(
        'user-1',
        ['viewer'],
        'report-1',
        'proj-1'
      );
      expect(reportAccessService.checkMutateAccess).not.toHaveBeenCalled();
      expect(reportRunService.enqueueReportRun).toHaveBeenCalledWith(manualCommand);
    });

    it('returns what the enqueue returns', async () => {
      const { service, reportRunService } = createService();
      reportRunService.enqueueReportRun.mockResolvedValueOnce({ dataMartRunId: 'dmr-1' });
      reportRunService.enqueueReportRun.mockResolvedValueOnce(null);

      await expect(service.run(manualCommand)).resolves.toEqual({ dataMartRunId: 'dmr-1' });
      await expect(service.run(manualCommand)).resolves.toBeNull();
    });

    it('refuses during shutdown before enqueueing', async () => {
      const { service, reportRunService, gracefulShutdownService } = createService();
      gracefulShutdownService.isInShutdownMode.mockReturnValue(true);

      await expect(service.run(manualCommand)).rejects.toThrow('shutting down');
      expect(reportRunService.enqueueReportRun).not.toHaveBeenCalled();
    });
  });

  it('keeps non-email destinations unchanged and reads all batches', async () => {
    const { service, reportReaderResolver, reportWriterResolver } = createService();
    const report = createReport(DataDestinationType.GOOGLE_SHEETS);
    const reader = createReader();
    const writer = createWriter(DataDestinationType.GOOGLE_SHEETS);

    reader.readReportDataBatch
      .mockResolvedValueOnce(new ReportDataBatch([[1], [2]], 'b2'))
      .mockResolvedValueOnce(new ReportDataBatch([[3], [4], [5]], null));

    reportReaderResolver.resolve.mockResolvedValue(reader);
    reportWriterResolver.resolve.mockResolvedValue(writer);

    await (
      service as unknown as {
        executeReport: (
          report: Report,
          accessor: { userId: string; roles: string[] }
        ) => Promise<void>;
      }
    ).executeReport(report, { userId: 'user-1', roles: ['admin'] });

    expect(reader.readReportDataBatch).toHaveBeenNthCalledWith(1, undefined);
    expect(reader.readReportDataBatch).toHaveBeenNthCalledWith(2, 'b2');
    expect(reader.readReportDataBatch).toHaveBeenCalledTimes(2);

    const firstBatch = writer.writeReportDataBatch.mock.calls[0][0] as ReportDataBatch;
    const secondBatch = writer.writeReportDataBatch.mock.calls[1][0] as ReportDataBatch;
    expect(firstBatch.dataRows).toEqual([[1], [2]]);
    expect(secondBatch.dataRows).toEqual([[3], [4], [5]]);
    expect(writer.finalize).toHaveBeenCalledWith(undefined, {
      mainRowsTruncationInfo: null,
    });
  });

  it('journals data last updated on the run record and persists it for a NON-blended run', async () => {
    const {
      service,
      reportReaderResolver,
      reportWriterResolver,
      blendedReportDataService,
      sourceDataLastUpdatedService,
      dataMartService,
    } = createService();
    const report = createReport(DataDestinationType.GOOGLE_SHEETS);
    blendedReportDataService.resolveBlendingDecision.mockResolvedValue({ needsBlending: false });
    const measured = {
      dataLastUpdatedAt: '2026-07-30T08:00:00.000Z',
      computedAt: '2026-07-31T00:00:00.000Z',
      coverage: 'complete' as const,
      sources: [{ table: 'p.d.t', dataLastUpdatedAt: '2026-07-30T08:00:00.000Z' }],
    };
    sourceDataLastUpdatedService.resolveForDefinition.mockResolvedValue(measured);

    const reader = createReader();
    reader.readReportDataBatch.mockResolvedValue(new ReportDataBatch([], undefined));
    const writer = createWriter(DataDestinationType.GOOGLE_SHEETS);
    reportReaderResolver.resolve.mockResolvedValue(reader);
    reportWriterResolver.resolve.mockResolvedValue(writer);

    const dataMartRun = createDataMartRun(report);
    dataMartRun.reportDefinition = { title: 'Report' } as never;

    await (
      service as unknown as {
        executeReport: (
          report: Report,
          accessor: { userId: string; roles: string[] },
          signal?: AbortSignal,
          logger?: unknown,
          dataMartRun?: DataMartRun
        ) => Promise<void>;
      }
    ).executeReport(
      report,
      { userId: 'user-1', roles: ['admin'] },
      undefined,
      undefined,
      dataMartRun
    );

    // Journalled on the run record (persisted at finish), and — since a non-blended run reads
    // exactly this Data Mart's own sources — saved as the last-known value too.
    expect(dataMartRun.reportDefinition!.dataLastUpdated).toEqual(measured);
    expect(dataMartService.updateDataLastUpdated).toHaveBeenCalledWith(
      report.dataMart.id,
      report.dataMart.projectId,
      measured
    );
    // The in-memory entity must carry the fresh value too: Report.dataMart is saved with
    // cascade when the run finishes, and a stale snapshot would overwrite the persisted column.
    expect(report.dataMart.dataLastUpdated).toEqual(measured);
  });

  it('keeps the in-memory entity untouched when the monotonicity guard rejects the write', async () => {
    // If the DB already holds a newer measurement (saved mid-run by Check now or an MCP
    // query), mirroring the rejected block in memory would let a future cascade save write
    // the OLDER value back, bypassing the guard.
    const {
      service,
      reportReaderResolver,
      reportWriterResolver,
      blendedReportDataService,
      sourceDataLastUpdatedService,
      dataMartService,
    } = createService();
    const report = createReport(DataDestinationType.GOOGLE_SHEETS);
    blendedReportDataService.resolveBlendingDecision.mockResolvedValue({ needsBlending: false });
    const measured = {
      dataLastUpdatedAt: '2026-07-30T08:00:00.000Z',
      computedAt: '2026-07-31T00:00:00.000Z',
      coverage: 'complete' as const,
      sources: [{ table: 'p.d.t', dataLastUpdatedAt: '2026-07-30T08:00:00.000Z' }],
    };
    sourceDataLastUpdatedService.resolveForDefinition.mockResolvedValue(measured);
    dataMartService.updateDataLastUpdated.mockResolvedValue(false);

    const reader = createReader();
    reader.readReportDataBatch.mockResolvedValue(new ReportDataBatch([], undefined));
    const writer = createWriter(DataDestinationType.GOOGLE_SHEETS);
    reportReaderResolver.resolve.mockResolvedValue(reader);
    reportWriterResolver.resolve.mockResolvedValue(writer);

    await (
      service as unknown as {
        executeReport: (
          report: Report,
          accessor: { userId: string; roles: string[] },
          signal?: AbortSignal,
          logger?: unknown,
          dataMartRun?: DataMartRun
        ) => Promise<void>;
      }
    ).executeReport(report, { userId: 'user-1', roles: ['admin'] });

    expect(dataMartService.updateDataLastUpdated).toHaveBeenCalled();
    expect(report.dataMart.dataLastUpdated).toBeUndefined();
  });

  it('measures the blended SQL and journals WITHOUT persisting for a blended run', async () => {
    const {
      service,
      reportReaderResolver,
      reportWriterResolver,
      blendedReportDataService,
      sourceDataLastUpdatedService,
      dataMartService,
    } = createService();
    const report = createReport(DataDestinationType.GOOGLE_SHEETS);
    blendedReportDataService.resolveBlendingDecision.mockResolvedValue({
      needsBlending: true,
      blendedSql: 'SELECT blended',
      params: [],
    });
    const measured = {
      dataLastUpdatedAt: '2026-07-30T08:00:00.000Z',
      computedAt: '2026-07-31T00:00:00.000Z',
      coverage: 'complete' as const,
      sources: [],
    };
    sourceDataLastUpdatedService.resolveForSql.mockResolvedValue(measured);

    const reader = createReader();
    reader.readReportDataBatch.mockResolvedValue(new ReportDataBatch([], undefined));
    const writer = createWriter(DataDestinationType.GOOGLE_SHEETS);
    reportReaderResolver.resolve.mockResolvedValue(reader);
    reportWriterResolver.resolve.mockResolvedValue(writer);

    const dataMartRun = createDataMartRun(report);
    dataMartRun.reportDefinition = { title: 'Report' } as never;

    await (
      service as unknown as {
        executeReport: (
          report: Report,
          accessor: { userId: string; roles: string[] },
          signal?: AbortSignal,
          logger?: unknown,
          dataMartRun?: DataMartRun
        ) => Promise<void>;
      }
    ).executeReport(
      report,
      { userId: 'user-1', roles: ['admin'] },
      undefined,
      undefined,
      dataMartRun
    );

    expect(sourceDataLastUpdatedService.resolveForSql).toHaveBeenCalledWith(
      expect.objectContaining({ sql: 'SELECT blended' })
    );
    expect(sourceDataLastUpdatedService.resolveForDefinition).not.toHaveBeenCalled();
    expect(dataMartRun.reportDefinition!.dataLastUpdated).toEqual(measured);
    // A blended measurement spans several Data Marts and would overstate this one.
    expect(dataMartService.updateDataLastUpdated).not.toHaveBeenCalled();
    expect(report.dataMart.dataLastUpdated).toBeUndefined();
  });

  it('stores reportDefinition.executionSqlQuery (inlined SQL) when output controls are present', async () => {
    const {
      service,
      reportReaderResolver,
      reportWriterResolver,
      blendedReportDataService,
      reportSqlComposerService,
    } = createService();
    const report = createReport(DataDestinationType.GOOGLE_SHEETS);
    report.filterConfig = [{ column: 'a', operator: 'eq', value: 1 }] as never;
    blendedReportDataService.resolveBlendingDecision.mockResolvedValue({ needsBlending: false });
    reportSqlComposerService.compose.mockResolvedValue({
      sql: 'SELECT * FROM t WHERE a = @p0',
      params: [{ name: 'p0', value: 1 }],
    });
    reportSqlComposerService.inlineStaticSql.mockReturnValue('SELECT * FROM t WHERE a = 1');

    const reader = createReader();
    reader.readReportDataBatch.mockResolvedValue(new ReportDataBatch([], undefined));
    const writer = createWriter(DataDestinationType.GOOGLE_SHEETS);
    reportReaderResolver.resolve.mockResolvedValue(reader);
    reportWriterResolver.resolve.mockResolvedValue(writer);

    const dataMartRun = createDataMartRun(report);
    dataMartRun.reportDefinition = { title: 'Report' } as never;

    await (
      service as unknown as {
        executeReport: (
          report: Report,
          accessor: { userId: string; roles: string[] },
          signal?: AbortSignal,
          logger?: unknown,
          dataMartRun?: DataMartRun
        ) => Promise<void>;
      }
    ).executeReport(
      report,
      { userId: 'user-1', roles: ['admin'] },
      undefined,
      undefined,
      dataMartRun
    );

    expect(reportSqlComposerService.inlineStaticSql).toHaveBeenCalledWith(
      DataStorageType.GOOGLE_BIGQUERY,
      'SELECT * FROM t WHERE a = @p0',
      [{ name: 'p0', value: 1 }]
    );
    expect(dataMartRun.reportDefinition!.executionSqlQuery).toBe('SELECT * FROM t WHERE a = 1');
  });

  // The run record must describe the sort the query applied, not the one stored: a degraded
  // decision dropped a rule, and Run History would otherwise claim an order the rows never had.
  it('records the degraded sort on reportDefinition.outputConfig when the decision dropped a rule', async () => {
    const {
      service,
      reportReaderResolver,
      reportWriterResolver,
      blendedReportDataService,
      reportSqlComposerService,
    } = createService();
    const report = createReport(DataDestinationType.GOOGLE_SHEETS);
    report.sortConfig = [
      { column: 'ghost', direction: 'desc' },
      { column: 'a', direction: 'asc' },
    ] as never;
    blendedReportDataService.resolveBlendingDecision.mockResolvedValue({
      needsBlending: false,
      sort: [{ column: 'a', direction: 'asc' }],
    });
    reportSqlComposerService.compose.mockResolvedValue({ sql: 'SELECT * FROM t ORDER BY a' });
    reportSqlComposerService.inlineStaticSql.mockReturnValue('SELECT * FROM t ORDER BY a');

    const reader = createReader();
    reader.readReportDataBatch.mockResolvedValue(new ReportDataBatch([], undefined));
    const writer = createWriter(DataDestinationType.GOOGLE_SHEETS);
    reportReaderResolver.resolve.mockResolvedValue(reader);
    reportWriterResolver.resolve.mockResolvedValue(writer);

    const dataMartRun = createDataMartRun(report);
    dataMartRun.reportDefinition = {
      title: 'Report',
      outputConfig: { sortConfig: report.sortConfig },
    } as never;

    await (
      service as unknown as {
        executeReport: (
          report: Report,
          accessor: { userId: string; roles: string[] },
          signal?: AbortSignal,
          logger?: unknown,
          dataMartRun?: DataMartRun
        ) => Promise<void>;
      }
    ).executeReport(
      report,
      { userId: 'user-1', roles: ['admin'] },
      undefined,
      undefined,
      dataMartRun
    );

    expect(
      (dataMartRun.reportDefinition as unknown as { outputConfig: { sortConfig: unknown } })
        .outputConfig.sortConfig
    ).toEqual([{ column: 'a', direction: 'asc' }]);
  });

  it('does not collapse a report filtered on a joined metric, and hands the loaded schema on', async () => {
    const { service, reportReaderResolver, reportWriterResolver, blendedReportDataService } =
      createService();
    const report = createReport(DataDestinationType.GOOGLE_SHEETS);
    report.dataMart = {
      ...report.dataMart,
      schema: {
        fields: [
          { name: 'country', type: 'STRING', status: 'CONNECTED' },
          { name: 'sessions', type: 'INTEGER', status: 'CONNECTED' },
        ],
      },
    } as never;
    report.columnConfig = ['country', 'sessions'] as never;
    report.filterConfig = [
      { column: 'users__activation_rate', operator: 'gt', value: 0.5 },
    ] as never;
    const blendableSchema = { blendedFields: [] };
    blendedReportDataService.joinedMetricNamesFor.mockResolvedValue({
      names: new Set(['users__activation_rate']),
      blendableSchema,
    });

    const reader = createReader();
    reader.readReportDataBatch.mockResolvedValue(new ReportDataBatch([], undefined));
    reportReaderResolver.resolve.mockResolvedValue(reader);
    reportWriterResolver.resolve.mockResolvedValue(createWriter(DataDestinationType.GOOGLE_SHEETS));
    const accessor = { userId: 'user-1', roles: ['admin'] };

    await (
      service as unknown as {
        executeReport: (
          report: Report,
          accessor: { userId: string; roles: string[] }
        ) => Promise<void>;
      }
    ).executeReport(report, accessor);

    expect(blendedReportDataService.joinedMetricNamesFor).toHaveBeenCalledWith(report, accessor);
    // Without the names the filter reads as a WHERE, and `sessions` would be summed.
    expect(blendedReportDataService.resolveBlendingDecision).toHaveBeenCalledWith(
      report,
      accessor,
      blendableSchema,
      undefined,
      { degradeStaleSort: true }
    );
    expect(blendedReportDataService.resolveBlendingDecision.mock.calls[0][2]).toBe(blendableSchema);
  });

  // A lift-only collapse (a row-level calculated ratio rewritten to group level) produces
  // an `aggregate` plan with an EMPTY `aggregations` array: no column-level rule applies, the
  // GROUP BY comes from the lifted formula instead. `autoAppliedAggregations: []` alone reads as
  // "nothing was auto-applied", which is false — the rows really did collapse. This is the case
  // the controller ruling on Task 9 closes: the run record must also name the lifted column.
  it('records the lifted column on reportDefinition.outputConfig for a lift-only collapse', async () => {
    const { service, reportReaderResolver, reportWriterResolver, reportSqlComposerService } =
      createService();
    const report = createReport(DataDestinationType.GOOGLE_SHEETS);
    report.dataMart = {
      ...report.dataMart,
      schema: {
        fields: [
          { name: 'landing_page', type: 'STRING', status: 'CONNECTED' },
          { name: 'clicks', type: 'INTEGER', status: 'CONNECTED' },
          { name: 'impressions', type: 'INTEGER', status: 'CONNECTED' },
          {
            name: 'ctr',
            type: 'FLOAT',
            status: 'CONNECTED',
            calculated: {
              formula: `${serializeFormulaReference({ path: '', field: 'clicks' })}/${serializeFormulaReference({ path: '', field: 'impressions' })}`,
              level: 'column',
            },
          },
        ],
      },
    } as never;
    report.columnConfig = ['landing_page', 'ctr'] as never;

    const reader = createReader();
    reader.readReportDataBatch.mockResolvedValue(new ReportDataBatch([], undefined));
    const writer = createWriter(DataDestinationType.GOOGLE_SHEETS);
    reportReaderResolver.resolve.mockResolvedValue(reader);
    reportWriterResolver.resolve.mockResolvedValue(writer);
    reportSqlComposerService.compose.mockResolvedValue({ sql: 'SELECT 1' });
    reportSqlComposerService.inlineStaticSql.mockReturnValue('SELECT 1');

    const dataMartRun = createDataMartRun(report);
    dataMartRun.reportDefinition = { title: 'Report' } as never;

    await (
      service as unknown as {
        executeReport: (
          report: Report,
          accessor: { userId: string; roles: string[] },
          signal?: AbortSignal,
          logger?: unknown,
          dataMartRun?: DataMartRun
        ) => Promise<void>;
      }
    ).executeReport(
      report,
      { userId: 'user-1', roles: ['admin'] },
      undefined,
      undefined,
      dataMartRun
    );

    expect(
      (
        dataMartRun.reportDefinition as unknown as {
          outputConfig: { autoAppliedAggregations: unknown[]; autoAppliedLiftedColumns: string[] };
        }
      ).outputConfig
    ).toEqual({
      autoAppliedAggregations: [],
      autoAppliedLiftedColumns: ['ctr'],
    });
  });

  // Orchestrator-level pin for hasOutputControls' calculated-metric branch: a report with NO
  // filter/sort/aggregation/dateTrunc/limit/uniqueCount — only a calculated field selected in
  // columnConfig — must still reach ReportSqlComposerService.compose. Before that predicate was
  // widened, this exact shape returned false, compose() was never called, sqlOverride stayed
  // undefined, and the reader would have fallen back to a bare buildQuery(definition, { columns })
  // call that emits 'ctr' as a plain, nonexistent column.
  it('composes SQL and forwards calculatedFields for a report selecting only a calculated field', async () => {
    const {
      service,
      reportReaderResolver,
      reportWriterResolver,
      blendedReportDataService,
      reportSqlComposerService,
    } = createService();
    const report = createReport(DataDestinationType.GOOGLE_SHEETS);
    report.columnConfig = ['clicks', 'ctr'] as never;
    report.dataMart = {
      ...report.dataMart,
      schema: {
        fields: [
          { name: 'clicks', type: 'INTEGER', status: 'CONNECTED' },
          { name: 'impressions', type: 'INTEGER', status: 'CONNECTED' },
          {
            name: 'ctr',
            type: 'FLOAT',
            status: 'CONNECTED',
            calculated: {
              formula: 'SUM({{ref field="clicks"}}) / NULLIF(SUM({{ref field="impressions"}}), 0)',
              level: 'metric',
            },
          },
        ],
      },
    } as never;
    const decision = { needsBlending: false, columnFilter: ['clicks', 'ctr'] };
    blendedReportDataService.resolveBlendingDecision.mockResolvedValue(decision);
    const calculatedField = {
      outputName: 'ctr',
      type: 'FLOAT',
      formula: 'SUM({{ref field="clicks"}}) / NULLIF(SUM({{ref field="impressions"}}), 0)',
    };
    reportSqlComposerService.compose.mockResolvedValue({
      sql:
        'SELECT `clicks`, SUM(`clicks`) / NULLIF(SUM(`impressions`), 0) AS `ctr` ' +
        'FROM t GROUP BY `clicks`',
      params: [],
      calculatedFields: [calculatedField],
    });

    const reader = createReader();
    reader.readReportDataBatch.mockResolvedValue(new ReportDataBatch([], undefined));
    const writer = createWriter(DataDestinationType.GOOGLE_SHEETS);
    reportReaderResolver.resolve.mockResolvedValue(reader);
    reportWriterResolver.resolve.mockResolvedValue(writer);

    const dataMartRun = createDataMartRun(report);
    dataMartRun.reportDefinition = { title: 'Report' } as never;

    await (
      service as unknown as {
        executeReport: (
          report: Report,
          accessor: { userId: string; roles: string[] },
          signal?: AbortSignal,
          logger?: unknown,
          dataMartRun?: DataMartRun
        ) => Promise<void>;
      }
    ).executeReport(
      report,
      { userId: 'user-1', roles: ['admin'] },
      undefined,
      undefined,
      dataMartRun
    );

    // The decision is resolved ONCE, with degradation on (a stored report runs here, no editor
    // open to fix a stale sort), and handed to the composer — which applies the decision's sort
    // rather than fetching the schema, validating and pruning all over again.
    expect(blendedReportDataService.resolveBlendingDecision).toHaveBeenCalledTimes(1);
    expect(blendedReportDataService.resolveBlendingDecision).toHaveBeenCalledWith(
      report,
      { userId: 'user-1', roles: ['admin'] },
      undefined,
      undefined,
      { degradeStaleSort: true }
    );
    // The metric alone flipped hasOutputControls — compose() was reached with no other control set.
    expect(reportSqlComposerService.compose).toHaveBeenCalledWith(
      report,
      { userId: 'user-1', roles: ['admin'] },
      decision
    );
    expect(reader.prepareReportData).toHaveBeenCalledWith(
      report,
      expect.objectContaining({
        sqlOverride: expect.stringContaining('ctr'),
        calculatedFields: [calculatedField],
        // The metric's own name is excluded from columnFilter — it renders through
        // calculatedFields, not the plain projection (or the reader double-emits its header).
        columnFilter: ['clicks'],
      })
    );
  });

  // The blended twin of the test above: `compose` never runs on that branch, so the decision is
  // the metric's ONLY plan source. Without forwarding it, the blended SQL emits `ctr` while the
  // header list has no entry naming it — the reader streams a silent null for every row.
  it("forwards the decision's calculatedFields on the blended branch", async () => {
    const { service, reportReaderResolver, reportWriterResolver, blendedReportDataService } =
      createService();
    const report = createReport(DataDestinationType.GOOGLE_SHEETS);
    report.columnConfig = ['ctr', 'orders__amount'] as never;
    const calculatedField = {
      outputName: 'ctr',
      type: 'FLOAT',
      formula: 'SUM({{ref field="clicks"}}) / NULLIF(SUM({{ref field="impressions"}}), 0)',
    };
    blendedReportDataService.resolveBlendingDecision.mockResolvedValue({
      needsBlending: true,
      blendedSql: 'WITH main AS (...) SELECT SUM(main.clicks) AS `ctr`, orders.orders__amount',
      columnFilter: ['orders__amount'],
      calculatedFields: [calculatedField],
    });

    const reader = createReader();
    reader.readReportDataBatch.mockResolvedValue(new ReportDataBatch([], undefined));
    const writer = createWriter(DataDestinationType.GOOGLE_SHEETS);
    reportReaderResolver.resolve.mockResolvedValue(reader);
    reportWriterResolver.resolve.mockResolvedValue(writer);

    await (
      service as unknown as {
        executeReport: (
          report: Report,
          accessor: { userId: string; roles: string[] }
        ) => Promise<void>;
      }
    ).executeReport(report, { userId: 'user-1', roles: ['admin'] });

    expect(reader.prepareReportData).toHaveBeenCalledWith(
      report,
      expect.objectContaining({
        calculatedFields: [calculatedField],
        columnFilter: ['orders__amount'],
      })
    );
  });

  it('does not abort the run when recording executionSqlQuery throws (best-effort metadata)', async () => {
    const {
      service,
      reportReaderResolver,
      reportWriterResolver,
      blendedReportDataService,
      reportSqlComposerService,
    } = createService();
    const report = createReport(DataDestinationType.GOOGLE_SHEETS);
    report.filterConfig = [{ column: 'a', operator: 'eq', value: 1 }] as never;
    blendedReportDataService.resolveBlendingDecision.mockResolvedValue({ needsBlending: false });
    reportSqlComposerService.compose.mockResolvedValue({
      sql: 'SELECT * FROM t WHERE a = @p0',
      params: [{ name: 'p0', value: 1 }],
    });
    reportSqlComposerService.inlineStaticSql.mockImplementation(() => {
      throw new Error('no inliner for this dialect');
    });

    const reader = createReader();
    reader.readReportDataBatch.mockResolvedValue(new ReportDataBatch([], undefined));
    const writer = createWriter(DataDestinationType.GOOGLE_SHEETS);
    reportReaderResolver.resolve.mockResolvedValue(reader);
    reportWriterResolver.resolve.mockResolvedValue(writer);

    const dataMartRun = createDataMartRun(report);
    dataMartRun.reportDefinition = { title: 'Report' } as never;

    // Awaiting throws if executeReport rejected — proves the run was NOT aborted.
    await (
      service as unknown as {
        executeReport: (
          report: Report,
          accessor: { userId: string; roles: string[] },
          signal?: AbortSignal,
          logger?: unknown,
          dataMartRun?: DataMartRun
        ) => Promise<void>;
      }
    ).executeReport(
      report,
      { userId: 'user-1', roles: ['admin'] },
      undefined,
      undefined,
      dataMartRun
    );

    expect(reader.prepareReportData).toHaveBeenCalled();
    expect(dataMartRun.reportDefinition!.executionSqlQuery).toBeUndefined();
  });

  it('persists executionSqlQuery on the run record even when the read fails', async () => {
    const {
      service,
      reportReaderResolver,
      reportWriterResolver,
      blendedReportDataService,
      reportRunService,
      reportSqlComposerService,
    } = createService();
    const report = createReport(DataDestinationType.GOOGLE_SHEETS);
    report.filterConfig = [{ column: 'a', operator: 'eq', value: 1 }] as never;
    blendedReportDataService.resolveBlendingDecision.mockResolvedValue({ needsBlending: false });
    reportSqlComposerService.compose.mockResolvedValue({
      sql: 'SELECT * FROM t WHERE a = @p0',
      params: [{ name: 'p0', value: 1 }],
    });
    reportSqlComposerService.inlineStaticSql.mockReturnValue('SELECT * FROM t WHERE a = 1');

    const reader = createReader();
    reader.prepareReportData.mockRejectedValue(new Error('storage 500'));
    const writer = createWriter(DataDestinationType.GOOGLE_SHEETS);
    reportReaderResolver.resolve.mockResolvedValue(reader);
    reportWriterResolver.resolve.mockResolvedValue(writer);

    const dataMartRun = createDataMartRun(report);
    dataMartRun.reportDefinition = { title: 'Report' } as never;
    const reportRun = ReportRun.create(report, dataMartRun);
    reportRunService.loadByDataMartRunId.mockResolvedValue(reportRun);

    await service.executeExistingRun('data-mart-run-1', 'project-1', 'user-1');

    expect(reportRun.getDataMartRun().status).toBe(DataMartRunStatus.FAILED);
    expect(reportRun.getDataMartRun().reportDefinition!.executionSqlQuery).toBe(
      'SELECT * FROM t WHERE a = 1'
    );
    expect(reportRunService.finish).toHaveBeenCalled();
  });

  it('sets executionSqlQuery via inlineStaticSql using blendedSql when blending is needed', async () => {
    const {
      service,
      reportReaderResolver,
      reportWriterResolver,
      blendedReportDataService,
      reportSqlComposerService,
    } = createService();
    const report = createReport(DataDestinationType.GOOGLE_SHEETS);
    report.filterConfig = [{ column: 'x', operator: 'eq', value: 'y' }] as never;

    const blendedSql = 'WITH m AS (...) SELECT * FROM m WHERE x = @p0';
    const params = [{ name: 'p0', value: 'y' }];
    blendedReportDataService.resolveBlendingDecision.mockResolvedValue({
      needsBlending: true,
      blendedSql,
      params,
    });
    reportSqlComposerService.inlineStaticSql.mockReturnValue(
      "WITH m AS (...) SELECT * FROM m WHERE x = 'y'"
    );

    const reader = createReader();
    reader.readReportDataBatch.mockResolvedValue(new ReportDataBatch([], undefined));
    const writer = createWriter(DataDestinationType.GOOGLE_SHEETS);
    reportReaderResolver.resolve.mockResolvedValue(reader);
    reportWriterResolver.resolve.mockResolvedValue(writer);

    const dataMartRun = createDataMartRun(report);
    dataMartRun.reportDefinition = { title: 'Report' } as never;

    await (
      service as unknown as {
        executeReport: (
          report: Report,
          accessor: { userId: string; roles: string[] },
          signal?: AbortSignal,
          logger?: unknown,
          dataMartRun?: DataMartRun
        ) => Promise<void>;
      }
    ).executeReport(
      report,
      { userId: 'user-1', roles: ['admin'] },
      undefined,
      undefined,
      dataMartRun
    );

    expect(reportSqlComposerService.inlineStaticSql).toHaveBeenCalledWith(
      DataStorageType.GOOGLE_BIGQUERY,
      blendedSql,
      params
    );
    expect(dataMartRun.reportDefinition!.executionSqlQuery).toBe(
      "WITH m AS (...) SELECT * FROM m WHERE x = 'y'"
    );
  });

  it('does not set executionSqlQuery when there are no output controls or blending', async () => {
    const { service, reportReaderResolver, reportWriterResolver, reportSqlComposerService } =
      createService();
    const report = createReport(DataDestinationType.GOOGLE_SHEETS);

    const reader = createReader();
    reader.readReportDataBatch.mockResolvedValue(new ReportDataBatch([], undefined));
    const writer = createWriter(DataDestinationType.GOOGLE_SHEETS);
    reportReaderResolver.resolve.mockResolvedValue(reader);
    reportWriterResolver.resolve.mockResolvedValue(writer);

    const dataMartRun = createDataMartRun(report);
    dataMartRun.reportDefinition = { title: 'Report' } as never;

    await (
      service as unknown as {
        executeReport: (
          report: Report,
          accessor: { userId: string; roles: string[] },
          signal?: AbortSignal,
          logger?: unknown,
          dataMartRun?: DataMartRun
        ) => Promise<void>;
      }
    ).executeReport(
      report,
      { userId: 'user-1', roles: ['admin'] },
      undefined,
      undefined,
      dataMartRun
    );

    expect(reportSqlComposerService.inlineStaticSql).not.toHaveBeenCalled();
    expect(dataMartRun.reportDefinition!.executionSqlQuery).toBeUndefined();
  });

  // Finding B: prepareReportData must receive uniqueCount: true when the report has
  // uniqueCountConfig === true, so that resolveReportDataHeaders appends the
  // "Unique Count" header — without which the SQL column would be silently dropped.
  it('passes uniqueCount: true to prepareReportData when report.uniqueCountConfig === true', async () => {
    const { service, reportReaderResolver, reportWriterResolver } = createService();
    const report = createReport(DataDestinationType.GOOGLE_SHEETS);
    report.uniqueCountConfig = true;

    const reader = createReader();
    reader.readReportDataBatch.mockResolvedValue(new ReportDataBatch([], undefined));
    const writer = createWriter(DataDestinationType.GOOGLE_SHEETS);
    reportReaderResolver.resolve.mockResolvedValue(reader);
    reportWriterResolver.resolve.mockResolvedValue(writer);

    await (
      service as unknown as {
        executeReport: (
          report: Report,
          accessor: { userId: string; roles: string[] }
        ) => Promise<void>;
      }
    ).executeReport(report, { userId: 'user-1', roles: ['admin'] });

    expect(reader.prepareReportData).toHaveBeenCalledWith(
      report,
      expect.objectContaining({ uniqueCount: true })
    );
  });

  it('passes the run signal to prepareReportData so a cancel stops the warehouse query', async () => {
    const { service, reportReaderResolver, reportWriterResolver } = createService();
    const report = createReport(DataDestinationType.GOOGLE_SHEETS);
    const reader = createReader();
    reader.readReportDataBatch.mockResolvedValue(new ReportDataBatch([], undefined));
    reportReaderResolver.resolve.mockResolvedValue(reader);
    reportWriterResolver.resolve.mockResolvedValue(createWriter(DataDestinationType.GOOGLE_SHEETS));
    const signal = new AbortController().signal;

    await (
      service as unknown as {
        executeReport: (
          report: Report,
          accessor: { userId: string; roles: string[] },
          signal: AbortSignal
        ) => Promise<void>;
      }
    ).executeReport(report, { userId: 'user-1', roles: ['admin'] }, signal);

    expect(reader.prepareReportData).toHaveBeenCalledWith(
      report,
      expect.objectContaining({ signal })
    );
  });

  // Finding B: when uniqueCountConfig is null/absent, uniqueCount must NOT be true.
  it('does NOT pass uniqueCount: true to prepareReportData when report.uniqueCountConfig is null', async () => {
    const { service, reportReaderResolver, reportWriterResolver } = createService();
    const report = createReport(DataDestinationType.GOOGLE_SHEETS);
    report.uniqueCountConfig = null;

    const reader = createReader();
    reader.readReportDataBatch.mockResolvedValue(new ReportDataBatch([], undefined));
    const writer = createWriter(DataDestinationType.GOOGLE_SHEETS);
    reportReaderResolver.resolve.mockResolvedValue(reader);
    reportWriterResolver.resolve.mockResolvedValue(writer);

    await (
      service as unknown as {
        executeReport: (
          report: Report,
          accessor: { userId: string; roles: string[] }
        ) => Promise<void>;
      }
    ).executeReport(report, { userId: 'user-1', roles: ['admin'] });

    expect(reader.prepareReportData).toHaveBeenCalledWith(
      report,
      expect.not.objectContaining({ uniqueCount: true })
    );
  });

  // Drop any one of these and the SQL emits a column the header list has no entry for —
  // the header/column desync that silently shifts every value in a scheduled run.
  it('forwards the blending decision primaryKeyColumns and uniqueCountSources to prepareReportData', async () => {
    const { service, reportReaderResolver, reportWriterResolver, blendedReportDataService } =
      createService();
    const report = createReport(DataDestinationType.GOOGLE_SHEETS);
    report.uniqueCountConfig = ['', 'orders'];

    const uniqueCountSources = [
      {
        aliasPath: 'orders',
        cteName: 'orders_cte',
        pkColumns: ['order_id'],
        outputLabel: 'orders__unique_count',
        displayLabel: 'Orders Unique Count',
      },
    ];
    blendedReportDataService.resolveBlendingDecision.mockResolvedValue({
      needsBlending: false,
      primaryKeyColumns: ['id'],
      uniqueCountSources,
    });

    const reader = createReader();
    reader.readReportDataBatch.mockResolvedValue(new ReportDataBatch([], undefined));
    const writer = createWriter(DataDestinationType.GOOGLE_SHEETS);
    reportReaderResolver.resolve.mockResolvedValue(reader);
    reportWriterResolver.resolve.mockResolvedValue(writer);

    await (
      service as unknown as {
        executeReport: (
          report: Report,
          accessor: { userId: string; roles: string[] }
        ) => Promise<void>;
      }
    ).executeReport(report, { userId: 'user-1', roles: ['admin'] });

    expect(reader.prepareReportData).toHaveBeenCalledWith(
      report,
      expect.objectContaining({
        uniqueCount: true,
        primaryKeyColumns: ['id'],
        uniqueCountSources,
      })
    );
  });

  describe('cancel with a real DuckDB reader', () => {
    let dir: string;

    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-report-duckdb-'));
    });

    afterEach(() => {
      fs.rmSync(dir, { recursive: true, force: true });
    });

    it('interrupts the running query and frees the file for a writer', async () => {
      const dbPath = path.join(dir, 'st.duckdb');
      const instance = await createProductionDuckDbInstance(dbPath);
      const connection = await instance.connect();
      // Cannot finish in test time on any host: only an interrupt ends it.
      await connection.run(
        'CREATE VIEW main.slow AS SELECT sum(a.range * b.range) AS n FROM range(1000000) a, range(1000000) b'
      );
      connection.closeSync();
      instance.closeSync();

      const { service, reportReaderResolver, reportWriterResolver } = createService();
      reportReaderResolver.resolve.mockResolvedValue(
        new DuckDbReportReader(
          new DuckDbApiAdapterFactory(),
          new DuckDbQueryBuilder(new DuckDbClauseRenderer()),
          new DuckDbReportHeadersGenerator(),
          { resolve: async () => ({ databasePath: dbPath }) } as never
        )
      );
      reportWriterResolver.resolve.mockResolvedValue(
        createWriter(DataDestinationType.GOOGLE_SHEETS)
      );
      const report = createReport(DataDestinationType.GOOGLE_SHEETS);
      report.dataMart = {
        id: 'data-mart-1',
        projectId: 'project-1',
        storage: { id: 'st', type: DataStorageType.DUCKDB },
        definition: {
          definitionType: 'CONNECTOR',
          connector: {
            storage: { fullyQualifiedName: 'main.slow' },
            source: { name: 'src', configuration: [{}], node: 'n', fields: ['n'] },
          },
        },
        schema: {
          type: DuckDbDataMartSchemaType,
          fields: [
            {
              name: 'n',
              type: DuckdbFieldType.DOUBLE,
              status: DataMartSchemaFieldStatus.CONNECTED,
            },
          ],
        },
      } as never;

      const controller = new AbortController();
      setTimeout(() => controller.abort(), 300);
      await expect(
        (
          service as unknown as {
            executeReport: (
              report: Report,
              accessor: { userId: string; roles: string[] },
              signal: AbortSignal
            ) => Promise<void>;
          }
        ).executeReport(report, { userId: 'user-1', roles: ['admin'] }, controller.signal)
      ).rejects.toThrow(/interrupt/i);

      expect(openReadWriteFromAnotherProcess(dbPath)).toBe('OPENED');
    }, 20000);
  });
});

function openReadWriteFromAnotherProcess(dbPath: string): string {
  const source = `
    require(${JSON.stringify(require.resolve('@duckdb/node-api'))})
      .DuckDBInstance.create(process.env.DUCKDB_TEST_DB_PATH, { access_mode: 'READ_WRITE' })
      .then(i => { i.closeSync(); console.log('OPENED'); }, e => console.log(e.message));
  `;
  const { stdout } = spawnSync(process.execPath, ['-e', source], {
    env: { ...process.env, DUCKDB_TEST_DB_PATH: dbPath },
    encoding: 'utf8',
  });
  return stdout.trim();
}
