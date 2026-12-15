import { Injectable } from '@nestjs/common';
import { withEffectiveCalculatedFields } from '../calculated-fields/calculated-field.utils';
import { ClsService } from 'nestjs-cls';
import { isPluginRuntimeCall } from '../../idp/utils/is-plugin-runtime-call';
import { RunType } from '../../common/scheduler/shared/types';
import { AuthorizationContext } from '../../idp';
import { UserProjectionDto } from '../../idp/dto/domain/user-projection.dto';
import { UserProjectionsListDto } from '../../idp/dto/domain/user-projections-list.dto';
import { ConnectorState as ConnectorStateData } from '../connector-types/interfaces/connector-state';
import { DataMartSchema } from '../data-storage-types/data-mart-schema.type';
import { toHumanReadable } from '../data-storage-types/enums/data-storage-type.enum';
import { ValidationResult } from '../data-storage-types/interfaces/data-mart-validator.interface';
import { ActualizeDataMartSchemaCommand } from '../dto/domain/actualize-data-mart-schema.command';
import { BatchDataMartHealthStatusItemDto } from '../dto/domain/batch-data-mart-health-status-item.dto';
import { BatchDataMartHealthStatusResponseDto } from '../dto/domain/batch-data-mart-health-status-response.dto';
import { BatchDataMartHealthStatusCommand } from '../dto/domain/batch-data-mart-health-status.command';
import { RefreshDataMartDataLastUpdatedCommand } from '../dto/domain/refresh-data-mart-data-last-updated.command';
import { CancelDataMartRunCommand } from '../dto/domain/cancel-data-mart-run.command';
import { CreateDataMartCommand } from '../dto/domain/create-data-mart.command';
import { DataMartListItemDto } from '../dto/domain/data-mart-list-item.dto';
import { DataMartRunDto } from '../dto/domain/data-mart-run.dto';
import { DataMartDto } from '../dto/domain/data-mart.dto';
import { DeleteDataMartCommand } from '../dto/domain/delete-data-mart.command';
import { GetDataMartRunCommand } from '../dto/domain/get-data-mart-run.command';
import { GetDataMartRunsCommand } from '../dto/domain/get-data-mart-runs.command';
import { GetDataMartCommand } from '../dto/domain/get-data-mart.command';
import { GetDataMartInputSourceChangeImpactCommand } from '../dto/domain/get-data-mart-input-source-change-impact.command';
import { ListDataMartsByConnectorNameCommand } from '../dto/domain/list-data-mart-by-connector-name';
import { ListDataMartsCommand } from '../dto/domain/list-data-marts.command';
import { PaginatedDataMartListItemsDto } from '../dto/domain/paginated-data-mart-list-items.dto';
import { PublishDataMartCommand } from '../dto/domain/publish-data-mart.command';
import { RunDataMartCommand } from '../dto/domain/run-data-mart.command';
import { SqlDryRunResult } from '../dto/domain/sql-dry-run-result.dto';
import { SqlDryRunCommand } from '../dto/domain/sql-dry-run.command';
import { UpdateDataMartDefinitionCommand } from '../dto/domain/update-data-mart-definition.command';
import { ConnectorTargetConflictDto } from '../dto/domain/connector-target-conflict.dto';
import { ConnectorTargetConflictResponseApiDto } from '../dto/presentation/connector-target-conflict-api.dto';
import { GetBlendableSchemaCommand } from '../dto/domain/get-blendable-schema.command';
import { GetJoinPathChildrenCommand } from '../dto/domain/get-join-path-children.command';
import { ResolveJoinPathsCommand } from '../dto/domain/resolve-join-paths.command';
import { SearchJoinPathsCommand } from '../dto/domain/search-join-paths.command';
import { ResolveJoinPathsRequestApiDto } from '../dto/presentation/resolve-join-paths-request-api.dto';
import { GetConnectorTargetConflictCommand } from '../dto/domain/get-connector-target-conflict.command';
import { UpdateBlendedFieldsConfigCommand } from '../dto/domain/update-blended-fields-config.command';
import { UpdateDataMartDescriptionCommand } from '../dto/domain/update-data-mart-description.command';
import { UpdateDataMartIconCommand } from '../dto/domain/update-data-mart-icon.command';
import { UpdateDataMartSchemaCommand } from '../dto/domain/update-data-mart-schema.command';
import { UpdateDataMartTitleCommand } from '../dto/domain/update-data-mart-title.command';
import { ValidateDataMartDefinitionCommand } from '../dto/domain/validate-data-mart-definition.command';
import { ValidateFormulaCommand } from '../dto/domain/validate-formula.command';
import { BatchDataMartHealthStatusRequestApiDto } from '../dto/presentation/batch-data-mart-health-status-request-api.dto';
import { BatchDataMartHealthStatusItemApiDto } from '../dto/presentation/batch-data-mart-health-status-item-api.dto';
import { BatchDataMartHealthStatusResponseApiDto } from '../dto/presentation/batch-data-mart-health-status-response-api.dto';
import { CreateDataMartRequestApiDto } from '../dto/presentation/create-data-mart-request-api.dto';
import { CreateDataMartResponseApiDto } from '../dto/presentation/create-data-mart-response-api.dto';
import { DataMartListItemResponseApiDto } from '../dto/presentation/data-mart-list-item-response-api.dto';
import { DataMartResponseApiDto } from '../dto/presentation/data-mart-response-api.dto';
import {
  DataMartRunDetailResponseApiDto,
  DataMartRunResponseApiDto,
} from '../dto/presentation/data-mart-run-response-api.dto';
import { DataMartRunsResponseApiDto } from '../dto/presentation/data-mart-runs-response-api.dto';
import { ProjectDataMartRunDto } from '../dto/domain/project-data-mart-run.dto';
import { ProjectDataMartRunsResponseApiDto } from '../dto/presentation/project-data-mart-runs-response-api.dto';
import { DataMartValidationResponseApiDto } from '../dto/presentation/data-mart-validation-response-api.dto';
import { PaginatedDataMartsResponseApiDto } from '../dto/presentation/paginated-data-marts-response-api.dto';
import { SqlDryRunRequestApiDto } from '../dto/presentation/sql-dry-run-request-api.dto';
import { SqlDryRunResponseApiDto } from '../dto/presentation/sql-dry-run-response-api.dto';
import { UpdateDataMartDefinitionApiDto } from '../dto/presentation/update-data-mart-definition-api.dto';
import { UpdateBlendedFieldsConfigApiDto } from '../dto/presentation/update-blended-fields-config-api.dto';
import { UpdateDataMartDescriptionApiDto } from '../dto/presentation/update-data-mart-description-api.dto';
import { UpdateDataMartIconApiDto } from '../dto/presentation/update-data-mart-icon-api.dto';
import {
  ValidateFormulaApiDto,
  ValidateFormulaResponseApiDto,
} from '../dto/presentation/validate-formula.api.dto';
import { ValidateFormulaResult } from '../use-cases/validate-formula.service';
import {
  UpdateDataMartSchemaApiDto,
  UpdateDataMartSchemaResponseApiDto,
} from '../dto/presentation/update-data-mart-schema-api.dto';
import { UpdateDataMartSchemaResult } from '../dto/domain/update-data-mart-schema-result.dto';
import { UpdateDataMartTitleApiDto } from '../dto/presentation/update-data-mart-title-api.dto';
import { ConnectorDefinition } from '../dto/schemas/data-mart-table-definitions/connector-definition.schema';
import { DataMartDefinition } from '../dto/schemas/data-mart-table-definitions/data-mart-definition';
import { isConnectorDefinition } from '../dto/schemas/data-mart-table-definitions/data-mart-definition.guards';
import { DataMartRun } from '../entities/data-mart-run.entity';
import { DataMart } from '../entities/data-mart.entity';
import type { ManagedStorage } from '../entities/managed-storage.entity';
import { DataMartDefinitionType } from '../enums/data-mart-definition-type.enum';
import { OwnerFilter } from '../enums/owner-filter.enum';
import { DataMartRunType, usesHttpDataRunShape } from '../enums/data-mart-run-type.enum';
import {
  ConnectorSecretService,
  type SecretFieldsCache,
} from '../services/connector/connector-secret.service';
import { UpdateDataMartOwnersApiDto } from '../dto/presentation/update-data-mart-owners-api.dto';
import { UpdateDataMartOwnersCommand } from '../dto/domain/update-data-mart-owners.command';
import { DataStorageMapper } from './data-storage.mapper';
import { SourceCredentialBindingService } from '../connector-types/source-credential-binding.service';
import { extractContextSummaries } from '../utils/extract-context-summaries';
import {
  SourceDataLastUpdated,
  toSourceDataLastUpdatedSummary,
} from '../dto/schemas/source-data-last-updated.schema';
import { BatchDataMartDataLastUpdatedResponseApiDto } from '../dto/presentation/data-mart-data-last-updated-response-api.dto';
import { RefreshDataMartDataLastUpdatedRequestApiDto } from '../dto/presentation/refresh-data-mart-data-last-updated-request-api.dto';
import { HTTP_DATA_PARAMS_KEY } from '../services/http-data/http-data.constants';
import { MCP_QUERY_PARAMS_KEY } from '../services/data-mart-run.service';
import { DataQualityRunDetailsDto } from '../dto/domain/data-quality.dto';
import { GetDataMartMemberAccessCommand } from '../dto/domain/get-data-mart-member-access.command';
import type { DataMartMemberAccessDto } from '../dto/domain/data-mart-member-access.dto';
import type { DataMartMemberAccessResponseApiDto } from '../dto/presentation/data-mart-member-access-response-api.dto';

