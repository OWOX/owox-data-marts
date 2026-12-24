import {
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Response } from 'express';
import { castError } from '@owox/internal-helpers';
import { GracefulShutdownService } from '../../common/scheduler/services/graceful-shutdown.service';
import { ProjectOperationBlockedException } from '../../common/exceptions/project-operation-blocked.exception';
import { TypeResolver } from '../../common/resolver/type-resolver';
import { AuthorizationContext } from '../../idp/types/auth.types';
import {
  DATA_STORAGE_ERROR_MAPPER_RESOLVER,
  DATA_STORAGE_REPORT_READER_RESOLVER,
} from '../data-storage-types/data-storage-providers';
import { DataStorageType } from '../data-storage-types/enums/data-storage-type.enum';
import { DataStorageErrorMapper } from '../data-storage-types/interfaces/data-storage-error-mapper.interface';
import { DataStorageReportReader } from '../data-storage-types/interfaces/data-storage-report-reader.interface';
import { CalculatedFieldPlan, SqlParameter } from '../data-storage-types/utils/sql-clause-renderer';
import { columnFilterWithoutCalculatedFields } from '../calculated-fields/calculated-field.utils';
import {
  ReportLikeReadPlan,
  hasOutputControls,
  isMetricsOnlyProjection,
} from '../dto/domain/report-like-read-plan';
import {
  applyAutoCollapse,
  autoAppliedOutputConfig,
  type AutoAppliedOutputConfig,
} from '../services/auto-collapse.resolver';
import { hasMainUniqueCount } from '../dto/schemas/unique-count-sources';
import { BlendingDecision } from '../dto/domain/blending-decision.dto';
import { ReportDataHeader } from '../dto/domain/report-data-header.dto';
import { StreamHttpDataCommand } from '../dto/domain/stream-http-data.command';
import { StreamHttpReportDataCommand } from '../dto/domain/stream-http-report-data.command';
import { DataMart } from '../entities/data-mart.entity';
import { dataMartWithSchemaFields } from '../utils/data-mart-with-schema-fields';
import {
  collectHiddenForReportingPaths,
  withHiddenFieldsShown,
} from '../data-storage-types/data-mart-schema.utils';
import { InvalidQueryColumnsException } from '../errors/invalid-query-columns.exception';
import { InvalidOutputControlsException } from '../errors/invalid-output-controls.exception';
import { DataMartStatus } from '../enums/data-mart-status.enum';
import { DataMartRunType } from '../enums/data-mart-run-type.enum';
import { DataDestinationType } from '../data-destination-types/enums/data-destination-type.enum';
import { ReportRunStatus } from '../enums/report-run-status.enum';
import { Report } from '../entities/report.entity';
import { Action, EntityType } from '../services/access-decision/access-decision.types';
import { AccessDecisionService } from '../services/access-decision/access-decision.service';
import { BlendedReportDataService } from '../services/blended-report-data.service';
import { DataMartService } from '../services/data-mart.service';
import {
  ProjectBillingService,
  RunKind,
} from '../services/project-billing/project-billing.service';
import { ReportSqlComposerService } from '../services/report-sql-composer.service';
import type { TableReferenceMemo } from '../services/data-mart-table-reference.service';
import { ReportAccessService } from '../services/report-access.service';
import { ReportService } from '../services/report.service';
import { ReportTotals, ReportTotalsService } from '../services/report-totals.service';
import { SourceDataLastUpdatedService } from '../services/source-data-last-updated.service';
import { HttpDataColumnResolver } from '../services/http-data/http-data-column-resolver.service';
import { HttpDataColumnValidator } from '../services/http-data/http-data-column-validator.service';
import {
  columnsAmbiguousWithShownFields,
  hiddenFieldsNamedBy,
  nativeColumnNames,
  implicitAllNativeColumnNames,
  implicitAllBlendedColumnNames,
  reportableSourcePaths,
  visibleBlendedColumnNames,
  ReportingColumns,
} from '../services/http-data/http-data-column-sets.util';
import { HttpDataRequestValidator } from '../services/http-data/http-data-request-validator.service';
import { HttpDataStreamWriter } from '../services/http-data/http-data-stream-writer.service';
import {
  BlendableSchemaAccessor,
  BlendableSchemaService,
} from '../services/blendable-schema.service';
import { DataMartRunService } from '../services/data-mart-run.service';
import { collectReportScope } from '../services/report-scope.util';
import { BlendableSchemaDto } from '../dto/domain/blendable-schema.dto';
import { DataMartRunStatus } from '../enums/data-mart-run-status.enum';
import {
  HTTP_DATA_SCHEMA_EXPIRES_AFTER_MS,
  HTTP_DATA_TOTAL_ROW_COUNT_TIMEOUT_MS,
  STREAM_BATCH_SIZE,
} from '../services/http-data/http-data.constants';
import {
  HTTP_DATA_FORMAT,
  HttpDataRunMetadata,
} from '../dto/schemas/http-data-run-metadata.schema';
import { SystemTimeService } from '../../common/scheduler/services/system-time.service';
import { randomUUID } from 'crypto';

class StreamCancelledError extends Error {
  override readonly name = 'StreamCancelledError';
}

/**
 * How a failed read is recorded, in the two places that answer it differently.
 *
 * The report statuses mirror what a server-side run leaves behind — see
 * BaseReportRun.markAsUnsuccessful and ReportRun.markAsCancelled — so a report refreshed from
 * the Excel add-in reads the same as one the server ran. A blocked run is not a failure, and a
 * workbook that stopped reading did not fail either.
 *
 * The DataMartRun keeps FAILED on a cancellation on purpose: that is how this endpoint has
 * always recorded an interrupted read, for every caller, and changing it is a separate
 * question from what the report says about itself.
 *
 * Derived from the original error, never from the client-facing one: mapping a storage error
 * for the client can replace the instance this has to recognise.
 */
