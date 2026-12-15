import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, LessThan, MoreThan, Repository } from 'typeorm';
import { castError } from '@owox/internal-helpers';
import { OwoxEventDispatcher } from '../../common/event-dispatcher/owox-event-dispatcher';
import { SystemTimeService } from '../../common/scheduler/services/system-time.service';

import { RunType } from '../../common/scheduler/shared/types';
import { AiAssistantSession } from '../entities/ai-assistant-session.entity';
import { DataMartRun } from '../entities/data-mart-run.entity';
import { DataMart } from '../entities/data-mart.entity';
import { Insight } from '../entities/insight.entity';
import { InsightTemplate } from '../entities/insight-template.entity';
import { Report } from '../entities/report.entity';
import { hasOutputControls } from '../dto/domain/report-like-read-plan';
import type { AutoAppliedOutputConfig } from './auto-collapse.resolver';
import { DataMartRunStatus } from '../enums/data-mart-run-status.enum';
import { DataMartRunType, HTTP_DATA_RUN_SHAPE_TYPES } from '../enums/data-mart-run-type.enum';
import { RoleScope } from '../enums/role-scope.enum';
import { ReportRunCompletedSuccessfullyEvent } from '../events/report-run-completed-successfully.event';
import { McpQueryCompletedSuccessfullyEvent } from '../events/mcp-query-completed-successfully.event';
import { HttpDataRunMetadata } from '../dto/schemas/http-data-run-metadata.schema';
import {
  McpQueryRunMetadata,
  McpQueryRunMetadataSchema,
} from '../dto/schemas/mcp-query-run-metadata.schema';
import { applyDataMartVisibilityFilter } from '../utils/apply-data-mart-visibility-filter';
import { toReportRunType } from '../utils/report-run-type';
import {
  HTTP_DATA_PARAMS_KEY,
  HTTP_DATA_RUN_INTERRUPTED_MESSAGE,
} from './http-data/http-data.constants';

import { cancellableDataMartRunStatuses } from '../utils/data-mart-run-cancellation';

export const MCP_QUERY_PARAMS_KEY = 'mcpQuery';

/**
 * Context for creating a new report run.
 */
export interface ReportRunContext {
  createdById: string;
  runType: RunType;
}

/**
 * Context for finalizing a report run.
 */
export interface ReportRunFinishContext {
  status: DataMartRunStatus.SUCCESS | DataMartRunStatus.FAILED | DataMartRunStatus.CANCELLED;
  logs?: string[];
  errors?: string[];
}

/**
 * Context for finalizing an insight run.
 */
export interface InsightRunFinishContext {
  status: DataMartRunStatus.SUCCESS | DataMartRunStatus.FAILED | DataMartRunStatus.CANCELLED;
  logs?: string[];
  errors?: string[];
}

/**
 * Context for finalizing an insight template run.
 */
export interface InsightTemplateRunFinishContext {
  status: DataMartRunStatus.SUCCESS | DataMartRunStatus.FAILED | DataMartRunStatus.CANCELLED;
  logs?: string[];
  errors?: string[];
}

/**
 * Context for finalizing an AI_ASSISTANT run.
 */
export interface AiSourceRunFinishContext {
  status: DataMartRunStatus.SUCCESS | DataMartRunStatus.FAILED | DataMartRunStatus.CANCELLED;
  logs?: string[];
  errors?: string[];
}

export interface AiSourceRunContext {
  createdById: string;
  runType: RunType;
  turnId?: string | null;
}

// The stream writes the same row at the start, after the totals and at the end.
export interface HttpDataRunRecord {
  runId: string;
  dataMart: DataMart;
  createdById: string;
  startedAt: Date;
  status:
    | DataMartRunStatus.RUNNING
    | DataMartRunStatus.SUCCESS
    | DataMartRunStatus.FAILED
    | DataMartRunStatus.RESTRICTED;
  metadata: HttpDataRunMetadata;
  errors?: string[];
  reportId?: string;
  /**
   * Defaults to HTTP_DATA. A report read by its own destination is that destination's run —
   * recording it as a generic HTTP read would hide, in run history, which product actually
   * pulled the data.
   */
  type?: DataMartRunType;
  /**
   * Set when this read IS the report's run. Run history takes the title and the destination
   * from the snapshot built here; without it such a run appears with no name at all.
   */
  report?: Report;
  /**
   * What the report's automatic collapse contributed, when this read performed one. The snapshot
   * below is built from the STORED report, whose `aggregationConfig` is empty — that being the
   * precondition for collapsing — so without this a run that grouped its rows says it did not.
   */
  autoApplied?: AutoAppliedOutputConfig;
}