@Injectable()
export class DataMartMapper {
  constructor(
    private readonly dataStorageMapper: DataStorageMapper,
    private readonly connectorSecretService: ConnectorSecretService,
    private readonly sourceCredentials: SourceCredentialBindingService,
    private readonly cls: ClsService
  ) {}

  toCreateDomainCommand(
    context: AuthorizationContext,
    dto: CreateDataMartRequestApiDto
  ): CreateDataMartCommand {
    return new CreateDataMartCommand(
      context.projectId,
      context.userId,
      dto.title,
      dto.storageId,
      context.roles ?? [],
      dto.icon ?? null
    );
  }

  toDomainDto(
    entity: DataMart,
    counters?: {
      triggersCount?: number;
      reportsCount?: number;
    },
    createdByUser?: UserProjectionDto,
    businessOwnerUsers: UserProjectionDto[] = [],
    technicalOwnerUsers: UserProjectionDto[] = []
  ): DataMartDto {
    return new DataMartDto(
      entity.id,
      entity.projectId,
      entity.title,
      entity.status,
      this.dataStorageMapper.toDomainDto(entity.storage),
      entity.createdAt,
      entity.modifiedAt,
      entity.definitionType ?? undefined,
      entity.definition,
      entity.description,
      entity.schema,
      entity.connectorState?.state as ConnectorStateData | undefined,
      counters?.triggersCount ?? 0,
      counters?.reportsCount ?? 0,
      createdByUser ?? null,
      businessOwnerUsers,
      technicalOwnerUsers,
      entity.availableForReporting ?? true,
      entity.availableForMaintenance ?? true,
      entity.blendedFieldsConfig,
      extractContextSummaries(entity.contexts),
      entity.dataLastUpdated ?? null,
      entity.icon ?? null
    );
  }