function toStreamFailureOutcome(error: unknown): {
  runStatus: DataMartRunStatus.FAILED | DataMartRunStatus.RESTRICTED;
  reportStatus: ReportRunStatus;
} {
  if (error instanceof ProjectOperationBlockedException) {
    return { runStatus: DataMartRunStatus.RESTRICTED, reportStatus: ReportRunStatus.RESTRICTED };
  }
  if (error instanceof StreamCancelledError) {
    return { runStatus: DataMartRunStatus.FAILED, reportStatus: ReportRunStatus.CANCELLED };
  }
  return { runStatus: DataMartRunStatus.FAILED, reportStatus: ReportRunStatus.ERROR };
}

// Distinguishes Data Mart reads from saved-report reads and their projection metadata.
export type ExecuteStreamPlan =
  | {
      kind: 'data-mart';
      readPlan: ReportLikeReadPlan;
      columns: string[];
      blendableSchema: BlendableSchemaDto;
    }
  | {
      kind: 'report';
      readPlan: ReportLikeReadPlan;
      reportId: string;
      savedColumns: string[];
      /** Present only when this read collapsed the report — see `asExcelReportRun`. */
      autoApplied?: AutoAppliedOutputConfig;
      /** Loaded to find the joined metrics a filter names; the read reuses it. */
      blendableSchema?: BlendableSchemaDto;
    };

// Exhaustiveness guard: if a 3rd ExecuteStreamPlan kind is ever added, the switch in executeStream
// that doesn't handle it fails to compile here instead of silently falling through at runtime.
function assertNever(value: never): never {
  throw new Error(`Unhandled ExecuteStreamPlan kind: ${JSON.stringify(value)}`);
}

// Per-kind values derived once from the discriminated plan; the rest of executeStream reads these
// locals instead of re-inspecting plan.kind at each usage site.
interface StreamPlanContext {
  metadataColumns: string[];
  reportId: string | undefined;
  projectsByResolvedHeaders: boolean;
  /**
   * Whether the blending decision may drop a stored sort on a column the schema no longer
   * offers. Only a STORED report's read does (the Sheets / Looker Studio / Excel pull of a saved
   * report): no editor is open there to fix the rule, and the run would otherwise fail over row
   * order alone. An ad-hoc Data Mart query has just had its sort names checked by
   * HttpDataColumnValidator against the current schema, so an unknown one there is the caller's
   * own mistake and stays a 400.
   */
  degradesStaleSort: boolean;
  /**
   * What the collapse this read performed contributes to the run record. A run that grouped its
   * rows has to say so: the stored report it is snapshotted from carries an empty
   * `aggregationConfig` — that being the precondition for collapsing at all — so without this the
   * history entry claims no aggregation beside the executed SQL that shows one.
   */
  autoApplied: AutoAppliedOutputConfig | undefined;
  /** The schema the plan was built from; the decision, totals and row count reuse it. */
  blendableSchema: BlendableSchemaDto | undefined;
}

/**
 * The report this read IS the run of, or undefined when the read is just a read.
 *
 * Answers for Excel alone, because it is the only destination whose run happens here. Every
 * other destination — including Looker Studio, which is pull-based too — has a run of its own
 * elsewhere, and reading the same report over HTTP is just a read: recording it as the run
 * would overwrite the outcome of the one that actually delivered the data.
 *
 * Settled by the caller, before anything else happens, and carried through executeStream as a
 * single value. It cannot come from the read plan: the plan is built after authorization and
 * after schema actualization, so a read refused or broken before then would be recorded as a
 * plain HTTP read of nobody's report.
 */
export function asExcelReportRun(report: Report | undefined): Report | undefined {
  return report?.dataDestination.type === DataDestinationType.EXCEL ? report : undefined;
}

export function deriveStreamPlanContext(plan: ExecuteStreamPlan): StreamPlanContext {
  switch (plan.kind) {
    case 'data-mart':
      return {
        metadataColumns: plan.columns,
        reportId: undefined,
        projectsByResolvedHeaders: false,
        degradesStaleSort: false,
        autoApplied: undefined,
        blendableSchema: plan.blendableSchema,
      };
    case 'report':
      return {
        metadataColumns: plan.savedColumns,
        reportId: plan.reportId,
        projectsByResolvedHeaders: true,
        degradesStaleSort: true,
        autoApplied: plan.autoApplied,
        blendableSchema: plan.blendableSchema,
      };
    default:
      return assertNever(plan);
  }
}

/**
 * The Data Mart as an HTTP Data read sees it: `paths` shown for reporting, nothing else changed.
 * A copy, never the entity: the read must not persist the change by accident.
 */
function withHiddenFieldsShownOn(dataMart: DataMart, paths: readonly string[]): DataMart {
  if (paths.length === 0 || !dataMart.schema) return dataMart;
  return dataMartWithSchemaFields(dataMart, withHiddenFieldsShown(dataMart.schema.fields, paths));
}

@Injectable()
export class StreamHttpDataService {
  private readonly logger = new Logger(StreamHttpDataService.name);

  constructor(
    private readonly requestValidator: HttpDataRequestValidator,
    private readonly columnResolver: HttpDataColumnResolver,
    private readonly columnValidator: HttpDataColumnValidator,
    private readonly streamWriter: HttpDataStreamWriter,
    private readonly dataMartRunService: DataMartRunService,
    private readonly dataMartService: DataMartService,
    private readonly accessDecisionService: AccessDecisionService,
    private readonly blendableSchemaService: BlendableSchemaService,
    private readonly blendedReportDataService: BlendedReportDataService,
    private readonly reportSqlComposerService: ReportSqlComposerService,
    private readonly projectBillingService: ProjectBillingService,
    private readonly gracefulShutdownService: GracefulShutdownService,
    private readonly systemTimeService: SystemTimeService,
    @Inject(DATA_STORAGE_REPORT_READER_RESOLVER)
    private readonly readerResolver: TypeResolver<DataStorageType, DataStorageReportReader>,
    @Inject(DATA_STORAGE_ERROR_MAPPER_RESOLVER)
    private readonly errorMapperResolver: TypeResolver<DataStorageType, DataStorageErrorMapper>,
    private readonly reportTotalsService: ReportTotalsService,
    private readonly reportService: ReportService,
    private readonly reportAccessService: ReportAccessService,
    private readonly sourceDataLastUpdatedService: SourceDataLastUpdatedService
  ) {}

