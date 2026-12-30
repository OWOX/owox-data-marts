import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseBoolPipe,
  ParseIntPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Auth, AuthContext, AuthorizationContext, Role, Strategy, ViewOnlySafe } from '../../idp';
import { SingleQuery } from '../../common/decorators/single-query.decorator';
import {
  BlendableSchemaDto,
  JoinPathLevelDto,
  JoinPathSearchDto,
} from '../dto/domain/blendable-schema.dto';
import { BatchDataMartHealthStatusRequestApiDto } from '../dto/presentation/batch-data-mart-health-status-request-api.dto';
import { BatchDataMartHealthStatusResponseApiDto } from '../dto/presentation/batch-data-mart-health-status-response-api.dto';
import { CreateDataMartRequestApiDto } from '../dto/presentation/create-data-mart-request-api.dto';
import { CreateDataMartResponseApiDto } from '../dto/presentation/create-data-mart-response-api.dto';
import { DataMartResponseApiDto } from '../dto/presentation/data-mart-response-api.dto';
import { DataMartRunDetailResponseApiDto } from '../dto/presentation/data-mart-run-response-api.dto';
import { DataMartRunsResponseApiDto } from '../dto/presentation/data-mart-runs-response-api.dto';
import { DataMartValidationResponseApiDto } from '../dto/presentation/data-mart-validation-response-api.dto';
import { ListDataMartsQueryApiDto } from '../dto/presentation/list-data-marts-query-api.dto';
import { PaginatedDataMartsResponseApiDto } from '../dto/presentation/paginated-data-marts-response-api.dto';
import { RunDataMartRequestApiDto } from '../dto/presentation/run-data-mart-request-api.dto';
import { RunDataMartResponseApiDto } from '../dto/presentation/run-data-mart-response-api.dto';
import { UpdateDataMartDefinitionApiDto } from '../dto/presentation/update-data-mart-definition-api.dto';
import { UpdateBlendedFieldsConfigApiDto } from '../dto/presentation/update-blended-fields-config-api.dto';
import { UpdateDataMartDescriptionApiDto } from '../dto/presentation/update-data-mart-description-api.dto';
import { UpdateDataMartIconApiDto } from '../dto/presentation/update-data-mart-icon-api.dto';
import { UpdateDataMartOwnersApiDto } from '../dto/presentation/update-data-mart-owners-api.dto';
import {
  UpdateDataMartSchemaApiDto,
  UpdateDataMartSchemaResponseApiDto,
} from '../dto/presentation/update-data-mart-schema-api.dto';
import {
  ValidateFormulaApiDto,
  ValidateFormulaResponseApiDto,
} from '../dto/presentation/validate-formula.api.dto';
import { UpdateDataMartTitleApiDto } from '../dto/presentation/update-data-mart-title-api.dto';
import { DataMartMapper } from '../mappers/data-mart.mapper';
import { BatchDataMartHealthStatusService } from '../use-cases/batch-data-mart-health-status.service';
import { CancelDataMartRunService } from '../use-cases/cancel-data-mart-run.service';
import { CreateDataMartService } from '../use-cases/create-data-mart.service';
import { DeleteDataMartService } from '../use-cases/delete-data-mart.service';
import { GetDataMartRunService } from '../use-cases/get-data-mart-run.service';
import { GetDataMartService } from '../use-cases/get-data-mart.service';
import { GetDataMartInputSourceChangeImpactService } from '../use-cases/get-data-mart-input-source-change-impact.service';
import { DataMartInputSourceChangeImpactResponseApiDto } from '../dto/presentation/data-mart-input-source-change-impact-response-api.dto';
import { GetDataMartMemberAccessService } from '../use-cases/get-data-mart-member-access.service';
import { DataMartMemberAccessResponseApiDto } from '../dto/presentation/data-mart-member-access-response-api.dto';
import { ListDataMartRunsService } from '../use-cases/list-data-mart-runs.service';
import { ListDataMartsByConnectorNameService } from '../use-cases/list-data-marts-by-connector-name.service';
import { ListDataMartsService } from '../use-cases/list-data-marts.service';
import { PublishDataMartService } from '../use-cases/publish-data-mart.service';
import { RunDataMartService } from '../use-cases/run-data-mart.service';
import { UpdateDataMartDefinitionService } from '../use-cases/update-data-mart-definition.service';
import { UpdateDataMartDescriptionService } from '../use-cases/update-data-mart-description.service';
import { UpdateDataMartIconService } from '../use-cases/update-data-mart-icon.service';
import { GetConnectorTargetConflictService } from '../use-cases/get-connector-target-conflict.service';
import {
  ConnectorTargetConflictQueryApiDto,
  ConnectorTargetConflictResponseApiDto,
} from '../dto/presentation/connector-target-conflict-api.dto';
import { GetBlendableSchemaService } from '../use-cases/get-blendable-schema.service';
import { GetJoinPathChildrenService } from '../use-cases/get-join-path-children.service';
import { ResolveJoinPathsService } from '../use-cases/resolve-join-paths.service';
import { SearchJoinPathsService } from '../use-cases/search-join-paths.service';
import { ResolveJoinPathsRequestApiDto } from '../dto/presentation/resolve-join-paths-request-api.dto';
import { UpdateBlendedFieldsConfigService } from '../use-cases/update-blended-fields-config.service';
import { UpdateDataMartSchemaService } from '../use-cases/update-data-mart-schema.service';
import { UpdateDataMartOwnersService } from '../use-cases/update-data-mart-owners.service';
import { UpdateAvailabilityService } from '../use-cases/update-availability.service';
import { UpdateDataMartAvailabilityApiDto } from '../dto/presentation/update-availability-api.dto';
import { MemberOwnershipWarningsService } from '../services/member-ownership-warnings.service';
import { UpdateDataMartTitleService } from '../use-cases/update-data-mart-title.service';
import { ValidateDataMartDefinitionService } from '../use-cases/validate-data-mart-definition.service';
import { ValidateFormulaService } from '../use-cases/validate-formula.service';
import { RefreshDataMartDataLastUpdatedService } from '../use-cases/refresh-data-mart-data-last-updated.service';
import { BatchDataMartDataLastUpdatedResponseApiDto } from '../dto/presentation/data-mart-data-last-updated-response-api.dto';
import { RefreshDataMartDataLastUpdatedRequestApiDto } from '../dto/presentation/refresh-data-mart-data-last-updated-request-api.dto';
import { DataMartAiHelperAvailabilityResponseApiDto } from '../dto/presentation/data-mart-ai-helper-availability-response-api.dto';
import { AiInsightsConfigService } from '../../common/ai-insights/services/ai-insights-config.service';
import { ContextAccessService } from '../services/context/context-access.service';
import { UpdateEntityContextsRequestApiDto } from '../dto/presentation/context-api.dto';
import {
  BatchDataMartHealthStatusSpec,
  RefreshDataMartDataLastUpdatedSpec,
  CancelDataMartRunSpec,
  CreateDataMartSpec,
  DeleteDataMartSpec,
  GetBlendableSchemaSpec,
  GetJoinPathChildrenSpec,
  ResolveJoinPathsSpec,
  SearchJoinPathsSpec,
  GetConnectorTargetConflictSpec,
  GetMemberOwnershipWarningsSpec,
  GetDataMartRunByIdSpec,
  GetDataMartRunsSpec,
  GetDataMartSpec,
  GetDataMartInputSourceChangeImpactSpec,
  GetDataMartMemberAccessSpec,
  ListDataMartsByConnectorNameSpec,
  ListDataMartsSpec,
  PublishDataMartSpec,
  RunDataMartSpec,
  UpdateBlendedFieldsConfigSpec,
  UpdateDataMartAvailabilitySpec,
  UpdateDataMartContextsSpec,
  UpdateDataMartDefinitionSpec,
  UpdateDataMartDescriptionSpec,
  UpdateDataMartIconSpec,
  UpdateDataMartSchemaSpec,
  UpdateDataMartOwnersSpec,
  UpdateDataMartTitleSpec,
  ValidateDataMartDefinitionSpec,
  ValidateFormulaSpec,
  DataMartAiHelperAvailabilitySpec,
} from './spec/data-mart.api';