  toDomainDtoList(entities: DataMart[]): DataMartDto[] {
    return entities.map(entity => this.toDomainDto(entity));
  }

  toCreateResponse(dto: DataMartDto): CreateDataMartResponseApiDto {
    return {
      id: dto.id,
      title: dto.title,
    };
  }

  /** `member` adds the Credential summaries of a connector Data Mart, as that member sees them. */
  async toResponse(
    dto: DataMartDto,
    member?: AuthorizationContext,
    batched?: {
      boundCredentialIds: ReadonlyMap<string, string | null>;
      secretFieldsCache: SecretFieldsCache;
      managedStorages?: ReadonlyMap<string, ManagedStorage>;
    }
  ): Promise<DataMartResponseApiDto> {
    const isConnector = dto.definitionType === DataMartDefinitionType.CONNECTOR && !!dto.definition;
    const maskedDefinition = isConnector
      ? await this.connectorSecretService.mask(
          dto.projectId,
          dto.definition as ConnectorDefinition,
          batched?.secretFieldsCache,
          batched?.boundCredentialIds ??
            (await this.sourceCredentials.boundCredentialIds(dto.projectId, dto.id))
        )
      : dto.definition;
    const summaries =
      isConnector && member
        ? await this.sourceCredentials.summarizeForDataMart({
            projectId: dto.projectId,
            userId: member.userId,
            roles: member.roles ?? [],
            dataMartId: dto.id,
          })
        : undefined;
    return {
      id: dto.id,
      title: dto.title,
      status: dto.status,
      storage: await this.dataStorageMapper.toApiResponse(
        dto.storage,
        batched?.managedStorages && (batched.managedStorages.get(dto.storage.id) ?? null)
      ),
      definitionType: dto.definitionType,
      definition: maskedDefinition,
      ...(summaries && {
        sourceCredentials: [...summaries].map(([configId, summary]) => ({
          configId,
          // A plugin never sees the Credential's title, identity or provider; `_credential_id` stays so it can save it back.
          summary:
            summary.access === 'visible' && isPluginRuntimeCall(this.cls)
              ? { access: 'restricted' as const, state: summary.state }
              : summary,
        })),
      }),
      description: dto.description,
      icon: dto.icon,
      schema:
        dto.schema &&
        ({
          ...dto.schema,
          fields: withEffectiveCalculatedFields(dto.schema.fields, dto.storage?.type),
        } as DataMartSchema),
      connectorState: omitConnectorOwnedState(dto.connectorState),
      triggersCount: dto.triggersCount,
      reportsCount: dto.reportsCount,
      blendedFieldsConfig: dto.blendedFieldsConfig,
      createdByUser: dto.createdByUser,
      businessOwnerUsers: dto.businessOwnerUsers,
      technicalOwnerUsers: dto.technicalOwnerUsers,
      createdAt: dto.createdAt,
      modifiedAt: dto.modifiedAt,
      availableForReporting: dto.availableForReporting,
      availableForMaintenance: dto.availableForMaintenance,
      contexts: dto.contexts,
      dataLastUpdated: dto.dataLastUpdated,
    };
  }

  toBatchHealthStatusCommand(
    context: AuthorizationContext,
    dto: BatchDataMartHealthStatusRequestApiDto
  ): BatchDataMartHealthStatusCommand {
    return new BatchDataMartHealthStatusCommand(
      context.projectId,
      dto.ids,
      context.userId,
      context.roles ?? []
    );
  }

  toRefreshDataLastUpdatedCommand(
    dto: RefreshDataMartDataLastUpdatedRequestApiDto,
    context: AuthorizationContext
  ): RefreshDataMartDataLastUpdatedCommand {
    return new RefreshDataMartDataLastUpdatedCommand(
      dto.ids,
      context.projectId,
      context.userId,
      context.roles ?? []
    );
  }

  toBatchDataLastUpdatedResponse(
    results: Map<string, SourceDataLastUpdated>
  ): BatchDataMartDataLastUpdatedResponseApiDto {
    return {
      items: Array.from(results, ([dataMartId, dataLastUpdated]) => ({
        dataMartId,
        dataLastUpdated,
      })),
    };
  }