  async stream(command: StreamHttpDataCommand, res: Response): Promise<void> {
    if (this.gracefulShutdownService.isInShutdownMode()) {
      throw new ServiceUnavailableException('Server is shutting down');
    }

    const query = this.requestValidator.validate(command.rawQuery);
    const limit = query.limit;
    const ctx: AuthorizationContext = {
      userId: command.userId,
      projectId: command.projectId,
      roles: command.roles,
    };
    const accessor: BlendableSchemaAccessor = { userId: ctx.userId, roles: ctx.roles ?? [] };

    const dataMart = await this.loadAccessibleDataMart(command.dataMartId, ctx);

    await this.executeStream({
      dataMart,
      accessor,
      userId: ctx.userId,
      res,
      runId: randomUUID(),
      startedAt: this.systemTimeService.now(),
      initialMetadata: {
        format: HTTP_DATA_FORMAT,
        columns: [],
        filter: query.filter,
        sort: query.sort,
        aggregation: query.aggregation,
        dateTrunc: query.dateTrunc,
        uniqueCount: query.uniqueCount,
        havingGroupBy: query.havingGroupBy,
        limit,
      },
      includeTotalRowCount: query.includeTotalRowCount,
      buildPlan: async storedDataMart => {
        // A hidden top-level column the caller names is read like any other; the rest of the read
        // — the wildcard below, joined Data Marts, every other consumer of the Data Mart — still
        // sees it hidden. See `hiddenFieldsNamedBy`.
        const storedFields = storedDataMart.schema?.fields ?? [];
        const namedHiddenFields = hiddenFieldsNamedBy(storedFields, query);
        const schemaShowing = (showHiddenFields: readonly string[]) =>
          this.blendableSchemaService.computeBlendableSchema(
            storedDataMart.id,
            storedDataMart.projectId,
            accessor,
            {
              showHiddenFields,
              scope: collectReportScope({
                columnConfig:
                  query.columnSelector.mode === 'allBlendable' ? [] : query.columnSelector.explicit,
                filterConfig: query.filter,
                sortConfig: query.sort,
                aggregationConfig: query.aggregation,
                dateTruncConfig: query.dateTrunc,
                uniqueCountConfig: query.uniqueCount,
                havingGroupBy: query.havingGroupBy,
              }),
              wildcardColumns: query.columnSelector.mode === 'allBlendable',
            }
          );
        const namedSchema = await schemaShowing(namedHiddenFields);
        // A joined column may carry the same name as a hidden one of the Data Mart's own
        // (`orders__amount`). The blended SQL binds that name to the joined column, so showing
        // the own column would let validation accept a name the query reads from elsewhere. Such
        // a name stays bound to the joined column alone, exactly as before it was named.
        // `isSelectable` below keeps the own column out of `native`; the joined Data Marts do not
        // depend on which main fields are shown, so the column checks can read `namedSchema`.
        const joinedNames = new Set(namedSchema.blendedFields.map(field => field.name));
        const shownHiddenFields = namedHiddenFields.filter(name => !joinedNames.has(name));
        // The decision, Totals and the row count reuse this schema, so it must show exactly the
        // fields the plan shows.
        const blendableSchema =
          shownHiddenFields.length === namedHiddenFields.length
            ? namedSchema
            : await schemaShowing(shownHiddenFields);
        const currentDataMart = withHiddenFieldsShownOn(storedDataMart, shownHiddenFields);
        // Only what was shown by name becomes selectable. A shown RECORD stops hiding its subtree
        // in the schema above, but a field under it is still a nested hidden path, which no read
        // shows: it comes back inside the RECORD, not on its own.
        const shownNames = new Set(shownHiddenFields);
        const hiddenPaths = new Set(collectHiddenForReportingPaths(storedFields));
        const isSelectable = (name: string) => !hiddenPaths.has(name) || shownNames.has(name);
        const reportingColumns: ReportingColumns = {
          native: nativeColumnNames(namedSchema).filter(isSelectable),
          implicitAllNative: implicitAllNativeColumnNames(namedSchema).filter(
            name => !hiddenPaths.has(name)
          ),
          blended: visibleBlendedColumnNames(namedSchema),
          implicitAllBlended: implicitAllBlendedColumnNames(namedSchema),
          reportableSources: reportableSourcePaths(namedSchema),
        };
        const columns = this.columnResolver.resolve(query.columnSelector, reportingColumns);
        this.columnValidator.validate(
          {
            selectedColumns: columns,
            filter: query.filter,
            sort: query.sort,
            aggregation: query.aggregation,
            dateTrunc: query.dateTrunc,
            uniqueCount: query.uniqueCount,
            havingGroupBy: query.havingGroupBy,
          },
          reportingColumns
        );
        // After the check above, so an unknown column is reported as unknown.
        const ambiguous = columnsAmbiguousWithShownFields(
          columns,
          shownNames,
          query.aggregation ?? []
        );
        if (ambiguous.length > 0) {
          throw new InvalidQueryColumnsException(
            `Columns ${ambiguous.join(', ')} cannot be read in one request: their values cannot ` +
              'be told apart in the result. Leave one of them out.',
            { columns: ambiguous }
          );
        }

        const readPlan: ReportLikeReadPlan = {
          dataMart: currentDataMart,
          columnConfig: columns,
          filterConfig: query.filter,
          sortConfig: query.sort,
          aggregationConfig: query.aggregation,
          dateTruncConfig: query.dateTrunc,
          uniqueCountConfig: query.uniqueCount,
          havingGroupBy: query.havingGroupBy,
          limitConfig: limit ?? null,
          ...(shownHiddenFields.length > 0 ? { shownHiddenFields } : {}),
        };

        return { kind: 'data-mart', readPlan, columns, blendableSchema };
      },
    });
  }