@Controller('data-marts')
@ApiTags('DataMarts')
export class DataMartController {
  constructor(
    private readonly createDataMartService: CreateDataMartService,
    private readonly listDataMartsService: ListDataMartsService,
    private readonly getDataMartService: GetDataMartService,
    private readonly getInputSourceChangeImpactService: GetDataMartInputSourceChangeImpactService,
    private readonly getMemberAccessService: GetDataMartMemberAccessService,
    private readonly updateDefinitionService: UpdateDataMartDefinitionService,
    private readonly updateTitleService: UpdateDataMartTitleService,
    private readonly updateDescriptionService: UpdateDataMartDescriptionService,
    private readonly updateIconService: UpdateDataMartIconService,
    private readonly publishDataMartService: PublishDataMartService,
    private readonly deleteDataMartService: DeleteDataMartService,
    private readonly mapper: DataMartMapper,
    private readonly runDataMartService: RunDataMartService,
    private readonly validateDefinitionService: ValidateDataMartDefinitionService,
    private readonly updateSchemaService: UpdateDataMartSchemaService,
    private readonly validateFormulaService: ValidateFormulaService,
    private readonly getDataMartRunsService: ListDataMartRunsService,
    private readonly getDataMartRunService: GetDataMartRunService,
    private readonly cancelDataMartRunService: CancelDataMartRunService,
    private readonly listDataMartsByConnectorNameService: ListDataMartsByConnectorNameService,
    private readonly batchDataMartHealthStatusService: BatchDataMartHealthStatusService,
    private readonly updateOwnersService: UpdateDataMartOwnersService,
    private readonly updateAvailabilityService: UpdateAvailabilityService,
    private readonly memberOwnershipWarningsService: MemberOwnershipWarningsService,
    private readonly getBlendableSchemaService: GetBlendableSchemaService,
    private readonly getJoinPathChildrenService: GetJoinPathChildrenService,
    private readonly resolveJoinPathsService: ResolveJoinPathsService,
    private readonly searchJoinPathsService: SearchJoinPathsService,
    private readonly getConnectorTargetConflictService: GetConnectorTargetConflictService,
    private readonly updateBlendedFieldsConfigService: UpdateBlendedFieldsConfigService,
    private readonly contextAccessService: ContextAccessService,
    private readonly aiInsightsConfig: AiInsightsConfigService,
    private readonly refreshDataLastUpdatedService: RefreshDataMartDataLastUpdatedService
  ) {}