// Terminal-only MCP_QUERY run: written once at the end (success, failure, or client-abort), no
// RUNNING phase. CANCELLED is recorded when the request's AbortSignal fires mid-query.
export interface McpQueryRunRecord {
  runId: string;
  dataMart: DataMart;
  createdById: string;
  startedAt: Date;
  status:
    | DataMartRunStatus.SUCCESS
    | DataMartRunStatus.FAILED
    | DataMartRunStatus.CANCELLED
    | DataMartRunStatus.RESTRICTED;
  metadata: McpQueryRunMetadata;
  errors?: string[];
}

export interface ListVisibleProjectRunsOptions {
  projectId: string;
  userId: string;
  roles: string[];
  roleScope: RoleScope;
  limit?: number;
  offset?: number;
}

/**
 * Service managing the underlying DataMartRun entity lifecycle.
 *
 * Responsibilities:
 * - Creates DataMartRun entities from Report configuration
 * - Manages status transitions: PENDING → RUNNING → SUCCESS/FAILED/CANCELLED
 * - Persists execution logs and errors
 * - Captures report and data mart definition snapshots
 *
 * DataMartRun lifecycle:
 * 1. Created in PENDING or RUNNING state (depending on use case)
 * 2. Marked as RUNNING when execution begins
 * 3. Finished with final status (SUCCESS/FAILED/CANCELLED)
 *
 * State flow:
 * - Standard runs: PENDING → RUNNING → SUCCESS/FAILED/CANCELLED
 * - Looker Studio runs: RUNNING → SUCCESS/FAILED
 *
 * @see DataMartRun - The entity managed by this service
 */
@Injectable()
export class DataMartRunService {
  private readonly logger = new Logger(DataMartRunService.name);

  constructor(
    @InjectRepository(DataMartRun)
    private readonly dataMartRunRepository: Repository<DataMartRun>,
    private readonly systemClock: SystemTimeService,
    private readonly eventDispatcher: OwoxEventDispatcher
  ) {}

  /**
   * Lists runs by Data Mart id with pagination.
   */
  public async listByDataMartId(
    dataMartId: string,
    limit: number = 20,
    offset: number = 0
  ): Promise<DataMartRun[]> {
    return this.dataMartRunRepository.find({
      where: { dataMartId },
      order: { createdAt: 'DESC' },
      take: limit,
      skip: offset,
    });
  }

  /**
   * Lists project runs for Data Marts visible to the current user.
   */
  public async listVisibleByProject(
    options: ListVisibleProjectRunsOptions
  ): Promise<DataMartRun[]> {
    const pageQb = this.dataMartRunRepository
      .createQueryBuilder('run')
      .innerJoin('run.dataMart', 'dataMart')
      .where('dataMart.projectId = :projectId', { projectId: options.projectId })
      .andWhere('dataMart.deletedAt IS NULL');

    applyDataMartVisibilityFilter(pageQb, {
      dataMartAlias: 'dataMart',
      projectId: options.projectId,
      userId: options.userId,
      roles: options.roles,
      roleScope: options.roleScope,
    });

    // Keep pagination sorting narrow. TypeORM's take/skip with a joined entity otherwise
    // performs a second, wide ORDER BY over all JSON run and Data Mart columns.
    const page = await pageQb
      .select('run.id', 'id')
      .orderBy('run.createdAt', 'DESC')
      .addOrderBy('run.id', 'DESC')
      .limit(options.limit ?? 20)
      .offset(options.offset ?? 0)
      .getRawMany<{ id: string }>();

    const runIds = page.map(({ id }) => id);
    if (runIds.length === 0) {
      return [];
    }

    const runs = await this.dataMartRunRepository
      .createQueryBuilder('run')
      .innerJoin('run.dataMart', 'dataMart')
      .select(['run', 'dataMart.id', 'dataMart.title'])
      .where('run.id IN (:...runIds)', { runIds })
      .getMany();

    const runsById = new Map(runs.map(run => [run.id, run]));
    return runIds.flatMap(id => {
      const run = runsById.get(id);
      return run ? [run] : [];
    });
  }