  async streamReport(command: StreamHttpReportDataCommand, res: Response): Promise<void> {
    if (this.gracefulShutdownService.isInShutdownMode()) {
      throw new ServiceUnavailableException('Server is shutting down');
    }

    const { limit } = this.requestValidator.validateReportQuery(command.rawQuery);
    const ctx: AuthorizationContext = {
      userId: command.userId,
      projectId: command.projectId,
      roles: command.roles,
    };
    const accessor: BlendableSchemaAccessor = { userId: ctx.userId, roles: ctx.roles ?? [] };

    const report = await this.reportService.getByIdAndProjectId(
      command.reportId,
      command.projectId
    );
    const dataMart = await this.loadAccessibleDataMart(report.dataMart.id, ctx);

    // Reading a report over this endpoint stays a plain read, authorized by the Data Mart alone.
    // When the read IS the report's run it does what starting one does — stamps lastRunAt and
    // lastRunStatus, records a run against the destination, and charges the project for it — so
    // it has to clear the same bar: the destination's own USE, which is what turning
    // availableForUse off withdraws. Asserted before executeStream, so a refusal leaves no run
    // behind at all rather than a failed one nobody was allowed to start.
    const excelReportRun = asExcelReportRun(report);
    if (excelReportRun) {
      await this.reportAccessService.checkOperateAccessForReport(
        ctx.userId,
        ctx.roles ?? [],
        excelReportRun,
        ctx.projectId
      );
    }

    await this.executeStream({
      dataMart,
      accessor,
      userId: ctx.userId,
      res,
      runId: randomUUID(),
      startedAt: this.systemTimeService.now(),
      reportId: report.id,
      excelReportRun,
      initialMetadata: {
        format: HTTP_DATA_FORMAT,
        columns: report.columnConfig ?? [],
        filter: report.filterConfig ?? undefined,
        sort: report.sortConfig ?? undefined,
        aggregation: report.aggregationConfig ?? undefined,
        dateTrunc: report.dateTruncConfig ?? undefined,
        limit: limit ?? report.limitConfig ?? undefined,
        // Only a caller that places the rows itself can say where they went, so this is
        // recorded exactly as reported and never derived.
        runContext: command.runContext,
      },
      buildPlan: async currentDataMart => {
        // The report's `dataDestination` is deliberately NOT carried into the read plan. Joined-field
        // labels follow the surface that renders them, not the place the report also writes to: this
        // endpoint emits NDJSON, where a `Data Mart name Field name` prefix reads fine, so it keeps
        // the prefix even for a report whose destination is Google Sheets (which suffixes the name to
        // survive a narrow header cell). Forwarding the destination here would make two reports on
        // the same Data Mart, with identical column configs, return different `title`s over this
        // endpoint purely because one of them happens to write to a spreadsheet.
        const basePlan: ReportLikeReadPlan = {
          dataMart: currentDataMart,
          columnConfig: report.columnConfig ?? undefined,
          filterConfig: report.filterConfig ?? undefined,
          sortConfig: report.sortConfig ?? undefined,
          aggregationConfig: report.aggregationConfig ?? undefined,
          dateTruncConfig: report.dateTruncConfig ?? undefined,
          uniqueCountConfig: report.uniqueCountConfig ?? undefined,
          autoAggregationOptOut: report.autoAggregationOptOut ?? undefined,
          limitConfig: limit ?? report.limitConfig ?? null,
        };

        // Collapsed exactly when this read IS the report's run — the same `excelReportRun` that
        // decides whether the read stamps `lastRunAt`, records a run and bills it. A read billed
        // as a run is a read that delivers, and a delivery collapses; deriving it twice would let
        // the two drift. A push destination reads raw here: an HTTP Data caller asking for a
        // Sheets report is a third party, and its contract stays every underlying row.
        const joinedMetrics = excelReportRun
          ? await this.blendedReportDataService.joinedMetricNamesFor(basePlan, accessor)
          : undefined;
        const collapsed = joinedMetrics
          ? applyAutoCollapse(basePlan, joinedMetrics.names)
          : undefined;

        return {
          kind: 'report',
          readPlan: collapsed?.report ?? basePlan,
          reportId: report.id,
          savedColumns: report.columnConfig ?? [],
          autoApplied: collapsed && autoAppliedOutputConfig(collapsed.plan),
          blendableSchema: joinedMetrics?.blendableSchema,
        };
      },
    });
  }