  @Auth(Role.editor(Strategy.INTROSPECT))
  @Post()
  @CreateDataMartSpec()
  async create(
    @AuthContext() context: AuthorizationContext,
    @Body() dto: CreateDataMartRequestApiDto
  ): Promise<CreateDataMartResponseApiDto> {
    const command = this.mapper.toCreateDomainCommand(context, dto);
    const dataMart = await this.createDataMartService.run(command);
    return this.mapper.toCreateResponse(dataMart);
  }

  @Auth(Role.viewer(Strategy.PARSE))
  @Get()
  @ListDataMartsSpec()
  async list(
    @AuthContext() context: AuthorizationContext,
    @Query() query: ListDataMartsQueryApiDto
  ): Promise<PaginatedDataMartsResponseApiDto> {
    const command = this.mapper.toListCommand(
      context,
      query.offset,
      query.ownerFilter,
      query.storageId
    );
    const result = await this.listDataMartsService.run(command);
    return this.mapper.toPaginatedResponse(result);
  }

  @Auth(Role.viewer(Strategy.PARSE))
  @Get('by-connector/:connectorName')
  @ListDataMartsByConnectorNameSpec()
  async listDataMartsByConnectorName(
    @AuthContext() context: AuthorizationContext,
    @Param('connectorName') connectorName: string
  ): Promise<DataMartResponseApiDto[]> {
    const command = this.mapper.toListDataMartsByConnectorNameCommand(connectorName, context);
    const dataMarts = await this.listDataMartsByConnectorNameService.run(command);
    return this.mapper.toResponseList(dataMarts);
  }

