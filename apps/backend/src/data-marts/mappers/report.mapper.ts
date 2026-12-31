import { Injectable, BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import { Report } from '../entities/report.entity';
import { ReportDto } from '../dto/domain/report.dto';
import { CreateReportCommand } from '../dto/domain/create-report.command';
import { UpdateReportCommand } from '../dto/domain/update-report.command';
import { CreateReportRequestApiDto } from '../dto/presentation/create-report-request-api.dto';
import { UpdateReportRequestApiDto } from '../dto/presentation/update-report-request-api.dto';
import { ReportResponseApiDto } from '../dto/presentation/report-response-api.dto';
import { GetReportCommand } from '../dto/domain/get-report.command';
import { DeleteReportCommand } from '../dto/domain/delete-report.command';
import { ListReportsByDataMartCommand } from '../dto/domain/list-reports-by-data-mart.command';
import { ListReportsByProjectCommand } from '../dto/domain/list-reports-by-project.command';
import { ListReportsByInsightTemplateCommand } from '../dto/domain/list-reports-by-insight-template.command';
import { ManualRunReportCommand } from '../dto/domain/run-report.command';
import { CopyReportAsDataMartCommand } from '../dto/domain/copy-report-as-data-mart.command';
import { ReconnectGoogleSheetCommand } from '../dto/domain/google-sheets/reconnect-google-sheet.command';
import { GetReportOutputSchemaCommand } from '../dto/domain/get-report-output-schema.command';
import { GetReportGeneratedSqlCommand } from '../dto/domain/get-report-generated-sql.command';
import { ReportDataHeader } from '../dto/domain/report-data-header.dto';
import { ReportOutputSchemaFieldApiDto } from '../dto/presentation/report-output-schema-field-api.dto';
import { AuthorizationContext } from '../../idp';
import { DataMartMapper } from './data-mart.mapper';
import { DataMartResponseApiDto } from '../dto/presentation/data-mart-response-api.dto';
import { DataDestinationMapper } from './data-destination.mapper';
import type { DestinationCredentialSummary } from '../data-destination-types/destination-credential-state';
import { RunType } from '../../common/scheduler/shared/types';
import { UserProjectionDto } from '../../idp/dto/domain/user-projection.dto';
import { OwnerFilter } from '../enums/owner-filter.enum';
import { ReportColumnConfigSchema } from '../dto/schemas/report-column-config.schema';
import { FilterConfigSchema } from '../dto/schemas/filter-config.schema';
import { SortConfigSchema } from '../dto/schemas/sort-config.schema';
import { AggregationConfigSchema } from '../dto/schemas/aggregation-config.schema';
import { DateTruncConfigSchema } from '../dto/schemas/date-trunc-config.schema';

@Injectable()
export class ReportMapper {
  constructor(
    private readonly dataMartMapper: DataMartMapper,
    private readonly dataDestinationMapper: DataDestinationMapper
  ) {}

  // Shape-check configs here (request→domain seam) so a malformed config is a clean 400,
  // not a Zod throw inside the @Transactional service surfacing as a 500. Absent stays
  // undefined (preserve original pass-through, never coerced to null).
  private parseConfig<T>(schema: z.ZodType<T>, value: unknown, field: string): T | undefined {
    if (value === undefined) return undefined;
    const result = schema.safeParse(value);
    if (!result.success) {
      throw new BadRequestException({
        message: `${field} has invalid shape`,
        details: { errors: result.error.issues },
      });
    }
    return result.data;
  }

  toCreateDomainCommand(
    context: AuthorizationContext,
    dto: CreateReportRequestApiDto
  ): CreateReportCommand {
    return new CreateReportCommand(
      context.projectId,
      context.userId,
      dto.title,
      dto.dataMartId,
      dto.dataDestinationId,
      dto.destinationConfig,
      dto.ownerIds,
      context.roles ?? [],
      this.parseConfig(ReportColumnConfigSchema, dto.columnConfig, 'columnConfig'),
      this.parseConfig(FilterConfigSchema, dto.filterConfig, 'filterConfig') ?? null,
      this.parseConfig(SortConfigSchema, dto.sortConfig, 'sortConfig') ?? null,
      dto.limitConfig ?? null,
      this.parseConfig(AggregationConfigSchema, dto.aggregationConfig, 'aggregationConfig') ?? null,
      this.parseConfig(DateTruncConfigSchema, dto.dateTruncConfig, 'dateTruncConfig') ?? null,
      dto.uniqueCountConfig ?? null,
      dto.autoAggregationOptOut,
      dto.runAfterConnectorRun,
      context.email
    );
  }

  toDomainDto(
    entity: Report,
    createdByUser: UserProjectionDto | null = null,
    ownerUsers: UserProjectionDto[] = [],
    capabilities: { canRun: boolean; canManageTriggers: boolean; canEditConfig: boolean } = {
      canRun: false,
      canManageTriggers: false,
      canEditConfig: false,
    },
    destinationSummaries?: ReadonlyMap<string, DestinationCredentialSummary>
  ): ReportDto {
    return new ReportDto(
      entity.id,
      entity.title,
      this.dataMartMapper.toDomainDto(entity.dataMart),
      this.dataDestinationMapper.toDomainDto(
        entity.dataDestination,
        null,
        [],
        destinationSummaries
      ),
      entity.destinationConfig,
      entity.createdAt,
      entity.modifiedAt,
      entity.lastRunAt,
      entity.lastRunError,
      entity.lastRunStatus,
      entity.runsCount,
      createdByUser,
      ownerUsers,
      entity.columnConfig,
      entity.filterConfig ?? null,
      entity.sortConfig ?? null,
      entity.limitConfig ?? null,
      capabilities.canRun,
      capabilities.canManageTriggers,
      capabilities.canEditConfig,
      entity.aggregationConfig ?? null,
      entity.dateTruncConfig ?? null,
      entity.uniqueCountConfig ?? null,
      entity.autoAggregationOptOut ?? null,
      !!entity.runAfterConnectorRunById
    );
  }

  async toResponse(
    dto: ReportDto,
    dataMart?: DataMartResponseApiDto
  ): Promise<ReportResponseApiDto> {
    return {
      id: dto.id,
      title: dto.title,
      dataMart: dataMart ?? (await this.dataMartMapper.toResponse(dto.dataMart)),
      dataDestinationAccess: await this.dataDestinationMapper.toApiResponse(
        dto.dataDestinationAccess
      ),
      destinationConfig: dto.destinationConfig,
      columnConfig: dto.columnConfig,
      filterConfig: dto.filterConfig ?? null,
      sortConfig: dto.sortConfig ?? null,
      limitConfig: dto.limitConfig ?? null,
      aggregationConfig: dto.aggregationConfig ?? null,
      dateTruncConfig: dto.dateTruncConfig ?? null,
      uniqueCountConfig: dto.uniqueCountConfig ?? null,
      autoAggregationOptOut: dto.autoAggregationOptOut ?? null,
      runAfterConnectorRun: dto.runAfterConnectorRun,
      lastRunAt: dto.lastRunAt,
      lastRunStatus: dto.lastRunStatus,
      lastRunError: dto.lastRunError,
      runsCount: dto.runsCount,
      createdAt: dto.createdAt,
      modifiedAt: dto.modifiedAt,
      createdByUser: dto.createdByUser,
      ownerUsers: dto.ownerUsers,
      canRun: dto.canRun,
      canManageTriggers: dto.canManageTriggers,
      canEditConfig: dto.canEditConfig,
    };
  }

  async toResponseList(dtos: ReportDto[]): Promise<ReportResponseApiDto[]> {
    const dataMarts = [...new Map(dtos.map(dto => [dto.dataMart.id, dto.dataMart])).values()];
    const mapped = await this.dataMartMapper.toResponseList(dataMarts);
    const byId = new Map(dataMarts.map((dataMart, i) => [dataMart.id, mapped[i]]));
    return Promise.all(dtos.map(dto => this.toResponse(dto, byId.get(dto.dataMart.id))));
  }

  toGetCommand(id: string, context: AuthorizationContext): GetReportCommand {
    return new GetReportCommand(id, context.projectId, context.userId, context.roles ?? []);
  }

  toDeleteCommand(id: string, context: AuthorizationContext): DeleteReportCommand {
    return new DeleteReportCommand(id, context.projectId, context.userId, context.roles ?? []);
  }

  toListByDataMartCommand(
    dataMartId: string,
    context: AuthorizationContext
  ): ListReportsByDataMartCommand {
    return new ListReportsByDataMartCommand(
      dataMartId,
      context.projectId,
      context.userId,
      context.roles ?? []
    );
  }

  toListByInsightTemplateCommand(
    dataMartId: string,
    insightTemplateId: string,
    context: AuthorizationContext
  ): ListReportsByInsightTemplateCommand {
    return new ListReportsByInsightTemplateCommand(
      dataMartId,
      insightTemplateId,
      context.projectId,
      context.userId,
      context.roles ?? []
    );
  }

  toListByProjectCommand(
    context: AuthorizationContext,
    ownerFilter?: OwnerFilter,
    limit?: number,
    offset?: number
  ): ListReportsByProjectCommand {
    return new ListReportsByProjectCommand(
      context.projectId,
      context.userId,
      context.roles ?? [],
      ownerFilter,
      limit,
      offset
    );
  }

  toReconnectGoogleSheetCommand(
    id: string,
    context: AuthorizationContext
  ): ReconnectGoogleSheetCommand {
    return new ReconnectGoogleSheetCommand(
      id,
      context.projectId,
      context.userId,
      context.roles ?? [],
      context.email
    );
  }

  toManualRunReportCommand(id: string, context: AuthorizationContext): ManualRunReportCommand {
    return {
      reportId: id,
      userId: context.userId,
      roles: context.roles ?? [],
      runType: RunType.manual,
      projectId: context.projectId,
    };
  }

  toUpdateDomainCommand(
    id: string,
    context: AuthorizationContext,
    dto: UpdateReportRequestApiDto
  ): UpdateReportCommand {
    return new UpdateReportCommand(
      id,
      context.projectId,
      context.userId,
      context.roles ?? [],
      dto.title,
      dto.dataDestinationId,
      dto.destinationConfig,
      dto.ownerIds,
      this.parseConfig(ReportColumnConfigSchema, dto.columnConfig, 'columnConfig'),
      this.parseConfig(FilterConfigSchema, dto.filterConfig, 'filterConfig') ?? null,
      this.parseConfig(SortConfigSchema, dto.sortConfig, 'sortConfig') ?? null,
      dto.limitConfig ?? null,
      this.parseConfig(AggregationConfigSchema, dto.aggregationConfig, 'aggregationConfig') ?? null,
      this.parseConfig(DateTruncConfigSchema, dto.dateTruncConfig, 'dateTruncConfig') ?? null,
      dto.uniqueCountConfig ?? null,
      dto.autoAggregationOptOut,
      dto.runAfterConnectorRun,
      context.email
    );
  }

  toCopyAsDataMartCommand(
    reportId: string,
    context: AuthorizationContext
  ): CopyReportAsDataMartCommand {
    return new CopyReportAsDataMartCommand(
      reportId,
      context.userId,
      context.projectId,
      context.roles ?? []
    );
  }

  toGetOutputSchemaCommand(
    reportId: string,
    context: AuthorizationContext
  ): GetReportOutputSchemaCommand {
    return new GetReportOutputSchemaCommand(
      reportId,
      context.userId,
      context.projectId,
      context.roles ?? []
    );
  }

  toOutputSchemaResponse(headers: ReportDataHeader[]): ReportOutputSchemaFieldApiDto[] {
    return headers.map(header => ({
      name: header.name,
      title: header.alias,
      description: header.description,
      type: header.storageFieldType,
      aggregateFunction: header.aggregateFunction,
      // Carried rather than dropped: `type` alone cannot tell a calculated metric from a
      // re-summable column; `rollupAggregations` says how it combines. See ReportDataHeader.
      calculatedFieldLevel: header.calculatedFieldLevel,
      rollupAggregations: header.rollupAggregations,
    }));
  }

  toGetGeneratedSqlCommand(
    reportId: string,
    context: AuthorizationContext
  ): GetReportGeneratedSqlCommand {
    return new GetReportGeneratedSqlCommand(
      reportId,
      context.userId,
      context.projectId,
      context.roles ?? []
    );
  }
}
