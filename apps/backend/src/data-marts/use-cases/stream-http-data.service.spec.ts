import type { ReportLikeReadPlan } from '../dto/domain/report-like-read-plan';
import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { BusinessViolationException } from '../../common/exceptions/business-violation.exception';
import { InvalidQueryColumnsException } from '../errors/invalid-query-columns.exception';
import { InvalidOutputControlsException } from '../errors/invalid-output-controls.exception';
import type { Response } from 'express';
import { DataDestinationType } from '../data-destination-types/enums/data-destination-type.enum';
import { usesSuffixedJoinedFieldNames } from '../dto/domain/report-like-read-plan';
import { ProjectOperationBlockedException } from '../../common/exceptions/project-operation-blocked.exception';
import { GracefulShutdownService } from '../../common/scheduler/services/graceful-shutdown.service';
import { SystemTimeService } from '../../common/scheduler/services/system-time.service';
import { TypeResolver } from '../../common/resolver/type-resolver';
import { DataStorageErrorMapper } from '../data-storage-types/interfaces/data-storage-error-mapper.interface';
import { DataStorageReportReader } from '../data-storage-types/interfaces/data-storage-report-reader.interface';
import { DataStorageType } from '../data-storage-types/enums/data-storage-type.enum';
import { ReportDataDescription } from '../dto/domain/report-data-description.dto';
import { ReportDataBatch } from '../dto/domain/report-data-batch.dto';
import { ReportDataHeader } from '../dto/domain/report-data-header.dto';
import { StreamHttpDataCommand } from '../dto/domain/stream-http-data.command';
import { DataMart } from '../entities/data-mart.entity';
import { DataMartStatus } from '../enums/data-mart-status.enum';
import { DataMartRunStatus } from '../enums/data-mart-run-status.enum';
import { ProjectBlockedReason } from '../enums/project-blocked-reason.enum';
import { AccessDecisionService } from '../services/access-decision/access-decision.service';
import { BlendableSchemaService } from '../services/blendable-schema.service';
import { BlendedReportDataService } from '../services/blended-report-data.service';
import { DataMartRunService } from '../services/data-mart-run.service';
import { DataMartService } from '../services/data-mart.service';
import { ProjectBillingService } from '../services/project-billing/project-billing.service';
import { ReportSqlComposerService } from '../services/report-sql-composer.service';
import { ReportAccessService } from '../services/report-access.service';
import { ReportService } from '../services/report.service';
import { ReportTotalsService } from '../services/report-totals.service';
import { HttpDataColumnResolver } from '../services/http-data/http-data-column-resolver.service';
import { HttpDataColumnValidator } from '../services/http-data/http-data-column-validator.service';
import { HttpDataRequestValidator } from '../services/http-data/http-data-request-validator.service';
import { HttpDataStreamWriter } from '../services/http-data/http-data-stream-writer.service';
import {
  HTTP_DATA_SCHEMA_EXPIRES_AFTER_MS,
  HTTP_DATA_TOTAL_ROW_COUNT_HEADER,
  HTTP_DATA_TOTAL_ROW_COUNT_TIMEOUT_MS,
} from '../services/http-data/http-data.constants';
import { StreamHttpReportDataCommand } from '../dto/domain/stream-http-report-data.command';
import {
  deriveStreamPlanContext,
  StreamHttpDataService,
  asExcelReportRun,
} from './stream-http-data.service';
import { RunKind } from '../services/project-billing/project-billing.service';
import { DataMartRunType } from '../enums/data-mart-run-type.enum';
import { ReportRunStatus } from '../enums/report-run-status.enum';

function fakeCommand(overrides: Partial<StreamHttpDataCommand> = {}): StreamHttpDataCommand {
  return {
    dataMartId: 'dm-1',
    userId: 'user-1',
    projectId: 'proj-1',
    roles: ['viewer'],
    rawQuery: { column: ['date', 'revenue'] },
    ...overrides,
  };
}

function fakeDataMart(overrides: Partial<DataMart> = {}): DataMart {
  return {
    id: 'dm-1',
    projectId: 'proj-1',
    status: DataMartStatus.PUBLISHED,
    storage: { type: DataStorageType.SNOWFLAKE, id: 'storage-1', title: 'warehouse' },
    definition: { kind: 'sql', sql: 'SELECT 1' },
    title: 'My DM',
    ...overrides,
  } as unknown as DataMart;
}

function storageAccessDeniedError(): Error {
  const message = 'Access Denied: missing storage.objects.read permission.';
  const error = new Error(message) as Error & {
    errors: Array<{ reason: string; message: string }>;
    response: {
      status: { errorResult: { reason: string; message: string } };
    };
  };
  error.errors = [{ reason: 'accessDenied', message }];
  error.response = {
    status: { errorResult: { reason: 'accessDenied', message } },
  };
  return error;
}

function providerReason(error: unknown): string | undefined {
  const shaped = error as {
    errors?: Array<{ reason?: string }>;
    response?: { status?: { errorResult?: { reason?: string } } };
  };
  return shaped.response?.status?.errorResult?.reason ?? shaped.errors?.[0]?.reason;
}

function storageReadFailure(error: unknown): HttpException {
  const message = error instanceof Error ? error.message : String(error);
  const reason = providerReason(error);
  const providerStatusCode = reason === 'accessDenied' ? HttpStatus.FORBIDDEN : undefined;

  return new HttpException(
    {
      code: reason === 'accessDenied' ? 'STORAGE_PERMISSION_DENIED' : 'STORAGE_READ_FAILED',
      message: `Storage dependency failed while reading this Data Mart data: Test storage returned an error: ${message}`,
      details: {
        dependency: 'storage',
        providerMessage: message,
        providerName: 'Test storage',
        ...(reason ? { providerReason: reason } : {}),
        ...(providerStatusCode ? { providerStatusCode } : {}),
        storageType: DataStorageType.SNOWFLAKE,
      },
    },
    HttpStatus.FAILED_DEPENDENCY
  );
}

type MockResponse = Response & {
  _writes: string[];
  _closed: boolean;
  _destroyed: boolean;
  _emit: (event: string, arg?: unknown) => void;
};

function mockResponse(): MockResponse {
  const writes: string[] = [];
  const listeners: Record<string, Array<(arg?: unknown) => void>> = {};
  let closed = false;
  let destroyed = false;
  let headersSent = false;

  const res = {
    get _writes() {
      return writes;
    },
    get _closed() {
      return closed;
    },
    get _destroyed() {
      return destroyed;
    },
    get destroyed() {
      return destroyed;
    },
    get closed() {
      return closed;
    },
    get headersSent() {
      return headersSent;
    },
    setHeader: jest.fn(),
    flushHeaders: jest.fn(() => {
      headersSent = true;
    }),
    write(chunk: Buffer | string) {
      writes.push(chunk.toString('utf-8' as never));
      headersSent = true;
      return true;
    },
    once(event: string, cb: (arg?: unknown) => void) {
      (listeners[event] ??= []).push(cb);
      return res;
    },
    off(event: string, cb: (arg?: unknown) => void) {
      listeners[event] = (listeners[event] ?? []).filter(listener => listener !== cb);
      return res;
    },
    end: jest.fn(),
    destroy(_err?: Error) {
      destroyed = true;
      closed = true;
    },
    _emit(event: string, arg?: unknown) {
      const fired = listeners[event] ?? [];
      listeners[event] = [];
      fired.forEach(listener => listener(arg));
    },
  } as unknown as MockResponse;

  return res;
}