  /**
   * Retrieves the latest runs for each specified data mart and run type.
   * Optimizes performance by using an INNER JOIN with a subquery on MAX(createdAt)
   * avoiding window functions and N+1 queries.
   */
  public async getLatestRunsByTypeForDataMarts(
    dataMartIds: string[],
    projectId: string,
    daysAgo: number = 30
  ): Promise<DataMartRun[]> {
    if (!dataMartIds.length) {
      return [];
    }

    const fromDate = this.systemClock.now();
    fromDate.setDate(fromDate.getDate() - daysAgo);

    return this.dataMartRunRepository
      .createQueryBuilder('run')
      .innerJoin(
        qb =>
          qb
            .select('r.dataMartId', 'dataMartId')
            .addSelect('r.type', 'type')
            .addSelect('MAX(r.createdAt)', 'maxCreatedAt')
            .from(DataMartRun, 'r')
            .where('r.dataMartId IN (:...ids)')
            .andWhere('r.createdAt >= :fromDate')
            // An API read that still streams changes no data: health keeps the last finished read.
            .andWhere('(r.status != :running OR r.type NOT IN (:...readTypes))')
            .groupBy('r.dataMartId, r.type'),
        'latest',
        'run.dataMartId = latest.dataMartId AND run.type = latest.type AND run.createdAt = latest.maxCreatedAt'
      )
      .innerJoin(DataMart, 'dm', 'dm.id = run.dataMartId')
      .where('run.dataMartId IN (:...ids)', { ids: dataMartIds })
      .andWhere('run.createdAt >= :fromDate', { fromDate })
      .andWhere('(run.status != :running OR run.type NOT IN (:...readTypes))', {
        running: DataMartRunStatus.RUNNING,
        readTypes: HTTP_DATA_RUN_SHAPE_TYPES,
      })
      .andWhere('dm.projectId = :projectId', { projectId })
      .getMany();
  }

  /**
   * Returns a run by id.
   */
  public async findById(runId: string): Promise<DataMartRun | null> {
    return this.dataMartRunRepository.findOne({
      where: { id: runId },
    });
  }

  public async getByIdAndDataMartId(
    runId: string,
    dataMartId: string
  ): Promise<DataMartRun | null> {
    return this.dataMartRunRepository.findOne({
      where: { id: runId, dataMartId },
    });
  }

  public async getDataQualityDetailsByIdAndDataMartId(
    runId: string,
    dataMartId: string
  ): Promise<DataMartRun | null> {
    return this.dataMartRunRepository
      .createQueryBuilder('run')
      .addSelect('run.dataQualitySnapshot')
      .addSelect('run.dataQualityResults')
      .where('run.id = :runId', { runId })
      .andWhere('run.dataMartId = :dataMartId', { dataMartId })
      .getOne();
  }

  /**
   * The data mart's one active (pending, running or interrupted) connector run, or null. A
   * backfill chain keeps exactly one segment run active at a time, so this is also the chain's
   * active run.
   */
  public async findActiveConnectorRun(dataMartId: string): Promise<DataMartRun | null> {
    return this.dataMartRunRepository.findOne({
      where: {
        dataMartId,
        type: DataMartRunType.CONNECTOR,
        status: In(cancellableDataMartRunStatuses(DataMartRunType.CONNECTOR)),
      },
    });
  }

  /** The data mart's most recently created connector run of any status, or null. */
  public async findLatestConnectorRun(dataMartId: string): Promise<DataMartRun | null> {
    return this.dataMartRunRepository.findOne({
      where: { dataMartId, type: DataMartRunType.CONNECTOR },
      order: { createdAt: 'DESC', id: 'DESC' },
    });
  }

  /** The data mart's connector runs that finished after the given time, any status. */
  public async findConnectorRunsFinishedSince(
    dataMartId: string,
    since: Date
  ): Promise<DataMartRun[]> {
    return this.dataMartRunRepository.find({
      where: { dataMartId, type: DataMartRunType.CONNECTOR, finishedAt: MoreThan(since) },
      select: ['id', 'status', 'loaded', 'additionalParams', 'finishedAt'],
    });
  }