  toBatchHealthStatusDomainResponse(
    requestedIds: string[],
    latestRuns: DataMartRun[],
    userProjections: UserProjectionsListDto
  ): BatchDataMartHealthStatusResponseDto {
    const itemsMap = new Map<string, BatchDataMartHealthStatusItemDto>();

    for (const id of requestedIds) {
      itemsMap.set(id, new BatchDataMartHealthStatusItemDto(id));
    }

    const runDtos = this.toDataMartRunDtoList(latestRuns, userProjections);

    for (const runDto of runDtos) {
      const item = itemsMap.get(runDto.dataMartId);
      if (item) {
        if (runDto.type === DataMartRunType.CONNECTOR) {
          item.connector = runDto;
        } else if (runDto.type === DataMartRunType.INSIGHT) {
          item.insight = runDto;
        } else if (runDto.type !== DataMartRunType.DATA_QUALITY) {
          if (!item.report || runDto.createdAt > item.report.createdAt) {
            item.report = runDto;
          }
        }
      }
    }

    return new BatchDataMartHealthStatusResponseDto(Array.from(itemsMap.values()));
  }

  async toResponseList(dtos: DataMartDto[]): Promise<DataMartResponseApiDto[]> {
    const connectors = dtos.filter(
      dto => dto.definitionType === DataMartDefinitionType.CONNECTOR && !!dto.definition
    );
    const idsByDataMart = new Map<string, Map<string, string | null>>();
    if (connectors.length > 0) {
      // One project per call: the only caller lists a single project's Data Marts.
      const bound = await this.sourceCredentials.boundConfigs(
        connectors[0].projectId,
        connectors.map(dto => dto.id)
      );
      for (const { consumerId, requirementKey, credential } of bound) {
        const ids = idsByDataMart.get(consumerId) ?? new Map<string, string | null>();
        ids.set(requirementKey, credential?.id ?? null);
        idsByDataMart.set(consumerId, ids);
      }
    }
    const secretFieldsCache: SecretFieldsCache = new Map();
    const managedStorages = await this.dataStorageMapper.findManagedByStorageIds([
      ...new Set(dtos.map(dto => dto.storage.id)),
    ]);
    return Promise.all(
      dtos.map(dto =>
        this.toResponse(dto, undefined, {
          boundCredentialIds: idsByDataMart.get(dto.id) ?? new Map(),
          secretFieldsCache,
          managedStorages,
        })
      )
    );
  }

  async toBatchHealthStatusResponse(
    dto: BatchDataMartHealthStatusResponseDto,
    projectId: string
  ): Promise<BatchDataMartHealthStatusResponseApiDto> {
    const cache: SecretFieldsCache = new Map();
    const itemsPromises = dto.items.map(async item => {
      const mappedItem: BatchDataMartHealthStatusItemApiDto = {
        dataMartId: item.dataMartId,
        connector: item.connector
          ? await this.toRunResponse(item.connector, projectId, cache)
          : null,
        report: item.report ? await this.toRunResponse(item.report, projectId, cache) : null,
        insight: item.insight ? await this.toRunResponse(item.insight, projectId, cache) : null,
      };
      return mappedItem;
    });

    return {
      items: await Promise.all(itemsPromises),
    };
  }

  toUpdateDefinitionCommand(
    id: string,
    context: AuthorizationContext,
    dto: UpdateDataMartDefinitionApiDto
  ): UpdateDataMartDefinitionCommand {
    return new UpdateDataMartDefinitionCommand(
      id,
      context.projectId,
      dto.definitionType,
      dto.definition,
      dto.sourceDataMartId,
      dto.sourceConfigurationId,
      context.userId,
      context.roles ?? []
    );
  }

  toGetCommand(id: string, context: AuthorizationContext): GetDataMartCommand {
    return new GetDataMartCommand(id, context.projectId, context.userId, context.roles ?? []);
  }

  toGetInputSourceChangeImpactCommand(
    id: string,
    context: AuthorizationContext
  ): GetDataMartInputSourceChangeImpactCommand {
    return new GetDataMartInputSourceChangeImpactCommand(
      id,
      context.projectId,
      context.userId,
      context.roles ?? []
    );
  }

  toGetMemberAccessCommand(
    id: string,
    context: AuthorizationContext
  ): GetDataMartMemberAccessCommand {
    return new GetDataMartMemberAccessCommand(id, context.projectId);
  }

  toMemberAccessResponse(members: DataMartMemberAccessDto[]): DataMartMemberAccessResponseApiDto {
    return {
      members: members.map(member => ({
        userId: member.userId,
        email: member.email,
        displayName: member.displayName,
        avatarUrl: member.avatarUrl,
        role: member.role,
        roleScope: member.roleScope,
        contexts: member.contexts.map(context => ({ id: context.id, name: context.name })),
        ownership: member.ownership,
        see: { granted: member.see.granted, reason: member.see.reason },
        edit: { granted: member.edit.granted, reason: member.edit.reason },
        configureSharing: {
          granted: member.configureSharing.granted,
          reason: member.configureSharing.reason,
        },
      })),
    };
  }

  toGetDataMartRunsCommand(
    id: string,
    context: AuthorizationContext,
    limit: number,
    offset: number
  ): GetDataMartRunsCommand {
    return new GetDataMartRunsCommand(
      id,
      context.projectId,
      limit,
      offset,
      context.userId,
      context.roles ?? []
    );
  }