  @Auth(Role.admin(Strategy.INTROSPECT))
  @Get('member-ownership-warnings')
  @GetMemberOwnershipWarningsSpec()
  async getMemberOwnershipWarnings(@AuthContext() context: AuthorizationContext) {
    return this.memberOwnershipWarningsService.getWarnings(context.projectId);
  }

  @Auth(Role.viewer(Strategy.PARSE))
  @Get('ai-helper/availability')
  @DataMartAiHelperAvailabilitySpec()
  getAiHelperAvailability(): DataMartAiHelperAvailabilityResponseApiDto {
    return { enabled: this.aiInsightsConfig.isInsightsEnabled() };
  }

  // Declared before ':id' would otherwise be reached, since a literal suffix on the same
  // parameterised path still needs its own route.
  @Auth(Role.editor(Strategy.INTROSPECT))
  @Get(':id/input-source-change-impact')
  @GetDataMartInputSourceChangeImpactSpec()
  async getInputSourceChangeImpact(
    @AuthContext() context: AuthorizationContext,
    @Param('id') id: string
  ): Promise<DataMartInputSourceChangeImpactResponseApiDto> {
    const command = this.mapper.toGetInputSourceChangeImpactCommand(id, context);
    return this.getInputSourceChangeImpactService.run(command);
  }

  // Admin-only: an admin is the one who can act on every answer, including a member's contexts.
  @Auth(Role.admin(Strategy.INTROSPECT))
  @Get(':id/member-access')
  @GetDataMartMemberAccessSpec()
  async getMemberAccess(
    @AuthContext() context: AuthorizationContext,
    @Param('id') id: string
  ): Promise<DataMartMemberAccessResponseApiDto> {
    const command = this.mapper.toGetMemberAccessCommand(id, context);
    const members = await this.getMemberAccessService.run(command);
    return this.mapper.toMemberAccessResponse(members);
  }

  @Auth(Role.viewer(Strategy.PARSE))
  @Get(':id')
  @GetDataMartSpec()
  async get(
    @AuthContext() context: AuthorizationContext,
    @Param('id') id: string
  ): Promise<DataMartResponseApiDto> {
    const command = this.mapper.toGetCommand(id, context);
    const dataMart = await this.getDataMartService.run(command);
    return this.mapper.toResponse(dataMart, context);
  }

  @Auth(Role.editor(Strategy.INTROSPECT))
  @Put(':id/definition')
  @UpdateDataMartDefinitionSpec()
  async updateDefinition(
    @AuthContext() context: AuthorizationContext,
    @Param('id') id: string,
    @Body() dto: UpdateDataMartDefinitionApiDto
  ): Promise<DataMartResponseApiDto> {
    const command = this.mapper.toUpdateDefinitionCommand(id, context, dto);
    const dataMart = await this.updateDefinitionService.run(command);
    return this.mapper.toResponse(dataMart, context);
  }

  @Auth(Role.editor(Strategy.INTROSPECT))
  @Put(':id/title')
  @UpdateDataMartTitleSpec()
  async updateTitle(
    @AuthContext() context: AuthorizationContext,
    @Param('id') id: string,
    @Body() dto: UpdateDataMartTitleApiDto
  ): Promise<DataMartResponseApiDto> {
    const command = this.mapper.toUpdateTitleCommand(id, context, dto);
    const dataMart = await this.updateTitleService.run(command);
    return this.mapper.toResponse(dataMart, context);
  }

  @Auth(Role.editor(Strategy.INTROSPECT))
  @Put(':id/description')
  @UpdateDataMartDescriptionSpec()
  async updateDescription(
    @AuthContext() context: AuthorizationContext,
    @Param('id') id: string,
    @Body() dto: UpdateDataMartDescriptionApiDto
  ): Promise<DataMartResponseApiDto> {
    const command = this.mapper.toUpdateDescriptionCommand(id, context, dto);
    const dataMart = await this.updateDescriptionService.run(command);
    return this.mapper.toResponse(dataMart, context);
  }