  private async executeStream(params: {
    dataMart: DataMart;
    accessor: BlendableSchemaAccessor;
    userId: string;
    res: Response;
    runId: string;
    startedAt: Date;
    initialMetadata: HttpDataRunMetadata;
    reportId?: string;
    /** See asExcelReportRun. Execution failures belong to this run even before planning. */
    excelReportRun?: Report;
    includeTotalRowCount?: boolean;
    buildPlan: (dataMart: DataMart) => Promise<ExecuteStreamPlan>;
  }): Promise<void> {
    const {
      dataMart,
      accessor,
      userId,
      res,
      runId,
      startedAt,
      initialMetadata,
      buildPlan,
      excelReportRun,
      includeTotalRowCount,
    } = params;
    // One memo for the decision, the read, its recorded SQL and the count: each table reference
    // resolves once.
    const tableReferences: TableReferenceMemo = new Map();

    let reader: DataStorageReportReader | null = null;
    let baseMetadata = initialMetadata;
    // Outside the try for the same reason as `baseMetadata`: a read that fails after the plan was
    // built still has to record what it was going to deliver, and a read that fails before it has
    // nothing to say here.
    let autoApplied: AutoAppliedOutputConfig | undefined;
    let reportId = params.reportId;
    let schemaActualizationInProgress = false;

    try {
      await this.projectBillingService.verifyCanPerformOperations(
        dataMart.projectId,
        excelReportRun ? RunKind.EXCEL_REPORT_RUN : RunKind.HTTP_DATA_RUN
      );

      schemaActualizationInProgress = true;
      await this.dataMartService.actualizeSchemaInEntityIfExpired(
        dataMart,
        HTTP_DATA_SCHEMA_EXPIRES_AFTER_MS
      );
      schemaActualizationInProgress = false;

      const plan = await buildPlan(dataMart);
      const { readPlan } = plan;
      const planContext = deriveStreamPlanContext(plan);
      const { metadataColumns, projectsByResolvedHeaders, degradesStaleSort, blendableSchema } =
        planContext;
      autoApplied = planContext.autoApplied;
      reportId = planContext.reportId ?? reportId;

      baseMetadata = {
        format: HTTP_DATA_FORMAT,
        columns: metadataColumns,
        filter: readPlan.filterConfig ?? undefined,
        sort: readPlan.sortConfig ?? undefined,
        aggregation: readPlan.aggregationConfig ?? undefined,
        dateTrunc: readPlan.dateTruncConfig ?? undefined,
        havingGroupBy: readPlan.havingGroupBy,
        limit: readPlan.limitConfig ?? undefined,
        // Carried over rather than re-derived: every other field here is restated from the
        // plan, which is why replacing the object wholesale is safe for them. This one comes
        // from the caller and exists nowhere else, so it has to be carried across explicitly.
        runContext: baseMetadata.runContext,
        // Also the caller's, and only an ad-hoc read sets it: there every requested source is
        // rendered or the read is refused. A stored report's sources can be dropped at run time,
        // so journalling its config would claim a count the rows never had.
        uniqueCount: baseMetadata.uniqueCount,
      };

      const decision = await this.blendedReportDataService.resolveBlendingDecision(
        readPlan,
        accessor,
        blendableSchema,
        tableReferences,
        // See StreamPlanContext.degradesStaleSort: on for a stored report's read only. The ad-hoc
        // read named its Unique Count sources itself, so an unusable one is its own mistake (400),
        // not a column to drop silently.
        degradesStaleSort
          ? { degradeStaleSort: true }
          : { rejectUnavailableUniqueCountSources: true }
      );
      // The run record must describe the sort the query APPLIED: a degraded decision carries the
      // stored rules minus the ones it dropped, and journalling the stored list beside the
      // executed SQL would claim an order the rows never had.
      if (decision.sort !== undefined) {
        baseMetadata = { ...baseMetadata, sort: decision.sort ?? undefined };
      }

      if (decision.needsBlending && !decision.blendedSql) {
        throw new InternalServerErrorException('Blended SQL was not produced for this Data Mart');
      }

      // Data Last Updated rides along with the stream (meeting decision: measure when data is
      // delivered anyway). Never rejects and self-caps at its soft timeout, so it cannot fail
      // the stream — worst case it delays the first byte by up to that cap.
      const dataLastUpdatedPromise = decision.needsBlending
        ? this.sourceDataLastUpdatedService.resolveForSql({
            storage: dataMart.storage,
            sql: decision.blendedSql ?? '',
            params: decision.params,
          })
        : this.sourceDataLastUpdatedService.resolveForDefinition({ dataMart });

      let sqlOverride: string | undefined = decision.blendedSql;
      let sqlOverrideParams = decision.params;
      let calculatedFields: CalculatedFieldPlan[] | undefined = decision.calculatedFields;
      if (!decision.needsBlending && hasOutputControls(readPlan)) {
        const composed = await this.reportSqlComposerService.compose(
          readPlan,
          accessor,
          decision,
          undefined,
          tableReferences
        );
        sqlOverride = composed.sql;
        sqlOverrideParams = composed.params;
        calculatedFields = composed.calculatedFields;
      }
      const columnFilter = columnFilterWithoutCalculatedFields(
        decision.columnFilter,
        calculatedFields
      );

      // Without an override, this SQL is only for the record: the reader does not run it.
      const executionSqlQuery = sqlOverride
        ? this.tryInlineExecutedSql(dataMart, sqlOverride, sqlOverrideParams)
        : await this.tryComposeExecutedSql(readPlan, accessor, decision, tableReferences);

      if (executionSqlQuery) {
        baseMetadata.executionSqlQuery = executionSqlQuery;
      }

      await this.recordRunningRun(
        dataMart,
        userId,
        runId,
        startedAt,
        { ...baseMetadata },
        reportId,
        excelReportRun,
        autoApplied
      );

      if (res.destroyed) {
        throw new StreamCancelledError('Client disconnected before stream completion');
      }

      reader = await this.readerResolver.resolve(dataMart.storage.type);
      const description = await reader.prepareReportData(readPlan, {
        sqlOverride,
        sqlOverrideParams,
        columnFilter,
        blendedDataHeaders: decision.blendedDataHeaders,
        aggregationConfig: decision.aggregations ?? readPlan.aggregationConfig ?? undefined,
        uniqueCount: hasMainUniqueCount(readPlan.uniqueCountConfig),
        primaryKeyColumns: decision.primaryKeyColumns,
        uniqueCountSources: decision.uniqueCountSources,
        calculatedFields,
      });

      if (res.destroyed) {
        throw new StreamCancelledError('Client disconnected before stream completion');
      }

      // Grand totals are a SEPARATE DWH query bridged to the client via x-owox-run-id. Computed
      // BEFORE streamRows: NDJSON headers cannot change once the first chunk is flushed. BEST-EFFORT.
      // The count runs with the totals, so the two waits do not add up before the first byte.
      const [{ totals, totalsError }, count] = await Promise.all([
        this.computeTotalsBestEffort(
          readPlan,
          accessor,
          dataMart,
          tableReferences,
          blendableSchema
        ),
        includeTotalRowCount
          ? this.computeRowCountBestEffort(
              readPlan,
              accessor,
              dataMart,
              tableReferences,
              res,
              blendableSchema
            )
          : undefined,
      ]);
      // In the base metadata, so a read that fails later keeps the totals the client saw.
      baseMetadata = {
        ...baseMetadata,
        ...(totals ? { totals } : {}),
        ...(totalsError ? { totalsError } : {}),
        ...count,
      };
      const totalRowCount = count?.totalRowCount;

      if (res.destroyed) {
        throw new StreamCancelledError('Client disconnected before stream completion');
      }

      // Journalled into the run metadata regardless of outcome; persisted as the Data Mart's
      // last-known value only when the stream reads exactly this Data Mart's own sources (a
      // blended stream spans several Data Marts and would overstate this one).
      const dataLastUpdated = await dataLastUpdatedPromise;
      baseMetadata.dataLastUpdated = dataLastUpdated;
      if (!decision.needsBlending && dataLastUpdated.dataLastUpdatedAt !== null) {
        try {
          await this.dataMartService.updateDataLastUpdated(
            dataMart.id,
            dataMart.projectId,
            dataLastUpdated
          );
        } catch (persistError) {
          this.logger.warn(
            `Failed to persist data last updated for data mart ${dataMart.id}: ${
              persistError instanceof Error ? persistError.message : String(persistError)
            }`
          );
        }
      }

      // Before the headers go out, so a client with the run id finds the totals.
      await this.recordRunningRun(
        dataMart,
        userId,
        runId,
        startedAt,
        { ...baseMetadata },
        reportId,
        excelReportRun,
        autoApplied
      );

      // Aggregated reports rename headers to "<column> | <FN>", so project by
      // the resolved header names. A report always projects by resolved headers — correct for both
      // an explicit columnConfig and a null (all-columns) config.
      //
      // A selected calculated field is the same class of case: it IS an aggregate
      // even when `aggregationConfig` itself is empty, so `aggregated` alone is a separate axis
      // from `hasOutputControls`'s own calculated-metric flip above — that one governs
      // header SYNTHESIS, this one governs which column NAMES `streamRows` looks each row value
      // up by. Missing it does not error: `buildFieldIndexMap` looks a name up in `dataHeaders`
      // by NAME, so a name absent from `dataHeaders` resolves to index -1 and streams as a
      // silent `null` — the metric's own name and any header this composition renamed alike.
      // A Unique Count is the same case again: its `Unique Count` / `<alias>__unique_count` column
      // is in `dataHeaders` only, never among the requested names.
      const aggregated =
        isMetricsOnlyProjection(readPlan.aggregationConfig, readPlan.uniqueCountConfig) ||
        (calculatedFields?.length ?? 0) > 0;
      const outputColumns =
        projectsByResolvedHeaders || aggregated
          ? description.dataHeaders.map(header => header.name)
          : metadataColumns;

      const { rowCount, bytesWritten } = await this.streamRows(
        res,
        reader,
        description.dataHeaders,
        outputColumns,
        runId,
        totalRowCount
      );

      // F2: an all-columns report has no explicit columnConfig, so the plan's metadata columns are
      // empty; fall back to the resolved header names now that they're known. The data-mart path
      // records the columns it was asked for — `[]` for a metrics-only Unique Count read, whose
      // output column is in `dataDescription` and whose request is in `uniqueCount`.
      const runColumns =
        projectsByResolvedHeaders && metadataColumns.length === 0
          ? description.dataHeaders.map(h => h.name)
          : metadataColumns;

      await this.recordSuccessfulRun(
        dataMart,
        userId,
        runId,
        startedAt,
        {
          ...baseMetadata,
          columns: runColumns,
          dataDescription: this.toMetadataDataDescription(description.dataHeaders),
          rowCount,
          bytesWritten,
          completed: true,
        },
        reportId,
        excelReportRun,
        autoApplied
      );

      res.end();
    } catch (error) {
      // Only caller-supplied query validation skips history; saved configuration and storage
      // failures retain their run and normal error mapping, even when they also return 400.
      if (
        params.reportId === undefined &&
        !res.headersSent &&
        !schemaActualizationInProgress &&
        reader === null &&
        (error instanceof InvalidQueryColumnsException ||
          error instanceof InvalidOutputControlsException)
      ) {
        this.logger.log('Rejected data request', {
          dataMartId: dataMart.id,
          projectId: dataMart.projectId,
          reason: error.constructor.name,
        });
        throw error;
      }

      const mappedError = await this.toClientFacingReadError(
        error,
        reader,
        dataMart,
        res,
        schemaActualizationInProgress
      );
      await this.recordFailedRun(
        dataMart,
        userId,
        runId,
        startedAt,
        { ...baseMetadata, completed: false },
        mappedError,
        toStreamFailureOutcome(error),
        reportId,
        excelReportRun,
        autoApplied
      );
      this.handleStreamFailure(res, mappedError);
    } finally {
      if (reader) await this.safelyFinalizeReader(reader);
    }
  }

