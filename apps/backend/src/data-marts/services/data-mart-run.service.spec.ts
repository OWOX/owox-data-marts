import { In, LessThan, MoreThan, Repository } from 'typeorm';
import { RunType } from '../../common/scheduler/shared/types';
import { SystemTimeService } from '../../common/scheduler/services/system-time.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { OwoxEventDispatcher } from '../../common/event-dispatcher/owox-event-dispatcher';
import { DataDestinationType } from '../data-destination-types/enums/data-destination-type.enum';
import { DataMartRun } from '../entities/data-mart-run.entity';
import { DataMart } from '../entities/data-mart.entity';
import { Report } from '../entities/report.entity';
import { DataDestination } from '../entities/data-destination.entity';
import { DataMartRunStatus } from '../enums/data-mart-run-status.enum';
import { DataMartRunType } from '../enums/data-mart-run-type.enum';
import { ReportRunCompletedSuccessfullyEvent } from '../events/report-run-completed-successfully.event';
import { McpQueryCompletedSuccessfullyEvent } from '../events/mcp-query-completed-successfully.event';
import { RoleScope } from '../enums/role-scope.enum';
import {
  DataMartRunService,
  HttpDataRunRecord,
  McpQueryRunRecord,
  ReportRunContext,
} from './data-mart-run.service';
import { HTTP_DATA_RUN_INTERRUPTED_MESSAGE } from './http-data/http-data.constants';

function fakeDataMart(overrides: Partial<DataMart> = {}): DataMart {
  return {
    id: 'dm-1',
    projectId: 'proj-1',
    definition: { kind: 'sql', sql: 'SELECT 1' },
    ...overrides,
  } as unknown as DataMart;
}

function fakeDataDestination(
  type: DataDestinationType = DataDestinationType.GOOGLE_SHEETS
): DataDestination {
  return {
    id: 'dest-1',
    title: 'My Sheets',
    type,
    isEmailBased: () => false,
  } as unknown as DataDestination;
}

function fakeReport(overrides: Partial<Report> = {}): Report {
  return {
    id: 'report-1',
    title: 'Quarterly Export',
    dataMart: fakeDataMart(),
    dataDestination: fakeDataDestination(),
    destinationConfig: { type: DataDestinationType.GOOGLE_SHEETS } as never,
    filterConfig: undefined,
    sortConfig: undefined,
    limitConfig: undefined,
    ...overrides,
  } as unknown as Report;
}

function createService() {
  const saved: DataMartRun[] = [];

  const dataMartRunRepository = {
    create: jest.fn((data: Partial<DataMartRun>) => ({ ...data }) as DataMartRun),
    save: jest.fn(async (run: DataMartRun) => {
      saved.push(run);
      return run;
    }),
    find: jest.fn(async () => []),
    findOne: jest.fn(async () => null),
    update: jest.fn(async () => ({ affected: 1 })),
    createQueryBuilder: jest.fn(),
  } as unknown as jest.Mocked<Repository<DataMartRun>>;

  const systemClock = {
    now: jest.fn(() => new Date('2026-05-29T00:00:00.000Z')),
  } as unknown as jest.Mocked<SystemTimeService>;

  const eventDispatcher = {
    publishLocal: jest.fn(),
    publishLocalOnCommit: jest.fn(),
  } as unknown as jest.Mocked<OwoxEventDispatcher>;

  const service = new DataMartRunService(dataMartRunRepository, systemClock, eventDispatcher);

  return { service, dataMartRunRepository, systemClock, eventDispatcher, saved };
}

function createQueryBuilderMock() {
  const qb = {
    innerJoin: jest.fn(),
    leftJoinAndSelect: jest.fn(),
    addSelect: jest.fn(),
    where: jest.fn(),
    andWhere: jest.fn(),
    select: jest.fn(),
    orderBy: jest.fn(),
    addOrderBy: jest.fn(),
    limit: jest.fn(),
    offset: jest.fn(),
    getRawMany: jest.fn(),
    getMany: jest.fn(),
    getOne: jest.fn(),
  };

  for (const method of [
    'innerJoin',
    'leftJoinAndSelect',
    'addSelect',
    'where',
    'andWhere',
    'select',
    'orderBy',
    'addOrderBy',
    'limit',
    'offset',
  ] as const) {
    qb[method].mockReturnValue(qb);
  }

  return qb;
}

const context: ReportRunContext = { createdById: 'user-1', runType: RunType.manual };