  @Auth(Role.editor(Strategy.INTROSPECT))
  @Put(':id/icon')
  @UpdateDataMartIconSpec()
  async updateIcon(
    @AuthContext() context: AuthorizationContext,
    @Param('id') id: string,
    @Body() dto: UpdateDataMartIconApiDto
  ): Promise<DataMartResponseApiDto> {
    const command = this.mapper.toUpdateIconCommand(id, context, dto);
    const dataMart = await this.updateIconService.run(command);
    return this.mapper.toResponse(dataMart, context);
  }

  @Auth(Role.editor(Strategy.INTROSPECT))
  @Put(':id/owners')
  @UpdateDataMartOwnersSpec()
  async updateOwners(
    @AuthContext() context: AuthorizationContext,
    @Param('id') id: string,
    @Body() dto: UpdateDataMartOwnersApiDto
  ): Promise<DataMartResponseApiDto> {
    const command = this.mapper.toUpdateOwnersCommand(id, context, dto);
    const dataMart = await this.updateOwnersService.run(command);
    return this.mapper.toResponse(dataMart, context);
  }

  @Auth(Role.editor(Strategy.INTROSPECT))
  @Put(':id/contexts')
  @UpdateDataMartContextsSpec()
  async updateContexts(
    @AuthContext() context: AuthorizationContext,
    @Param('id') id: string,
    @Body() dto: UpdateEntityContextsRequestApiDto
  ): Promise<void> {
    await this.contextAccessService.updateDataMartContexts(
      id,
      context.projectId,
      dto.contextIds,
      context.userId,
      context.roles ?? []
    );
  }

  @Auth(Role.editor(Strategy.INTROSPECT))
  @Put(':id/publish')
  @PublishDataMartSpec()
  async publish(
    @AuthContext() context: AuthorizationContext,
    @Param('id') id: string
  ): Promise<DataMartResponseApiDto> {
    const command = this.mapper.toPublishCommand(id, context);
    const dataMart = await this.publishDataMartService.run(command);
    return this.mapper.toResponse(dataMart, context);
  }

  @Auth(Role.editor(Strategy.INTROSPECT))
  @Delete(':id')
  @DeleteDataMartSpec()
  async delete(
    @AuthContext() context: AuthorizationContext,
    @Param('id') id: string
  ): Promise<void> {
    const command = this.mapper.toDeleteCommand(id, context);
    await this.deleteDataMartService.run(command);
  }

  @Auth(Role.editor(Strategy.INTROSPECT))
  @Post(':id/manual-run')
  @RunDataMartSpec()
  async manualRun(
    @AuthContext() context: AuthorizationContext,
    @Param('id') id: string,
    @Body() dto: RunDataMartRequestApiDto
  ): Promise<RunDataMartResponseApiDto> {
    const command = this.mapper.toRunCommand(id, context, dto.payload);
    const runId = await this.runDataMartService.run(command);
    return { runId };
  }

  @Auth(Role.editor(Strategy.INTROSPECT))
  @Post(':id/runs/:runId/cancel')
  @CancelDataMartRunSpec()
  @HttpCode(204)
  async cancelRun(
    @AuthContext() context: AuthorizationContext,
    @Param('id') id: string,
    @Param('runId') runId: string
  ): Promise<void> {
    const command = this.mapper.toCancelRunCommand(id, runId, context);
    await this.cancelDataMartRunService.run(command);
  }

  @Auth(Role.editor(Strategy.INTROSPECT))
  @Post(':id/validate-definition')
  @ValidateDataMartDefinitionSpec()
  async validate(
    @AuthContext() context: AuthorizationContext,
    @Param('id') id: string
  ): Promise<DataMartValidationResponseApiDto> {
    const command = this.mapper.toDefinitionValidateCommand(id, context);
    const validationResult = await this.validateDefinitionService.run(command);
    return this.mapper.toDefinitionValidationResponse(validationResult);
  }

  @Auth(Role.editor(Strategy.INTROSPECT))
  @Put(':id/schema')
  @UpdateDataMartSchemaSpec()
  async updateSchema(
    @AuthContext() context: AuthorizationContext,
    @Param('id') id: string,
    @Body() dto: UpdateDataMartSchemaApiDto
  ): Promise<UpdateDataMartSchemaResponseApiDto> {
    const command = this.mapper.toUpdateSchemaCommand(id, context, dto);
    const result = await this.updateSchemaService.run(command);
    return this.mapper.toUpdateSchemaResponse(result, context);
  }