  public async markAsCancelled(dataMartRun: DataMartRun): Promise<boolean> {
    const result = await this.dataMartRunRepository.update(
      {
        id: dataMartRun.id,
        status: In(cancellableDataMartRunStatuses(dataMartRun.type)),
      },
      {
        status: DataMartRunStatus.CANCELLED,
        finishedAt: this.systemClock.now(),
      }
    );

    return (result.affected ?? 0) > 0;
  }

  /**
   * Creates a new report run in PENDING state.
   *
   * @param report - Report entity with configuration
   * @param context - Run context (userId, runType)
   * @returns Persisted DataMartRun in PENDING status
   */
  public async createAndMarkReportRunAsPending(
    report: Report,
    context: ReportRunContext
  ): Promise<DataMartRun> {
    const dataMartRun = this.createReportRunFromReport(report, context);
    dataMartRun.status = DataMartRunStatus.PENDING;

    return this.dataMartRunRepository.save(dataMartRun);
  }

  /**
   * Creates a new report run in RUNNING state (skips PENDING).
   *
   * @param report - Report entity with configuration
   * @param context - Run context (userId, runType)
   * @returns Persisted DataMartRun in RUNNING status with startedAt timestamp
   */
  public async createAndMarkReportRunAsStarted(
    report: Report,
    context: ReportRunContext
  ): Promise<DataMartRun> {
    const dataMartRun = this.createReportRunFromReport(report, context);

    return this.markReportRunAsStarted(dataMartRun);
  }

  /**
   * Marks existing report run as RUNNING and sets start timestamp.
   *
   * @param dataMartRun - DataMartRun to mark as started
   * @returns Updated DataMartRun with RUNNING status
   */
  public async markReportRunAsStarted(dataMartRun: DataMartRun): Promise<DataMartRun> {
    dataMartRun.status = DataMartRunStatus.RUNNING;
    dataMartRun.startedAt = this.systemClock.now();

    return await this.dataMartRunRepository.save(dataMartRun);
  }

  /**
   * Finalizes report run by setting finish timestamp and optional logs/errors.
   *
   * Sets finishedAt regardless of context.
   * If context provided, also updates status, logs, and errors.
   *
   * Note: Status should already be set on dataMartRun by domain model before calling this.
   * The context parameter is optional for backward compatibility.
   *
   * @param dataMartRun - DataMartRun to finalize
   * @param context - Optional finish context with status, logs, errors to append
   */
  public async markReportRunAsFinished(
    dataMartRun: DataMartRun,
    context?: ReportRunFinishContext
  ): Promise<void> {
    if (context) {
      dataMartRun.status = context.status;

      if (context.logs && context.logs.length) {
        dataMartRun.logs = [...(dataMartRun.logs || []), ...context.logs];
      }

      if (context.errors && context.errors.length) {
        dataMartRun.errors = [...(dataMartRun.errors || []), ...context.errors];
      }
    }
    dataMartRun.finishedAt = this.systemClock.now();

    await this.dataMartRunRepository.save(dataMartRun);

    if (
      dataMartRun.status === DataMartRunStatus.SUCCESS &&
      dataMartRun.reportId &&
      dataMartRun.createdById
    ) {
      this.eventDispatcher.publishLocalOnCommit(
        new ReportRunCompletedSuccessfullyEvent(
          dataMartRun.id,
          dataMartRun.dataMartId,
          dataMartRun.createdById,
          dataMartRun.type
        )
      );
    }
  }

  /**
   * Marks existing INSIGHT run as RUNNING and sets start timestamp.
   *
   * @param dataMartRun - DataMartRun to mark as started
   * @returns Updated DataMartRun with RUNNING status
   */
  public async markInsightRunAsStarted(dataMartRun: DataMartRun): Promise<DataMartRun> {
    dataMartRun.status = DataMartRunStatus.RUNNING;
    dataMartRun.startedAt = this.systemClock.now();

    return await this.dataMartRunRepository.save(dataMartRun);
  }