describe('StreamHttpDataService', () => {
  let requestValidator: jest.Mocked<HttpDataRequestValidator>;
  let columnResolver: jest.Mocked<HttpDataColumnResolver>;
  let columnValidator: jest.Mocked<HttpDataColumnValidator>;
  let streamWriter: HttpDataStreamWriter;
  let dataMartRunService: jest.Mocked<DataMartRunService>;
  let dataMartService: jest.Mocked<DataMartService>;
  let sourceDataLastUpdated: { resolveForSql: jest.Mock; resolveForDefinition: jest.Mock };
  let access: jest.Mocked<AccessDecisionService>;
  let blendableSchema: jest.Mocked<BlendableSchemaService>;
  let blended: jest.Mocked<BlendedReportDataService>;
  let sqlComposer: jest.Mocked<ReportSqlComposerService>;
  let projectBilling: jest.Mocked<ProjectBillingService>;
  let gracefulShutdown: jest.Mocked<GracefulShutdownService>;
  let systemTime: jest.Mocked<SystemTimeService>;
  let reader: jest.Mocked<DataStorageReportReader>;
  let readerResolver: jest.Mocked<TypeResolver<DataStorageType, DataStorageReportReader>>;
  let errorMapper: jest.Mocked<DataStorageErrorMapper>;
  let errorMapperResolver: jest.Mocked<TypeResolver<DataStorageType, DataStorageErrorMapper>>;
  let reportTotals: jest.Mocked<ReportTotalsService>;
  let reportService: jest.Mocked<ReportService>;
  let reportAccess: jest.Mocked<ReportAccessService>;
  let service: StreamHttpDataService;

  beforeEach(() => {
    requestValidator = {
      validate: jest.fn(rawQuery => ({
        columnSelector: {
          mode: 'explicit' as const,
          explicit: (rawQuery as { column: string[] }).column,
        },
        filter: undefined,
        sort: undefined,
        limit: undefined,
      })),
    } as unknown as jest.Mocked<HttpDataRequestValidator>;

    requestValidator.validateReportQuery = jest.fn((rawQuery: Record<string, unknown>) => ({
      limit: rawQuery.limit === undefined ? undefined : Number(rawQuery.limit),
    })) as never;

    columnResolver = {
      resolve: jest.fn((selector, columns) =>
        selector.mode === 'explicit' ? selector.explicit : columns.native
      ),
    } as unknown as jest.Mocked<HttpDataColumnResolver>;

    columnValidator = {
      validate: jest.fn(() => undefined),
    } as unknown as jest.Mocked<HttpDataColumnValidator>;

    blendableSchema = {
      computeBlendableSchema: jest.fn(async () => ({
        nativeFields: [{ name: 'date' }, { name: 'revenue' }],
        blendedFields: [],
        availableSources: [],
      })),
    } as unknown as jest.Mocked<BlendableSchemaService>;

    streamWriter = new HttpDataStreamWriter();

    const dm = fakeDataMart();
    dataMartRunService = {
      recordHttpDataRun: jest.fn(async () => undefined),
    } as unknown as jest.Mocked<DataMartRunService>;

    dataMartService = {
      getByIdAndProjectId: jest.fn(async () => dm),
      actualizeSchemaInEntityIfExpired: jest.fn(async (entity: typeof dm) => entity),
      updateDataLastUpdated: jest.fn(async () => undefined),
    } as unknown as jest.Mocked<DataMartService>;

    sourceDataLastUpdated = {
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

    gracefulShutdown = {
      isInShutdownMode: jest.fn(() => false),
    } as unknown as jest.Mocked<GracefulShutdownService>;

    systemTime = {
      now: jest.fn(() => new Date('2026-05-29T00:00:00.000Z')),
    } as unknown as jest.Mocked<SystemTimeService>;

    access = {
      canAccess: jest.fn(async () => true),
    } as unknown as jest.Mocked<AccessDecisionService>;

    blended = {
      resolveBlendingDecision: jest.fn(async () => ({ needsBlending: false })),
      joinedMetricNamesFor: jest.fn(async () => ({ names: new Set<string>() })),
    } as unknown as jest.Mocked<BlendedReportDataService>;

    sqlComposer = {
      compose: jest.fn(async () => ({ sql: 'SELECT * FROM t LIMIT 3' })),
      composeStatic: jest.fn(async () => ({ sql: 'SELECT date, revenue FROM t' })),
    } as unknown as jest.Mocked<ReportSqlComposerService>;

    sqlComposer.inlineStaticSql = jest.fn(
      () => "SELECT * FROM t WHERE date >= DATE '2026-01-01'"
    ) as never;

    projectBilling = {
      verifyCanPerformOperations: jest.fn(async request => request),
      registerHttpDataRunConsumption: jest.fn(async () => undefined),
      registerExcelReportRunConsumption: jest.fn(async () => undefined),
    } as unknown as jest.Mocked<ProjectBillingService>;

    reader = {
      prepareReportData: jest.fn(
        async () =>
          new ReportDataDescription([new ReportDataHeader('date'), new ReportDataHeader('revenue')])
      ),
      readReportDataBatch: jest.fn(
        async () =>
          new ReportDataBatch(
            [
              ['2026-05-01', 42],
              ['2026-05-02', 51],
            ],
            null
          )
      ),
      finalize: jest.fn(async () => undefined),
      getState: jest.fn(() => null),
      initFromState: jest.fn(async () => undefined),
      type: DataStorageType.SNOWFLAKE,
    } as unknown as jest.Mocked<DataStorageReportReader>;

    readerResolver = {
      resolve: jest.fn(async () => reader),
    } as unknown as jest.Mocked<TypeResolver<DataStorageType, DataStorageReportReader>>;

    errorMapper = {
      type: DataStorageType.SNOWFLAKE,
      toStorageReadError: jest.fn((error, options) =>
        error instanceof HttpException || !options?.force ? error : storageReadFailure(error)
      ),
    } as unknown as jest.Mocked<DataStorageErrorMapper>;

    errorMapperResolver = {
      resolve: jest.fn(async () => errorMapper),
    } as unknown as jest.Mocked<TypeResolver<DataStorageType, DataStorageErrorMapper>>;

    reportTotals = {
      // Default: not aggregated -> no totals.
      computeTotals: jest.fn(async () => null),
      computeRowCount: jest.fn(async () => 0),
    } as unknown as jest.Mocked<ReportTotalsService>;

    reportService = {
      getByIdAndProjectId: jest.fn(async () => ({
        id: 'report-1',
        dataMart: { id: 'dm-1' },
        dataDestination: { type: DataDestinationType.GOOGLE_SHEETS },
        columnConfig: ['date', 'revenue'],
        filterConfig: [{ column: 'date', operator: 'gte', value: '2026-01-01' }],
        sortConfig: null,
        aggregationConfig: null,
        dateTruncConfig: null,
        uniqueCountConfig: null,
        limitConfig: null,
      })),
      updateRunStatus: jest.fn(async () => undefined),
    } as unknown as jest.Mocked<ReportService>;

    reportAccess = {
      checkOperateAccessForReport: jest.fn(async () => undefined),
    } as unknown as jest.Mocked<ReportAccessService>;

    service = new StreamHttpDataService(
      requestValidator,
      columnResolver,
      columnValidator,
      streamWriter,
      dataMartRunService,
      dataMartService,
      access,
      blendableSchema,
      blended,
      sqlComposer,
      projectBilling,
      gracefulShutdown,
      systemTime,
      readerResolver,
      errorMapperResolver,
      reportTotals,
      reportService,
      reportAccess,
      sourceDataLastUpdated as never
    );
  });

  it('never collapses the ad-hoc Data Mart read, however collapsible it looks', async () => {
    // The file-level allowlist in auto-collapse-opt-in.spec.ts can no longer make this promise:
    // this service hosts both paths, so allowlisting it covers the ad-hoc `buildPlan` too. The
    // caller here asked for a projection and its contract is every row that projection returns —
    // it can ask for an aggregation of its own.
    dataMartService.getByIdAndProjectId.mockResolvedValueOnce(
      fakeDataMart({
        schema: {
          fields: [
            { name: 'landing_page', type: 'STRING', status: 'CONNECTED' },
            { name: 'sessions', type: 'INTEGER', status: 'CONNECTED' },
          ],
        },
      } as unknown as Partial<DataMart>)
    );

    await service.stream(
      fakeCommand({ rawQuery: { column: ['landing_page', 'sessions'] } }),
      mockResponse()
    );

    const [readPlan] = blended.resolveBlendingDecision.mock.calls.at(-1)!;
    const plan = readPlan as { aggregationConfig?: unknown[]; distinct?: boolean };
    expect(plan.aggregationConfig ?? []).toEqual([]);
    expect(plan.distinct).toBeUndefined();
  });

  describe('a field hidden for reporting', () => {
    const storedFields = [
      { name: 'obligation_id', type: 'INTEGER', status: 'CONNECTED', isHiddenForReporting: true },
      { name: 'date', type: 'DATE', status: 'CONNECTED' },
      {
        name: 'margin',
        type: 'FLOAT',
        status: 'CONNECTED',
        isHiddenForReporting: true,
        calculated: { formula: '{{ref field="date"}}', level: 'metric' },
      },
    ];

    beforeEach(() => {
      dataMartService.getByIdAndProjectId.mockResolvedValueOnce(
        fakeDataMart({ schema: { fields: storedFields } } as unknown as Partial<DataMart>)
      );
    });

    it('is read when the caller names it, on a copy that leaves the stored Data Mart hidden', async () => {
      await service.stream(
        fakeCommand({ rawQuery: { column: ['obligation_id', 'date'] } }),
        mockResponse()
      );

      expect(blendableSchema.computeBlendableSchema).toHaveBeenCalledWith(
        'dm-1',
        'proj-1',
        expect.anything(),
        expect.objectContaining({ showHiddenFields: ['obligation_id'] })
      );
      const [readPlan] = blended.resolveBlendingDecision.mock.calls.at(-1)!;
      const plan = readPlan as ReportLikeReadPlan;
      expect(plan.shownHiddenFields).toEqual(['obligation_id']);
      const fields = plan.dataMart.schema!.fields as Array<{
        name: string;
        isHiddenForReporting?: boolean;
      }>;
      expect(fields.find(f => f.name === 'obligation_id')?.isHiddenForReporting).toBe(false);
      expect(fields.find(f => f.name === 'margin')?.isHiddenForReporting).toBe(true);
      expect(storedFields[0].isHiddenForReporting).toBe(true);
    });

    it('is shown when only a filter names it, and a wildcard selection still leaves it out', async () => {
      requestValidator.validate.mockReturnValueOnce({
        columnSelector: { mode: 'allNative', explicit: [] },
        filter: [{ column: 'obligation_id', operator: 'eq', value: 42 }],
        sort: undefined,
        limit: undefined,
      } as never);
      blendableSchema.computeBlendableSchema.mockResolvedValueOnce({
        nativeFields: [{ name: 'obligation_id' }, { name: 'date' }],
        blendedFields: [],
        availableSources: [],
      } as never);

      await service.stream(fakeCommand(), mockResponse());

      const [, columns] = columnResolver.resolve.mock.calls.at(-1)!;
      expect(columns.native).toEqual(['obligation_id', 'date']);
      expect(columns.implicitAllNative).toEqual(['date']);
    });

    it('stays hidden for a wildcard selection that names nothing', async () => {
      requestValidator.validate.mockReturnValueOnce({
        columnSelector: { mode: 'allNative', explicit: [] },
        filter: undefined,
        sort: undefined,
        limit: undefined,
      } as never);

      await service.stream(fakeCommand(), mockResponse());

      expect(blendableSchema.computeBlendableSchema).toHaveBeenCalledWith(
        'dm-1',
        'proj-1',
        expect.anything(),
        expect.objectContaining({ showHiddenFields: [] })
      );
      const [readPlan] = blended.resolveBlendingDecision.mock.calls.at(-1)!;
      expect((readPlan as ReportLikeReadPlan).shownHiddenFields).toBeUndefined();
    });

    it('stays hidden when it is a calculated field, named or not', async () => {
      await service.stream(
        fakeCommand({ rawQuery: { column: ['margin', 'date'] } }),
        mockResponse()
      );

      expect(blendableSchema.computeBlendableSchema).toHaveBeenCalledWith(
        'dm-1',
        'proj-1',
        expect.anything(),
        expect.objectContaining({ showHiddenFields: [] })
      );
    });
  });

  describe('a hidden field that is not shown on its own', () => {
    const storedRecord = (extra: object = {}) => ({
      name: 'profile',
      type: 'RECORD',
      status: 'CONNECTED',
      isHiddenForReporting: true,
      fields: [{ name: 'user_id', type: 'STRING', status: 'CONNECTED', ...extra }],
    });
    const withStoredFields = (fields: object[]) =>
      dataMartService.getByIdAndProjectId.mockResolvedValueOnce(
        fakeDataMart({ schema: { fields } } as unknown as Partial<DataMart>)
      );

    it('does not show a field of a hidden RECORD named on its own', async () => {
      withStoredFields([{ name: 'date', type: 'DATE', status: 'CONNECTED' }, storedRecord()]);

      await service.stream(
        fakeCommand({ rawQuery: { column: ['date', 'profile.user_id'] } }),
        mockResponse()
      );

      expect(blendableSchema.computeBlendableSchema).toHaveBeenCalledWith(
        'dm-1',
        'proj-1',
        expect.anything(),
        expect.objectContaining({ showHiddenFields: [] })
      );
      const [readPlan] = blended.resolveBlendingDecision.mock.calls.at(-1)!;
      expect((readPlan as ReportLikeReadPlan).shownHiddenFields).toBeUndefined();
    });

    it('shows a hidden RECORD named as a whole, and keeps its fields unselectable on their own', async () => {
      withStoredFields([{ name: 'date', type: 'DATE', status: 'CONNECTED' }, storedRecord()]);
      // The schema with `profile` shown: its field is no longer pruned with it.
      blendableSchema.computeBlendableSchema.mockResolvedValueOnce({
        nativeFields: [{ name: 'date' }, { name: 'profile', fields: [{ name: 'user_id' }] }],
        blendedFields: [],
        availableSources: [],
      } as never);

      await service.stream(fakeCommand({ rawQuery: { column: ['profile'] } }), mockResponse());

      expect(blendableSchema.computeBlendableSchema).toHaveBeenCalledWith(
        'dm-1',
        'proj-1',
        expect.anything(),
        expect.objectContaining({ showHiddenFields: ['profile'] })
      );
      const [, columns] = columnResolver.resolve.mock.calls.at(-1)!;
      expect(columns.native).toEqual(['date', 'profile']);
      expect(columns.implicitAllNative).toEqual(['date']);
    });

    it('does not show a hidden RECORD that has a field hidden on its own', async () => {
      withStoredFields([
        { name: 'date', type: 'DATE', status: 'CONNECTED' },
        storedRecord({ isHiddenForReporting: true }),
      ]);

      await service.stream(fakeCommand({ rawQuery: { column: ['profile'] } }), mockResponse());

      expect(blendableSchema.computeBlendableSchema).toHaveBeenCalledWith(
        'dm-1',
        'proj-1',
        expect.anything(),
        expect.objectContaining({ showHiddenFields: [] })
      );
    });

    it('is not shown when a joined column carries the same name', async () => {
      dataMartService.getByIdAndProjectId.mockResolvedValueOnce(
        fakeDataMart({
          schema: {
            fields: [
              { name: 'date', type: 'DATE', status: 'CONNECTED' },
              {
                name: 'orders__amount',
                type: 'FLOAT',
                status: 'CONNECTED',
                isHiddenForReporting: true,
              },
            ],
          },
        } as unknown as Partial<DataMart>)
      );
      // The schema shows whatever it is asked to; the joined column is visible, its source is not
      // included, so nothing but the own column could have made the name known.
      blendableSchema.computeBlendableSchema.mockResolvedValueOnce({
        nativeFields: [{ name: 'date' }, { name: 'orders__amount' }],
        blendedFields: [{ name: 'orders__amount', aliasPath: 'orders', isHidden: false }],
        availableSources: [
          { aliasPath: 'orders', isIncluded: false, isAccessibleForReporting: true },
        ],
      } as never);

      await service.stream(
        fakeCommand({ rawQuery: { column: ['date', 'orders__amount'] } }),
        mockResponse()
      );

      const [, columns] = columnResolver.resolve.mock.calls.at(-1)!;
      expect(columns.native).toEqual(['date']);
      expect(columns.blended).toEqual([]);
      const [readPlan, , decisionSchema] = blended.resolveBlendingDecision.mock.calls.at(-1)!;
      expect((readPlan as ReportLikeReadPlan).shownHiddenFields).toBeUndefined();
      // The decision reuses the schema, so it is loaded again with only what the plan shows.
      const { calls, results } = blendableSchema.computeBlendableSchema.mock;
      expect(calls.map(call => call[3]?.showHiddenFields)).toEqual([['orders__amount'], []]);
      expect(decisionSchema).toBe(await results[1].value);
    });

    describe('a projection the result row cannot tell apart', () => {
      const connected = (name: string, extra: object = {}) => ({
        name,
        type: 'STRING',
        status: 'CONNECTED',
        ...extra,
      });
      const record = (name: string, fields: object[]) => ({
        name,
        type: 'RECORD',
        status: 'CONNECTED',
        fields,
      });
      const named = (name: string, fields?: object[]) => ({ name, ...(fields ? { fields } : {}) });

      beforeEach(() => {
        // `user_id` is the hidden key every case shows; the rest is visible.
        dataMartService.getByIdAndProjectId.mockResolvedValueOnce(
          fakeDataMart({
            schema: {
              fields: [
                connected('user_id', { isHiddenForReporting: true }),
                connected('date'),
                record('profile', [connected('USER_ID'), connected('name')]),
                record('meta', [record('user_id', [connected('source')])]),
              ],
            },
          } as unknown as Partial<DataMart>)
        );
        // The schema as the read sees it: the named hidden key shown.
        blendableSchema.computeBlendableSchema.mockResolvedValueOnce({
          nativeFields: [
            named('user_id'),
            named('date'),
            named('profile', [named('USER_ID'), named('name')]),
            named('meta', [named('user_id', [named('source')])]),
          ],
          blendedFields: [],
          availableSources: [],
        } as never);
      });

      it.each([
        [
          'is the last segment of another column, in any letter case',
          ['user_id', 'profile.USER_ID'],
        ],
        ['is an inner segment of another column path', ['user_id', 'meta.user_id.source']],
      ])('refuses a shown hidden field whose name %s', async (_case, column) => {
        await expect(
          service.stream(fakeCommand({ rawQuery: { column } }), mockResponse())
        ).rejects.toThrow(/cannot be read in one request/);
        expect(blended.resolveBlendingDecision).not.toHaveBeenCalled();
      });

      it('reads a shown hidden field beside RECORDs and paths that do not carry its name', async () => {
        await service.stream(
          fakeCommand({ rawQuery: { column: ['user_id', 'date', 'profile', 'profile.name'] } }),
          mockResponse()
        );

        const [readPlan] = blended.resolveBlendingDecision.mock.calls.at(-1)!;
        expect((readPlan as ReportLikeReadPlan).columnConfig).toEqual([
          'user_id',
          'date',
          'profile',
          'profile.name',
        ]);
        expect((readPlan as ReportLikeReadPlan).shownHiddenFields).toEqual(['user_id']);
      });

      it('lets a filter use the hidden field while clashing visible columns are read as before', async () => {
        requestValidator.validate.mockReturnValueOnce({
          columnSelector: { mode: 'explicit', explicit: ['profile.USER_ID', 'date'] },
          filter: [{ column: 'user_id', operator: 'eq', value: 'u-1' }],
          sort: undefined,
          limit: undefined,
        } as never);

        await service.stream(fakeCommand(), mockResponse());

        const [readPlan] = blended.resolveBlendingDecision.mock.calls.at(-1)!;
        expect((readPlan as ReportLikeReadPlan).shownHiddenFields).toEqual(['user_id']);
      });

      it('reports an unknown column as unknown, not as a clash', async () => {
        columnValidator.validate.mockImplementationOnce(() => {
          throw new InvalidQueryColumnsException('Unknown column: typo.user_id', {
            columns: ['typo.user_id'],
          });
        });

        await expect(
          service.stream(
            fakeCommand({ rawQuery: { column: ['user_id', 'typo.user_id'] } }),
            mockResponse()
          )
        ).rejects.toThrow('Unknown column: typo.user_id');
      });
    });

    it('keeps reading two visible columns that share a result name, as before', async () => {
      blendableSchema.computeBlendableSchema.mockResolvedValueOnce({
        nativeFields: [
          { name: 'profile', fields: [{ name: 'user_id' }] },
          { name: 'billing', fields: [{ name: 'user_id' }] },
        ],
        blendedFields: [],
        availableSources: [],
      } as never);

      await service.stream(
        fakeCommand({ rawQuery: { column: ['profile.user_id', 'billing.user_id'] } }),
        mockResponse()
      );

      expect(blended.resolveBlendingDecision).toHaveBeenCalled();
    });
  });

  it('happy path streams two NDJSON rows, records a SUCCESS run, registers consumption', async () => {
    const res = mockResponse();
    await service.stream(fakeCommand(), res);

    expect(res._writes).toEqual([
      '{"date":"2026-05-01","revenue":42}\n',
      '{"date":"2026-05-02","revenue":51}\n',
    ]);
    expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledTimes(3);
    expect(dataMartRunService.recordHttpDataRun).toHaveBeenLastCalledWith(
      expect.objectContaining({
        status: DataMartRunStatus.SUCCESS,
        createdById: 'user-1',
        metadata: expect.objectContaining({ rowCount: 2, completed: true }),
      })
    );
    expect(projectBilling.registerHttpDataRunConsumption).toHaveBeenCalled();
    expect(reader.finalize).toHaveBeenCalled();
  });

  it('computes totals before streaming and persists them under the run metadata', async () => {
    const totals = { 'revenue | SUM': 93, 'revenue | AVG': 46.5 };
    reportTotals.computeTotals.mockResolvedValueOnce(totals);
    const res = mockResponse();

    await service.stream(fakeCommand(), res);

    // Totals are computed before any row is streamed (headers/body flushed).
    const totalsOrder = (reportTotals.computeTotals as jest.Mock).mock.invocationCallOrder[0];
    const firstReadOrder = (reader.readReportDataBatch as jest.Mock).mock.invocationCallOrder[0];
    expect(totalsOrder).toBeLessThan(firstReadOrder);

    expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
      expect.objectContaining({
        status: DataMartRunStatus.SUCCESS,
        metadata: expect.objectContaining({ totals }),
      })
    );
  });

  it('journals data last updated into run metadata and persists it for a non-blended stream', async () => {
    const measured = {
      dataLastUpdatedAt: '2026-07-30T08:00:00.000Z',
      computedAt: '2026-07-31T00:00:00.000Z',
      coverage: 'complete',
      sources: [{ table: 'p.d.t', dataLastUpdatedAt: '2026-07-30T08:00:00.000Z' }],
    };
    sourceDataLastUpdated.resolveForDefinition.mockResolvedValueOnce(measured);
    const res = mockResponse();

    await service.stream(fakeCommand(), res);

    expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({ dataLastUpdated: measured }),
      })
    );
    // Non-blended stream reads exactly this Data Mart's own sources → safe to save.
    expect(dataMartService.updateDataLastUpdated).toHaveBeenCalledWith('dm-1', 'proj-1', measured);
  });

  it('journals but does NOT persist data last updated for a blended stream', async () => {
    const measured = {
      dataLastUpdatedAt: '2026-07-30T08:00:00.000Z',
      computedAt: '2026-07-31T00:00:00.000Z',
      coverage: 'complete',
      sources: [],
    };
    sourceDataLastUpdated.resolveForSql.mockResolvedValueOnce(measured);
    blended.resolveBlendingDecision.mockResolvedValueOnce({
      needsBlending: true,
      blendedSql: 'SELECT blended',
      params: [],
    } as never);
    const res = mockResponse();

    await service.stream(fakeCommand(), res);

    // Blended SQL spans several Data Marts — measured against it, journaled, never saved.
    expect(sourceDataLastUpdated.resolveForSql).toHaveBeenCalledWith(
      expect.objectContaining({ sql: 'SELECT blended' })
    );
    expect(sourceDataLastUpdated.resolveForDefinition).not.toHaveBeenCalled();
    expect(dataMartService.updateDataLastUpdated).not.toHaveBeenCalled();
    expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({ dataLastUpdated: measured }),
      })
    );
  });

  it('still sets x-owox-run-id and streams when totals computation throws (best-effort)', async () => {
    reportTotals.computeTotals.mockRejectedValueOnce(new Error('totals query exploded'));
    const res = mockResponse();

    await service.stream(fakeCommand(), res);

    // Stream is unaffected: both rows are written and a SUCCESS run is recorded.
    expect(res._writes).toEqual([
      '{"date":"2026-05-01","revenue":42}\n',
      '{"date":"2026-05-02","revenue":51}\n',
    ]);
    const setRunIdHeader = (res.setHeader as jest.Mock).mock.calls.find(
      ([name]) => String(name).toLowerCase() === 'x-owox-run-id'
    );
    expect(setRunIdHeader).toBeDefined();
    expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
      expect.objectContaining({
        status: DataMartRunStatus.SUCCESS,
        metadata: expect.not.objectContaining({ totals: expect.anything() }),
      })
    );
  });

  it('emits no NDJSON envelope (no type/meta/done/error markers)', async () => {
    const res = mockResponse();
    await service.stream(fakeCommand(), res);
    const joined = res._writes.join('');
    expect(joined).not.toMatch(/"type"\s*:/);
    expect(joined).not.toMatch(/"meta"|"done"/);
  });

  it('returns 404 for DRAFT data mart (without leaking existence)', async () => {
    dataMartService.getByIdAndProjectId.mockResolvedValueOnce(
      fakeDataMart({ status: DataMartStatus.DRAFT })
    );
    await expect(service.stream(fakeCommand(), mockResponse())).rejects.toBeInstanceOf(
      NotFoundException
    );
    expect(dataMartRunService.recordHttpDataRun).not.toHaveBeenCalled();
  });

  it('returns 403 when caller has no USE on the Data Mart and records no run', async () => {
    access.canAccess.mockResolvedValueOnce(false);
    await expect(service.stream(fakeCommand(), mockResponse())).rejects.toBeInstanceOf(
      ForbiddenException
    );
    expect(dataMartRunService.recordHttpDataRun).not.toHaveBeenCalled();
  });

  it.each([
    new InvalidQueryColumnsException('Unknown column: private@example.com', {
      columns: ['private@example.com'],
    }),
    new InvalidOutputControlsException('Invalid output controls for private@example.com'),
  ])('rejects invalid configuration without a run or run-id header: %s', async error => {
    if (error instanceof InvalidQueryColumnsException) {
      columnValidator.validate.mockImplementationOnce(() => {
        throw error;
      });
    } else {
      blended.resolveBlendingDecision.mockRejectedValueOnce(error);
    }
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const res = mockResponse();

    try {
      await expect(service.stream(fakeCommand(), res)).rejects.toBe(error);

      expect(dataMartRunService.recordHttpDataRun).not.toHaveBeenCalled();
      expect(projectBilling.registerHttpDataRunConsumption).not.toHaveBeenCalled();
      expect(res.setHeader).not.toHaveBeenCalled();
      expect(res.flushHeaders).not.toHaveBeenCalled();
      expect(log).toHaveBeenCalledWith('Rejected data request', {
        dataMartId: 'dm-1',
        projectId: 'proj-1',
        reason: error.constructor.name,
      });
      expect(JSON.stringify(log.mock.calls)).not.toContain('private@example.com');
    } finally {
      log.mockRestore();
    }
  });

  it('records a failure when the Data Mart has no available columns', async () => {
    const error = new BusinessViolationException(
      'No columns available for the requested Data Mart'
    );
    columnResolver.resolve.mockImplementationOnce(() => {
      throw error;
    });

    await expect(service.stream(fakeCommand(), mockResponse())).rejects.toBe(error);
    expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
      expect.objectContaining({ status: DataMartRunStatus.FAILED, errors: [error.message] })
    );
  });

  it('records and maps a business error raised while preparing the storage reader', async () => {
    const error = new BusinessViolationException('Selected column is disconnected');
    reader.prepareReportData.mockRejectedValueOnce(error);
    const res = mockResponse();

    await expect(service.stream(fakeCommand(), res)).rejects.toMatchObject({
      status: HttpStatus.FAILED_DEPENDENCY,
    });

    expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
      expect.objectContaining({ status: DataMartRunStatus.FAILED })
    );
    expect(reader.finalize).toHaveBeenCalledTimes(1);
    expect(res.setHeader).not.toHaveBeenCalled();
    expect(res.flushHeaders).not.toHaveBeenCalled();
  });

  it('records and maps a missing storage configuration during schema actualization', async () => {
    const error = new BusinessViolationException('DataMart storage config must be provided');
    dataMartService.actualizeSchemaInEntityIfExpired.mockRejectedValueOnce(error);
    const res = mockResponse();

    await expect(service.stream(fakeCommand(), res)).rejects.toMatchObject({
      status: HttpStatus.FAILED_DEPENDENCY,
      response: expect.objectContaining({ code: 'STORAGE_READ_FAILED' }),
    });

    expect(errorMapper.toStorageReadError).toHaveBeenCalledWith(error, { force: true });
    expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
      expect.objectContaining({ status: DataMartRunStatus.FAILED })
    );
    expect(readerResolver.resolve).not.toHaveBeenCalled();
    expect(res.setHeader).not.toHaveBeenCalled();
  });

  it.each([
    new BusinessViolationException('The calculated field has an invalid saved formula'),
    new BadRequestException('Saved Data Mart configuration is invalid'),
  ])('records an owner configuration failure during SQL composition: %s', async error => {
    requestValidator.validate.mockReturnValueOnce({
      columnSelector: { mode: 'explicit', explicit: ['date', 'revenue'] },
      sort: [{ column: 'date', direction: 'asc' }],
    });
    sqlComposer.compose.mockRejectedValueOnce(error);
    const res = mockResponse();

    await expect(service.stream(fakeCommand(), res)).rejects.toBe(error);

    expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
      expect.objectContaining({ status: DataMartRunStatus.FAILED, errors: [error.message] })
    );
    expect(projectBilling.registerHttpDataRunConsumption).not.toHaveBeenCalled();
    expect(res.setHeader).not.toHaveBeenCalled();
  });

  it('records a source access failure without writing its identity details to the rejection log', async () => {
    const error = new BusinessViolationException(
      'Cannot build report SQL, user "reader@example.com" is missing access to data marts: joined'
    );
    blended.resolveBlendingDecision.mockRejectedValueOnce(error);
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);

    try {
      await expect(service.stream(fakeCommand(), mockResponse())).rejects.toBe(error);
      expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
        expect.objectContaining({ status: DataMartRunStatus.FAILED, errors: [error.message] })
      );
      expect(JSON.stringify(log.mock.calls)).not.toContain('reader@example.com');
    } finally {
      log.mockRestore();
    }
  });

  it('keeps a run and its ID when a later batch fails after rows have already been delivered', async () => {
    reader.readReportDataBatch
      .mockResolvedValueOnce(new ReportDataBatch([['2026-05-01', 42]], 'next-batch'))
      .mockRejectedValueOnce(new BadRequestException('Later batch rejected'));
    const res = mockResponse();

    await service.stream(fakeCommand(), res);

    expect(res._writes).toEqual(['{"date":"2026-05-01","revenue":42}\n']);
    expect(res._destroyed).toBe(true);
    expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
      expect.objectContaining({ status: DataMartRunStatus.FAILED })
    );
    const recorded = dataMartRunService.recordHttpDataRun.mock.calls[0][0];
    expect(res.setHeader).toHaveBeenCalledWith('x-owox-run-id', recorded.runId);
    expect(reader.finalize).toHaveBeenCalledTimes(1);
  });

  it('records a FAILED run when prepareReportData fails before headers are sent', async () => {
    reader.prepareReportData.mockRejectedValueOnce(new Error('schema mismatch'));
    const res = mockResponse();
    await expect(service.stream(fakeCommand(), res)).rejects.toMatchObject({
      status: HttpStatus.FAILED_DEPENDENCY,
    });
    expect(res._writes).toHaveLength(0);
    expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledTimes(2);
    expect(dataMartRunService.recordHttpDataRun).toHaveBeenLastCalledWith(
      expect.objectContaining({
        status: DataMartRunStatus.FAILED,
        metadata: expect.objectContaining({ completed: false }),
        errors: expect.arrayContaining([
          expect.stringContaining('Storage dependency failed while reading this Data Mart data'),
        ]),
      })
    );
  });

  it('maps storage provider failures before reader resolution to failed dependency', async () => {
    dataMartService.actualizeSchemaInEntityIfExpired.mockRejectedValueOnce(
      storageAccessDeniedError()
    );
    const res = mockResponse();

    await expect(service.stream(fakeCommand(), res)).rejects.toMatchObject({
      status: HttpStatus.FAILED_DEPENDENCY,
      response: expect.objectContaining({
        code: 'STORAGE_PERMISSION_DENIED',
        details: expect.objectContaining({
          dependency: 'storage',
          providerReason: 'accessDenied',
          providerStatusCode: 403,
          storageType: DataStorageType.SNOWFLAKE,
        }),
      }),
    });
    expect(readerResolver.resolve).not.toHaveBeenCalled();
    expect(errorMapperResolver.resolve).toHaveBeenCalledWith(DataStorageType.SNOWFLAKE);
    expect(errorMapper.toStorageReadError).toHaveBeenCalledWith(expect.any(Error), {
      force: true,
    });
    expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
      expect.objectContaining({
        status: DataMartRunStatus.FAILED,
        metadata: expect.objectContaining({ completed: false, format: 'ndjson' }),
      })
    );
  });

  it('defers the 200 response until the first batch read succeeds', async () => {
    reader.readReportDataBatch.mockRejectedValueOnce(new Error('relation does not exist'));
    const res = mockResponse();

    await expect(service.stream(fakeCommand(), res)).rejects.toMatchObject({
      status: HttpStatus.FAILED_DEPENDENCY,
    });
    expect(res.flushHeaders).not.toHaveBeenCalled();
    expect(res._writes).toHaveLength(0);
    expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
      expect.objectContaining({
        status: DataMartRunStatus.FAILED,
        errors: expect.arrayContaining([
          expect.stringContaining('Storage dependency failed while reading this Data Mart data'),
        ]),
      })
    );
  });

  it('flushes NDJSON headers only after the first batch read', async () => {
    const res = mockResponse();
    await service.stream(fakeCommand(), res);
    const firstReadOrder = (reader.readReportDataBatch as jest.Mock).mock.invocationCallOrder[0];
    const flushOrder = (res.flushHeaders as jest.Mock).mock.invocationCallOrder[0];
    expect(firstReadOrder).toBeLessThan(flushOrder);
  });

  it('rejects with 503 when application is in graceful shutdown mode', async () => {
    gracefulShutdown.isInShutdownMode.mockReturnValueOnce(true);
    await expect(service.stream(fakeCommand(), mockResponse())).rejects.toBeInstanceOf(
      ServiceUnavailableException
    );
    expect(dataMartService.getByIdAndProjectId).not.toHaveBeenCalled();
  });

  it('persists the actualized schema (if expired) on the accessible mart before column validation', async () => {
    const res = mockResponse();
    await service.stream(fakeCommand(), res);

    expect(dataMartService.actualizeSchemaInEntityIfExpired).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'dm-1' }),
      HTTP_DATA_SCHEMA_EXPIRES_AFTER_MS
    );
    const actualizeOrder = (dataMartService.actualizeSchemaInEntityIfExpired as jest.Mock).mock
      .invocationCallOrder[0];
    const validateOrder = (columnValidator.validate as jest.Mock).mock.invocationCallOrder[0];
    const getOrder = (dataMartService.getByIdAndProjectId as jest.Mock).mock.invocationCallOrder[0];
    expect(getOrder).toBeLessThan(actualizeOrder);
    expect(actualizeOrder).toBeLessThan(validateOrder);
    expect(dataMartService.getByIdAndProjectId).toHaveBeenCalledTimes(1);
  });

  it('skips consumption and does not record a FAILED run when the SUCCESS write fails', async () => {
    dataMartRunService.recordHttpDataRun.mockImplementation(async ({ status }) => {
      if (status === DataMartRunStatus.SUCCESS) throw new Error('db down');
    });
    const res = mockResponse();

    await expect(service.stream(fakeCommand(), res)).resolves.toBeUndefined();
    expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledTimes(3);
    expect(dataMartRunService.recordHttpDataRun).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: DataMartRunStatus.SUCCESS })
    );
    expect(projectBilling.registerHttpDataRunConsumption).not.toHaveBeenCalled();
  });

  it('still resolves when consumption tracking throws after a SUCCESS run', async () => {
    projectBilling.registerHttpDataRunConsumption.mockRejectedValueOnce(new Error('pubsub down'));
    const res = mockResponse();

    await expect(service.stream(fakeCommand(), res)).resolves.toBeUndefined();
    expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledTimes(3);
    expect(dataMartRunService.recordHttpDataRun).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: DataMartRunStatus.SUCCESS })
    );
  });

  describe('run record while the read streams', () => {
    const runWrites = () => dataMartRunService.recordHttpDataRun.mock.calls.map(([run]) => run);
    const runWriteOrder = (index: number) =>
      dataMartRunService.recordHttpDataRun.mock.invocationCallOrder[index];
    let warn: jest.SpyInstance;
    const expectOneWarn = (text: string) => {
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(text));
    };

    beforeEach(() => {
      warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    });

    afterEach(() => {
      jest.useRealTimers();
      jest.restoreAllMocks();
    });

    const askForTotalRowCount = (overrides: Record<string, unknown> = {}) =>
      requestValidator.validate.mockReturnValueOnce({
        columnSelector: { mode: 'explicit', explicit: ['date', 'revenue'] },
        filter: undefined,
        sort: undefined,
        limit: undefined,
        includeTotalRowCount: true,
        ...overrides,
      } as never);

    it('records the composed SQL for a read without output controls', async () => {
      const decision = { needsBlending: false };
      blended.resolveBlendingDecision.mockResolvedValueOnce(decision);
      sqlComposer.composeStatic.mockResolvedValueOnce({ sql: 'SELECT date FROM composed' });

      await service.stream(fakeCommand(), mockResponse());

      const [readPlan, accessor] = blended.resolveBlendingDecision.mock.calls[0];
      expect(sqlComposer.composeStatic).toHaveBeenCalledWith(
        readPlan,
        accessor,
        decision,
        undefined,
        expect.any(Map)
      );
      const writes = runWrites();
      expect(writes[0].metadata.executionSqlQuery).toBe('SELECT date FROM composed');
      expect(writes.at(-1)!.metadata.executionSqlQuery).toBe('SELECT date FROM composed');
      // The SQL is only for the record: the reader still reads without an override.
      expect(reader.prepareReportData.mock.calls[0][1]?.sqlOverride).toBeUndefined();
    });

    it('streams the rows when the SQL for the record cannot be composed', async () => {
      sqlComposer.composeStatic.mockRejectedValueOnce(new Error('composer failed'));
      const res = mockResponse();

      await service.stream(fakeCommand(), res);

      expect(res._writes).toHaveLength(2);
      const terminal = runWrites().at(-1)!;
      expect(terminal.status).toBe(DataMartRunStatus.SUCCESS);
      expect(terminal.metadata).not.toHaveProperty('executionSqlQuery');
      expectOneWarn('Failed to compose SQL for HTTP Data run: composer failed');
    });

    it('start write holds neither totals nor row counts', async () => {
      reportTotals.computeTotals.mockResolvedValueOnce({ 'revenue | SUM': 93 });

      await service.stream(fakeCommand(), mockResponse());

      const start = runWrites()[0].metadata;
      expect(start).not.toHaveProperty('totals');
      expect(start).not.toHaveProperty('rowCount');
      expect(start).not.toHaveProperty('completed');
    });

    it('writes a RUNNING run before the reader prepares the data', async () => {
      const res = mockResponse();

      await service.stream(fakeCommand(), res);

      const runIdHeader = (res.setHeader as jest.Mock).mock.calls.find(
        ([name]) => name === 'x-owox-run-id'
      )?.[1];
      const start = runWrites()[0];
      expect(start.status).toBe(DataMartRunStatus.RUNNING);
      expect(start.runId).toBe(runIdHeader);
      expect(start.metadata.executionSqlQuery).toBe('SELECT date, revenue FROM t');
      expect(runWriteOrder(0)).toBeLessThan(reader.prepareReportData.mock.invocationCallOrder[0]);
    });

    it('puts the totals on the RUNNING run before the first row', async () => {
      const totals = { 'revenue | SUM': 93 };
      reportTotals.computeTotals.mockResolvedValueOnce(totals);

      await service.stream(fakeCommand(), mockResponse());

      const writes = runWrites();
      expect(writes).toHaveLength(3);
      expect(writes[1].status).toBe(DataMartRunStatus.RUNNING);
      expect(writes[1].metadata).toMatchObject({
        totals,
        dataLastUpdated: expect.objectContaining({ coverage: 'unavailable' }),
      });
      expect(runWriteOrder(1)).toBeLessThan(reader.readReportDataBatch.mock.invocationCallOrder[0]);
      expect(writes[2].status).toBe(DataMartRunStatus.SUCCESS);
    });

    it.each([
      ['start', 0],
      ['totals', 1],
    ])('streams the rows when the RUNNING %s write fails', async (_write, failingIndex) => {
      for (let i = 0; i < failingIndex; i++) {
        dataMartRunService.recordHttpDataRun.mockResolvedValueOnce(undefined);
      }
      dataMartRunService.recordHttpDataRun.mockRejectedValueOnce(new Error('db down'));
      const res = mockResponse();

      await expect(service.stream(fakeCommand(), res)).resolves.toBeUndefined();

      expect(res._writes).toHaveLength(2);
      expect(runWrites().at(-1)!.status).toBe(DataMartRunStatus.SUCCESS);
      expectOneWarn('Failed to persist RUNNING HTTP Data run');
    });

    it('puts totalsError on the RUNNING totals write when the totals fail', async () => {
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      reportTotals.computeTotals.mockRejectedValueOnce(new Error('totals query failed'));
      const res = mockResponse();

      await service.stream(fakeCommand(), res);

      const totalsWrite = runWrites()[1];
      expect(totalsWrite.status).toBe(DataMartRunStatus.RUNNING);
      expect(totalsWrite.metadata.totalsError).toEqual(expect.any(String));
      expect(totalsWrite.metadata).not.toHaveProperty('totals');
      expect(res._writes).toHaveLength(2);
    });

    it('keeps the totals when the read fails after the totals write', async () => {
      const totals = { 'revenue | SUM': 93 };
      reportTotals.computeTotals.mockResolvedValueOnce(totals);
      reader.readReportDataBatch
        .mockResolvedValueOnce(new ReportDataBatch([['2026-05-01', 1]], 'batch-2'))
        .mockRejectedValueOnce(new Error('storage exploded'));

      await service.stream(fakeCommand(), mockResponse());

      const terminal = runWrites().at(-1)!;
      expect(terminal.status).toBe(DataMartRunStatus.FAILED);
      expect(terminal.metadata.totals).toEqual(totals);
    });

    it('ends the run as FAILED when the storage fails after the start', async () => {
      reader.prepareReportData.mockRejectedValueOnce(new Error('schema mismatch'));

      await expect(service.stream(fakeCommand(), mockResponse())).rejects.toMatchObject({
        status: HttpStatus.FAILED_DEPENDENCY,
      });

      const writes = runWrites();
      expect(writes.map(write => write.status)).toEqual([
        DataMartRunStatus.RUNNING,
        DataMartRunStatus.FAILED,
      ]);
      expect(writes[1].runId).toBe(writes[0].runId);
    });

    it('ends the run as FAILED when the client left before the first row', async () => {
      const res = mockResponse();
      reportTotals.computeTotals.mockImplementationOnce(async () => {
        res.destroy();
        return null;
      });

      await service.stream(fakeCommand(), res);

      expect(res._writes).toHaveLength(0);
      expect(reader.readReportDataBatch).not.toHaveBeenCalled();
      expect(runWrites().at(-1)!.status).toBe(DataMartRunStatus.FAILED);
    });

    it('logs a warning and does not throw when the client is gone', async () => {
      const res = mockResponse();
      reportTotals.computeTotals.mockImplementationOnce(async () => {
        res.destroy();
        return null;
      });

      await expect(service.stream(fakeCommand(), res)).resolves.toBeUndefined();

      expectOneWarn('Client disconnected before stream completion');
    });

    it('does not query the warehouse when the client left before the read', async () => {
      const res = mockResponse();
      dataMartRunService.recordHttpDataRun.mockImplementationOnce(async () => {
        res.destroy();
      });

      await expect(service.stream(fakeCommand(), res)).resolves.toBeUndefined();

      expect(reader.prepareReportData).not.toHaveBeenCalled();
      expect(runWrites().map(write => write.status)).toEqual([
        DataMartRunStatus.RUNNING,
        DataMartRunStatus.FAILED,
      ]);
    });

    it('does not query the totals when the client left during the read preparation', async () => {
      const res = mockResponse();
      askForTotalRowCount();
      reader.prepareReportData.mockImplementationOnce(async () => {
        res.destroy();
        return new ReportDataDescription([new ReportDataHeader('date')]);
      });

      await expect(service.stream(fakeCommand(), res)).resolves.toBeUndefined();

      expect(reportTotals.computeTotals).not.toHaveBeenCalled();
      expect(reportTotals.computeRowCount).not.toHaveBeenCalled();
      expect(runWrites().map(write => write.status)).toEqual([
        DataMartRunStatus.RUNNING,
        DataMartRunStatus.FAILED,
      ]);
    });

    describe('total row count', () => {
      it('counts the rows of the full result when the read asks for it', async () => {
        jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
        askForTotalRowCount();
        reportTotals.computeRowCount.mockResolvedValueOnce(1234);
        const res = mockResponse();

        await service.stream(fakeCommand(), res);

        expect(reportTotals.computeRowCount).toHaveBeenCalledTimes(1);
        const [readPlan, accessor] = blended.resolveBlendingDecision.mock.calls[0];
        expect(reportTotals.computeRowCount).toHaveBeenCalledWith(
          readPlan,
          accessor,
          DataStorageType.SNOWFLAKE,
          HTTP_DATA_TOTAL_ROW_COUNT_TIMEOUT_MS,
          expect.any(AbortSignal),
          expect.any(Map),
          expect.objectContaining({ nativeFields: expect.any(Array) })
        );
        expect(reportTotals.computeTotals.mock.invocationCallOrder[0]).toBeLessThan(
          runWriteOrder(1)
        );
        expect(reportTotals.computeRowCount.mock.invocationCallOrder[0]).toBeLessThan(
          runWriteOrder(1)
        );
        expect(res.setHeader).toHaveBeenCalledWith(HTTP_DATA_TOTAL_ROW_COUNT_HEADER, '1234');
        expect(jest.getTimerCount()).toBe(0);
        const writes = runWrites();
        expect(writes[1].metadata.totalRowCount).toBe(1234);
        expect(writes.at(-1)!.status).toBe(DataMartRunStatus.SUCCESS);
        expect(writes.at(-1)!.metadata.totalRowCount).toBe(1234);
      });

      it('does not count the rows when the read does not ask', async () => {
        const res = mockResponse();

        await service.stream(fakeCommand(), res);

        expect(reportTotals.computeRowCount).not.toHaveBeenCalled();
        expect(res.setHeader).not.toHaveBeenCalledWith(
          HTTP_DATA_TOTAL_ROW_COUNT_HEADER,
          expect.anything()
        );
        for (const write of runWrites()) {
          expect(write.metadata).not.toHaveProperty('totalRowCount');
          expect(write.metadata).not.toHaveProperty('totalRowCountError');
        }
      });

      it('streams the rows and records the reason when the count fails', async () => {
        askForTotalRowCount();
        reportTotals.computeRowCount.mockRejectedValueOnce(new Error('count failed'));
        const res = mockResponse();

        await service.stream(fakeCommand(), res);

        expect(res._writes).toHaveLength(2);
        expect(res.setHeader).not.toHaveBeenCalledWith(
          HTTP_DATA_TOTAL_ROW_COUNT_HEADER,
          expect.anything()
        );
        const terminal = runWrites().at(-1)!;
        expect(terminal.status).toBe(DataMartRunStatus.SUCCESS);
        expect(terminal.metadata.totalRowCountError).toBe('count failed');
        expect(terminal.metadata).not.toHaveProperty('totalRowCount');
        expectOneWarn('count failed');
      });

      it('stops waiting for a slow count and streams the rows', async () => {
        jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
        askForTotalRowCount();
        let countSignal: AbortSignal | undefined;
        reportTotals.computeRowCount.mockImplementationOnce(
          (_plan, _accessor, _storage, _timeout, signal) => {
            countSignal = signal;
            return new Promise<number>(() => undefined);
          }
        );
        const res = mockResponse();

        const done = service.stream(fakeCommand(), res);
        // The clock runs only after the count started, so the timer exists.
        while (reportTotals.computeRowCount.mock.calls.length === 0) {
          await new Promise(resolve => setImmediate(resolve));
        }
        await jest.advanceTimersByTimeAsync(HTTP_DATA_TOTAL_ROW_COUNT_TIMEOUT_MS);
        await done;

        expect(res._writes).toHaveLength(2);
        expect(res.setHeader).not.toHaveBeenCalledWith(
          HTTP_DATA_TOTAL_ROW_COUNT_HEADER,
          expect.anything()
        );
        const terminal = runWrites().at(-1)!;
        expect(terminal.status).toBe(DataMartRunStatus.SUCCESS);
        expect(terminal.metadata.totalRowCountError).toContain(
          String(HTTP_DATA_TOTAL_ROW_COUNT_TIMEOUT_MS)
        );
        expect(countSignal?.aborted).toBe(true);
        expectOneWarn(String(HTTP_DATA_TOTAL_ROW_COUNT_TIMEOUT_MS));
      });

      it('keeps the count when the read fails after it', async () => {
        askForTotalRowCount();
        reportTotals.computeRowCount.mockResolvedValueOnce(5);
        reader.readReportDataBatch
          .mockResolvedValueOnce(new ReportDataBatch([['2026-05-01', 1]], 'batch-2'))
          .mockRejectedValueOnce(new Error('storage exploded'));

        await service.stream(fakeCommand(), mockResponse());

        const terminal = runWrites().at(-1)!;
        expect(terminal.status).toBe(DataMartRunStatus.FAILED);
        expect(terminal.metadata.totalRowCount).toBe(5);
      });

      it('stops the count when the client leaves during it', async () => {
        askForTotalRowCount();
        let countSignal: AbortSignal | undefined;
        reportTotals.computeRowCount.mockImplementationOnce(
          (_plan, _accessor, _storage, _timeout, signal) => {
            countSignal = signal;
            return new Promise<number>(() => undefined);
          }
        );
        const res = mockResponse();

        const done = service.stream(fakeCommand(), res);
        while (reportTotals.computeRowCount.mock.calls.length === 0) {
          await new Promise(resolve => setImmediate(resolve));
        }
        res.destroy();
        res._emit('close');
        await done;

        expect(countSignal?.aborted).toBe(true);
        const writes = runWrites();
        expect(writes.at(-1)!.status).toBe(DataMartRunStatus.FAILED);
        expect(writes.at(-1)!.metadata.totalRowCountError).toContain('disconnected');
        expect(writes.filter(w => w.status === DataMartRunStatus.RUNNING)).toHaveLength(1);
      });

      it('starts the count while the totals are still running', async () => {
        askForTotalRowCount();
        let finishTotals: (totals: null) => void = () => undefined;
        reportTotals.computeTotals.mockImplementationOnce(
          () => new Promise(resolve => (finishTotals = resolve))
        );
        reportTotals.computeRowCount.mockResolvedValueOnce(7);
        const res = mockResponse();

        const done = service.stream(fakeCommand(), res);
        for (
          let tick = 0;
          tick < 50 && reportTotals.computeRowCount.mock.calls.length === 0;
          tick++
        ) {
          await new Promise(resolve => setImmediate(resolve));
        }
        const countCallsBeforeTotals = reportTotals.computeRowCount.mock.calls.length;
        const writesBeforeTotals = runWrites().length;
        finishTotals(null);
        await done;

        expect(countCallsBeforeTotals).toBe(1);
        expect(writesBeforeTotals).toBe(1);
        expect(res.setHeader).toHaveBeenCalledWith(HTTP_DATA_TOTAL_ROW_COUNT_HEADER, '7');
        expect(runWrites().at(-1)!.status).toBe(DataMartRunStatus.SUCCESS);
      });

      it('stops the count when the client left during the totals', async () => {
        askForTotalRowCount();
        let countSignal: AbortSignal | undefined;
        reportTotals.computeRowCount.mockImplementationOnce(
          (_plan, _accessor, _storage, _timeout, signal) => {
            countSignal = signal;
            return new Promise<number>(() => undefined);
          }
        );
        const res = mockResponse();
        reportTotals.computeTotals.mockImplementationOnce(async () => {
          res.destroy();
          res._emit('close');
          return null;
        });

        await service.stream(fakeCommand(), res);

        expect(countSignal?.aborted).toBe(true);
        const writes = runWrites();
        expect(writes.at(-1)!.status).toBe(DataMartRunStatus.FAILED);
        expect(writes.at(-1)!.metadata.totalRowCountError).toContain('disconnected');
        expect(writes.filter(w => w.status === DataMartRunStatus.RUNNING)).toHaveLength(1);
      });

      it('shares one table reference memo across the read', async () => {
        askForTotalRowCount();

        await service.stream(fakeCommand(), mockResponse());

        const memo = blended.resolveBlendingDecision.mock.calls[0][3];
        expect(memo).toBeInstanceOf(Map);
        expect(sqlComposer.composeStatic.mock.calls[0][4]).toBe(memo);
        expect(reportTotals.computeRowCount.mock.calls[0][5]).toBe(memo);
        expect(reportTotals.computeTotals.mock.calls[0][5]).toBe(memo);
        expect(sqlComposer.compose).not.toHaveBeenCalled();
      });

      it('shares the memo with the read composition when the read has output controls', async () => {
        askForTotalRowCount({ sort: [{ column: 'date', direction: 'asc' }] });

        await service.stream(fakeCommand(), mockResponse());

        const memo = blended.resolveBlendingDecision.mock.calls[0][3];
        expect(memo).toBeInstanceOf(Map);
        expect(sqlComposer.compose.mock.calls[0][4]).toBe(memo);
        expect(reportTotals.computeRowCount.mock.calls[0][5]).toBe(memo);
      });

      it('never counts the rows of a report read', async () => {
        await service.streamReport(fakeReportCommand(), mockResponse());

        expect(reportTotals.computeRowCount).not.toHaveBeenCalled();
      });
    });

    it('throws a shutdown cancel while the client is connected', async () => {
      gracefulShutdown.isInShutdownMode.mockReturnValueOnce(false).mockReturnValue(true);

      await expect(service.stream(fakeCommand(), mockResponse())).rejects.toThrow('shutdown mode');

      expect(runWrites().at(-1)!.status).toBe(DataMartRunStatus.FAILED);
    });
  });

  it('persists dataDescription headers in the SUCCESS run metadata', async () => {
    const res = mockResponse();
    await service.stream(fakeCommand(), res);
    expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
      expect.objectContaining({
        status: DataMartRunStatus.SUCCESS,
        metadata: expect.objectContaining({
          dataDescription: {
            dataHeaders: [
              expect.objectContaining({ name: 'date' }),
              expect.objectContaining({ name: 'revenue' }),
            ],
          },
        }),
      })
    );
  });

  it('streams every row across multiple reader batches in order', async () => {
    reader.readReportDataBatch
      .mockResolvedValueOnce(new ReportDataBatch([['2026-05-01', 1]], 'batch-2'))
      .mockResolvedValueOnce(new ReportDataBatch([['2026-05-02', 2]], null));
    const res = mockResponse();

    await service.stream(fakeCommand(), res);

    expect(res._writes).toEqual([
      '{"date":"2026-05-01","revenue":1}\n',
      '{"date":"2026-05-02","revenue":2}\n',
    ]);
    expect(reader.readReportDataBatch).toHaveBeenNthCalledWith(2, 'batch-2', expect.any(Number));
    expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
      expect.objectContaining({
        status: DataMartRunStatus.SUCCESS,
        metadata: expect.objectContaining({ rowCount: 2, completed: true }),
      })
    );
  });

  it('records a FAILED run and destroys the response when the client disconnects mid-stream', async () => {
    const res = mockResponse();
    reader.readReportDataBatch.mockImplementationOnce(async () => {
      res._emit('close');
      return new ReportDataBatch([['2026-05-01', 1]], 'batch-2');
    });

    await expect(service.stream(fakeCommand(), res)).resolves.toBeUndefined();

    expect(res._destroyed).toBe(true);
    expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
      expect.objectContaining({
        status: DataMartRunStatus.FAILED,
        metadata: expect.objectContaining({ completed: false }),
        errors: expect.arrayContaining([expect.stringContaining('Client disconnected')]),
      })
    );
  });

  it('records a FAILED run and destroys the response when the response emits an error mid-stream', async () => {
    const res = mockResponse();
    reader.readReportDataBatch.mockImplementationOnce(async () => {
      res._emit('error', new Error('socket reset by peer'));
      return new ReportDataBatch([['2026-05-01', 1]], 'batch-2');
    });

    await expect(service.stream(fakeCommand(), res)).resolves.toBeUndefined();

    expect(res._destroyed).toBe(true);
    expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
      expect.objectContaining({
        status: DataMartRunStatus.FAILED,
        metadata: expect.objectContaining({ completed: false }),
        errors: expect.arrayContaining([expect.stringContaining('socket reset by peer')]),
      })
    );
  });

  it('records a FAILED run when a row write rejects (disconnect during backpressure)', async () => {
    const res = mockResponse();
    const writeChunkSpy = jest
      .spyOn(streamWriter, 'writeChunk')
      .mockRejectedValueOnce(new Error('Response stream closed before backpressure drained'));

    await expect(service.stream(fakeCommand(), res)).resolves.toBeUndefined();

    expect(res._destroyed).toBe(true);
    expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
      expect.objectContaining({
        status: DataMartRunStatus.FAILED,
        metadata: expect.objectContaining({ completed: false }),
        errors: expect.arrayContaining([expect.stringContaining('backpressure drained')]),
      })
    );
    writeChunkSpy.mockRestore();
  });

  it('records a FAILED run and destroys the response when shutdown begins mid-stream', async () => {
    gracefulShutdown.isInShutdownMode
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(false)
      .mockReturnValue(true);
    reader.readReportDataBatch.mockResolvedValueOnce(
      new ReportDataBatch([['2026-05-01', 1]], 'batch-2')
    );
    const res = mockResponse();

    await expect(service.stream(fakeCommand(), res)).resolves.toBeUndefined();

    expect(res._destroyed).toBe(true);
    expect(res._writes).toEqual(['{"date":"2026-05-01","revenue":1}\n']);
    expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
      expect.objectContaining({
        status: DataMartRunStatus.FAILED,
        errors: expect.arrayContaining([expect.stringContaining('shutdown mode')]),
      })
    );
  });

  it('composes SQL with the requested limit', async () => {
    requestValidator.validate.mockReturnValueOnce({
      columnSelector: { mode: 'explicit' as const, explicit: ['date', 'revenue'] },
      filter: undefined,
      sort: undefined,
      aggregation: undefined,
      dateTrunc: undefined,
      uniqueCount: undefined,
      limit: 5,
      includeTotalRowCount: false,
    });
    await service.stream(fakeCommand(), mockResponse());

    expect(sqlComposer.compose).toHaveBeenCalledWith(
      expect.objectContaining({ limitConfig: 5 }),
      expect.anything(),
      expect.anything(),
      undefined,
      expect.any(Map)
    );
  });

  it('hands the decision, the rows and the totals one table-reference memo, so a SQL view is created once', async () => {
    requestValidator.validate.mockReturnValueOnce({
      columnSelector: { mode: 'explicit' as const, explicit: ['date', 'revenue'] },
      filter: undefined,
      sort: undefined,
      aggregation: undefined,
      dateTrunc: undefined,
      limit: 5,
    });
    await service.stream(fakeCommand(), mockResponse());

    const memo = (blended.resolveBlendingDecision as jest.Mock).mock.calls[0][3];
    expect(memo).toBeInstanceOf(Map);
    expect((sqlComposer.compose as jest.Mock).mock.calls[0][4]).toBe(memo);
    expect((reportTotals.computeTotals as jest.Mock).mock.calls[0][5]).toBe(memo);
  });

  it('does not compose SQL when no filter/sort/limit is requested', async () => {
    await service.stream(fakeCommand(), mockResponse());
    expect(sqlComposer.compose).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    'records the executed SQL for a Data Mart HTTP read (blended: %s)',
    async needsBlending => {
      const sql = 'SELECT date, revenue FROM t WHERE revenue > @p0 LIMIT 5';
      const params = [{ name: 'p0', value: 10 }];
      const executedSql = 'SELECT date, revenue FROM t WHERE revenue > 10 LIMIT 5';
      dataMartService.getByIdAndProjectId.mockResolvedValueOnce(
        fakeDataMart({ storage: { type: DataStorageType.GOOGLE_BIGQUERY } } as Partial<DataMart>)
      );
      if (needsBlending) {
        blended.resolveBlendingDecision.mockResolvedValueOnce({
          needsBlending: true,
          blendedSql: sql,
          params,
        } as never);
      } else {
        requestValidator.validate.mockReturnValueOnce({
          columnSelector: { mode: 'explicit', explicit: ['date', 'revenue'] },
          filter: [{ column: 'revenue', operator: 'gt', value: 10 }],
          limit: 5,
        } as never);
        sqlComposer.compose.mockResolvedValueOnce({ sql, params, needsBlending: false } as never);
      }
      sqlComposer.inlineStaticSql.mockImplementationOnce(
        ReportSqlComposerService.prototype.inlineStaticSql
      );

      await service.stream(fakeCommand(), mockResponse());

      expect(reader.prepareReportData).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ sqlOverride: sql, sqlOverrideParams: params })
      );
      expect(sqlComposer.inlineStaticSql).toHaveBeenCalledWith(
        DataStorageType.GOOGLE_BIGQUERY,
        sql,
        params
      );
      expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
        expect.objectContaining({
          status: DataMartRunStatus.SUCCESS,
          metadata: expect.objectContaining({ executionSqlQuery: executedSql }),
        })
      );
    }
  );

  it('records decoded filter/sort/limit in the run metadata', async () => {
    const filter = [{ column: 'date', operator: 'gte', value: '2026-05-01' }];
    const sort = [{ column: 'date', direction: 'desc' }];
    requestValidator.validate.mockReturnValueOnce({
      columnSelector: { mode: 'explicit', explicit: ['date'] },
      filter,
      sort,
      limit: 5,
    } as never);

    await service.stream(fakeCommand(), mockResponse());

    expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
      expect.objectContaining({
        status: DataMartRunStatus.SUCCESS,
        metadata: expect.objectContaining({
          format: 'ndjson',
          columns: ['date'],
          filter,
          sort,
          limit: 5,
        }),
      })
    );
  });

  it('composes SQL when only an aggregation is requested (no filter/sort/limit)', async () => {
    const aggregation = [{ column: 'revenue', function: 'SUM' }];
    requestValidator.validate.mockReturnValueOnce({
      columnSelector: { mode: 'explicit', explicit: ['date', 'revenue'] },
      filter: undefined,
      sort: undefined,
      aggregation,
      dateTrunc: undefined,
      limit: undefined,
    } as never);

    await service.stream(fakeCommand(), mockResponse());

    expect(sqlComposer.compose).toHaveBeenCalledWith(
      expect.objectContaining({ aggregationConfig: aggregation }),
      expect.anything(),
      expect.anything(),
      undefined,
      expect.any(Map)
    );
  });

  it('composes SQL when only a date bucket is requested (no filter/sort/limit)', async () => {
    const dateTrunc = [{ column: 'date', unit: 'MONTH' }];
    requestValidator.validate.mockReturnValueOnce({
      columnSelector: { mode: 'explicit', explicit: ['date', 'revenue'] },
      filter: undefined,
      sort: undefined,
      aggregation: undefined,
      dateTrunc,
      limit: undefined,
    } as never);

    await service.stream(fakeCommand(), mockResponse());

    expect(sqlComposer.compose).toHaveBeenCalledWith(
      expect.objectContaining({ dateTruncConfig: dateTrunc }),
      expect.anything(),
      expect.anything(),
      undefined,
      expect.any(Map)
    );
  });

  it('passes aggregation and date-trunc columns to the column validator', async () => {
    const aggregation = [{ column: 'revenue', function: 'SUM' }];
    const dateTrunc = [{ column: 'date', unit: 'MONTH' }];
    requestValidator.validate.mockReturnValueOnce({
      columnSelector: { mode: 'explicit', explicit: ['date', 'revenue'] },
      filter: undefined,
      sort: undefined,
      aggregation,
      dateTrunc,
      limit: undefined,
    } as never);

    await service.stream(fakeCommand(), mockResponse());

    expect(columnValidator.validate).toHaveBeenCalledWith(
      expect.objectContaining({ aggregation, dateTrunc }),
      expect.anything()
    );
  });

  it('records decoded aggregation/dateTrunc in the run metadata', async () => {
    const aggregation = [{ column: 'revenue', function: 'SUM' }];
    const dateTrunc = [{ column: 'date', unit: 'MONTH' }];
    requestValidator.validate.mockReturnValueOnce({
      columnSelector: { mode: 'explicit', explicit: ['date'] },
      filter: undefined,
      sort: undefined,
      aggregation,
      dateTrunc,
      limit: undefined,
    } as never);

    await service.stream(fakeCommand(), mockResponse());

    expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
      expect.objectContaining({
        status: DataMartRunStatus.SUCCESS,
        metadata: expect.objectContaining({ aggregation, dateTrunc }),
      })
    );
  });

  it('hands havingGroupBy to the column check and the read plan, and records it in the run', async () => {
    const havingGroupBy = { column: ['date'] };
    requestValidator.validate.mockReturnValueOnce({
      columnSelector: { mode: 'explicit', explicit: ['revenue'] },
      filter: [{ column: 'revenue', operator: 'gt', value: 100, function: 'SUM' }],
      aggregation: [{ column: 'revenue', function: 'SUM' }],
      havingGroupBy,
    } as never);

    await service.stream(fakeCommand(), mockResponse());

    expect(columnValidator.validate).toHaveBeenCalledWith(
      expect.objectContaining({ havingGroupBy }),
      expect.anything()
    );
    const [readPlan] = blended.resolveBlendingDecision.mock.calls[0];
    expect(readPlan).toEqual(expect.objectContaining({ havingGroupBy }));
    const runs = dataMartRunService.recordHttpDataRun.mock.calls.map(([run]) => run);
    expect(runs[0]).toMatchObject({
      status: DataMartRunStatus.RUNNING,
      metadata: { havingGroupBy },
    });
    expect(runs.at(-1)).toMatchObject({
      status: DataMartRunStatus.SUCCESS,
      metadata: { havingGroupBy },
    });
  });

  describe('the blendable schema of a Data Mart read', () => {
    it('computes the schema once per read, including totals and row count', async () => {
      requestValidator.validate.mockReturnValueOnce({
        columnSelector: { mode: 'explicit', explicit: ['date', 'revenue'] },
        includeTotalRowCount: true,
      } as never);

      await service.stream(fakeCommand(), mockResponse());

      expect(blendableSchema.computeBlendableSchema).toHaveBeenCalledTimes(1);
      const schema = await blendableSchema.computeBlendableSchema.mock.results[0].value;
      expect(blended.resolveBlendingDecision.mock.calls[0][2]).toBe(schema);
      expect(reportTotals.computeTotals.mock.calls[0][6]).toBe(schema);
      expect(reportTotals.computeRowCount.mock.calls[0][6]).toBe(schema);
    });

    it('scopes the schema to the names the read uses', async () => {
      requestValidator.validate.mockReturnValueOnce({
        columnSelector: { mode: 'explicit', explicit: ['date', 'orders__amount'] },
        filter: [
          { column: 'orders__status', operator: 'eq', value: 'paid', placement: 'pre-join' },
        ],
        sort: [{ column: 'users__unique_count', direction: 'desc' }],
        aggregation: [{ column: 'orders__amount', function: 'SUM' }],
        dateTrunc: [{ column: 'orders__day', unit: 'MONTH' }],
        uniqueCount: ['users'],
        havingGroupBy: { column: ['orders__country'] },
      } as never);

      await service.stream(fakeCommand(), mockResponse());

      expect(blendableSchema.computeBlendableSchema).toHaveBeenCalledWith(
        'dm-1',
        'proj-1',
        { userId: 'user-1', roles: ['viewer'] },
        {
          showHiddenFields: [],
          scope: {
            columnNames: [
              'date',
              'orders__amount',
              'orders__status',
              'users__unique_count',
              'orders__day',
              'orders__country',
            ],
            aliasPaths: ['users'],
          },
          wildcardColumns: false,
        }
      );
    });

    it('asks ** for the wildcard columns plus the names its output controls use', async () => {
      requestValidator.validate.mockReturnValueOnce({
        columnSelector: { mode: 'allBlendable' },
        filter: [{ column: 'orders__secret', operator: 'eq', value: 'x', placement: 'pre-join' }],
        sort: [{ column: 'users__age', direction: 'desc' }],
      } as never);

      await service.stream(fakeCommand(), mockResponse());

      expect(blendableSchema.computeBlendableSchema.mock.calls[0][3]).toEqual({
        showHiddenFields: [],
        scope: { columnNames: ['orders__secret', 'users__age'], aliasPaths: [] },
        wildcardColumns: true,
      });
    });
  });

  it('streams the aggregated (renamed) headers, not the raw requested columns', async () => {
    // The reader renames an aggregated column's header to its "<column> | <FN>" output label
    // (see resolveReportDataHeaders; no automatic Row Count). The stream must project rows by
    // those resolved header names, else the aggregated metric is emitted as null.
    const aggregation = [{ column: 'revenue', function: 'SUM' }];
    requestValidator.validate.mockReturnValueOnce({
      columnSelector: { mode: 'explicit', explicit: ['date', 'revenue'] },
      filter: undefined,
      sort: undefined,
      aggregation,
      dateTrunc: undefined,
      limit: undefined,
    } as never);
    reader.prepareReportData.mockResolvedValueOnce(
      new ReportDataDescription([
        new ReportDataHeader('date'),
        new ReportDataHeader('revenue | SUM'),
      ])
    );
    reader.readReportDataBatch.mockResolvedValueOnce(
      new ReportDataBatch([['2026-05-01', 93]], null)
    );
    const res = mockResponse();

    await service.stream(fakeCommand(), res);

    expect(res._writes).toEqual(['{"date":"2026-05-01","revenue | SUM":93}\n']);
  });

  it('streams a metrics-only Unique Count by the resolved header names', async () => {
    // No requested column carries the count, so projecting by the request would drop it.
    requestValidator.validate.mockReturnValueOnce({
      columnSelector: { mode: 'explicit', explicit: [] },
      filter: undefined,
      sort: undefined,
      aggregation: undefined,
      dateTrunc: undefined,
      uniqueCount: [''],
      limit: undefined,
    } as never);
    reader.prepareReportData.mockResolvedValueOnce(
      new ReportDataDescription([new ReportDataHeader('Unique Count')])
    );
    reader.readReportDataBatch.mockResolvedValueOnce(new ReportDataBatch([[1234]], null));
    const res = mockResponse();

    await service.stream(fakeCommand(), res);

    expect(sqlComposer.compose).toHaveBeenCalledWith(
      expect.objectContaining({ columnConfig: [], uniqueCountConfig: [''] }),
      expect.anything(),
      expect.anything(),
      undefined,
      expect.any(Map)
    );
    expect(reader.prepareReportData).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ uniqueCount: true })
    );
    expect(res._writes).toEqual(['{"Unique Count":1234}\n']);
    // The request is journalled: `columns: []` alone would not say where the count came from.
    expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({ columns: [], uniqueCount: [''] }),
      })
    );
  });

  it('streams a date-bucket-only request by the requested column names (headers are not renamed)', async () => {
    // date-trunc keeps its output alias equal to the column name (DATE_TRUNC(...) AS date), so the
    // resolved headers still match the requested columns → requested-column projection is correct.
    const dateTrunc = [{ column: 'date', unit: 'MONTH' }];
    requestValidator.validate.mockReturnValueOnce({
      columnSelector: { mode: 'explicit', explicit: ['date', 'revenue'] },
      filter: undefined,
      sort: undefined,
      aggregation: undefined,
      dateTrunc,
      limit: undefined,
    } as never);
    reader.prepareReportData.mockResolvedValueOnce(
      new ReportDataDescription([new ReportDataHeader('date'), new ReportDataHeader('revenue')])
    );
    reader.readReportDataBatch.mockResolvedValueOnce(
      new ReportDataBatch([['2026-05-01', 42]], null)
    );
    const res = mockResponse();

    await service.stream(fakeCommand(), res);

    expect(res._writes).toEqual(['{"date":"2026-05-01","revenue":42}\n']);
  });

  it('streams aggregation + date-bucket by the resolved (renamed) header names', async () => {
    const aggregation = [{ column: 'revenue', function: 'SUM' }];
    const dateTrunc = [{ column: 'date', unit: 'MONTH' }];
    requestValidator.validate.mockReturnValueOnce({
      columnSelector: { mode: 'explicit', explicit: ['date', 'revenue'] },
      filter: undefined,
      sort: undefined,
      aggregation,
      dateTrunc,
      limit: undefined,
    } as never);
    reader.prepareReportData.mockResolvedValueOnce(
      new ReportDataDescription([
        new ReportDataHeader('date'),
        new ReportDataHeader('revenue | SUM'),
      ])
    );
    reader.readReportDataBatch.mockResolvedValueOnce(
      new ReportDataBatch([['2026-01-01', 300]], null)
    );
    const res = mockResponse();

    await service.stream(fakeCommand(), res);

    expect(res._writes).toEqual(['{"date":"2026-01-01","revenue | SUM":300}\n']);
  });

  // A selected aggregate-level calculated field is already an aggregate even with no
  // `aggregation=` param, so the
  // ad-hoc path has to treat it like one: compose the SQL, forward the plans to the reader, strip
  // the metric's name out of `columnFilter`, and project rows by the RESOLVED header names. The
  // whole feature had zero coverage in this file.
  describe('calculated fields', () => {
    const CTR_FORMULA = 'SUM({{ref field="clicks"}}) / NULLIF(SUM({{ref field="impressions"}}), 0)';
    const ctrPlan = {
      outputName: 'ctr',
      type: 'FLOAT',
      formula: CTR_FORMULA,
      alias: 'CTR, %',
      description: 'Clicks per impression.',
    };

    // `?column=ctr&column=country`: the request order, deliberately NOT the composed order.
    // `compose` puts dimensions first and appends every metric last, so the two differ — which is
    // what makes the `outputColumns` gate observable at all.
    const requestCtrThenCountry = (
      decision: object = { needsBlending: false, columnFilter: ['ctr', 'country'] }
    ) => {
      dataMartService.getByIdAndProjectId.mockResolvedValue(
        fakeDataMart({
          schema: {
            type: 'snowflake-data-mart-schema',
            fields: [
              { name: 'country', type: 'TEXT', status: 'CONNECTED' },
              {
                name: 'ctr',
                type: 'FLOAT',
                status: 'CONNECTED',
                calculated: { formula: CTR_FORMULA, level: 'metric' },
              },
            ],
          },
        } as never)
      );
      requestValidator.validate.mockReturnValueOnce({
        columnSelector: { mode: 'explicit', explicit: ['ctr', 'country'] },
        filter: undefined,
        sort: undefined,
        aggregation: undefined,
        dateTrunc: undefined,
        limit: undefined,
      } as never);
      blended.resolveBlendingDecision.mockResolvedValueOnce(decision as never);
      sqlComposer.compose.mockResolvedValueOnce({
        sql: 'SELECT `country`, SUM(`clicks`) / NULLIF(SUM(`impressions`), 0) AS `ctr` FROM t',
        calculatedFields: [ctrPlan],
      } as never);
      reader.prepareReportData.mockResolvedValueOnce(
        new ReportDataDescription([
          new ReportDataHeader('country'),
          new ReportDataHeader('ctr', 'CTR, %', 'Clicks per impression.'),
        ])
      );
      reader.readReportDataBatch.mockResolvedValueOnce(new ReportDataBatch([['PL', 0.25]], null));
      return fakeCommand({ rawQuery: { column: ['ctr', 'country'] } });
    };

    // Pins the `outputColumns` gate in stream-http-data.service.ts: without the
    // `calculatedFields` term, `aggregationConfig` alone is empty here and rows are projected by
    // the RAW request order instead of the resolved headers — the same mismatch that, on any
    // request where the two lists differ by more than order, streams a column as a silent `null`.
    it('projects rows by the RESOLVED header names, not the raw request order', async () => {
      const command = requestCtrThenCountry();
      const res = mockResponse();

      await service.stream(command, res);

      expect(res._writes).toEqual(['{"country":"PL","ctr":0.25}\n']);
    });

    it('composes the SQL, forwards calculatedFields, and strips the metric from columnFilter', async () => {
      const command = requestCtrThenCountry();
      const res = mockResponse();

      await service.stream(command, res);

      expect(sqlComposer.compose).toHaveBeenCalledTimes(1);
      const options = reader.prepareReportData.mock.calls[0][1];
      expect(options?.calculatedFields).toEqual([ctrPlan]);
      // 'ctr' renders through its own formula channel, never as a plain projected column.
      expect(options?.columnFilter).toEqual(['country']);
    });

    // The blended twin of the test above: `compose` never runs on that branch, so the decision is
    // the metric's ONLY plan source. Without forwarding it the NDJSON stream emits `ctr` from the
    // SQL with no header naming it, and every row carries a silent null.
    it("forwards the decision's calculatedFields on the blended branch", async () => {
      const command = requestCtrThenCountry({
        needsBlending: true,
        blendedSql: 'WITH main AS (...) SELECT main.country, SUM(main.clicks) AS `ctr`',
        columnFilter: ['country'],
        calculatedFields: [ctrPlan],
      });
      const res = mockResponse();

      await service.stream(command, res);

      expect(sqlComposer.compose).not.toHaveBeenCalled();
      const options = reader.prepareReportData.mock.calls[0][1];
      expect(options?.calculatedFields).toEqual([ctrPlan]);
      expect(options?.columnFilter).toEqual(['country']);
    });

    // The metric's alias is the only label it has, and this endpoint publishes it as `title`.
    it("reports the metric's analyst label as the column title in the run metadata", async () => {
      const command = requestCtrThenCountry();
      const res = mockResponse();

      await service.stream(command, res);

      expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.objectContaining({
            dataDescription: {
              dataHeaders: expect.arrayContaining([
                expect.objectContaining({
                  name: 'ctr',
                  title: 'CTR, %',
                  description: 'Clicks per impression.',
                }),
              ]),
            },
          }),
        })
      );
    });
  });

  it('rejects via the read/abort race when the client disconnects during a pending first batch read', async () => {
    reader.readReportDataBatch.mockImplementationOnce(() => new Promise<never>(() => {}));
    const res = mockResponse();

    const streamed = service.stream(fakeCommand(), res);
    await new Promise(resolve => setImmediate(resolve));
    res._emit('close');

    await expect(streamed).rejects.toThrow('Client disconnected');
    expect(res.flushHeaders).not.toHaveBeenCalled();
    expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
      expect.objectContaining({
        status: DataMartRunStatus.FAILED,
        errors: expect.arrayContaining([expect.stringContaining('Client disconnected')]),
      })
    );
  });

  it('resolves an all-blendable selector and streams every resolved column', async () => {
    requestValidator.validate.mockReturnValueOnce({
      columnSelector: { mode: 'allBlendable' as const },
      filter: undefined,
      sort: undefined,
      aggregation: undefined,
      dateTrunc: undefined,
      uniqueCount: undefined,
      limit: undefined,
      includeTotalRowCount: false,
    });
    columnResolver.resolve.mockReturnValueOnce(['date', 'revenue', 'orders__cost']);
    reader.prepareReportData.mockResolvedValueOnce(
      new ReportDataDescription([
        new ReportDataHeader('date'),
        new ReportDataHeader('revenue'),
        new ReportDataHeader('orders__cost'),
      ])
    );
    reader.readReportDataBatch.mockResolvedValueOnce(
      new ReportDataBatch([['2026-05-01', 42, 7]], null)
    );
    const res = mockResponse();

    await service.stream(fakeCommand(), res);

    expect(res._writes).toEqual(['{"date":"2026-05-01","revenue":42,"orders__cost":7}\n']);
    expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
      expect.objectContaining({
        status: DataMartRunStatus.SUCCESS,
        metadata: expect.objectContaining({ columns: ['date', 'revenue', 'orders__cost'] }),
      })
    );
  });

  it('does not offer inaccessible blended columns to the all-blendable selector', async () => {
    requestValidator.validate.mockReturnValueOnce({
      columnSelector: { mode: 'allBlendable' as const },
      filter: undefined,
      sort: undefined,
      aggregation: undefined,
      dateTrunc: undefined,
      uniqueCount: undefined,
      limit: undefined,
      includeTotalRowCount: false,
    });
    blendableSchema.computeBlendableSchema.mockResolvedValueOnce({
      nativeFields: [{ name: 'date' }],
      availableSources: [
        { aliasPath: 'orders', isIncluded: true, isAccessibleForReporting: true },
        { aliasPath: 'secret', isIncluded: true, isAccessibleForReporting: false },
      ],
      blendedFields: [
        { name: 'orders__cost', aliasPath: 'orders', isHidden: false },
        { name: 'secret__margin', aliasPath: 'secret', isHidden: false },
      ],
    } as never);
    columnResolver.resolve.mockImplementationOnce((_selector, columns) => [
      ...columns.native,
      ...columns.blended,
    ]);
    reader.prepareReportData.mockResolvedValueOnce(
      new ReportDataDescription([
        new ReportDataHeader('date'),
        new ReportDataHeader('orders__cost'),
      ])
    );
    reader.readReportDataBatch.mockResolvedValueOnce(
      new ReportDataBatch([['2026-05-01', 7]], null)
    );

    await service.stream(fakeCommand(), mockResponse());

    expect(columnResolver.resolve).toHaveBeenCalledWith(
      { mode: 'allBlendable' },
      {
        native: ['date'],
        implicitAllNative: ['date'],
        blended: ['orders__cost'],
        implicitAllBlended: ['orders__cost'],
        reportableSources: ['orders'],
      }
    );
    // An ad-hoc plan's sort names were just checked against the current schema, so nothing
    // degrades here — an unknown one is the caller's own mistake and must stay a 400. For the
    // same reason a Unique Count source it named that cannot be counted is rejected, not dropped.
    expect(blended.resolveBlendingDecision).toHaveBeenCalledWith(
      expect.objectContaining({ columnConfig: ['date', 'orders__cost'] }),
      { userId: 'user-1', roles: ['viewer'] },
      expect.objectContaining({ nativeFields: [{ name: 'date' }] }),
      expect.any(Map),
      { rejectUnavailableUniqueCountSources: true }
    );
  });

  it('uses the blended SQL as sqlOverride when the decision needs blending', async () => {
    blended.resolveBlendingDecision.mockResolvedValueOnce({
      needsBlending: true,
      blendedSql: 'SELECT * FROM blend',
      params: [{ name: 'p', value: 1 }],
    } as never);

    await service.stream(fakeCommand(), mockResponse());

    expect(reader.prepareReportData).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ sqlOverride: 'SELECT * FROM blend' })
    );
    expect(sqlComposer.compose).not.toHaveBeenCalled();
    expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
      expect.objectContaining({ status: DataMartRunStatus.SUCCESS })
    );
  });

  it('throws and records a FAILED run when blending is required but no blended SQL is produced', async () => {
    // baseMetadata is seeded right after verifyCanPerformOperations (before resolveBlendingDecision),
    // so this guard now throws AFTER the seed and records a FAILED run — consistent with every other
    // execution-phase failure recording a run.
    blended.resolveBlendingDecision.mockResolvedValueOnce({
      needsBlending: true,
      blendedSql: undefined,
    } as never);

    await expect(service.stream(fakeCommand(), mockResponse())).rejects.toBeInstanceOf(
      InternalServerErrorException
    );
    expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledTimes(1);
    expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
      expect.objectContaining({
        status: DataMartRunStatus.FAILED,
        metadata: expect.objectContaining({ completed: false }),
        errors: expect.arrayContaining([
          expect.stringContaining('Blended SQL was not produced for this Data Mart'),
        ]),
      })
    );
  });

  function fakeReportCommand(
    overrides: Partial<StreamHttpReportDataCommand> = {}
  ): StreamHttpReportDataCommand {
    return {
      reportId: 'report-1',
      userId: 'user-1',
      projectId: 'proj-1',
      roles: ['viewer'],
      rawQuery: {},
      ...overrides,
    };
  }

  describe('streamReport', () => {
    /**
     * A read that WOULD collapse: an explicit projection of one dimension and one metric, and no
     * aggregation anywhere. The schema goes on the Data Mart this service loads, not on the one
     * hanging off the report row — the plan is built from the former.
     */
    function collapsibleReportRead(
      destinationType: DataDestinationType,
      autoAggregationOptOut: string[] | null = null,
      filterConfig: unknown[] | null = null
    ): void {
      dataMartService.getByIdAndProjectId.mockResolvedValueOnce(
        fakeDataMart({
          schema: {
            fields: [
              { name: 'landing_page', type: 'STRING', status: 'CONNECTED' },
              { name: 'sessions', type: 'INTEGER', status: 'CONNECTED' },
            ],
          },
        } as unknown as Partial<DataMart>)
      );
      reportService.getByIdAndProjectId.mockResolvedValueOnce({
        id: 'report-1',
        dataMart: { id: 'dm-1' },
        dataDestination: { type: destinationType },
        columnConfig: ['landing_page', 'sessions'],
        filterConfig,
        sortConfig: null,
        aggregationConfig: null,
        dateTruncConfig: null,
        uniqueCountConfig: null,
        autoAggregationOptOut,
        limitConfig: null,
      } as never);
    }

    it('streams a report and records a SUCCESS run tagged with reportId + executionSqlQuery', async () => {
      const res = mockResponse();
      await service.streamReport(fakeReportCommand(), res);

      expect(reportService.getByIdAndProjectId).toHaveBeenCalledWith('report-1', 'proj-1');
      expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
        expect.objectContaining({
          status: DataMartRunStatus.SUCCESS,
          reportId: 'report-1',
          metadata: expect.objectContaining({
            completed: true,
            executionSqlQuery: "SELECT * FROM t WHERE date >= DATE '2026-01-01'",
          }),
        })
      );
    });

    it('leaves a plain report read authorized by the Data Mart alone', async () => {
      // The default report here is Google Sheets: reading it over this endpoint is a read, not
      // its run — the server still writes the spreadsheet elsewhere. Requiring the destination's
      // USE here would revoke HTTP access to reports whose destination the caller was never
      // meant to operate.
      await service.streamReport(fakeReportCommand(), mockResponse());

      expect(reportAccess.checkOperateAccessForReport).not.toHaveBeenCalled();
    });

    it('does not carry the report destination into the read plan (joined labels follow this surface)', async () => {
      // Joined-field labels belong to the surface that renders them, not to the place the report
      // also writes to. A Google Sheets report suffixes them (`revenue (Orders)`) to survive a
      // narrow header cell; this endpoint emits NDJSON, where the prefix reads fine. Forwarding
      // `dataDestination` would make two reports on the same Data Mart, with identical column
      // configs, return different titles here purely because one writes to a spreadsheet.
      reportService.getByIdAndProjectId.mockResolvedValueOnce({
        id: 'report-1',
        dataMart: { id: 'dm-1' },
        dataDestination: { type: DataDestinationType.GOOGLE_SHEETS },
        columnConfig: ['date', 'revenue'],
        filterConfig: null,
        sortConfig: null,
        aggregationConfig: null,
        dateTruncConfig: null,
        uniqueCountConfig: null,
        limitConfig: null,
      } as never);

      await service.streamReport(fakeReportCommand(), mockResponse());

      const [readPlan] = blended.resolveBlendingDecision.mock.calls.at(-1)!;
      expect(readPlan).not.toHaveProperty('dataDestination');
      expect(usesSuffixedJoinedFieldNames(readPlan)).toBe(false);
    });

    // One endpoint, two readers with opposite contracts. The rows must differ, and only by the
    // report's destination — not by who asked.
    it.each([
      [DataDestinationType.EXCEL, 1, 'collapses — the add-in fetch IS the delivery'],
      [
        DataDestinationType.GOOGLE_SHEETS,
        0,
        'keeps every row — an HTTP Data caller is a third party',
      ],
      [DataDestinationType.LOOKER_STUDIO, 0, 'keeps every row — the connector reads raw rows'],
    ])('%s %s', async (destinationType, expectedRules) => {
      collapsibleReportRead(destinationType);

      await service.streamReport(fakeReportCommand(), mockResponse());

      const [readPlan] = blended.resolveBlendingDecision.mock.calls.at(-1)!;
      const plan = readPlan as { aggregationConfig?: unknown[] };
      // A metric in the projection makes it an aggregation rather than a plain DISTINCT.
      expect(plan.aggregationConfig?.length ?? 0).toBe(expectedRules);
    });

    it('records what the Excel run collapsed, so its history does not contradict its own SQL', async () => {
      // The run snapshot is built from the STORED report, whose aggregationConfig is empty — that
      // being the precondition for collapsing at all. Without the plan travelling with it, run
      // history says "no aggregation" beside an executed SQL that plainly groups.
      collapsibleReportRead(DataDestinationType.EXCEL);

      await service.streamReport(fakeReportCommand(), mockResponse());

      expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
        expect.objectContaining({
          type: DataMartRunType.EXCEL,
          autoApplied: expect.objectContaining({
            autoAppliedAggregations: [{ column: 'sessions', function: 'SUM' }],
          }),
        })
      );
    });

    it('does not collapse an Excel read of a report whose aggregation the analyst removed', async () => {
      collapsibleReportRead(DataDestinationType.EXCEL, ['sessions']);

      await service.streamReport(fakeReportCommand(), mockResponse());

      const [readPlan] = blended.resolveBlendingDecision.mock.calls.at(-1)!;
      expect(readPlan).toMatchObject({ aggregationConfig: undefined });
      expect(readPlan).not.toHaveProperty('distinct');
    });

    it('does not collapse an Excel read filtered on a joined metric, and hands the loaded schema on', async () => {
      const joinedRule = { column: 'users__activation_rate', operator: 'gt', value: 0.5 };
      collapsibleReportRead(DataDestinationType.EXCEL, null, [joinedRule]);
      const blendableSchema = { blendedFields: [] };
      blended.joinedMetricNamesFor.mockResolvedValueOnce({
        names: new Set(['users__activation_rate']),
        blendableSchema: blendableSchema as never,
      });

      await service.streamReport(fakeReportCommand(), mockResponse());

      const [namesPlan, accessor] = blended.joinedMetricNamesFor.mock.calls[0];
      expect(namesPlan).toMatchObject({ filterConfig: [joinedRule] });
      expect(accessor).toEqual({ userId: 'user-1', roles: ['viewer'] });
      const [readPlan, , precomputed] = blended.resolveBlendingDecision.mock.calls.at(-1)!;
      // Without the names the filter reads as a WHERE, and `sessions` would be summed.
      expect(readPlan).toBe(namesPlan);
      expect(precomputed).toBe(blendableSchema);
    });

    it('looks up no joined metric names for a read that is not the run', async () => {
      collapsibleReportRead(DataDestinationType.GOOGLE_SHEETS);

      await service.streamReport(fakeReportCommand(), mockResponse());

      expect(blended.joinedMetricNamesFor).not.toHaveBeenCalled();
      expect(blended.resolveBlendingDecision.mock.calls.at(-1)![2]).toBeUndefined();
    });

    it('records nothing auto-applied for a read that did not collapse', async () => {
      collapsibleReportRead(DataDestinationType.GOOGLE_SHEETS);

      await service.streamReport(fakeReportCommand(), mockResponse());

      expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
        expect.objectContaining({ autoApplied: undefined })
      );
    });

    it('resolves the decision with stale-sort degradation on (a stored report, no editor open)', async () => {
      // A saved report pulled over this endpoint is executed as stored: a sort on a column the
      // schema has since lost must degrade (row order, never values) rather than fail the read,
      // exactly as it does on a scheduled run. The ad-hoc Data Mart path above never sets this.
      reportService.getByIdAndProjectId.mockResolvedValueOnce({
        id: 'report-1',
        dataMart: { id: 'dm-1' },
        dataDestination: { type: DataDestinationType.GOOGLE_SHEETS },
        columnConfig: ['date', 'revenue'],
        filterConfig: null,
        sortConfig: [{ column: 'ghost', direction: 'desc' }],
        aggregationConfig: null,
        dateTruncConfig: null,
        uniqueCountConfig: null,
        limitConfig: null,
      } as never);

      // The degraded decision carries the sort the query applied; the run record must say the
      // same, not the stored list, or Run History claims an order the rows never had.
      blended.resolveBlendingDecision.mockResolvedValueOnce({ needsBlending: false, sort: [] });

      await service.streamReport(fakeReportCommand(), mockResponse());

      expect(blended.resolveBlendingDecision.mock.calls.at(-1)![4]).toEqual({
        degradeStaleSort: true,
      });
      expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
        expect.objectContaining({ metadata: expect.objectContaining({ sort: [] }) })
      );
    });

    it("does not journal a stored report's Unique Count config, which may be dropped at run time", async () => {
      reportService.getByIdAndProjectId.mockResolvedValueOnce({
        id: 'report-1',
        dataMart: { id: 'dm-1' },
        dataDestination: { type: DataDestinationType.GOOGLE_SHEETS },
        columnConfig: ['date'],
        filterConfig: null,
        sortConfig: null,
        aggregationConfig: null,
        dateTruncConfig: null,
        uniqueCountConfig: ['', 'orders'],
        limitConfig: null,
      } as never);

      await service.streamReport(fakeReportCommand(), mockResponse());

      const { metadata } = dataMartRunService.recordHttpDataRun.mock.calls.at(-1)![0] as {
        metadata: Record<string, unknown>;
      };
      expect(metadata.uniqueCount).toBeUndefined();
    });

    it('rejects with NotFoundException for a report belonging to another project, and does no work', async () => {
      // reportService.getByIdAndProjectId inner-joins on dataMart.projectId, so a report from
      // another project (or an unknown id) resolves to nothing and throws 404 — identical to the
      // unknown-report-id case. No run is recorded and the Data Mart is never even loaded.
      reportService.getByIdAndProjectId.mockRejectedValueOnce(
        new NotFoundException('Report with id report-1 not found')
      );

      await expect(
        service.streamReport(fakeReportCommand(), mockResponse())
      ).rejects.toBeInstanceOf(NotFoundException);

      expect(dataMartRunService.recordHttpDataRun).not.toHaveBeenCalled();
      expect(dataMartService.getByIdAndProjectId).not.toHaveBeenCalled();
      expect(readerResolver.resolve).not.toHaveBeenCalled();
    });

    it('records a RESTRICTED run before schema work when authorization denies the project', async () => {
      projectBilling.verifyCanPerformOperations.mockRejectedValueOnce(
        new ProjectOperationBlockedException([ProjectBlockedReason.OVERDRAFT_LIMIT_EXCEEDED])
      );

      await expect(
        service.streamReport(fakeReportCommand(), mockResponse())
      ).rejects.toBeInstanceOf(ProjectOperationBlockedException);

      expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
        expect.objectContaining({
          status: DataMartRunStatus.RESTRICTED,
          reportId: 'report-1',
          metadata: expect.objectContaining({ completed: false, format: 'ndjson' }),
        })
      );
      expect(dataMartService.actualizeSchemaInEntityIfExpired).not.toHaveBeenCalled();
      expect(blended.resolveBlendingDecision).not.toHaveBeenCalled();
      expect(readerResolver.resolve).not.toHaveBeenCalled();
    });

    it('records a FAILED run when the authorization service is unavailable', async () => {
      projectBilling.verifyCanPerformOperations.mockRejectedValueOnce(
        new ServiceUnavailableException('License authorization is unavailable')
      );

      await expect(service.streamReport(fakeReportCommand(), mockResponse())).rejects.toThrow(
        'License authorization is unavailable'
      );

      expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
        expect.objectContaining({
          status: DataMartRunStatus.FAILED,
          reportId: 'report-1',
          metadata: expect.objectContaining({ completed: false, format: 'ndjson' }),
        })
      );
    });

    it('records a FAILED run tagged with reportId when prepareReportData fails', async () => {
      reader.prepareReportData.mockRejectedValueOnce(new Error('schema mismatch'));
      const res = mockResponse();

      await expect(service.streamReport(fakeReportCommand(), res)).rejects.toMatchObject({
        status: HttpStatus.FAILED_DEPENDENCY,
      });
      expect(res._writes).toHaveLength(0);
      expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
        expect.objectContaining({
          status: DataMartRunStatus.FAILED,
          reportId: 'report-1',
          metadata: expect.objectContaining({ completed: false }),
          errors: expect.arrayContaining([
            expect.stringContaining('Storage dependency failed while reading this Data Mart data'),
          ]),
        })
      );
    });

    it.each([
      new BusinessViolationException('Report references a column that no longer exists'),
      new InvalidQueryColumnsException('Disconnected saved report column'),
      new InvalidOutputControlsException('Invalid saved output controls'),
      new BadRequestException('Invalid saved output controls'),
      new HttpException('Invalid saved query configuration', HttpStatus.BAD_REQUEST),
      new Error('Query planning failed unexpectedly'),
    ])('records a FAILED run tagged with reportId when planning fails: %s', async error => {
      blended.resolveBlendingDecision.mockRejectedValueOnce(error);
      const res = mockResponse();

      await expect(service.streamReport(fakeReportCommand(), res)).rejects.toBe(error);

      expect(res._writes).toHaveLength(0);
      expect(res.setHeader).not.toHaveBeenCalled();
      expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledTimes(1);
      expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
        expect.objectContaining({
          status: DataMartRunStatus.FAILED,
          reportId: 'report-1',
          metadata: expect.objectContaining({ completed: false }),
          errors: [error.message],
        })
      );
      expect(reportService.updateRunStatus).not.toHaveBeenCalled();
    });

    it('streams and records a SUCCESS run without executionSqlQuery when SQL inlining throws', async () => {
      sqlComposer.inlineStaticSql.mockImplementationOnce(() => {
        throw new Error('inliner boom');
      });
      const res = mockResponse();

      await expect(service.streamReport(fakeReportCommand(), res)).resolves.toBeUndefined();

      expect(res._writes.length).toBeGreaterThan(0);
      expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
        expect.objectContaining({
          status: DataMartRunStatus.SUCCESS,
          metadata: expect.not.objectContaining({ executionSqlQuery: expect.anything() }),
        })
      );
    });

    it('overrides the saved report limitConfig with ?limit= when a limit is provided', async () => {
      reportService.getByIdAndProjectId.mockResolvedValueOnce({
        id: 'report-1',
        dataMart: { id: 'dm-1' },
        dataDestination: { type: DataDestinationType.GOOGLE_SHEETS },
        columnConfig: ['date', 'revenue'],
        filterConfig: [{ column: 'date', operator: 'gte', value: '2026-01-01' }],
        sortConfig: null,
        aggregationConfig: null,
        dateTruncConfig: null,
        uniqueCountConfig: null,
        limitConfig: 50,
      } as never);

      await service.streamReport(fakeReportCommand({ rawQuery: { limit: '7' } }), mockResponse());

      expect(sqlComposer.compose).toHaveBeenCalledWith(
        expect.objectContaining({ limitConfig: 7 }),
        expect.anything(),
        expect.anything(),
        undefined,
        expect.any(Map)
      );
    });

    it('falls back to the saved report limitConfig when no ?limit= is provided', async () => {
      reportService.getByIdAndProjectId.mockResolvedValueOnce({
        id: 'report-1',
        dataMart: { id: 'dm-1' },
        dataDestination: { type: DataDestinationType.GOOGLE_SHEETS },
        columnConfig: ['date', 'revenue'],
        filterConfig: [{ column: 'date', operator: 'gte', value: '2026-01-01' }],
        sortConfig: null,
        aggregationConfig: null,
        dateTruncConfig: null,
        uniqueCountConfig: null,
        limitConfig: 50,
      } as never);

      await service.streamReport(fakeReportCommand(), mockResponse());

      expect(sqlComposer.compose).toHaveBeenCalledWith(
        expect.objectContaining({ limitConfig: 50 }),
        expect.anything(),
        expect.anything(),
        undefined,
        expect.any(Map)
      );
    });

    it('resolves limitConfig to null when neither ?limit= nor a saved limit is present', async () => {
      reportService.getByIdAndProjectId.mockResolvedValueOnce({
        id: 'report-1',
        dataMart: { id: 'dm-1' },
        dataDestination: { type: DataDestinationType.GOOGLE_SHEETS },
        columnConfig: ['date', 'revenue'],
        filterConfig: [{ column: 'date', operator: 'gte', value: '2026-01-01' }],
        sortConfig: null,
        aggregationConfig: null,
        dateTruncConfig: null,
        uniqueCountConfig: null,
        limitConfig: null,
      } as never);

      await service.streamReport(fakeReportCommand(), mockResponse());

      expect(sqlComposer.compose).toHaveBeenCalledWith(
        expect.objectContaining({ limitConfig: null }),
        expect.anything(),
        expect.anything(),
        undefined,
        expect.any(Map)
      );
    });

    it('returns 403 (no USE on the report Data Mart) and records no run', async () => {
      access.canAccess.mockResolvedValueOnce(false);
      await expect(
        service.streamReport(fakeReportCommand(), mockResponse())
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(dataMartRunService.recordHttpDataRun).not.toHaveBeenCalled();
    });

    it('records the resolved header names, not [], for an all-columns report (no columnConfig)', async () => {
      reportService.getByIdAndProjectId.mockResolvedValueOnce({
        id: 'report-1',
        dataMart: { id: 'dm-1' },
        dataDestination: { type: DataDestinationType.GOOGLE_SHEETS },
        columnConfig: null,
        filterConfig: null,
        sortConfig: null,
        aggregationConfig: null,
        dateTruncConfig: null,
        uniqueCountConfig: null,
        limitConfig: null,
      } as never);
      const res = mockResponse();

      await service.streamReport(fakeReportCommand(), res);

      expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
        expect.objectContaining({
          status: DataMartRunStatus.SUCCESS,
          metadata: expect.objectContaining({ columns: ['date', 'revenue'] }),
        })
      );
    });

    it('threads uniqueCount into prepareReportData when the report has uniqueCountConfig: true', async () => {
      reportService.getByIdAndProjectId.mockResolvedValueOnce({
        id: 'report-1',
        dataMart: { id: 'dm-1' },
        dataDestination: { type: DataDestinationType.GOOGLE_SHEETS },
        columnConfig: ['date', 'revenue'],
        filterConfig: [{ column: 'date', operator: 'gte', value: '2026-01-01' }],
        sortConfig: null,
        aggregationConfig: null,
        dateTruncConfig: null,
        uniqueCountConfig: true,
        limitConfig: null,
      } as never);
      const res = mockResponse();

      await service.streamReport(fakeReportCommand(), res);

      expect(reader.prepareReportData).toHaveBeenCalledWith(
        expect.objectContaining({ uniqueCountConfig: true }),
        expect.objectContaining({ uniqueCount: true })
      );
    });

    // Drop any one of these and the SQL emits a column the header list has no entry for —
    // the header/column desync that silently shifts every value in the response.
    it('forwards the blending decision primaryKeyColumns and uniqueCountSources to prepareReportData', async () => {
      reportService.getByIdAndProjectId.mockResolvedValueOnce({
        id: 'report-1',
        dataMart: { id: 'dm-1' },
        dataDestination: { type: DataDestinationType.GOOGLE_SHEETS },
        columnConfig: ['date', 'revenue'],
        filterConfig: null,
        sortConfig: null,
        aggregationConfig: null,
        dateTruncConfig: null,
        uniqueCountConfig: ['', 'orders'],
        limitConfig: null,
      } as never);
      const uniqueCountSources = [
        {
          aliasPath: 'orders',
          cteName: 'orders_cte',
          pkColumns: ['order_id'],
          outputLabel: 'orders__unique_count',
          displayLabel: 'Orders Unique Count',
        },
      ];
      blended.resolveBlendingDecision.mockResolvedValueOnce({
        needsBlending: false,
        primaryKeyColumns: ['id'],
        uniqueCountSources,
      });
      const res = mockResponse();

      await service.streamReport(fakeReportCommand(), res);

      expect(reader.prepareReportData).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          uniqueCount: true,
          primaryKeyColumns: ['id'],
          uniqueCountSources,
        })
      );
    });

    /**
     * The Excel pull is the report running, so it has to leave behind everything a server-side
     * run leaves: an Excel-typed run row, the report's own status, and one Excel consumption
     * unit. Asserted through streamReport rather than the plan alone — the plan flags were
     * already right while nothing carried them all the way out.
     */
    describe('for an Excel report', () => {
      function excelReport() {
        return {
          id: 'report-1',
          dataMart: { id: 'dm-1' },
          dataDestination: { type: DataDestinationType.EXCEL },
          columnConfig: ['date', 'revenue'],
          filterConfig: null,
          sortConfig: null,
          aggregationConfig: null,
          dateTruncConfig: null,
          uniqueCountConfig: null,
          limitConfig: null,
        } as never;
      }

      it.each([
        new BusinessViolationException('Report references a column that no longer exists'),
        new InvalidQueryColumnsException('Disconnected saved report column'),
        new InvalidOutputControlsException('Invalid saved output controls'),
        new HttpException('Invalid saved query configuration', HttpStatus.BAD_REQUEST),
      ])(
        'records the failed run and marks the report failed for invalid saved configuration: %s',
        async error => {
          const report = excelReport();
          reportService.getByIdAndProjectId.mockResolvedValueOnce(report);
          blended.resolveBlendingDecision.mockRejectedValueOnce(error);
          const res = mockResponse();

          await expect(service.streamReport(fakeReportCommand(), res)).rejects.toBe(error);

          expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledTimes(1);
          expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
            expect.objectContaining({
              type: DataMartRunType.EXCEL,
              status: DataMartRunStatus.FAILED,
              reportId: 'report-1',
              report,
              errors: [error.message],
            })
          );
          expect(reportService.updateRunStatus).toHaveBeenCalledWith(
            'report-1',
            ReportRunStatus.ERROR,
            error.message
          );
          expect(projectBilling.registerExcelReportRunConsumption).not.toHaveBeenCalled();
          expect(projectBilling.registerHttpDataRunConsumption).not.toHaveBeenCalled();
          expect(res.setHeader).not.toHaveBeenCalled();
        }
      );

      it('keeps where the caller put the rows in the recorded run', async () => {
        // The metadata object is rebuilt from the read plan once the plan exists. Every other
        // field survives that because the plan restates it; this one comes from the caller and
        // exists nowhere else, so it is the one that silently disappears.
        reportService.getByIdAndProjectId.mockResolvedValueOnce(excelReport());
        const runContext = {
          host: 'excel',
          documentTitle: 'Book1.xlsx',
          sheetId: '{D268F0F1}',
          sheetName: 'Sheet1 - renamed',
        };

        await service.streamReport(fakeReportCommand({ runContext }), mockResponse());

        expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
          expect.objectContaining({
            metadata: expect.objectContaining({ runContext }),
          })
        );
      });

      it('writes RUNNING runs of an Excel pull with type EXCEL, the report and its id', async () => {
        reportService.getByIdAndProjectId.mockResolvedValueOnce(excelReport());

        await service.streamReport(fakeReportCommand(), mockResponse());

        const running = dataMartRunService.recordHttpDataRun.mock.calls
          .slice(0, 2)
          .map(([run]) => run);
        expect(running).toHaveLength(2);
        for (const run of running) {
          expect(run).toMatchObject({
            status: DataMartRunStatus.RUNNING,
            type: DataMartRunType.EXCEL,
            reportId: 'report-1',
            report: expect.objectContaining({ id: 'report-1' }),
          });
        }
      });

      it('records the run as Excel, marks the report succeeded, and charges one Excel unit', async () => {
        reportService.getByIdAndProjectId.mockResolvedValueOnce(excelReport());

        await service.streamReport(fakeReportCommand(), mockResponse());

        expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
          expect.objectContaining({
            type: DataMartRunType.EXCEL,
            status: DataMartRunStatus.SUCCESS,
            // Carried so run history can name the report; a plain HTTP read sends none.
            report: expect.objectContaining({ id: 'report-1' }),
          })
        );
        expect(reportService.updateRunStatus).toHaveBeenCalledWith(
          'report-1',
          ReportRunStatus.SUCCESS,
          undefined
        );
        expect(projectBilling.registerExcelReportRunConsumption).toHaveBeenCalledTimes(1);
        // One unit per run, never two.
        expect(projectBilling.registerHttpDataRunConsumption).not.toHaveBeenCalled();
      });

      it('refuses the pull when the caller cannot use the destination', async () => {
        // The pull IS the run: it stamps the report's status and charges the project, so it has
        // to clear the same bar as starting one. USE on the destination is what turning
        // availableForUse off withdraws, and the Data Mart check alone never sees it.
        reportService.getByIdAndProjectId.mockResolvedValueOnce(excelReport());
        reportAccess.checkOperateAccessForReport.mockRejectedValueOnce(
          new ForbiddenException('Destination is not usable')
        );

        await expect(
          service.streamReport(fakeReportCommand(), mockResponse())
        ).rejects.toBeInstanceOf(ForbiddenException);

        // Refused before the read starts, so there is no run to show and nothing to charge —
        // not even a failed one nobody was allowed to begin.
        expect(dataMartRunService.recordHttpDataRun).not.toHaveBeenCalled();
        expect(reportService.updateRunStatus).not.toHaveBeenCalled();
        expect(projectBilling.registerExcelReportRunConsumption).not.toHaveBeenCalled();
      });

      it('skips billing when the run cannot be recorded, and says so', async () => {
        // Recording and charging are coupled: anything thrown while persisting the run costs the
        // project's Excel unit, silently. That is the right call for a run nobody can see — but
        // it is why a throw introduced *after* the row is saved is expensive, and why this is
        // pinned rather than left to be rediscovered.
        reportService.getByIdAndProjectId.mockResolvedValueOnce(excelReport());
        dataMartRunService.recordHttpDataRun.mockImplementation(async ({ status }) => {
          if (status === DataMartRunStatus.SUCCESS) throw new Error('write failed');
        });

        await service.streamReport(fakeReportCommand(), mockResponse());

        expect(projectBilling.registerExcelReportRunConsumption).not.toHaveBeenCalled();
        expect(projectBilling.registerHttpDataRunConsumption).not.toHaveBeenCalled();
      });

      it('authorizes the read as an Excel report run, not as a generic HTTP read', async () => {
        reportService.getByIdAndProjectId.mockResolvedValueOnce(excelReport());

        await service.streamReport(fakeReportCommand(), mockResponse());

        expect(projectBilling.verifyCanPerformOperations).toHaveBeenCalledWith(
          expect.anything(),
          RunKind.EXCEL_REPORT_RUN
        );
      });

      it('marks the report failed when the read fails', async () => {
        reportService.getByIdAndProjectId.mockResolvedValueOnce(excelReport());
        reader.readReportDataBatch.mockRejectedValueOnce(new Error('storage exploded'));

        // Nothing was written yet, so the failure still surfaces to the caller — the run is
        // recorded on the way out.
        await expect(service.streamReport(fakeReportCommand(), mockResponse())).rejects.toThrow();

        expect(reportService.updateRunStatus).toHaveBeenCalledWith(
          'report-1',
          ReportRunStatus.ERROR,
          expect.any(String)
        );
        expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
          expect.objectContaining({
            type: DataMartRunType.EXCEL,
            status: DataMartRunStatus.FAILED,
          })
        );
        // Nothing was delivered, so nothing is charged.
        expect(projectBilling.registerExcelReportRunConsumption).not.toHaveBeenCalled();
      });

      it('marks the report cancelled, not failed, when the workbook stops reading', async () => {
        // Closing the add-in panel is not a failure of the report. A server-side run that is
        // cancelled says CANCELLED; a pull that is cancelled has to say the same, or every
        // interrupted refresh leaves a red report behind.
        reportService.getByIdAndProjectId.mockResolvedValueOnce(excelReport());
        const res = mockResponse();
        reader.readReportDataBatch.mockImplementationOnce(async () => {
          res._emit('close');
          return new ReportDataBatch([['2026-05-01', 1]], 'batch-2');
        });

        await expect(service.streamReport(fakeReportCommand(), res)).resolves.toBeUndefined();

        expect(reportService.updateRunStatus).toHaveBeenCalledWith(
          'report-1',
          ReportRunStatus.CANCELLED,
          // No error text: nothing went wrong, the reader simply stopped asking.
          undefined
        );
        expect(projectBilling.registerExcelReportRunConsumption).not.toHaveBeenCalled();
      });

      it('marks the report restricted when the project may not run reports', async () => {
        reportService.getByIdAndProjectId.mockResolvedValueOnce(excelReport());
        projectBilling.verifyCanPerformOperations.mockRejectedValueOnce(
          new ProjectOperationBlockedException([ProjectBlockedReason.OVERDRAFT_LIMIT_EXCEEDED])
        );

        await expect(
          service.streamReport(fakeReportCommand(), mockResponse())
        ).rejects.toBeInstanceOf(ProjectOperationBlockedException);

        // Same word a server-side run uses for the same situation, so the two never disagree.
        expect(reportService.updateRunStatus).toHaveBeenCalledWith(
          'report-1',
          ReportRunStatus.RESTRICTED,
          expect.any(String)
        );
        expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
          expect.objectContaining({ status: DataMartRunStatus.RESTRICTED })
        );
      });

      it('leaves a Google Sheets report read charged and typed as a plain HTTP read', async () => {
        await service.streamReport(fakeReportCommand(), mockResponse());

        expect(dataMartRunService.recordHttpDataRun).toHaveBeenCalledWith(
          expect.objectContaining({ type: DataMartRunType.HTTP_DATA, report: undefined })
        );
        expect(projectBilling.registerHttpDataRunConsumption).toHaveBeenCalledTimes(1);
        expect(projectBilling.registerExcelReportRunConsumption).not.toHaveBeenCalled();
        // The run that delivers its data is the server writing to the spreadsheet, not this.
        expect(reportService.updateRunStatus).not.toHaveBeenCalled();
      });
    });
  });
});