  // POST rather than PUT because it changes nothing: the formula is checked and thrown away.
  @Auth(Role.editor(Strategy.INTROSPECT))
  @Post(':id/schema/validate-formula')
  @HttpCode(200)
  @ValidateFormulaSpec()
  async validateFormula(
    @AuthContext() context: AuthorizationContext,
    @Param('id') id: string,
    @Body() dto: ValidateFormulaApiDto
  ): Promise<ValidateFormulaResponseApiDto> {
    const command = this.mapper.toValidateFormulaCommand(id, context, dto);
    const result = await this.validateFormulaService.run(command);
    return this.mapper.toValidateFormulaResponse(result);
  }

  @Auth(Role.editor(Strategy.INTROSPECT))
  @Put(':id/blended-fields-config')
  @UpdateBlendedFieldsConfigSpec()
  async updateBlendedFieldsConfig(
    @AuthContext() context: AuthorizationContext,
    @Param('id') id: string,
    @Body() dto: UpdateBlendedFieldsConfigApiDto
  ): Promise<DataMartResponseApiDto> {
    const command = this.mapper.toUpdateBlendedFieldsConfigCommand(id, context, dto);
    const result = await this.updateBlendedFieldsConfigService.run(command);
    return this.mapper.toResponse(result, context);
  }

  @Auth(Role.viewer(Strategy.PARSE))
  @Get(':id/runs')
  @GetDataMartRunsSpec()
  async getRunHistory(
    @AuthContext() context: AuthorizationContext,
    @Param('id') id: string,
    @Query('limit') limit: number = 100,
    @Query('offset') offset: number = 0
  ): Promise<DataMartRunsResponseApiDto> {
    const command = this.mapper.toGetDataMartRunsCommand(id, context, limit, offset);
    const runs = await this.getDataMartRunsService.run(command);
    return this.mapper.toRunsResponse(runs, context.projectId);
  }

  @Auth(Role.viewer(Strategy.PARSE))
  @Get(':id/runs/:runId')
  @GetDataMartRunByIdSpec()
  async getRunById(
    @AuthContext() context: AuthorizationContext,
    @Param('id') id: string,
    @Param('runId') runId: string
  ): Promise<DataMartRunDetailResponseApiDto> {
    const command = this.mapper.toGetDataMartRunCommand(id, runId, context);
    const runDto = await this.getDataMartRunService.run(command);
    return this.mapper.toRunDetailResponse(runDto, context.projectId);
  }

  @Auth(Role.viewer(Strategy.INTROSPECT))
  @Post('data-last-updated/refresh')
  @HttpCode(200)
  @RefreshDataMartDataLastUpdatedSpec()
  async refreshDataLastUpdated(
    @AuthContext() context: AuthorizationContext,
    @Body() dto: RefreshDataMartDataLastUpdatedRequestApiDto
  ): Promise<BatchDataMartDataLastUpdatedResponseApiDto> {
    const command = this.mapper.toRefreshDataLastUpdatedCommand(dto, context);
    const results = await this.refreshDataLastUpdatedService.run(command);
    return this.mapper.toBatchDataLastUpdatedResponse(results);
  }

  @Auth(Role.viewer(Strategy.PARSE))
  @ViewOnlySafe()
  @Post('health-status')
  @HttpCode(200)
  @BatchDataMartHealthStatusSpec()
  async getBatchHealthStatus(
    @AuthContext() context: AuthorizationContext,
    @Body() dto: BatchDataMartHealthStatusRequestApiDto
  ): Promise<BatchDataMartHealthStatusResponseApiDto> {
    const command = this.mapper.toBatchHealthStatusCommand(context, dto);
    const domainDto = await this.batchDataMartHealthStatusService.run(command);
    return this.mapper.toBatchHealthStatusResponse(domainDto, context.projectId);
  }