  toListCommand(
    context: AuthorizationContext,
    offset?: number,
    ownerFilter?: OwnerFilter,
    storageId?: string
  ): ListDataMartsCommand {
    return new ListDataMartsCommand(
      context.projectId,
      context.userId,
      context.roles ?? [],
      offset,
      ownerFilter,
      undefined,
      undefined,
      true,
      storageId
    );
  }

  toListItemDto(
    entity: DataMart,
    counters: { triggersCount: number; reportsCount: number; relationshipsCount: number },
    createdByUser?: UserProjectionDto,
    businessOwnerUsers: UserProjectionDto[] = [],
    technicalOwnerUsers: UserProjectionDto[] = []
  ): DataMartListItemDto {
    return new DataMartListItemDto(
      entity.id,
      entity.title,
      entity.status,
      entity.storage.type,
      entity.storage.title || toHumanReadable(entity.storage.type),
      entity.createdAt,
      entity.modifiedAt,
      entity.description ?? null,
      entity.definitionType,
      entity.definition,
      counters.triggersCount,
      counters.reportsCount,
      createdByUser ?? null,
      businessOwnerUsers,
      technicalOwnerUsers,
      extractContextSummaries(entity.contexts),
      entity.availableForReporting,
      entity.availableForMaintenance,
      toSourceDataLastUpdatedSummary(entity.dataLastUpdated),
      entity.icon ?? null,
      counters.relationshipsCount
    );
  }

  toListItemResponse(dto: DataMartListItemDto): DataMartListItemResponseApiDto {
    return {
      id: dto.id,
      title: dto.title,
      status: dto.status,
      storage: { type: dto.storageType, title: dto.storageTitle },
      description: dto.description,
      icon: dto.icon,
      definitionType: dto.definitionType,
      connectorSourceName:
        dto.definitionType === DataMartDefinitionType.CONNECTOR && dto.definition
          ? (dto.definition as ConnectorDefinition).connector.source.name
          : undefined,
      triggersCount: dto.triggersCount,
      reportsCount: dto.reportsCount,
      relationshipsCount: dto.relationshipsCount,
      createdByUser: dto.createdByUser,
      businessOwnerUsers: dto.businessOwnerUsers,
      technicalOwnerUsers: dto.technicalOwnerUsers,
      createdAt: dto.createdAt,
      modifiedAt: dto.modifiedAt,
      contexts: dto.contexts,
      availableForReporting: dto.availableForReporting,
      availableForMaintenance: dto.availableForMaintenance,
      dataLastUpdated: dto.dataLastUpdated,
    };
  }

  toPaginatedResponse(result: PaginatedDataMartListItemsDto): PaginatedDataMartsResponseApiDto {
    const nextOffset = result.offset + result.items.length;
    return {
      items: result.items.map(item => this.toListItemResponse(item)),
      total: result.total,
      nextOffset: nextOffset < result.total ? nextOffset : null,
    };
  }

  toUpdateTitleCommand(
    id: string,
    context: AuthorizationContext,
    dto: UpdateDataMartTitleApiDto
  ): UpdateDataMartTitleCommand {
    return new UpdateDataMartTitleCommand(
      id,
      context.projectId,
      dto.title,
      context.userId,
      context.roles ?? []
    );
  }

  toUpdateIconCommand(
    id: string,
    context: AuthorizationContext,
    dto: UpdateDataMartIconApiDto
  ): UpdateDataMartIconCommand {
    return new UpdateDataMartIconCommand(
      id,
      context.projectId,
      dto.icon ?? null,
      context.userId,
      context.roles ?? []
    );
  }

  toUpdateDescriptionCommand(
    id: string,
    context: AuthorizationContext,
    dto: UpdateDataMartDescriptionApiDto
  ): UpdateDataMartDescriptionCommand {
    return new UpdateDataMartDescriptionCommand(
      id,
      context.projectId,
      dto.description,
      context.userId,
      context.roles ?? []
    );
  }

  toGetConnectorTargetConflictCommand(
    dataMartId: string,
    fullyQualifiedName: string,
    context: AuthorizationContext
  ): GetConnectorTargetConflictCommand {
    return new GetConnectorTargetConflictCommand(
      dataMartId,
      fullyQualifiedName,
      context.projectId,
      context.userId,
      context.roles ?? []
    );
  }

  toConnectorTargetConflictResponse(
    dto: ConnectorTargetConflictDto
  ): ConnectorTargetConflictResponseApiDto {
    return { conflict: dto.conflict, dataMart: dto.dataMart };
  }

  toGetBlendableSchemaCommand(
    dataMartId: string,
    context: AuthorizationContext,
    includeDraftTargets = false,
    lazyJoinPaths = false
  ): GetBlendableSchemaCommand {
    return new GetBlendableSchemaCommand(
      dataMartId,
      context.projectId,
      context.userId,
      context.roles ?? [],
      includeDraftTargets,
      lazyJoinPaths
    );
  }

  toGetJoinPathChildrenCommand(
    dataMartId: string,
    context: AuthorizationContext,
    path: string,
    includeDraftTargets = false
  ): GetJoinPathChildrenCommand {
    return new GetJoinPathChildrenCommand(
      dataMartId,
      context.projectId,
      context.userId,
      context.roles ?? [],
      path,
      includeDraftTargets
    );
  }