  /**
   * Finalizes INSIGHT run by setting finish timestamp and optional logs/errors.
   *
   * Sets finishedAt regardless of context.
   * If context provided, also updates status, logs, and errors.
   *
   * @param dataMartRun - DataMartRun to finalize
   * @param context - Optional finish context with status, logs, errors to append
   */
  public async markInsightRunAsFinished(
    dataMartRun: DataMartRun,
    context?: InsightRunFinishContext
  ): Promise<void> {
    if (context) {
      dataMartRun.status = context.status;

      if (context.logs && context.logs.length) {
        dataMartRun.logs = [...(dataMartRun.logs || []), ...context.logs];
      }

      if (context.errors && context.errors.length) {
        dataMartRun.errors = [...(dataMartRun.errors || []), ...context.errors];
      }
    }
    dataMartRun.finishedAt = this.systemClock.now();

    await this.dataMartRunRepository.save(dataMartRun);
  }

  /**
   * Marks existing INSIGHT_TEMPLATE run as RUNNING and sets start timestamp.
   */
  public async markInsightTemplateRunAsStarted(dataMartRun: DataMartRun): Promise<DataMartRun> {
    dataMartRun.status = DataMartRunStatus.RUNNING;
    dataMartRun.startedAt = this.systemClock.now();

    return await this.dataMartRunRepository.save(dataMartRun);
  }

  /**
   * Finalizes INSIGHT_TEMPLATE run by setting finish timestamp and optional logs/errors.
   */
  public async markInsightTemplateRunAsFinished(
    dataMartRun: DataMartRun,
    context?: InsightTemplateRunFinishContext
  ): Promise<void> {
    if (context) {
      dataMartRun.status = context.status;

      if (context.logs && context.logs.length) {
        dataMartRun.logs = [...(dataMartRun.logs || []), ...context.logs];
      }

      if (context.errors && context.errors.length) {
        dataMartRun.errors = [...(dataMartRun.errors || []), ...context.errors];
      }
    }
    dataMartRun.finishedAt = this.systemClock.now();

    await this.dataMartRunRepository.save(dataMartRun);
  }

  /**
   * Creates a new INSIGHT run in PENDING state.
   */
  public async createAndMarkInsightRunAsPending(
    dataMart: DataMart,
    insight: Insight,
    context: ReportRunContext
  ): Promise<DataMartRun> {
    const run = this.dataMartRunRepository.create({
      dataMartId: dataMart.id,
      type: DataMartRunType.INSIGHT,
      status: DataMartRunStatus.PENDING,
      createdById: context.createdById,
      runType: context.runType,
      insightId: insight.id,
      definitionRun: dataMart.definition,
      insightDefinition: {
        title: insight.title,
        template: insight.template ?? null,
      },
      logs: [],
      errors: [],
    });

    return this.dataMartRunRepository.save(run);
  }

  /**
   * Creates a new INSIGHT_TEMPLATE run in PENDING state.
   */
  public async createAndMarkInsightTemplateRunAsPending(
    dataMart: DataMart,
    insightTemplate: InsightTemplate,
    context: ReportRunContext
  ): Promise<DataMartRun> {
    const run = this.dataMartRunRepository.create({
      dataMartId: dataMart.id,
      type: DataMartRunType.INSIGHT_TEMPLATE,
      status: DataMartRunStatus.PENDING,
      createdById: context.createdById,
      runType: context.runType,
      insightTemplateId: insightTemplate.id,
      definitionRun: dataMart.definition,
      insightTemplateDefinition: {
        title: insightTemplate.title,
        template: insightTemplate.template ?? null,
        sources: insightTemplate.sources ?? [],
      },
      logs: [],
      errors: [],
    });

    return this.dataMartRunRepository.save(run);
  }

  /**
   * Creates a new AI_ASSISTANT run in PENDING state.
   */
  public async createAndMarkAiSourceRunAsPending(
    dataMart: DataMart,
    session: AiAssistantSession,
    context: AiSourceRunContext
  ): Promise<DataMartRun> {
    const run = this.dataMartRunRepository.create({
      dataMartId: dataMart.id,
      type: DataMartRunType.AI_ASSISTANT,
      status: DataMartRunStatus.PENDING,
      createdById: context.createdById,
      runType: context.runType,
      definitionRun: dataMart.definition,
      aiSourceDefinition: {
        sessionId: session.id,
        scope: session.scope,
        templateId: session.templateId ?? null,
        turnId: context.turnId ?? null,
      },
      logs: [],
      errors: [],
    });

    return this.dataMartRunRepository.save(run);
  }