  private tryInlineExecutedSql(
    dataMart: DataMart,
    sqlOverride: string,
    sqlOverrideParams: SqlParameter[] | undefined
  ): string | undefined {
    try {
      return this.reportSqlComposerService.inlineStaticSql(
        dataMart.storage.type,
        sqlOverride,
        sqlOverrideParams
      );
    } catch (err) {
      this.logger.warn(
        `Failed to inline executed SQL for HTTP Data run: ${err instanceof Error ? err.message : String(err)}`
      );
      return undefined;
    }
  }

  private async tryComposeExecutedSql(
    readPlan: ReportLikeReadPlan,
    accessor: BlendableSchemaAccessor,
    decision: BlendingDecision,
    tableReferences: TableReferenceMemo
  ): Promise<string | undefined> {
    try {
      return (
        await this.reportSqlComposerService.composeStatic(
          readPlan,
          accessor,
          decision,
          undefined,
          tableReferences
        )
      ).sql;
    } catch (err) {
      this.logger.warn(`Failed to compose SQL for HTTP Data run: ${castError(err).message}`);
      return undefined;
    }
  }

  private async toClientFacingReadError(
    error: unknown,
    reader: DataStorageReportReader | null,
    dataMart: DataMart,
    res: Response,
    forceStorageReadError: boolean
  ): Promise<unknown> {
    if (res.headersSent || error instanceof StreamCancelledError) {
      return error;
    }

    const mapper = await this.errorMapperResolver.resolve(dataMart.storage.type);
    return mapper.toStorageReadError(error, { force: forceStorageReadError || reader !== null });
  }