/**
 * Whether a read counts as the report's own run is decided here, once, before the read starts —
 * the rest of the stream only carries the answer.
 */
describe('asExcelReportRun', () => {
  function reportWith(destinationType: DataDestinationType) {
    return { id: 'report-1', dataDestination: { type: destinationType } } as never;
  }

  it('answers with the report an Excel read is the run of', () => {
    // Run type, run status, the authorized unit and the charged unit all read this one value,
    // so there is no second copy of the answer to disagree with it.
    expect(asExcelReportRun(reportWith(DataDestinationType.EXCEL))).toMatchObject({
      id: 'report-1',
    });
  });

  it.each([DataDestinationType.GOOGLE_SHEETS, DataDestinationType.LOOKER_STUDIO])(
    'leaves a %s report read a plain HTTP read',
    destinationType => {
      // Those reports run elsewhere — the server writing to the spreadsheet, the connector
      // extraction — and recording this read as the run would overwrite that outcome.
      // "Pull-based" is the wrong question; the question is whether the run happens here.
      expect(asExcelReportRun(reportWith(destinationType))).toBeUndefined();
    }
  );

  it('answers nothing for a Data Mart stream, which has no report', () => {
    expect(asExcelReportRun(undefined)).toBeUndefined();
  });
});

describe('deriveStreamPlanContext', () => {
  const planReadPlan = {} as never;

  it('exposes the saved columns and the report id for a report read', () => {
    const context = deriveStreamPlanContext({
      kind: 'report',
      readPlan: planReadPlan,
      reportId: 'report-1',
      savedColumns: ['date'],
    });

    expect(context).toMatchObject({
      reportId: 'report-1',
      metadataColumns: ['date'],
      degradesStaleSort: true,
    });
  });

  it('carries the schema a report read loaded', () => {
    const blendableSchema = {} as never;

    const context = deriveStreamPlanContext({
      kind: 'report',
      readPlan: planReadPlan,
      reportId: 'report-1',
      savedColumns: ['date'],
      blendableSchema,
    });

    expect(context.blendableSchema).toBe(blendableSchema);
  });

  it('names no report for a Data Mart stream', () => {
    const context = deriveStreamPlanContext({
      kind: 'data-mart',
      readPlan: planReadPlan,
      columns: ['date'],
      blendableSchema: {} as never,
    });

    expect(context.reportId).toBeUndefined();
    expect(context.degradesStaleSort).toBe(false);
  });
});