  toResolveJoinPathsCommand(
    dataMartId: string,
    context: AuthorizationContext,
    dto: ResolveJoinPathsRequestApiDto
  ): ResolveJoinPathsCommand {
    return new ResolveJoinPathsCommand(
      dataMartId,
      context.projectId,
      context.userId,
      context.roles ?? [],
      dto.columnNames,
      dto.aliasPaths,
      dto.includeDraftTargets ?? false
    );
  }

  toSearchJoinPathsCommand(
    dataMartId: string,
    context: AuthorizationContext,
    query: string,
    cursor?: string,
    limit?: number,
    includeDraftTargets = false
  ): SearchJoinPathsCommand {
    return new SearchJoinPathsCommand(
      dataMartId,
      context.projectId,
      context.userId,
      context.roles ?? [],
      query,
      cursor,
      limit,
      includeDraftTargets
    );
  }

  toUpdateBlendedFieldsConfigCommand(
    id: string,
    context: AuthorizationContext,
    dto: UpdateBlendedFieldsConfigApiDto
  ): UpdateBlendedFieldsConfigCommand {
    return new UpdateBlendedFieldsConfigCommand(
      id,
      context.projectId,
      dto.blendedFieldsConfig ?? null,
      context.userId,
      context.roles ?? []
    );
  }

  toPublishCommand(id: string, context: AuthorizationContext): PublishDataMartCommand {
    return new PublishDataMartCommand(
      id,
      context.projectId,
      context.userId,
      context.roles ?? [],
      context.userId
    );
  }

  toDeleteCommand(id: string, context: AuthorizationContext): DeleteDataMartCommand {
    return new DeleteDataMartCommand(
      id,
      context.projectId,
      false,
      context.userId,
      context.roles ?? []
    );
  }

  toRunCommand(
    id: string,
    context: AuthorizationContext,
    payload?: Record<string, unknown>
  ): RunDataMartCommand {
    return new RunDataMartCommand(
      id,
      context.projectId,
      context.userId,
      RunType.manual,
      payload,
      context.roles ?? []
    );
  }

  toCancelRunCommand(
    id: string,
    runId: string,
    context: AuthorizationContext
  ): CancelDataMartRunCommand {
    return new CancelDataMartRunCommand(
      id,
      runId,
      context.projectId,
      context.userId,
      context.roles ?? []
    );
  }

  toDefinitionValidateCommand(
    id: string,
    context: AuthorizationContext
  ): ValidateDataMartDefinitionCommand {
    return new ValidateDataMartDefinitionCommand(
      id,
      context.projectId,
      context.userId,
      context.roles ?? []
    );
  }

  toDefinitionValidationResponse(
    validationResult: ValidationResult
  ): DataMartValidationResponseApiDto {
    return {
      valid: validationResult.valid,
      errorMessage: validationResult.errorMessage,
      reason: validationResult.reason,
      details: validationResult.details,
    };
  }

  toActualizeSchemaCommand(
    id: string,
    context: AuthorizationContext
  ): ActualizeDataMartSchemaCommand {
    return new ActualizeDataMartSchemaCommand(
      id,
      context.projectId,
      context.userId,
      context.roles ?? []
    );
  }

  toUpdateSchemaCommand(
    id: string,
    context: AuthorizationContext,
    dto: UpdateDataMartSchemaApiDto
  ): UpdateDataMartSchemaCommand {
    return new UpdateDataMartSchemaCommand(
      id,
      context.projectId,
      dto.schema,
      context.userId,
      context.roles ?? []
    );
  }

  toValidateFormulaCommand(
    id: string,
    context: AuthorizationContext,
    dto: ValidateFormulaApiDto
  ): ValidateFormulaCommand {
    return new ValidateFormulaCommand(
      id,
      context.projectId,
      dto.name,
      dto.type,
      dto.formula,
      context.userId,
      context.roles ?? [],
      dto.calculatedFields,
      dto.primaryKeyFields
    );
  }

  toValidateFormulaResponse(result: ValidateFormulaResult): ValidateFormulaResponseApiDto {
    return {
      errors: result.errors,
      warnings: result.warnings,
      otherFieldErrors: result.otherFieldErrors,
    };
  }

  async toUpdateSchemaResponse(
    result: UpdateDataMartSchemaResult,
    member: AuthorizationContext
  ): Promise<UpdateDataMartSchemaResponseApiDto> {
    const base = await this.toResponse(result, member);
    return { ...base, warnings: result.warnings };
  }

  toSqlDryRunCommand(
    dataMartId: string,
    context: AuthorizationContext,
    dto: SqlDryRunRequestApiDto
  ): SqlDryRunCommand {
    return new SqlDryRunCommand(
      dataMartId,
      context.projectId,
      dto.sql,
      context.userId,
      context.roles ?? []
    );
  }

  toSqlDryRunResponse(result: SqlDryRunResult): SqlDryRunResponseApiDto {
    return {
      isValid: result.isValid,
      error: result.error,
      bytes: result.bytes,
    };
  }