describe('DataMartRunService', () => {
  describe('listByDataMartId', () => {
    it('loads the compact DQ summary without selecting heavy DQ columns', async () => {
      const { service, dataMartRunRepository } = createService();

      await service.listByDataMartId('dm-1', 25, 50);

      expect(dataMartRunRepository.find).toHaveBeenCalledWith({
        where: { dataMartId: 'dm-1' },
        order: { createdAt: 'DESC' },
        take: 25,
        skip: 50,
      });
    });
  });

  describe('listVisibleByProject', () => {
    it('sorts only run IDs, loads full rows without ORDER BY, and restores page order', async () => {
      const { service, dataMartRunRepository } = createService();
      const firstRun = { id: 'run-1', dataMart: { id: 'dm-1', title: 'First' } } as DataMartRun;
      const secondRun = {
        id: 'run-2',
        dataMart: { id: 'dm-2', title: 'Second' },
      } as DataMartRun;

      const pageQb = createQueryBuilderMock();
      pageQb.getRawMany.mockResolvedValue([{ id: 'run-2' }, { id: 'run-1' }]);
      const rowsQb = createQueryBuilderMock();
      rowsQb.getMany.mockResolvedValue([firstRun, secondRun]);
      (dataMartRunRepository.createQueryBuilder as jest.Mock)
        .mockReturnValueOnce(pageQb)
        .mockReturnValueOnce(rowsQb);

      const result = await service.listVisibleByProject({
        projectId: 'proj-1',
        userId: 'admin-1',
        roles: ['admin'],
        roleScope: RoleScope.ENTIRE_PROJECT,
        limit: 50,
        offset: 100,
      });

      expect(pageQb.select).toHaveBeenCalledWith('run.id', 'id');
      expect(pageQb.orderBy).toHaveBeenCalledWith('run.createdAt', 'DESC');
      expect(pageQb.addOrderBy).toHaveBeenCalledWith('run.id', 'DESC');
      expect(pageQb.limit).toHaveBeenCalledWith(50);
      expect(pageQb.offset).toHaveBeenCalledWith(100);
      expect(rowsQb.leftJoinAndSelect).not.toHaveBeenCalled();
      expect(rowsQb.select).toHaveBeenCalledWith(['run', 'dataMart.id', 'dataMart.title']);
      expect(rowsQb.where).toHaveBeenCalledWith('run.id IN (:...runIds)', {
        runIds: ['run-2', 'run-1'],
      });
      expect(rowsQb.orderBy).not.toHaveBeenCalled();
      expect(result).toEqual([secondRun, firstRun]);
    });

    it('does not issue the full-row query for an empty page', async () => {
      const { service, dataMartRunRepository } = createService();
      const pageQb = createQueryBuilderMock();
      pageQb.getRawMany.mockResolvedValue([]);
      (dataMartRunRepository.createQueryBuilder as jest.Mock).mockReturnValueOnce(pageQb);

      await expect(
        service.listVisibleByProject({
          projectId: 'proj-1',
          userId: 'admin-1',
          roles: ['admin'],
          roleScope: RoleScope.ENTIRE_PROJECT,
        })
      ).resolves.toEqual([]);

      expect(dataMartRunRepository.createQueryBuilder).toHaveBeenCalledTimes(1);
    });
  });

  describe('getByIdAndDataMartId', () => {
    it('keeps the generic scoped lookup lightweight', async () => {
      const { service, dataMartRunRepository } = createService();
      const run = { id: 'run-1', dataMartId: 'dm-1' } as DataMartRun;
      dataMartRunRepository.findOne.mockResolvedValue(run);

      await expect(service.getByIdAndDataMartId('run-1', 'dm-1')).resolves.toBe(run);

      expect(dataMartRunRepository.findOne).toHaveBeenCalledWith({
        where: { id: 'run-1', dataMartId: 'dm-1' },
      });
      expect(dataMartRunRepository.createQueryBuilder).not.toHaveBeenCalled();
    });

    it('selects heavy DQ columns only for the DQ detail lookup', async () => {
      const { service, dataMartRunRepository } = createService();
      const detailQb = createQueryBuilderMock();
      const run = { id: 'run-1', dataMartId: 'dm-1' } as DataMartRun;
      detailQb.getOne.mockResolvedValue(run);
      (dataMartRunRepository.createQueryBuilder as jest.Mock).mockReturnValue(detailQb);

      await expect(service.getDataQualityDetailsByIdAndDataMartId('run-1', 'dm-1')).resolves.toBe(
        run
      );

      expect(detailQb.addSelect).toHaveBeenCalledWith('run.dataQualitySnapshot');
      expect(detailQb.addSelect).toHaveBeenCalledWith('run.dataQualityResults');
      expect(detailQb.where).toHaveBeenCalledWith('run.id = :runId', { runId: 'run-1' });
      expect(detailQb.andWhere).toHaveBeenCalledWith('run.dataMartId = :dataMartId', {
        dataMartId: 'dm-1',
      });
    });
  });

  describe('createAndMarkReportRunAsPending — reportDefinition outputConfig snapshot', () => {
    it('omits outputConfig from reportDefinition when the report has no filter/sort/limit', async () => {
      const { service, dataMartRunRepository } = createService();
      const report = fakeReport(); // filterConfig/sortConfig/limitConfig all undefined

      await service.createAndMarkReportRunAsPending(report, context);

      const saved = (dataMartRunRepository.save as jest.Mock).mock.calls[0][0] as DataMartRun;
      expect(saved.reportDefinition).toBeDefined();
      expect((saved.reportDefinition as Record<string, unknown>)['outputConfig']).toBeUndefined();
    });

    it('snapshots filterConfig into reportDefinition.outputConfig when report has a filter', async () => {
      const { service, dataMartRunRepository } = createService();
      const filterConfig = [{ column: 'date', operator: 'gte', value: '2026-01-01' }];
      const report = fakeReport({ filterConfig } as Partial<Report>);

      await service.createAndMarkReportRunAsPending(report, context);

      const saved = (dataMartRunRepository.save as jest.Mock).mock.calls[0][0] as DataMartRun;
      const outputConfig = (saved.reportDefinition as Record<string, unknown>)[
        'outputConfig'
      ] as Record<string, unknown>;
      expect(outputConfig).toBeDefined();
      expect(outputConfig['filterConfig']).toEqual(filterConfig);
      expect(outputConfig['sortConfig']).toBeUndefined();
      expect(outputConfig['limitConfig']).toBeUndefined();
    });

    it('snapshots sortConfig into reportDefinition.outputConfig when report has a sort', async () => {
      const { service, dataMartRunRepository } = createService();
      const sortConfig = [{ column: 'revenue', direction: 'desc' as const }];
      const report = fakeReport({ sortConfig } as Partial<Report>);

      await service.createAndMarkReportRunAsPending(report, context);

      const saved = (dataMartRunRepository.save as jest.Mock).mock.calls[0][0] as DataMartRun;
      const outputConfig = (saved.reportDefinition as Record<string, unknown>)[
        'outputConfig'
      ] as Record<string, unknown>;
      expect(outputConfig).toBeDefined();
      expect(outputConfig['sortConfig']).toEqual(sortConfig);
    });

    it('snapshots limitConfig into reportDefinition.outputConfig when report has a limit', async () => {
      const { service, dataMartRunRepository } = createService();
      const report = fakeReport({ limitConfig: 100 } as Partial<Report>);

      await service.createAndMarkReportRunAsPending(report, context);

      const saved = (dataMartRunRepository.save as jest.Mock).mock.calls[0][0] as DataMartRun;
      const outputConfig = (saved.reportDefinition as Record<string, unknown>)[
        'outputConfig'
      ] as Record<string, unknown>;
      expect(outputConfig).toBeDefined();
      expect(outputConfig['limitConfig']).toBe(100);
    });

    it('snapshots all three (filter + sort + limit) together into outputConfig', async () => {
      const { service, dataMartRunRepository } = createService();
      const filterConfig = [{ column: 'date', operator: 'eq', value: '2026-05-01' }];
      const sortConfig = [{ column: 'date', direction: 'asc' as const }];
      const report = fakeReport({ filterConfig, sortConfig, limitConfig: 50 } as Partial<Report>);

      await service.createAndMarkReportRunAsPending(report, context);

      const saved = (dataMartRunRepository.save as jest.Mock).mock.calls[0][0] as DataMartRun;
      const outputConfig = (saved.reportDefinition as Record<string, unknown>)[
        'outputConfig'
      ] as Record<string, unknown>;
      expect(outputConfig).toEqual({ filterConfig, sortConfig, limitConfig: 50 });
    });

    // I1: aggregationConfig must be captured in the run-history snapshot
    it('snapshots aggregationConfig into reportDefinition.outputConfig when report has aggregations', async () => {
      const { service, dataMartRunRepository } = createService();
      const aggregationConfig = [{ column: 'revenue', function: 'SUM' as const }];
      const report = fakeReport({ aggregationConfig } as Partial<Report>);

      await service.createAndMarkReportRunAsPending(report, context);

      const saved = (dataMartRunRepository.save as jest.Mock).mock.calls[0][0] as DataMartRun;
      const outputConfig = (saved.reportDefinition as Record<string, unknown>)[
        'outputConfig'
      ] as Record<string, unknown>;
      expect(outputConfig).toBeDefined();
      expect(outputConfig['aggregationConfig']).toEqual(aggregationConfig);
    });

    it('snapshots dateTruncConfig into reportDefinition.outputConfig when report has date-trunc rules', async () => {
      const { service, dataMartRunRepository } = createService();
      const dateTruncConfig = [{ column: 'date', unit: 'MONTH' as const }];
      const report = fakeReport({ dateTruncConfig } as Partial<Report>);

      await service.createAndMarkReportRunAsPending(report, context);

      const saved = (dataMartRunRepository.save as jest.Mock).mock.calls[0][0] as DataMartRun;
      const outputConfig = (saved.reportDefinition as Record<string, unknown>)[
        'outputConfig'
      ] as Record<string, unknown>;
      expect(outputConfig).toBeDefined();
      expect(outputConfig['dateTruncConfig']).toEqual(dateTruncConfig);
    });

    it('snapshots all four (filter + sort + limit + aggregation) together into outputConfig', async () => {
      const { service, dataMartRunRepository } = createService();
      const filterConfig = [{ column: 'channel', operator: 'eq', value: 'organic' }];
      const sortConfig = [{ column: 'channel', direction: 'asc' as const }];
      const aggregationConfig = [{ column: 'revenue', function: 'SUM' as const }];
      const report = fakeReport({
        filterConfig,
        sortConfig,
        limitConfig: 100,
        aggregationConfig,
      } as Partial<Report>);

      await service.createAndMarkReportRunAsPending(report, context);

      const saved = (dataMartRunRepository.save as jest.Mock).mock.calls[0][0] as DataMartRun;
      const outputConfig = (saved.reportDefinition as Record<string, unknown>)[
        'outputConfig'
      ] as Record<string, unknown>;
      expect(outputConfig).toEqual({
        filterConfig,
        sortConfig,
        limitConfig: 100,
        aggregationConfig,
      });
    });

    it('creates the run in PENDING status', async () => {
      const { service, dataMartRunRepository } = createService();
      const report = fakeReport();

      await service.createAndMarkReportRunAsPending(report, context);

      const saved = (dataMartRunRepository.save as jest.Mock).mock.calls[0][0] as DataMartRun;
      expect(saved.status).toBe(DataMartRunStatus.PENDING);
    });

    it('maps GOOGLE_SHEETS destination to GOOGLE_SHEETS_EXPORT run type', async () => {
      const { service, dataMartRunRepository } = createService();
      const report = fakeReport({
        dataDestination: fakeDataDestination(DataDestinationType.GOOGLE_SHEETS),
      });

      await service.createAndMarkReportRunAsPending(report, context);

      const saved = (dataMartRunRepository.save as jest.Mock).mock.calls[0][0] as DataMartRun;
      expect(saved.type).toBe(DataMartRunType.GOOGLE_SHEETS_EXPORT);
    });
  });

  describe('createAndMarkReportRunAsStarted — outputConfig snapshot (same private path)', () => {
    it('also snapshots outputConfig when called via createAndMarkReportRunAsStarted', async () => {
      const { service, dataMartRunRepository } = createService();
      const filterConfig = [{ column: 'revenue', operator: 'gt', value: '0' }];
      const report = fakeReport({ filterConfig } as Partial<Report>);

      await service.createAndMarkReportRunAsStarted(report, context);

      // save is called once (markReportRunAsStarted calls save with RUNNING status)
      const runArg = (dataMartRunRepository.save as jest.Mock).mock.calls[0][0] as DataMartRun;
      const outputConfig = (runArg.reportDefinition as Record<string, unknown>)[
        'outputConfig'
      ] as Record<string, unknown>;
      expect(outputConfig).toBeDefined();
      expect(outputConfig['filterConfig']).toEqual(filterConfig);
      expect(runArg.status).toBe(DataMartRunStatus.RUNNING);
    });
  });

  describe('recordHttpDataRun', () => {
    const httpRecord = (overrides: Partial<HttpDataRunRecord> = {}): HttpDataRunRecord => ({
      runId: 'run-http-1',
      dataMart: fakeDataMart(),
      createdById: 'user-42',
      startedAt: new Date('2026-07-01T10:00:00.000Z'),
      status: DataMartRunStatus.SUCCESS,
      metadata: { format: 'ndjson', columns: ['a'] },
      ...overrides,
    });

    it('announces a successful pulled report run so onboarding can see it', async () => {
      // Without the event neither the live step nor the history-based recovery marks
      // hasReportRun, so a user whose first report is Excel would stay incomplete for good.
      const { service, eventDispatcher } = createService();

      await service.recordHttpDataRun(
        httpRecord({
          type: DataMartRunType.EXCEL,
          reportId: 'report-1',
          report: fakeReport({ dataDestination: fakeDataDestination(DataDestinationType.EXCEL) }),
        })
      );

      expect(eventDispatcher.publishLocal).toHaveBeenCalledTimes(1);
      const event = (eventDispatcher.publishLocal as jest.Mock).mock.calls[0][0];
      expect(event.payload).toMatchObject({
        dataMartRunId: 'run-http-1',
        dataMartId: 'dm-1',
        userId: 'user-42',
        runType: DataMartRunType.EXCEL,
      });
    });

    it('stays silent for a plain HTTP read of a report', async () => {
      // `reportId` is set here too, but the read is not that report's run — the server delivers
      // its data elsewhere, and ticking the onboarding step off this would be a lie.
      const { service, eventDispatcher } = createService();

      await service.recordHttpDataRun(httpRecord({ reportId: 'report-1' }));

      expect(eventDispatcher.publishLocal).not.toHaveBeenCalled();
    });

    it('survives the real dispatcher outside a transaction', async () => {
      // The mocked dispatcher above proves the call happens; it cannot prove the call works.
      // `publishLocalOnCommit` asks typeorm-transactional for a commit hook and throws
      // "No hook manager found in context" when there is none — and this method is terminal and
      // never transactional. The throw landed after the row was saved, so the caller's error
      // path skipped billing for every successful Excel pull.
      const { dataMartRunRepository, systemClock } = createService();
      const emitter = new EventEmitter2();
      const heard: ReportRunCompletedSuccessfullyEvent[] = [];
      emitter.on(
        'report-run.completed.successfully',
        (event: ReportRunCompletedSuccessfullyEvent) => heard.push(event)
      );

      const withRealDispatcher = new DataMartRunService(
        dataMartRunRepository,
        systemClock,
        new OwoxEventDispatcher(
          { produceEvent: jest.fn(), produceEventSafely: jest.fn() } as never,
          emitter
        )
      );

      await expect(
        withRealDispatcher.recordHttpDataRun(
          httpRecord({
            type: DataMartRunType.EXCEL,
            reportId: 'report-1',
            report: fakeReport({
              dataDestination: fakeDataDestination(DataDestinationType.EXCEL),
            }),
          })
        )
      ).resolves.toBeUndefined();

      expect(heard).toHaveLength(1);
    });

    it('is not broken by a listener that throws', async () => {
      // The run is saved by the time this announces itself, and the caller treats any throw from
      // here as "the run was not recorded" and skips billing. An onboarding step failing must
      // never cost the project's Excel unit, so the emit is contained.
      const { dataMartRunRepository, systemClock } = createService();
      const emitter = new EventEmitter2();
      emitter.on('report-run.completed.successfully', () => {
        throw new Error('onboarding write failed');
      });

      const withRealDispatcher = new DataMartRunService(
        dataMartRunRepository,
        systemClock,
        new OwoxEventDispatcher(
          { produceEvent: jest.fn(), produceEventSafely: jest.fn() } as never,
          emitter
        )
      );

      await expect(
        withRealDispatcher.recordHttpDataRun(
          httpRecord({
            type: DataMartRunType.EXCEL,
            reportId: 'report-1',
            report: fakeReport({
              dataDestination: fakeDataDestination(DataDestinationType.EXCEL),
            }),
          })
        )
      ).resolves.toBeUndefined();
    });

    it('stays silent when the pulled run failed', async () => {
      const { service, eventDispatcher } = createService();

      await service.recordHttpDataRun(
        httpRecord({
          status: DataMartRunStatus.FAILED,
          type: DataMartRunType.EXCEL,
          reportId: 'report-1',
          report: fakeReport(),
        })
      );

      expect(eventDispatcher.publishLocal).not.toHaveBeenCalled();
    });

    it('writes a RUNNING row with no finish time, no errors and no event', async () => {
      const { service, dataMartRunRepository, eventDispatcher } = createService();

      await service.recordHttpDataRun(
        httpRecord({
          status: DataMartRunStatus.RUNNING,
          report: fakeReport(),
          errors: ['x'],
        })
      );

      const saved = (dataMartRunRepository.save as jest.Mock).mock.calls[0][0];
      expect(saved).toMatchObject({
        id: 'run-http-1',
        status: DataMartRunStatus.RUNNING,
        finishedAt: null,
        errors: null,
      });
      expect(eventDispatcher.publishLocal).not.toHaveBeenCalled();
    });
  });

  describe('interruptStaleHttpDataRuns', () => {
    it('closes only old RUNNING HTTP and Excel runs', async () => {
      const { service, dataMartRunRepository, systemClock } = createService();
      const cutoff = new Date('2026-05-28T00:00:00.000Z');
      (dataMartRunRepository.update as jest.Mock).mockResolvedValueOnce({ affected: 3 });

      await expect(service.interruptStaleHttpDataRuns(cutoff)).resolves.toBe(3);

      expect(dataMartRunRepository.update).toHaveBeenCalledTimes(1);
      expect(dataMartRunRepository.update).toHaveBeenCalledWith(
        {
          type: In([DataMartRunType.HTTP_DATA, DataMartRunType.EXCEL]),
          status: DataMartRunStatus.RUNNING,
          startedAt: LessThan(cutoff),
        },
        {
          status: DataMartRunStatus.INTERRUPTED,
          finishedAt: systemClock.now(),
          errors: [HTTP_DATA_RUN_INTERRUPTED_MESSAGE],
        }
      );
    });

    it('returns 0 when the driver reports no affected count', async () => {
      const { service, dataMartRunRepository } = createService();
      (dataMartRunRepository.update as jest.Mock).mockResolvedValueOnce({});

      await expect(service.interruptStaleHttpDataRuns(new Date())).resolves.toBe(0);
    });
  });

  describe('recordMcpQueryRun', () => {
    it('persists a SUCCESS MCP_QUERY run with correct fields', async () => {
      const { service, dataMartRunRepository, systemClock } = createService();
      const dm = fakeDataMart();
      const startedAt = new Date('2026-07-01T10:00:00.000Z');
      const record: McpQueryRunRecord = {
        runId: 'run-mcp-1',
        dataMart: dm,
        createdById: 'user-42',
        startedAt,
        status: DataMartRunStatus.SUCCESS,
        metadata: {
          columns: ['channel', 'revenue'],
          rowCount: 5,
          truncated: false,
          filterCount: 1,
          aggregationCount: 0,
        },
      };

      await service.recordMcpQueryRun(record);

      const saved = (dataMartRunRepository.save as jest.Mock).mock.calls[0][0] as DataMartRun;
      expect(saved.id).toBe('run-mcp-1');
      expect(saved.type).toBe(DataMartRunType.MCP_QUERY);
      expect(saved.status).toBe(DataMartRunStatus.SUCCESS);
      expect(saved.createdById).toBe('user-42');
      expect(saved.dataMartId).toBe('dm-1');
      expect(saved.startedAt).toBe(startedAt);
      expect(saved.finishedAt).toEqual(systemClock.now());
      expect(saved.additionalParams).toEqual({
        mcpQuery: {
          columns: ['channel', 'revenue'],
          rowCount: 5,
          truncated: false,
          filterCount: 1,
          aggregationCount: 0,
        },
      });
      expect(saved.errors).toBeNull();
    });

    it('persists the sort config in the MCP_QUERY run metadata query (survives schema parse)', async () => {
      const { service, dataMartRunRepository } = createService();
      const dm = fakeDataMart();
      const record: McpQueryRunRecord = {
        runId: 'run-mcp-sort',
        dataMart: dm,
        createdById: 'user-1',
        startedAt: new Date('2026-07-01T10:00:00.000Z'),
        status: DataMartRunStatus.SUCCESS,
        metadata: {
          columns: ['channel', 'revenue'],
          rowCount: 2,
          truncated: false,
          query: {
            fields: ['channel', 'revenue'],
            sort: [{ column: 'revenue', direction: 'desc' }],
            limit: 50,
          },
        },
      };

      await service.recordMcpQueryRun(record);

      const saved = (dataMartRunRepository.save as jest.Mock).mock.calls[0][0] as DataMartRun;
      expect(saved.additionalParams).toEqual({
        mcpQuery: expect.objectContaining({
          query: expect.objectContaining({
            sort: [{ column: 'revenue', direction: 'desc' }],
          }),
        }),
      });
    });

    // The tool splits the Unique Count pseudo-field out of `fields`, so this is the ONLY record of
    // it — and a key missing from the schema is stripped by the parse, not rejected.
    it('persists the unique count config in the MCP_QUERY run metadata query (survives schema parse)', async () => {
      const { service, dataMartRunRepository } = createService();
      const record: McpQueryRunRecord = {
        runId: 'run-mcp-unique-count',
        dataMart: fakeDataMart(),
        createdById: 'user-1',
        startedAt: new Date('2026-07-01T10:00:00.000Z'),
        status: DataMartRunStatus.SUCCESS,
        metadata: {
          columns: ['channel', 'orders__unique_count'],
          rowCount: 2,
          truncated: false,
          query: { fields: ['channel'], uniqueCountConfig: ['orders'], limit: 50 },
        },
      };

      await service.recordMcpQueryRun(record);

      const saved = (dataMartRunRepository.save as jest.Mock).mock.calls[0][0] as DataMartRun;
      expect(saved.additionalParams).toEqual({
        mcpQuery: expect.objectContaining({
          query: expect.objectContaining({ uniqueCountConfig: ['orders'] }),
        }),
      });
    });

    it('persists a FAILED MCP_QUERY run with errors', async () => {
      const { service, dataMartRunRepository } = createService();
      const dm = fakeDataMart();
      const record: McpQueryRunRecord = {
        runId: 'run-mcp-fail',
        dataMart: dm,
        createdById: 'user-1',
        startedAt: new Date(),
        status: DataMartRunStatus.FAILED,
        metadata: { columns: [], rowCount: 0, truncated: false },
        errors: ['query timed out'],
      };

      await service.recordMcpQueryRun(record);

      const saved = (dataMartRunRepository.save as jest.Mock).mock.calls[0][0] as DataMartRun;
      expect(saved.status).toBe(DataMartRunStatus.FAILED);
      expect(saved.errors).toEqual(['query timed out']);
    });

    it('announces a successful MCP query run so onboarding can see it', async () => {
      const { service, eventDispatcher } = createService();

      await service.recordMcpQueryRun({
        runId: 'run-mcp-success',
        dataMart: fakeDataMart(),
        createdById: 'user-42',
        startedAt: new Date('2026-07-01T10:00:00.000Z'),
        status: DataMartRunStatus.SUCCESS,
        metadata: { columns: [], rowCount: 0, truncated: false },
      });

      expect(eventDispatcher.publishLocal).toHaveBeenCalledTimes(1);
      const event = (eventDispatcher.publishLocal as jest.Mock).mock.calls[0][0];
      expect(event.payload).toMatchObject({
        dataMartRunId: 'run-mcp-success',
        dataMartId: 'dm-1',
        userId: 'user-42',
      });
    });

    it('stays silent when the MCP query run failed', async () => {
      const { service, eventDispatcher } = createService();

      await service.recordMcpQueryRun({
        runId: 'run-mcp-fail-2',
        dataMart: fakeDataMart(),
        createdById: 'user-1',
        startedAt: new Date(),
        status: DataMartRunStatus.FAILED,
        metadata: { columns: [], rowCount: 0, truncated: false },
        errors: ['query timed out'],
      });

      expect(eventDispatcher.publishLocal).not.toHaveBeenCalled();
    });

    it('survives the real dispatcher outside a transaction', async () => {
      // Same reasoning as recordHttpDataRun's equivalent test: publishLocal, not
      // publishLocalOnCommit, because this method is terminal and never transactional.
      const { dataMartRunRepository, systemClock } = createService();
      const emitter = new EventEmitter2();
      const heard: McpQueryCompletedSuccessfullyEvent[] = [];
      emitter.on('mcp-query.completed.successfully', (event: McpQueryCompletedSuccessfullyEvent) =>
        heard.push(event)
      );

      const withRealDispatcher = new DataMartRunService(
        dataMartRunRepository,
        systemClock,
        new OwoxEventDispatcher(
          { produceEvent: jest.fn(), produceEventSafely: jest.fn() } as never,
          emitter
        )
      );

      await expect(
        withRealDispatcher.recordMcpQueryRun({
          runId: 'run-mcp-real-dispatcher',
          dataMart: fakeDataMart(),
          createdById: 'user-42',
          startedAt: new Date('2026-07-01T10:00:00.000Z'),
          status: DataMartRunStatus.SUCCESS,
          metadata: { columns: [], rowCount: 0, truncated: false },
        })
      ).resolves.toBeUndefined();

      expect(heard).toHaveLength(1);
    });

    it('is not broken by a listener that throws', async () => {
      const { dataMartRunRepository, systemClock } = createService();
      const emitter = new EventEmitter2();
      emitter.on('mcp-query.completed.successfully', () => {
        throw new Error('onboarding write failed');
      });

      const withRealDispatcher = new DataMartRunService(
        dataMartRunRepository,
        systemClock,
        new OwoxEventDispatcher(
          { produceEvent: jest.fn(), produceEventSafely: jest.fn() } as never,
          emitter
        )
      );

      await expect(
        withRealDispatcher.recordMcpQueryRun({
          runId: 'run-mcp-listener-throws',
          dataMart: fakeDataMart(),
          createdById: 'user-42',
          startedAt: new Date('2026-07-01T10:00:00.000Z'),
          status: DataMartRunStatus.SUCCESS,
          metadata: { columns: [], rowCount: 0, truncated: false },
        })
      ).resolves.toBeUndefined();
    });
  });

  describe('findActiveConnectorRun', () => {
    it('counts an interrupted connector run as active', async () => {
      const { service, dataMartRunRepository } = createService();

      await service.findActiveConnectorRun('dm-1');

      expect(dataMartRunRepository.findOne).toHaveBeenCalledWith({
        where: {
          dataMartId: 'dm-1',
          type: DataMartRunType.CONNECTOR,
          status: In([
            DataMartRunStatus.PENDING,
            DataMartRunStatus.RUNNING,
            DataMartRunStatus.INTERRUPTED,
          ]),
        },
      });
    });
  });

  describe('findLatestConnectorRun', () => {
    it('reads the newest connector run of any status', async () => {
      const { service, dataMartRunRepository } = createService();

      await service.findLatestConnectorRun('dm-1');

      expect(dataMartRunRepository.findOne).toHaveBeenCalledWith({
        where: { dataMartId: 'dm-1', type: DataMartRunType.CONNECTOR },
        order: { createdAt: 'DESC', id: 'DESC' },
      });
    });
  });

  describe('findConnectorRunsFinishedSince', () => {
    it('reads only the connector runs that finished after the given time', async () => {
      const { service, dataMartRunRepository } = createService();
      const since = new Date('2026-06-01T10:00:00.000Z');

      await service.findConnectorRunsFinishedSince('dm-1', since);

      expect(dataMartRunRepository.find).toHaveBeenCalledWith({
        where: {
          dataMartId: 'dm-1',
          type: DataMartRunType.CONNECTOR,
          finishedAt: MoreThan(since),
        },
        select: ['id', 'status', 'loaded', 'additionalParams', 'finishedAt'],
      });
    });
  });

  describe('markAsCancelled', () => {
    it('marks an active data mart run as cancelled', async () => {
      const { service, dataMartRunRepository, systemClock } = createService();
      const run = {
        id: 'run-1',
        status: DataMartRunStatus.RUNNING,
      } as DataMartRun;

      await expect(service.markAsCancelled(run)).resolves.toBe(true);

      expect(dataMartRunRepository.update).toHaveBeenCalledWith(
        {
          id: 'run-1',
          status: In([DataMartRunStatus.PENDING, DataMartRunStatus.RUNNING]),
        },
        {
          status: DataMartRunStatus.CANCELLED,
          finishedAt: systemClock.now(),
        }
      );
    });

    it('also cancels an interrupted connector run, but not an interrupted HTTP Data run', async () => {
      const { service, dataMartRunRepository } = createService();

      await service.markAsCancelled({
        id: 'run-1',
        type: DataMartRunType.CONNECTOR,
      } as DataMartRun);
      await service.markAsCancelled({
        id: 'run-2',
        type: DataMartRunType.HTTP_DATA,
      } as DataMartRun);

      expect(dataMartRunRepository.update).toHaveBeenNthCalledWith(
        1,
        {
          id: 'run-1',
          status: In([
            DataMartRunStatus.PENDING,
            DataMartRunStatus.RUNNING,
            DataMartRunStatus.INTERRUPTED,
          ]),
        },
        expect.anything()
      );
      expect(dataMartRunRepository.update).toHaveBeenNthCalledWith(
        2,
        { id: 'run-2', status: In([DataMartRunStatus.PENDING, DataMartRunStatus.RUNNING]) },
        expect.anything()
      );
    });

    it('does not overwrite a run that already left an active status', async () => {
      const { service, dataMartRunRepository } = createService();
      dataMartRunRepository.update.mockResolvedValue({ affected: 0, raw: [], generatedMaps: [] });
      const run = {
        id: 'run-1',
        status: DataMartRunStatus.RUNNING,
      } as DataMartRun;

      await expect(service.markAsCancelled(run)).resolves.toBe(false);
    });
  });
});