  @Auth(Role.viewer(Strategy.INTROSPECT))
  @Put(':id/availability')
  @HttpCode(204)
  @UpdateDataMartAvailabilitySpec()
  async updateAvailability(
    @AuthContext() context: AuthorizationContext,
    @Param('id') id: string,
    @Body() dto: UpdateDataMartAvailabilityApiDto
  ): Promise<void> {
    await this.updateAvailabilityService.updateDataMartSharing(
      id,
      context.projectId,
      context.userId,
      context.roles ?? [],
      dto.availableForReporting,
      dto.availableForMaintenance
    );
  }

  @Auth(Role.viewer(Strategy.PARSE))
  @Get(':id/blendable-schema')
  @GetBlendableSchemaSpec()
  async getBlendableSchema(
    @AuthContext() context: AuthorizationContext,
    @Param('id') dataMartId: string,
    @Query('includeDraftTargets', new ParseBoolPipe({ optional: true }))
    includeDraftTargets = false,
    @Query('lazyJoinPaths', new ParseBoolPipe({ optional: true }))
    lazyJoinPaths = false
  ): Promise<BlendableSchemaDto> {
    const command = this.mapper.toGetBlendableSchemaCommand(
      dataMartId,
      context,
      includeDraftTargets,
      lazyJoinPaths
    );
    return this.getBlendableSchemaService.run(command);
  }

  @Auth(Role.viewer(Strategy.PARSE))
  @Get(':id/blendable-schema/children')
  @GetJoinPathChildrenSpec()
  async getJoinPathChildren(
    @AuthContext() context: AuthorizationContext,
    @Param('id') dataMartId: string,
    @SingleQuery('path') path = '',
    @Query('includeDraftTargets', new ParseBoolPipe({ optional: true }))
    includeDraftTargets = false
  ): Promise<JoinPathLevelDto> {
    return this.getJoinPathChildrenService.run(
      this.mapper.toGetJoinPathChildrenCommand(dataMartId, context, path, includeDraftTargets)
    );
  }

  @Auth(Role.viewer(Strategy.PARSE))
  @ViewOnlySafe()
  @Post(':id/blendable-schema/resolve')
  @HttpCode(200)
  @ResolveJoinPathsSpec()
  async resolveJoinPaths(
    @AuthContext() context: AuthorizationContext,
    @Param('id') dataMartId: string,
    @Body() dto: ResolveJoinPathsRequestApiDto
  ): Promise<BlendableSchemaDto> {
    return this.resolveJoinPathsService.run(
      this.mapper.toResolveJoinPathsCommand(dataMartId, context, dto)
    );
  }

  @Auth(Role.viewer(Strategy.PARSE))
  @Get(':id/blendable-schema/search')
  @SearchJoinPathsSpec()
  async searchJoinPaths(
    @AuthContext() context: AuthorizationContext,
    @Param('id') dataMartId: string,
    @SingleQuery('q') query?: string,
    @SingleQuery('cursor') cursor?: string,
    @Query('limit', new ParseIntPipe({ optional: true })) limit?: number,
    @Query('includeDraftTargets', new ParseBoolPipe({ optional: true }))
    includeDraftTargets = false
  ): Promise<JoinPathSearchDto> {
    return this.searchJoinPathsService.run(
      this.mapper.toSearchJoinPathsCommand(
        dataMartId,
        context,
        query ?? '',
        cursor || undefined,
        limit,
        includeDraftTargets
      )
    );
  }

  @Auth(Role.editor(Strategy.INTROSPECT))
  @Get(':id/connector-target-conflict')
  @GetConnectorTargetConflictSpec()
  async getConnectorTargetConflict(
    @AuthContext() context: AuthorizationContext,
    @Param('id') dataMartId: string,
    @Query() query: ConnectorTargetConflictQueryApiDto
  ): Promise<ConnectorTargetConflictResponseApiDto> {
    const command = this.mapper.toGetConnectorTargetConflictCommand(
      dataMartId,
      query.fullyQualifiedName,
      context
    );
    const result = await this.getConnectorTargetConflictService.run(command);
    return this.mapper.toConnectorTargetConflictResponse(result);
  }
}