  toDataMartRunDto(
    entity: DataMartRun,
    userProjection: UserProjectionDto | null = null,
    dataQuality: DataQualityRunDetailsDto | null = null
  ): DataMartRunDto {
    return new DataMartRunDto(
      entity.id,
      entity.status,
      entity.type,
      entity.runType,
      entity.dataMartId,
      entity.definitionRun,
      entity.reportId || null,
      entity.reportDefinition || null,
      entity.insightId || null,
      entity.insightDefinition || null,
      entity.insightTemplateId || null,
      entity.insightTemplateDefinition || null,
      entity.aiSourceDefinition || null,
      entity.logs || null,
      entity.errors || null,
      entity.createdAt,
      entity.startedAt || null,
      entity.finishedAt || null,
      userProjection,
      entity.additionalParams ?? null,
      entity.dataQualitySummary
        ? {
            ...entity.dataQualitySummary,
            dataMartRunId: entity.id,
            lastRunAt: entity.finishedAt ?? entity.startedAt ?? entity.createdAt,
          }
        : null,
      dataQuality,
      entity.loaded ?? false
    );
  }

  toDataMartRunDtoList(
    entities: DataMartRun[],
    userProjections: UserProjectionsListDto
  ): DataMartRunDto[] {
    return entities.map(entity => {
      const projection = entity.createdById
        ? (userProjections.getByUserId(entity.createdById) ?? null)
        : null;
      return this.toDataMartRunDto(entity, projection);
    });
  }

  async toRunsResponse(
    runs: DataMartRunDto[],
    projectId: string
  ): Promise<DataMartRunsResponseApiDto> {
    const secretFieldsCache: SecretFieldsCache = new Map();
    const maskedRuns = await Promise.all(
      runs.map(async run => {
        const maskedDefinitionRun = await this.maskDefinitionRun(
          run.definitionRun,
          projectId,
          secretFieldsCache
        );
        return {
          id: run.id,
          status: run.status,
          type: run.type,
          runType: run.runType,
          dataMartId: run.dataMartId,
          definitionRun: maskedDefinitionRun || run.definitionRun,
          reportId: run.reportId,
          reportDefinition: run.reportDefinition,
          insightId: run.insightId,
          insightDefinition: run.insightDefinition || null,
          insightTemplateId: run.insightTemplateId,
          insightTemplateDefinition: run.insightTemplateDefinition || null,
          aiSourceDefinition: run.aiSourceDefinition,
          logs: run.logs,
          errors: run.errors,
          createdAt: run.createdAt,
          startedAt: run.startedAt,
          finishedAt: run.finishedAt,
          createdByUser: run.createdByUser,
          additionalParams: this.maskAdditionalParams(run),
          totals: this.extractTotals(run),
          qualitySummary: run.qualitySummary,
          loaded: run.loaded,
        };
      })
    );
    return { runs: maskedRuns };
  }

  async toProjectRunsResponse(
    runs: ProjectDataMartRunDto[],
    projectId: string
  ): Promise<ProjectDataMartRunsResponseApiDto> {
    const secretFieldsCache: SecretFieldsCache = new Map();
    const maskedRuns = await Promise.all(
      runs.map(async item => {
        const maskedDefinitionRun = await this.maskDefinitionRun(
          item.run.definitionRun,
          projectId,
          secretFieldsCache
        );
        return {
          id: item.run.id,
          status: item.run.status,
          type: item.run.type,
          runType: item.run.runType,
          dataMartId: item.run.dataMartId,
          dataMart: item.dataMart,
          definitionRun: maskedDefinitionRun || item.run.definitionRun,
          reportId: item.run.reportId,
          reportDefinition: item.run.reportDefinition,
          insightId: item.run.insightId,
          insightDefinition: item.run.insightDefinition || null,
          insightTemplateId: item.run.insightTemplateId,
          insightTemplateDefinition: item.run.insightTemplateDefinition || null,
          aiSourceDefinition: item.run.aiSourceDefinition,
          logs: item.run.logs,
          errors: item.run.errors,
          createdAt: item.run.createdAt,
          startedAt: item.run.startedAt,
          finishedAt: item.run.finishedAt,
          createdByUser: item.run.createdByUser,
          additionalParams: this.maskAdditionalParams(item.run),
          totals: this.extractTotals(item.run),
          qualitySummary: item.run.qualitySummary,
          loaded: item.run.loaded,
        };
      })
    );
    return { runs: maskedRuns };
  }

  toListDataMartsByConnectorNameCommand(
    connectorName: string,
    context: AuthorizationContext
  ): ListDataMartsByConnectorNameCommand {
    return new ListDataMartsByConnectorNameCommand(
      connectorName,
      context.projectId,
      context.userId,
      context.roles ?? []
    );
  }

  toGetDataMartRunCommand(
    dataMartId: string,
    runId: string,
    context: AuthorizationContext
  ): GetDataMartRunCommand {
    return new GetDataMartRunCommand(
      dataMartId,
      context.projectId,
      runId,
      context.userId,
      context.roles ?? []
    );
  }

  async toRunResponse(
    run: DataMartRunDto,
    projectId: string,
    secretFieldsCache: SecretFieldsCache = new Map()
  ): Promise<DataMartRunResponseApiDto> {
    const maskedDefinitionRun = await this.maskDefinitionRun(
      run.definitionRun,
      projectId,
      secretFieldsCache
    );
    return {
      id: run.id,
      status: run.status,
      type: run.type,
      runType: run.runType,
      dataMartId: run.dataMartId,
      definitionRun: maskedDefinitionRun || run.definitionRun,
      reportId: run.reportId,
      reportDefinition: run.reportDefinition,
      insightId: run.insightId,
      insightDefinition: run.insightDefinition,
      insightTemplateId: run.insightTemplateId,
      insightTemplateDefinition: run.insightTemplateDefinition,
      aiSourceDefinition: run.aiSourceDefinition,
      logs: run.logs,
      errors: run.errors,
      createdAt: run.createdAt,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      createdByUser: run.createdByUser,
      additionalParams: this.maskAdditionalParams(run),
      totals: this.extractTotals(run),
      qualitySummary: run.qualitySummary,
      loaded: run.loaded,
    };
  }