  /**
   * Marks existing AI_ASSISTANT run as RUNNING and sets start timestamp.
   */
  public async markAiSourceRunAsStarted(dataMartRun: DataMartRun): Promise<DataMartRun> {
    dataMartRun.status = DataMartRunStatus.RUNNING;
    dataMartRun.startedAt = this.systemClock.now();

    return await this.dataMartRunRepository.save(dataMartRun);
  }

  /**
   * Finalizes AI_ASSISTANT run by setting finish timestamp and optional logs/errors.
   */
  public async markAiSourceRunAsFinished(
    dataMartRun: DataMartRun,
    context?: AiSourceRunFinishContext
  ): Promise<void> {
    if (context) {
      dataMartRun.status = context.status;

      if (context.logs && context.logs.length) {
        dataMartRun.logs = [...(dataMartRun.logs || []), ...context.logs];
      }

      if (context.errors && context.errors.length) {
        dataMartRun.errors = [...(dataMartRun.errors || []), ...context.errors];
      }
    }
    dataMartRun.finishedAt = this.systemClock.now();

    await this.dataMartRunRepository.save(dataMartRun);
  }

  // The stream writes the same row at the start, after the totals and at the end.
  // The id matches x-owox-run-id.
  public async recordHttpDataRun(record: HttpDataRunRecord): Promise<void> {
    const running = record.status === DataMartRunStatus.RUNNING;
    const run = this.dataMartRunRepository.create({
      id: record.runId,
      dataMartId: record.dataMart.id,
      type: record.type ?? DataMartRunType.HTTP_DATA,
      runType: RunType.manual,
      status: record.status,
      createdById: record.createdById,
      reportId: record.reportId ?? null,
      reportDefinition: record.report
        ? this.buildReportDefinition(record.report, record.autoApplied)
        : null,
      definitionRun: record.dataMart.definition,
      additionalParams: { [HTTP_DATA_PARAMS_KEY]: record.metadata },
      startedAt: record.startedAt,
      finishedAt: running ? null : this.systemClock.now(),
      errors: !running && record.errors?.length ? record.errors : null,
    });

    await this.dataMartRunRepository.save(run);

    // A pulled report run has to announce itself like any other, or onboarding never learns the
    // user ran a report — the live step and the history-based recovery would both miss it, so it
    // would not heal later either. Gated on `report`, not on `reportId`: a plain HTTP read of
    // someone's report carries the id but is not that report's run.
    //
    // Emitted immediately, not on commit: this method runs outside any transaction, and
    // `publishLocalOnCommit` throws outright when there is none to hook into — after the row is
    // already saved. The save above is the commit this announces. Only the final SUCCESS write
    // emits the event. The RUNNING writes of the same row do not.
    //
    // Contained anyway: today's listener is registered with `{ async: true }`, and Nest's
    // default `suppressErrors` means a throw inside it never comes back out of `emit()`. That is
    // a property of the current subscriber, not a guarantee — a synchronous or non-suppressing
    // listener added later would propagate straight out and read here as "the run was not
    // recorded," skipping billing for a run that is already persisted. Keep the guard.
    if (record.status === DataMartRunStatus.SUCCESS && record.report && record.createdById) {
      try {
        this.eventDispatcher.publishLocal(
          new ReportRunCompletedSuccessfullyEvent(
            run.id,
            record.dataMart.id,
            record.createdById,
            run.type
          )
        );
      } catch (err) {
        this.logger.warn(
          `Report run ${run.id} was recorded, but announcing it failed: ${castError(err).message}`
        );
      }
    }
  }

  // A hard process stop leaves the row RUNNING; this closes rows older than the cutoff.
  public async interruptStaleHttpDataRuns(startedBefore: Date): Promise<number> {
    const result = await this.dataMartRunRepository.update(
      {
        type: In(HTTP_DATA_RUN_SHAPE_TYPES),
        status: DataMartRunStatus.RUNNING,
        startedAt: LessThan(startedBefore),
      },
      {
        status: DataMartRunStatus.INTERRUPTED,
        finishedAt: this.systemClock.now(),
        errors: [HTTP_DATA_RUN_INTERRUPTED_MESSAGE],
      }
    );
    return result.affected ?? 0;
  }