  /**
   * Totals never cost the run its rows, so a failure degrades to none — but it is RECORDED, not
   * swallowed: an absent totals block is otherwise indistinguishable from a report that has no
   * eligible metric, and the run record is the only place anyone can look afterwards. Logged at
   * error level for the same reason — a whole class of reports losing their totals must be
   * visible in production, not inferred from a missing field.
   */
  private async computeTotalsBestEffort(
    readPlan: ReportLikeReadPlan,
    accessor: BlendableSchemaAccessor,
    dataMart: DataMart,
    tableReferences: TableReferenceMemo,
    blendableSchema: BlendableSchemaDto | undefined
  ): Promise<{ totals: ReportTotals | null; totalsError?: string }> {
    try {
      return {
        totals: await this.reportTotalsService.computeTotals(
          readPlan,
          accessor,
          dataMart.storage.type,
          undefined,
          undefined,
          tableReferences,
          blendableSchema
        ),
      };
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to compute totals for Data Mart ${dataMart.id}: ${reason}`);
      return { totals: null, totalsError: reason };
    }
  }

  /**
   * The count never costs the run its rows. A failure or a slow count degrades to no header, and
   * the run record keeps the reason. The wait is capped here, so the cap holds for any storage.
   */
  private async computeRowCountBestEffort(
    readPlan: ReportLikeReadPlan,
    accessor: BlendableSchemaAccessor,
    dataMart: DataMart,
    tableReferences: TableReferenceMemo,
    res: Response,
    blendableSchema: BlendableSchemaDto | undefined
  ): Promise<{ totalRowCount?: number; totalRowCountError?: string }> {
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    let onClose: (() => void) | undefined;
    try {
      const count = this.reportTotalsService.computeRowCount(
        readPlan,
        accessor,
        dataMart.storage.type,
        HTTP_DATA_TOTAL_ROW_COUNT_TIMEOUT_MS,
        controller.signal,
        tableReferences,
        blendableSchema
      );
      // A guard only: Promise.race already handles a late rejection.
      count.catch(() => undefined);
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const error = new Error(
            `The total row count did not finish in ${String(HTTP_DATA_TOTAL_ROW_COUNT_TIMEOUT_MS)} ms`
          );
          controller.abort(error);
          reject(error);
        }, HTTP_DATA_TOTAL_ROW_COUNT_TIMEOUT_MS);
      });
      // A client that leaves must not keep the count query running.
      const left = new Promise<never>((_, reject) => {
        onClose = () => {
          const error = new Error('The client disconnected during the total row count');
          controller.abort(error);
          reject(error);
        };
        res.once('close', onClose);
        // The client can already be gone when the count starts.
        if (res.destroyed) onClose();
      });
      return { totalRowCount: await Promise.race([count, timeout, left]) };
    } catch (err) {
      const reason = castError(err).message;
      this.logger.warn(`Failed to count the rows for Data Mart ${dataMart.id}: ${reason}`);
      return { totalRowCountError: reason };
    } finally {
      clearTimeout(timer);
      if (onClose) res.off('close', onClose);
    }
  }

  // A failed write must not fail the read: the terminal write saves the same run id again.
  private async recordRunningRun(
    dataMart: DataMart,
    createdById: string,
    runId: string,
    startedAt: Date,
    metadata: HttpDataRunMetadata,
    reportId?: string,
    excelReportRun?: Report,
    autoApplied?: AutoAppliedOutputConfig
  ): Promise<void> {
    try {
      await this.dataMartRunService.recordHttpDataRun({
        runId,
        dataMart,
        createdById,
        startedAt,
        status: DataMartRunStatus.RUNNING,
        metadata,
        reportId,
        type: excelReportRun ? DataMartRunType.EXCEL : DataMartRunType.HTTP_DATA,
        report: excelReportRun,
        autoApplied,
      });
    } catch (err) {
      this.logger.warn(
        `Failed to persist RUNNING HTTP Data run ${runId}: ${castError(err).message}`
      );
    }
  }

  private async recordSuccessfulRun(
    dataMart: DataMart,
    createdById: string,
    runId: string,
    startedAt: Date,
    metadata: HttpDataRunMetadata,
    reportId?: string,
    excelReportRun?: Report,
    autoApplied?: AutoAppliedOutputConfig
  ): Promise<void> {
    if (excelReportRun) {
      await this.updateReportRunStatus(excelReportRun.id, ReportRunStatus.SUCCESS);
    }

    try {
      await this.dataMartRunService.recordHttpDataRun({
        runId,
        dataMart,
        createdById,
        startedAt,
        status: DataMartRunStatus.SUCCESS,
        metadata,
        reportId,
        type: excelReportRun ? DataMartRunType.EXCEL : DataMartRunType.HTTP_DATA,
        // Only when the read is the report's own run: a plain HTTP read of a report leaves the
        // real run's snapshot alone rather than adding a second, competing one.
        report: excelReportRun,
        autoApplied,
      });
    } catch (err) {
      this.logger.error(
        `Failed to persist SUCCESS HTTP Data run ${runId}: ${err instanceof Error ? err.message : String(err)}`
      );
      return;
    }

    // One unit per run, never two: an Excel report read is charged as an Excel report run, not
    // additionally as a generic HTTP read. Reading some other report over this endpoint stays a
    // plain HTTP read — the run that delivers its data is the server writing to its destination.
    try {
      if (excelReportRun) {
        await this.projectBillingService.registerExcelReportRunConsumption(excelReportRun, runId);
      } else {
        await this.projectBillingService.registerHttpDataRunConsumption(dataMart, runId);
      }
    } catch (err) {
      this.logger.warn(
        `Failed to register run consumption ${runId}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  private async recordFailedRun(
    dataMart: DataMart,
    createdById: string,
    runId: string,
    startedAt: Date,
    metadata: HttpDataRunMetadata,
    error: unknown,
    outcome: ReturnType<typeof toStreamFailureOutcome>,
    reportId?: string,
    excelReportRun?: Report,
    autoApplied?: AutoAppliedOutputConfig
  ): Promise<void> {
    const message = this.clientFacingErrorMessage(error);

    if (excelReportRun) {
      // A cancellation carries no error text, the same way a cancelled server-side run leaves
      // none: nothing went wrong, the reader simply stopped asking.
      const cancelled = outcome.reportStatus === ReportRunStatus.CANCELLED;
      await this.updateReportRunStatus(
        excelReportRun.id,
        outcome.reportStatus,
        cancelled ? undefined : message
      );
    }

    try {
      await this.dataMartRunService.recordHttpDataRun({
        runId,
        dataMart,
        createdById,
        startedAt,
        status: outcome.runStatus,
        metadata,
        errors: [message],
        reportId,
        type: excelReportRun ? DataMartRunType.EXCEL : DataMartRunType.HTTP_DATA,
        report: excelReportRun,
        autoApplied,
      });
    } catch (err) {
      this.logger.warn(
        `Failed to persist ${outcome.runStatus} HTTP Data run ${runId}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  /**
   * Mirrors what a server-side run leaves on the report: when the pull is the run, the report
   * has to carry its outcome, or the Excel add-in and the web UI would disagree about whether
   * it ever ran. Failing to record it must not fail the stream — the rows already went out.
   */
  private async updateReportRunStatus(
    reportId: string,
    status: ReportRunStatus,
    error?: string
  ): Promise<void> {
    try {
      await this.reportService.updateRunStatus(reportId, status, error);
    } catch (err) {
      this.logger.warn(
        `Failed to record run status on report ${reportId}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  private clientFacingErrorMessage(error: unknown): string {
    if (error instanceof HttpException) {
      const response = error.getResponse();
      if (typeof response === 'string') return response;
      if (typeof response === 'object' && response !== null && !Array.isArray(response)) {
        const message = (response as { message?: unknown }).message;
        if (typeof message === 'string' && message.length > 0) return message;
      }
    }

    return error instanceof Error ? error.message : String(error);
  }

  private toMetadataDataDescription(
    dataHeaders: ReportDataHeader[]
  ): HttpDataRunMetadata['dataDescription'] {
    return {
      dataHeaders: dataHeaders.map(header => ({
        name: header.name,
        title: header.alias,
        description: header.description,
        type: header.storageFieldType,
      })),
    };
  }

  private async loadAccessibleDataMart(
    dataMartId: string,
    ctx: AuthorizationContext
  ): Promise<DataMart> {
    const dataMart = await this.dataMartService.getByIdAndProjectId(dataMartId, ctx.projectId);

    if (dataMart.status !== DataMartStatus.PUBLISHED) {
      throw new NotFoundException(`Data Mart ${dataMartId} not found`);
    }

    const allowed = await this.accessDecisionService.canAccess(
      ctx.userId,
      ctx.roles ?? [],
      EntityType.DATA_MART,
      dataMart.id,
      Action.USE,
      ctx.projectId
    );
    if (!allowed) {
      throw new ForbiddenException(`Access to Data Mart ${dataMartId} is not allowed`);
    }

    return dataMart;
  }

  private async streamRows(
    res: Response,
    reader: DataStorageReportReader,
    dataHeaders: ReportDataHeader[],
    requestedColumns: string[],
    runId: string,
    totalRowCount?: number
  ): Promise<{ rowCount: number; bytesWritten: number }> {
    const fieldIndexMap = this.buildFieldIndexMap(dataHeaders, requestedColumns);
    const abortController = new AbortController();
    const onClose = () =>
      abortController.abort(
        new StreamCancelledError('Client disconnected before stream completion')
      );
    const onError = (error: unknown) =>
      abortController.abort(
        error instanceof Error ? error : new StreamCancelledError('Response stream error')
      );
    res.once('close', onClose);
    res.once('error', onError);
    // The socket can close during the warehouse query, before the close listener exists.
    if (res.destroyed) onClose();

    try {
      let rowCount = 0;
      let bytesWritten = 0;
      let headersSent = false;
      let nextBatchId: string | undefined | null = undefined;

      do {
        this.throwIfAborted(abortController.signal);
        if (this.gracefulShutdownService.isInShutdownMode()) {
          throw new StreamCancelledError('Server entered shutdown mode during stream');
        }
        const batch = await this.readBatchOrAbort(reader, nextBatchId, abortController.signal);

        if (!headersSent) {
          this.streamWriter.initHeaders(res, { runId, totalRowCount });
          headersSent = true;
        }

        for (const row of batch.dataRows) {
          this.throwIfAborted(abortController.signal);

          const obj: Record<string, unknown> = {};
          for (let i = 0; i < requestedColumns.length; i++) {
            const idx = fieldIndexMap[i];
            obj[requestedColumns[i]] = idx === -1 ? null : row[idx];
          }

          const chunk = this.streamWriter.serializeRow(obj);
          await this.streamWriter.writeChunk(res, chunk, abortController.signal);
          bytesWritten += chunk.length;
          rowCount += 1;
        }

        nextBatchId = batch.nextDataBatchId;
      } while (nextBatchId);

      return { rowCount, bytesWritten };
    } finally {
      res.off('close', onClose);
      res.off('error', onError);
    }
  }

  private abortReason(signal: AbortSignal): Error {
    return signal.reason instanceof Error ? signal.reason : new Error('Stream aborted');
  }

  private throwIfAborted(signal: AbortSignal): void {
    if (signal.aborted) {
      throw this.abortReason(signal);
    }
  }

  private async readBatchOrAbort(
    reader: DataStorageReportReader,
    nextBatchId: string | undefined | null,
    signal: AbortSignal
  ): ReturnType<DataStorageReportReader['readReportDataBatch']> {
    if (signal.aborted) {
      throw this.abortReason(signal);
    }

    const readPromise = reader.readReportDataBatch(nextBatchId ?? undefined, STREAM_BATCH_SIZE);
    readPromise.catch(() => undefined);

    let onAbort!: () => void;
    const abortPromise = new Promise<never>((_, reject) => {
      onAbort = () => reject(this.abortReason(signal));
      signal.addEventListener('abort', onAbort, { once: true });
    });
    abortPromise.catch(() => undefined);

    try {
      return await Promise.race([readPromise, abortPromise]);
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  private buildFieldIndexMap(
    dataHeaders: ReportDataHeader[],
    requestedColumns: string[]
  ): number[] {
    const headerIndex = new Map<string, number>();
    dataHeaders.forEach((header, index) => headerIndex.set(header.name, index));
    return requestedColumns.map(column => headerIndex.get(column) ?? -1);
  }

  private handleStreamFailure(res: Response, error: unknown): void {
    // Nobody reads an error response on a closed socket.
    if (error instanceof StreamCancelledError && res.destroyed) {
      this.logger.warn(`HTTP Data stream stopped: ${error.message}`);
      return;
    }

    if (!res.headersSent) {
      throw error;
    }

    const message = error instanceof Error ? error.message : String(error);
    this.logger.warn(`HTTP Data stream failed after headers sent: ${message}`);
    if (!res.closed) {
      res.destroy(error instanceof Error ? error : new Error(message));
    }
  }

  private async safelyFinalizeReader(reader: DataStorageReportReader): Promise<void> {
    try {
      await reader.finalize();
    } catch (err) {
      this.logger.warn(
        `Reader finalize failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }
}