  async toRunDetailResponse(
    run: DataMartRunDto,
    projectId: string
  ): Promise<DataMartRunDetailResponseApiDto> {
    return {
      ...(await this.toRunResponse(run, projectId)),
      dataQuality: run.dataQuality,
    };
  }

  toUpdateOwnersCommand(
    id: string,
    context: AuthorizationContext,
    dto: UpdateDataMartOwnersApiDto
  ): UpdateDataMartOwnersCommand {
    return new UpdateDataMartOwnersCommand(
      id,
      context.projectId,
      dto.businessOwnerIds,
      dto.technicalOwnerIds,
      context.userId,
      context.roles ?? []
    );
  }

  /**
   * Masks the connector definition snapshot a run was executed with.
   *
   * `projectId` is what makes a CUSTOM connector resolvable: its specification lives in
   * the project, not in the bundle. Without it the lookup takes the bundled-only path,
   * 404s, and {@link ConnectorSecretService.mask} correctly fails closed by masking EVERY
   * configuration value — so run history showed `**********` for dates, account ids and
   * node params, and logged a warning per run per page load, while GET /data-marts/:id
   * rendered the same definition properly. It is required here, so a caller without one does
   * not compile.
   */
  private async maskDefinitionRun(
    definitionRun: DataMartDefinition | null | undefined,
    projectId: string,
    secretFieldsCache: SecretFieldsCache
  ): Promise<DataMartDefinition | undefined> {
    if (definitionRun && isConnectorDefinition(definitionRun)) {
      return this.connectorSecretService.mask(projectId, definitionRun, secretFieldsCache);
    }

    return undefined;
  }

  private maskAdditionalParams(run: DataMartRunDto): Record<string, unknown> | null {
    // Whitelist only what is safe to expose; every other key (internal run params) is
    // dropped. `totals` are surfaced at the TOP LEVEL of the response (see extractTotals),
    // so they are removed here: runs recorded in the httpData shape expose that subtree minus
    // totals; MCP_QUERY runs expose their `mcpQuery` subtree (response summary + request config,
    // no result-row values); report runs expose nothing (their only safe-to-expose key
    // was `totals`).
    if (usesHttpDataRunShape(run.type)) {
      const httpData = run.additionalParams?.[HTTP_DATA_PARAMS_KEY] as
        | Record<string, unknown>
        | undefined;
      if (!httpData) {
        return null;
      }
      const { totals: _totals, ...rest } = httpData;
      return { [HTTP_DATA_PARAMS_KEY]: rest };
    }
    // MCP_QUERY runs expose their `mcpQuery` subtree: response summary (column names, counts,
    // truncated) + the request query payload. It contains NO result-row values, so it is safe
    // to surface (unlike raw run params, which stay masked).
    if (run.type === DataMartRunType.MCP_QUERY) {
      const mcpQuery = run.additionalParams?.[MCP_QUERY_PARAMS_KEY] as
        | Record<string, unknown>
        | undefined;
      return mcpQuery ? { [MCP_QUERY_PARAMS_KEY]: mcpQuery } : null;
    }
    return null;
  }

  /**
   * Grand-totals summary, surfaced at the top level of the run response. Report runs persist
   * it as `additionalParams.totals`; runs recorded in the httpData shape nest it inside the
   * `httpData` subtree.
   */
  private extractTotals(
    run: DataMartRunDto
  ): Record<string, number | string | boolean | null> | null {
    const totals = usesHttpDataRunShape(run.type)
      ? (run.additionalParams?.[HTTP_DATA_PARAMS_KEY] as Record<string, unknown> | undefined)
          ?.totals
      : run.additionalParams?.totals;
    return (totals as Record<string, number | string | boolean | null> | undefined) ?? null;
  }
}

/**
 * Keys a connector writes for its own use, such as the short link cache (up to 200 URL pairs, 24 KiB).
 * They mean nothing to API clients and would bloat every Data Mart response and the Run sheet's
 * State Info block, so they stay out of the wire format.
 */
const CONNECTOR_OWNED_STATE_KEYS: readonly string[] = ['shortLinks', 'sliceCheckpoint'];

function omitConnectorOwnedState(
  connectorState?: ConnectorStateData
): ConnectorStateData | undefined {
  if (!connectorState) {
    return connectorState;
  }
  const strip = (state: Record<string, unknown>): Record<string, unknown> =>
    Object.fromEntries(
      Object.entries(state).filter(([key]) => !CONNECTOR_OWNED_STATE_KEYS.includes(key))
    );
  return {
    ...connectorState,
    ...(connectorState.state ? { state: strip(connectorState.state) } : {}),
    ...(connectorState.states
      ? { states: connectorState.states.map(item => ({ ...item, state: strip(item.state) })) }
      : {}),
  };
}