  // Terminal-only: persisted once at the end; id is caller-provided to match the run UUID.
  public async recordMcpQueryRun(record: McpQueryRunRecord): Promise<void> {
    const metadata = McpQueryRunMetadataSchema.parse(record.metadata);
    const run = this.dataMartRunRepository.create({
      id: record.runId,
      dataMartId: record.dataMart.id,
      type: DataMartRunType.MCP_QUERY,
      runType: RunType.manual,
      status: record.status,
      createdById: record.createdById,
      definitionRun: record.dataMart.definition,
      additionalParams: { [MCP_QUERY_PARAMS_KEY]: metadata },
      startedAt: record.startedAt,
      finishedAt: this.systemClock.now(),
      errors: record.errors?.length ? record.errors : null,
    });

    await this.dataMartRunRepository.save(run);

    // Same reasoning as recordHttpDataRun above: emitted immediately (not on-commit) because this
    // method is terminal and runs outside a transaction. The try/catch guards against a future
    // synchronous or non-suppressing subscriber — today's listener is async with suppressErrors,
    // so it won't actually throw back here, but an already-persisted successful run must never
    // be turned into a reported failure if one ever does.
    if (record.status === DataMartRunStatus.SUCCESS && record.createdById) {
      try {
        this.eventDispatcher.publishLocal(
          new McpQueryCompletedSuccessfullyEvent(run.id, record.dataMart.id, record.createdById)
        );
      } catch (err) {
        this.logger.warn(
          `MCP query run ${run.id} was recorded, but announcing it failed: ${castError(err).message}`
        );
      }
    }
  }

  /**
   * Checks whether a given INSIGHT has a RUNNING data mart run.
   */
  public async isInsightRunning(insightId: string): Promise<boolean> {
    const running = await this.dataMartRunRepository.findOne({
      where: {
        insightId,
        status: DataMartRunStatus.RUNNING,
        type: DataMartRunType.INSIGHT,
      },
    });
    return !!running;
  }

  /**
   * Checks whether a given INSIGHT_TEMPLATE has a RUNNING data mart run.
   */
  public async isInsightTemplateRunning(insightTemplateId: string): Promise<boolean> {
    const running = await this.dataMartRunRepository.findOne({
      where: {
        insightTemplateId,
        status: DataMartRunStatus.RUNNING,
        type: DataMartRunType.INSIGHT_TEMPLATE,
      },
    });
    return !!running;
  }

  /**
   * Creates DataMartRun entity from Report configuration.
   *
   * Captures snapshot of:
   * - Report definition (title, destination config)
   * - DataMart definition (query, schema)
   * - Destination metadata
   *
   * @param report - Report entity to create run from
   * @param context - Run context (userId, runType)
   * @returns New DataMartRun entity (not persisted)
   */
  private createReportRunFromReport(report: Report, context: ReportRunContext): DataMartRun {
    const { id, dataMart, dataDestination } = report;

    const dataMartRunDraft = {
      dataMartId: dataMart.id,
      type: toReportRunType(dataDestination.type),
      reportId: id,
      definitionRun: dataMart.definition,
      createdById: context.createdById,
      runType: context.runType,
      reportDefinition: this.buildReportDefinition(report),
    };

    const dataMartRun = this.dataMartRunRepository.create(dataMartRunDraft);

    return dataMartRun;
  }

  /**
   * Snapshot of what the report was when it ran: its title, the destination it belongs to, and
   * the output controls in force. Run history reads the title from here, so a run recorded
   * without it shows up nameless.
   */
  private buildReportDefinition(report: Report, autoApplied?: AutoAppliedOutputConfig) {
    const { title, destinationConfig, dataDestination } = report;

    const stored = hasOutputControls(report)
      ? {
          filterConfig: report.filterConfig ?? undefined,
          sortConfig: report.sortConfig ?? undefined,
          limitConfig: report.limitConfig ?? undefined,
          aggregationConfig: report.aggregationConfig ?? undefined,
          dateTruncConfig: report.dateTruncConfig ?? undefined,
          uniqueCountConfig: report.uniqueCountConfig ?? undefined,
        }
      : undefined;

    // A report the product collapsed for has no output controls of its own to snapshot, so the
    // container is created here rather than left undefined — otherwise the one fact worth
    // recording about that run would have nowhere to go.
    const outputConfig = autoApplied ? { ...stored, ...autoApplied } : stored;

    return {
      title,
      destination: {
        id: dataDestination.id,
        type: dataDestination.type,
        title: dataDestination.title,
      },
      destinationConfig,
      ...(outputConfig ? { outputConfig } : {}),
    };
  }
}
