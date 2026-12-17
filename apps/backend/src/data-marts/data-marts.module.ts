import { MCP_CONNECTORS_FACADE } from './facades/mcp-connectors.facade';
import { McpConnectorsFacadeImpl } from './facades/mcp-connectors.facade.impl';
import { MCP_DATA_MART_MANAGEMENT_FACADE } from './facades/mcp-data-mart-management.facade';
import { McpDataMartManagementFacadeImpl } from './facades/mcp-data-mart-management.facade.impl';
import { MCP_DATA_MART_EXECUTION_FACADE } from './facades/mcp-data-mart-execution.facade';
import { McpDataMartExecutionFacadeImpl } from './facades/mcp-data-mart-execution.facade.impl';
import { MCP_DATA_MART_MODEL_FACADE } from './facades/mcp-data-mart-model.facade';
import { McpDataMartModelFacadeImpl } from './facades/mcp-data-mart-model.facade.impl';
import { McpConnectorConfigurationService } from './services/connector/mcp-connector-configuration.service';
import { McpConnectorMapper } from './mappers/mcp-connector.mapper';
import { McpDataMartManagementMapper } from './mappers/mcp-data-mart-management.mapper';
import { McpDataMartExecutionMapper } from './mappers/mcp-data-mart-execution.mapper';
import { McpDataMartModelMapper } from './mappers/mcp-data-mart-model.mapper';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Module, MiddlewareConsumer } from '@nestjs/common';
import { DataMartController } from './controllers/data-mart.controller';
import { DataStorageController } from './controllers/data-storage.controller';
import { MCP_STORAGE_MANAGEMENT_FACADE } from './facades/mcp-storage-management.facade';
import { McpStorageManagementFacadeImpl } from './facades/mcp-storage-management.facade.impl';
import { McpStorageMapper } from './mappers/mcp-storage.mapper';
import { McpDestinationMapper } from './mappers/mcp-destination.mapper';
import { DataDestinationController } from './controllers/data-destination.controller';
import { ReportAccessService } from './services/report-access.service';
import { AccessDecisionService } from './services/access-decision';
import { AdvancedSearchIndexSyncService } from './services/advanced-search-index-sync.service';
import { DataMartSearchIndexInvalidationService } from './services/data-mart-search-index-invalidation.service';
import { SearchReindexTrigger } from './entities/search/search-reindex-trigger.entity';
import {
  SearchDataDestinationProjectReindexTrigger,
  SearchDataMartProjectReindexTrigger,
  SearchDataStorageProjectReindexTrigger,
  SearchReportProjectReindexTrigger,
} from './entities/search/search-project-reindex-trigger.entity';
import { UpdateAvailabilityService } from './use-cases/update-availability.service';
import { MemberOwnershipWarningsService } from './services/member-ownership-warnings.service';
import { LookerStudioConnectorController } from './controllers/external/looker-studio-connector.controller';
import { HttpDataController } from './controllers/external/http-data.controller';
import { HttpDataMapper } from './mappers/http-data.mapper';
import { StreamHttpDataService } from './use-cases/stream-http-data.service';
import { HttpDataStreamWriter } from './services/http-data/http-data-stream-writer.service';
import { HttpDataRequestValidator } from './services/http-data/http-data-request-validator.service';
import { HttpDataColumnResolver } from './services/http-data/http-data-column-resolver.service';
import { HttpDataColumnValidator } from './services/http-data/http-data-column-validator.service';
import { MarkdownParserController } from './controllers/markdown-parser.controller';
import { ProjectDataMartRunsController } from './controllers/project-data-mart-runs.controller';
import { ProjectInsightTemplatesController } from './controllers/project-insight-templates.controller';
import { ProjectReportsController } from './controllers/project-reports.controller';
import { ProjectScheduledTriggersController } from './controllers/project-scheduled-triggers.controller';
import { ReportController } from './controllers/report.controller';
import { InsightController } from './controllers/insight.controller';
import { AiAssistantController } from './controllers/ai-assistant.controller';
import { AiAssistantRunTriggerController } from './controllers/ai-assistant-run-trigger.controller';
import { InsightArtifactController } from './controllers/insight-artifact.controller';
import { InsightArtifactSqlPreviewTriggerController } from './controllers/insight-artifact-sql-preview-trigger.controller';
import { InsightTemplateController } from './controllers/insight-template.controller';
import { ScheduledTriggerController } from './controllers/scheduled-trigger.controller';
import { SyncDataMartsByGcpTrigger } from './entities/legacy-data-marts/sync-data-marts-by-gcp-trigger.entity';
import { SyncGcpStoragesForProjectTrigger } from './entities/legacy-data-marts/sync-gcp-storages-for-project-trigger.entity';
import { OwoxStorageConfigService } from './owox-storage/owox-storage-config.service';
import { InternalProjectBillingService } from './services/project-billing/internal-project-billing.service';
import { LicenseProjectBillingService } from './services/project-billing/license-project-billing.service';
import { RestrictedProjectBillingService } from './services/project-billing/restricted-project-billing.service';
import { projectBillingProvider } from './services/project-billing/project-billing.providers';
import { SyncDataMartsByGcpTriggerHandler } from './services/legacy-data-marts/sync-data-marts-by-gcp-trigger.handler';
import { SyncGcpStoragesForProjectTriggerHandler } from './services/legacy-data-marts/sync-gcp-storages-for-project-trigger.handler';
import { LegacyDataMartsService } from './services/legacy-data-marts/legacy-data-marts.service';
import { ReportDataCacheService } from './services/report-data-cache.service';
import { UserProjectionsFetcherService } from './services/user-projections-fetcher.service';
import { McpDataCatalogSummaryService } from './services/mcp-data-catalog-summary.service';
import { CreateDataMartService } from './use-cases/create-data-mart.service';
import { DeleteLegacyDataMartService } from './use-cases/legacy-data-marts/delete-legacy-data-mart.service';
import { MoveLegacyDataStorageService } from './use-cases/legacy-data-marts/move-legacy-data-storage.service';
import { SyncLegacyGcpStoragesForProjectService } from './use-cases/legacy-data-marts/sync-legacy-gcp-storages-for-project.service';
import { ListDataMartsService } from './use-cases/list-data-marts.service';
import { QueryDataMartService } from './use-cases/query-data-mart.service';
import { PreviewDataMartService } from './use-cases/preview-data-mart.service';
import { DataMartPreviewController } from './controllers/data-mart-preview.controller';
import { SummarizeMcpDataCatalogService } from './use-cases/summarize-mcp-data-catalog.service';
import { MCP_DATA_MARTS_FACADE } from './facades/mcp-data-marts.facade';
import { MCP_CONTEXTS_FACADE } from './facades/mcp-contexts.facade';
import { MCP_CUSTOM_CONNECTORS_FACADE } from './facades/mcp-custom-connectors.facade';
import { McpCustomConnectorsFacadeImpl } from './facades/mcp-custom-connectors.facade.impl';
import { MCP_PROJECT_MEMBERS_FACADE } from './facades/mcp-project-members.facade';
import { McpProjectMembersFacadeImpl } from './facades/mcp-project-members.facade.impl';
import { McpContextsFacadeImpl } from './facades/mcp-contexts.facade.impl';
import { McpDataMartsFacadeImpl } from './facades/mcp-data-marts.facade.impl';
import { MCP_DATA_DESTINATIONS_FACADE } from './facades/mcp-data-destinations.facade';
import { McpDataDestinationsFacadeImpl } from './facades/mcp-data-destinations.facade.impl';
import { MCP_REPORTS_FACADE } from './facades/mcp-reports.facade';
import { McpReportsFacadeImpl } from './facades/mcp-reports.facade.impl';
import { MCP_SCHEDULED_TRIGGERS_FACADE } from './facades/mcp-scheduled-triggers.facade';
import { McpScheduledTriggersFacadeImpl } from './facades/mcp-scheduled-triggers.facade.impl';
import { ListDataMartsByConnectorNameService } from './use-cases/list-data-marts-by-connector-name.service';
import { ListProjectDataMartRunsService } from './use-cases/list-project-data-mart-runs.service';
import { ListProjectInsightTemplatesService } from './use-cases/list-project-insight-templates.service';
import { ListProjectScheduledTriggersService } from './use-cases/list-project-scheduled-triggers.service';
import { GetDataMartService } from './use-cases/get-data-mart.service';
import { GetDataMartInputSourceChangeImpactService } from './use-cases/get-data-mart-input-source-change-impact.service';
import { GetDataMartMemberAccessService } from './use-cases/get-data-mart-member-access.service';
import { DataMartMapper } from './mappers/data-mart.mapper';
import { McpDataCatalogSummaryMapper } from './mappers/mcp-data-catalog-summary.mapper';
import { ScheduledTriggerMapper } from './mappers/scheduled-trigger.mapper';
import { DataStorageService } from './services/data-storage.service';
import { DataStorageMapper } from './mappers/data-storage.mapper';
import { DataDestinationService } from './services/data-destination.service';
import { DataDestinationMapper } from './mappers/data-destination.mapper';
import { ReportMapper } from './mappers/report.mapper';
import { GetDataStorageService } from './use-cases/get-data-storage.service';
import { CreateDataStorageService } from './use-cases/create-data-storage.service';
import { CreateOwoxStorageService } from './use-cases/create-owox-storage.service';
import { GetOwoxStorageUsageService } from './use-cases/get-owox-storage-usage.service';
import { DeleteOwoxStorageTableService } from './use-cases/delete-owox-storage-table.service';
import { RestoreOwoxStorageService } from './use-cases/restore-owox-storage.service';
import { UpdateDataStorageService } from './use-cases/update-data-storage.service';
import { GetDataDestinationService } from './use-cases/get-data-destination.service';
import { CreateDataDestinationService } from './use-cases/create-data-destination.service';
import { UpdateDataDestinationService } from './use-cases/update-data-destination.service';
import { CreateReportService } from './use-cases/create-report.service';
import { GetReportService } from './use-cases/get-report.service';
import { ListReportsByDataMartService } from './use-cases/list-reports-by-data-mart.service';
import { ListReportsByProjectService } from './use-cases/list-reports-by-project.service';
import { ListReportsByInsightTemplateService } from './use-cases/list-reports-by-insight-template.service';
import { DeleteReportService } from './use-cases/delete-report.service';
import { RunReportService } from './use-cases/run-report.service';
import { ReportExecutionPolicyResolver } from './use-cases/report-execution-policy.resolver';
import { UpdateReportService } from './use-cases/update-report.service';
import { CreateScheduledTriggerService } from './use-cases/create-scheduled-trigger.service';
import { GetScheduledTriggerService } from './use-cases/get-scheduled-trigger.service';
import { ListScheduledTriggersService } from './use-cases/list-scheduled-triggers.service';
import { UpdateScheduledTriggerService } from './use-cases/update-scheduled-trigger.service';
import { DeleteScheduledTriggerService } from './use-cases/delete-scheduled-trigger.service';
import { DataMart } from './entities/data-mart.entity';
import { DataMartBusinessOwner } from './entities/data-mart-business-owner.entity';
import { DataMartTechnicalOwner } from './entities/data-mart-technical-owner.entity';
import { StorageOwner } from './entities/storage-owner.entity';
import { ManagedStorage } from './entities/managed-storage.entity';
import { ManagedStorageService } from './owox-storage/managed-storage.service';
import { OwoxStorageIdentity } from './owox-storage/owox-storage-identity.service';
import { OwoxStorageReadinessService } from './owox-storage/owox-storage-readiness.service';
import { OwoxStorageProvisioningClient } from './owox-storage/engine/owox-storage-provisioning.client';
import { BigQueryManagedStorageEngine } from './owox-storage/engine/bigquery-managed-storage.engine';
import { MANAGED_STORAGE_ENGINE } from './owox-storage/engine/managed-storage-engine';
import { OwoxStorageUsageService } from './owox-storage/owox-storage-usage.service';
import { OwoxStorageLifecycleService } from './owox-storage/owox-storage-lifecycle.service';
import { OwoxStorageLifecycleProcessor } from './system-triggers/processors/owox-storage-lifecycle.processor';
import { DestinationOwner } from './entities/destination-owner.entity';
import { ReportOwner } from './entities/report-owner.entity';
import { DataStorage } from './entities/data-storage.entity';
import { DataMartRun } from './entities/data-mart-run.entity';
import { DataQualityRunTrigger } from './entities/data-quality-run-trigger.entity';
import { AiAssistantSession } from './entities/ai-assistant-session.entity';
import { AiAssistantMessage } from './entities/ai-assistant-message.entity';
import { AiAssistantContext } from './entities/ai-assistant-context.entity';
import { AiAssistantRunTrigger } from './entities/ai-assistant-run-trigger.entity';
import { AiAssistantApplyAction } from './entities/ai-assistant-apply-action.entity';
import { dataStorageFacadesProviders } from './data-storage-types/data-storage-facades';
import {
  DATA_QUALITY_SQL_DIALECT_RESOLVER,
  DATA_MART_DEFINITION_RESOLVER,
  dataStorageResolverProviders,
} from './data-storage-types/data-storage-providers';
import { dataDestinationFacadesProviders } from './data-destination-types/data-destination-facades';
import { dataDestinationResolverProviders } from './data-destination-types/data-destination-providers';
import { DataDestinationSecretKeyRotatorFacade } from './data-destination-types/facades/data-destination-secret-key-rotator.facade';
import { scheduledTriggerProviders } from './scheduled-trigger-types/scheduled-trigger-providers';
import { scheduledTriggerFacadesProviders } from './scheduled-trigger-types/scheduled-trigger-facades';
import { UpdateDataMartDefinitionService } from './use-cases/update-data-mart-definition.service';
import { DataMartService } from './services/data-mart.service';
import { ScheduledTriggerService } from './services/scheduled-trigger.service';
import { PublishDataMartService } from './use-cases/publish-data-mart.service';
import { UpdateBlendedFieldsConfigService } from './use-cases/update-blended-fields-config.service';
import { UpdateDataMartDescriptionService } from './use-cases/update-data-mart-description.service';
import { UpdateDataMartIconService } from './use-cases/update-data-mart-icon.service';
import { UpdateDataMartOwnersService } from './use-cases/update-data-mart-owners.service';
import { UpdateDataMartTitleService } from './use-cases/update-data-mart-title.service';
import { ListDataStoragesService } from './use-cases/list-data-storages.service';
import { ListDataDestinationsService } from './use-cases/list-data-destinations.service';
import { DeleteDataStorageService } from './use-cases/delete-data-storage.service';
import { DeleteDataDestinationService } from './use-cases/delete-data-destination.service';
import { GetDataDestinationImpactService } from './use-cases/get-data-destination-impact.service';
import { PublishDataStorageDraftsService } from './use-cases/publish-data-storage-drafts.service';
import { RotateSecretKeyService } from './use-cases/rotate-secret-key.service';
import { DeleteDataMartService } from './use-cases/delete-data-mart.service';
import { DataDestination } from './entities/data-destination.entity';
import { Report } from './entities/report.entity';
import { Insight } from './entities/insight.entity';
import { InsightArtifact } from './entities/insight-artifact.entity';
import { InsightArtifactSqlPreviewTrigger } from './entities/insight-artifact-sql-preview-trigger.entity';
import { InsightTemplate } from './entities/insight-template.entity';
import { InsightTemplateSourceEntity } from './entities/insight-template-source.entity';
import { ConnectorController } from './controllers/connector.controller';
import { ConnectorDefinitionController } from './controllers/connector-definition.controller';
import { AvailableConnectorService } from './use-cases/connector/available-connector.service';
import { ConnectorService } from './services/connector/connector.service';
import { ConnectorDefinitionService } from './services/connector/connector-definition.service';
import { ConnectorTestService } from './services/connector/connector-test.service';
import { ConnectorDefinition } from './entities/connector-definition.entity';
import { ConnectorDefinitionVersion } from './entities/connector-definition-version.entity';
import { ConnectorExecutionService } from './services/connector/connector-execution.service';
import { ConnectorRunService } from './services/connector/connector-run.service';
import { ConnectorExecutorService } from './services/connector/connector-executor.service';
import { ConnectorProcessSpawnerService } from './services/connector/connector-process-spawner.service';
import { ConnectorStorageConfigService } from './services/connector/connector-storage-config.service';
import { ConnectorSourceConfigService } from './services/connector/connector-source-config.service';
import { ConnectorCredentialInjectorService } from './services/connector/connector-credential-injector.service';
import { SourceCredentialInjectorService } from './services/connector/source-credential-injector.service';
import { SourceCredentialRotationLeaseService } from './services/connector/source-credential-rotation-lease.service';
import { ConnectorPreviewCredentialsService } from './services/connector/connector-preview-credentials.service';
import { ConnectorMapper } from './mappers/connector.mapper';
import { ConnectorDefinitionMapper } from './mappers/connector-definition.mapper';
import { SpecificationConnectorService } from './use-cases/connector/specification-connector.service';
import { FieldsConnectorService } from './use-cases/connector/fields-connector.service';
import { ConnectorFieldsPreviewService } from './services/connector/connector-fields-preview.service';
import { ConnectorFieldOptionsPreviewService } from './services/connector/connector-field-options-preview.service';
import { RunDataMartService } from './use-cases/run-data-mart.service';
import { CancelDataMartRunService } from './use-cases/cancel-data-mart-run.service';
import { ValidateDataMartDefinitionService } from './use-cases/validate-data-mart-definition.service';
import { ActualizeDataMartSchemaService } from './use-cases/actualize-data-mart-schema.service';
import { UpdateDataMartSchemaService } from './use-cases/update-data-mart-schema.service';
import { ValidateFormulaService } from './use-cases/validate-formula.service';
import { CalculatedFieldValidatorService } from './calculated-fields/calculated-field-validator.service';
import { GenerateDataMartMetadataService } from './use-cases/generate-data-mart-metadata.service';
import { SqlDryRunService } from './use-cases/sql-dry-run.service';
import { DataMartSchemaParserFacade } from './data-storage-types/facades/data-mart-schema-parser-facade.service';
import { DataMartScheduledTrigger } from './entities/data-mart-scheduled-trigger.entity';
import { ScheduledTriggersHandlerService } from './services/scheduled-triggers-handler.service';
import { ReportService } from './services/report.service';
import { LookerStudioReportService } from './services/looker-studio-report.service';
import { InsightService } from './services/insight.service';
import { InsightArtifactService } from './services/insight-artifact.service';
import { InsightArtifactSqlPreviewTriggerHandlerService } from './services/insight-artifact-sql-preview-trigger-handler.service';
import { InsightArtifactSqlPreviewTriggerService } from './services/insight-artifact-sql-preview-trigger.service';
import { InsightTemplateService } from './services/insight-template.service';
import { InsightTemplateSourceUsageService } from './services/insight-template-source-usage.service';
import { InsightTemplateValidationService } from './services/insight-template-validation.service';
import { TemplatePlaceholderValidator } from './services/template-edit-placeholder-tags/template-placeholder-validator.service';
import { TemplateTagContractValidator } from './services/template-edit-placeholder-tags/template-tag-contract-validator.service';
import { TemplateTagRenderer } from './services/template-edit-placeholder-tags/template-tag-renderer.service';
import { TemplateTemplateAssembler } from './services/template-edit-placeholder-tags/template-template-assembler.service';
import { TemplateFinalValidator } from './services/template-edit-placeholder-tags/template-final-validator.service';
import { TemplatePlaceholderTagsRendererService } from './services/template-edit-placeholder-tags/template-placeholder-tags-renderer.service';
import { TemplateFullReplaceApplyService } from './services/template-edit-placeholder-tags/template-full-replace-apply.service';
import { TemplateToPlaceholderTagsConverterService } from './services/template-edit-placeholder-tags/template-to-placeholder-tags-converter.service';
import { ConnectorOutputCaptureService } from './connector-types/connector-message/services/connector-output-capture.service';
import { ConnectorMessageParserService } from './connector-types/connector-message/services/connector-message-parser.service';
import { ConnectorStateService } from './connector-types/connector-message/services/connector-state.service';
import { ConnectorState } from './entities/connector-state.entity';
import { ReportDataCache } from './entities/report-data-cache.entity';
import { IdpModule } from '../idp/idp.module';
import { configureOperationTimeouts } from './config/operation-timeouts.config';
import { CommonModule } from '../common/common.module';
import { ConnectorSecretService } from './services/connector/connector-secret.service';
import { DataMartRunService } from './services/data-mart-run.service';
import { SqlDryRunTrigger } from './entities/sql-dry-run-trigger.entity';
import { SqlDryRunTriggerService } from './services/sql-dry-run-trigger.service';
import { SqlDryRunTriggerHandlerService } from './services/sql-dry-run-trigger-handler.service';
import { SqlDryRunTriggerController } from './controllers/sql-dry-run-trigger.controller';
import { SchemaActualizeTrigger } from './entities/schema-actualize-trigger.entity';
import { SchemaActualizeTriggerService } from './services/schema-actualize-trigger.service';
import { SchemaActualizeTriggerHandlerService } from './services/schema-actualize-trigger-handler.service';
import { SchemaActualizeTriggerController } from './controllers/schema-actualize-trigger.controller';
import { PublishDraftsTrigger } from './entities/publish-drafts-trigger.entity';
import { PublishDraftsTriggerService } from './services/publish-drafts-trigger.service';
import { PublishDraftsTriggerHandlerService } from './services/publish-drafts-trigger-handler.service';
import { PublishDraftsTriggerController } from './controllers/publish-drafts-trigger.controller';
import { AiHelperTrigger } from './entities/ai-helper-trigger.entity';
import { AiHelperTriggerService } from './services/ai-helper-trigger.service';
import { AiHelperTriggerHandlerService } from './services/ai-helper-trigger-handler.service';
import { AiHelperTriggerController } from './controllers/ai-helper-trigger.controller';
import { ConnectorLoadReportsService } from './services/connector-load-reports.service';
import { ReportRunService } from './services/report-run.service';
import { LookerStudioReportRunService } from './services/looker-studio-report-run.service';
import { InsightMapper } from './mappers/insight.mapper';
import { InsightArtifactMapper } from './mappers/insight-artifact.mapper';
import { InsightTemplateMapper } from './mappers/insight-template.mapper';
import { InsightTemplateSourceMapper } from './mappers/insight-template-source.mapper';
import { AiAssistantMapper } from './mappers/ai-assistant.mapper';
import { AiAssistantRunTriggerMapper } from './mappers/ai-assistant-run-trigger.mapper';
import { AiAssistantTurnProcessedEventMapper } from './mappers/ai-assistant-turn-processed-event.mapper';
import { AiAssistantApplyActionMapper } from './mappers/ai-assistant-apply-action.mapper';
import { AgentFlowRequestMapper } from './mappers/agent-flow-request.mapper';
import { CreateInsightService } from './use-cases/create-insight.service';
import { CreateInsightWithAiService } from './use-cases/create-insight-with-ai.service';
import { GetInsightService } from './use-cases/get-insight.service';
import { ListInsightsService } from './use-cases/list-insights.service';
import { UpdateInsightService } from './use-cases/update-insight.service';
import { UpdateInsightTitleService } from './use-cases/update-insight-title.service';
import { DeleteInsightService } from './use-cases/delete-insight.service';
import { CreateInsightArtifactService } from './use-cases/create-insight-artifact.service';
import { GetInsightArtifactService } from './use-cases/get-insight-artifact.service';
import { ListInsightArtifactsService } from './use-cases/list-insight-artifacts.service';
import { RunInsightArtifactSqlPreviewService } from './use-cases/run-insight-artifact-sql-preview.service';
import { UpdateInsightArtifactService } from './use-cases/update-insight-artifact.service';
import { UpdateInsightArtifactTitleService } from './use-cases/update-insight-artifact-title.service';
import { DeleteInsightArtifactService } from './use-cases/delete-insight-artifact.service';
import { CreateInsightTemplateService } from './use-cases/create-insight-template.service';
import { GetInsightTemplateService } from './use-cases/get-insight-template.service';
import { ListInsightTemplatesService } from './use-cases/list-insight-templates.service';
import { ListInsightTemplateSourcesService } from './use-cases/list-insight-template-sources.service';
import { UpdateInsightTemplateService } from './use-cases/update-insight-template.service';
import { UpdateInsightTemplateTitleService } from './use-cases/update-insight-template-title.service';
import { CreateInsightTemplateSourceService } from './use-cases/create-insight-template-source.service';
import { UpdateInsightTemplateSourceService } from './use-cases/update-insight-template-source.service';
import { DeleteInsightTemplateSourceService } from './use-cases/delete-insight-template-source.service';
import { DeleteInsightTemplateService } from './use-cases/delete-insight-template.service';
import { HttpDataRunStaleSweepProcessor } from './system-triggers/processors/http-data-run-stale-sweep-processor';
import { RetryInterruptedConnectorRunsProcessor } from './system-triggers/processors/retry-interrupted-connector-runs-processor';
import { RepairBackfillChainsProcessor } from './system-triggers/processors/repair-backfill-chains-processor';
import { LegacyStorageCredentialReader } from './services/storage-credential-conversion/legacy-storage-credential-reader.service';
import { SqlRunService } from './use-cases/sql-run.service';
import { CreateViewService } from './use-cases/create-view.service';
import { aiInsightsProviders } from './ai-insights/ai-insights-providers';
import { InsightExecutionService } from './services/insight-execution.service';
import { RunInsightService } from './use-cases/run-insight.service';
import { RunInsightTemplateService } from './use-cases/run-insight-template.service';
import { GetDataMartRunService } from './use-cases/get-data-mart-run.service';
import { ListDataMartRunsService } from './use-cases/list-data-mart-runs.service';
import { InsightRunTrigger } from './entities/insight-run-trigger.entity';
import { InsightTemplateRunTrigger } from './entities/insight-template-run-trigger.entity';
import { InsightRunTriggerController } from './controllers/insight-run-trigger.controller';
import { InsightTemplateRunTriggerController } from './controllers/insight-template-run-trigger.controller';
import { InsightRunTriggerService } from './services/insight-run-trigger.service';
import { InsightRunTriggerHandlerService } from './services/insight-run-trigger-handler.service';
import { InsightTemplateRunTriggerService } from './services/insight-template-run-trigger.service';
import { InsightTemplateRunTriggerHandlerService } from './services/insight-template-run-trigger-handler.service';
import { InsightTemplateExecutionService } from './services/insight-template-execution.service';
import { ConnectorSourceCredentials } from './entities/connector-source-credentials.entity';
import { ConnectorSourceCredentialsService } from './services/connector/connector-source-credentials.service';
import { ConnectorOauthService } from './services/connector/connector-oauth.service';
import { ConnectSourceOAuthCredentialService } from './use-cases/connect-source-oauth-credential.service';
import { DataMartTableReferenceService } from './services/data-mart-table-reference.service';
import { DataMartSqlReferenceResolver } from './services/data-mart-sql-reference-resolver.service';
import { DataMartSqlReferenceValidator } from './services/data-mart-sql-reference-validator.service';
import { DataMartSchemaInheritanceService } from './services/data-mart-schema-inheritance.service';
import { InsightTemplateSourceDataService } from './services/insight-template-source-data.service';
import { InsightTemplateSourceService } from './services/insight-template-source.service';
import { DataMartSqlTableService } from './services/data-mart-sql-table.service';
import { DataMartTemplateFacadeImpl } from './template/data-mart-template.facade.impl';
import { AiAssistantSessionService } from './services/ai-assistant-session.service';
import { AiAssistantContextService } from './services/ai-assistant-context.service';
import { AiSourceApplyService } from './services/ai-source-apply.service';
import { AiSourceApplyExecutionService } from './services/ai-source-apply-execution.service';
import { AiAssistantRunTriggerService } from './services/ai-assistant-run-trigger.service';
import { CreateAiAssistantSessionService } from './use-cases/create-ai-assistant-session.service';
import { GetAiAssistantSessionService } from './use-cases/get-ai-assistant-session.service';
import { ListAiAssistantSessionsService } from './use-cases/list-ai-assistant-sessions.service';
import { UpdateAiAssistantSessionTitleService } from './use-cases/update-ai-assistant-session-title.service';
import { DeleteAiAssistantSessionService } from './use-cases/delete-ai-assistant-session.service';
import { CreateAiAssistantMessageService } from './use-cases/create-ai-assistant-message.service';
import { ApplyAiAssistantSessionService } from './use-cases/apply-ai-assistant-session.service';

import { SourceResolverToolsService } from './ai-insights/agent-flow/source-resolver-tools.service';
import { BaseSqlHandleResolverService } from './ai-insights/agent-flow/base-sql-handle-resolver.service';
import { AiAssistantSqlOrchestratorService } from './ai-insights/agent-flow/ai-assistant-sql-orchestrator.service';
import { AiAssistantRunTriggerHandlerService } from './services/ai-assistant-run-trigger-handler.service';
import { RunAiAssistantService } from './use-cases/run-ai-assistant.service';
import { InsightArtifactRepository } from './repositories/insight-artifact.repository';
import { DataMartRelationshipRepository } from './repositories/data-mart-relationship.repository';
import { McpDataCatalogSummaryRepository } from './repositories/mcp-data-catalog-summary.repository';
import { AgentFlowService } from './ai-insights/agent-flow/agent-flow.service';
import { AgentFlowAgent } from './ai-insights/agent-flow/agent-flow.agent';
import { AgentFlowPolicySanitizerService } from './ai-insights/agent-flow/agent-flow-policy-sanitizer.service';
import { AgentFlowCreateSourceKeyValidatorService } from './ai-insights/agent-flow/agent-flow-create-source-key-validator.service';
import { AgentFlowProposedActionsTemplateValidatorService } from './ai-insights/agent-flow/agent-flow-proposed-actions-template-validator.service';
import { AgentFlowTemplateEditIntentValidatorService } from './ai-insights/agent-flow/agent-flow-template-edit-intent-validator.service';
import { AgentFlowTemplateValidationFeedbackService } from './ai-insights/agent-flow/agent-flow-template-validation-feedback.service';
import { AgentFlowValidationRetryRulesService } from './ai-insights/agent-flow/agent-flow-validation-retry-rules.service';
import { AgentFlowValidationRetryEngineService } from './ai-insights/agent-flow/agent-flow-validation-retry-engine.service';
import { AgentFlowToolsRegistrar } from './ai-insights/agent-flow/agent-flow-tools.registrar';
import { AgentFlowContextManager } from './services/agent-flow-context-manager.service';
import { AgentFlowPromptBuilder } from './services/agent-flow-prompt-builder.service';
import { AgentFlowHistorySnapshotAgent } from './services/agent-flow-history-snapshot-agent.service';
import { ListTemplateSourcesTool } from './ai-insights/agent-flow/tools/list-template-sources.tool';
import { GetTemplateContentTool } from './ai-insights/agent-flow/tools/get-template-content.tool';
import { ProposeRemoveSourceTool } from './ai-insights/agent-flow/tools/propose-remove-source.tool';
import { GenerateSqlTool } from './ai-insights/agent-flow/tools/generate-sql.tool';
import { TemplateTagsService } from './services/template-tags/template-tags.service';
import { TableTagHandler } from '../common/template/handlers/base/table-tag.handler';
import { ValueTagHandler } from '../common/template/handlers/base/value-tag.handler';
import { ListAvailableTagsTool } from './ai-insights/agent-flow/tools/list-available-tags.tool';
import { DataMartSampleDataService } from './services/data-mart-sample-data.service';
import { LegacyDataStorageService } from './services/legacy-data-marts/legacy-data-storage.service';
import { LegacySyncTriggersService } from './services/legacy-data-marts/legacy-sync-triggers.service';
import { SyncLegacyDataMartService } from './use-cases/legacy-data-marts/sync-legacy-data-mart.service';
import { SyncLegacyDataMartsByGcpService } from './use-cases/legacy-data-marts/sync-legacy-data-marts-by-gcp.service';
import { LegacyDataMartsSyncController } from './controllers/internal/legacy-data-marts-sync.controller';
import { ValidateDataStorageAccessService } from './use-cases/validate-data-storage-access.service';
import { ListDataStoragesByTypeService } from './use-cases/list-data-storages-by-type.service';
import { ListStorageResourcesService } from './use-cases/list-storage-resources.service';
import { StorageResourceBrowserFacade } from './data-storage-types/facades/storage-resource-browser.facade';
import { ListDataDestinationsByTypeService } from './use-cases/list-data-destinations-by-type.service';
import { ResolveExcelDestinationService } from './use-cases/resolve-excel-destination.service';
import { BatchDataMartHealthStatusService } from './use-cases/batch-data-mart-health-status.service';
import { RefreshDataMartDataLastUpdatedService } from './use-cases/refresh-data-mart-data-last-updated.service';
import { CreateGoogleSheetDocumentService } from './use-cases/google-sheets/create-google-sheet-document.service';
import { ReconnectGoogleSheetService } from './use-cases/google-sheets/reconnect-google-sheet.service';
import { AddGoogleSheetToSpreadsheetService } from './use-cases/google-sheets/add-google-sheet-to-spreadsheet.service';
import { DataStorageCredentialsResolver } from './data-storage-types/data-storage-credentials-resolver.service';
import { StorageCredentialBindingService } from './data-storage-types/storage-credential-binding.service';
import { CredentialStorageConsumersService } from './data-storage-types/credential-storage-consumers.service';
import { DataDestinationCredentialsResolver } from './data-destination-types/data-destination-credentials-resolver.service';
import { DestinationCredentialBindingService } from './data-destination-types/destination-credential-binding.service';
import { CredentialDestinationConsumersService } from './data-destination-types/credential-destination-consumers.service';
import { SourceCredentialBindingService } from './connector-types/source-credential-binding.service';
import { CredentialSourceConsumersService } from './connector-types/credential-source-consumers.service';
import { DataStorageCredential } from './entities/data-storage-credential.entity';
import { DataDestinationCredential } from './entities/data-destination-credential.entity';
import { DataStorageCredentialService } from './services/data-storage-credential.service';
import { DataDestinationCredentialService } from './services/data-destination-credential.service';
import { GoogleOAuthFlowService } from './services/google-oauth/google-oauth-flow.service';
import { GoogleOAuthClientService } from './services/google-oauth/google-oauth-client.service';
import { GoogleOAuthConfigService } from './services/google-oauth/google-oauth-config.service';
import { ConnectorRunTrigger } from './entities/connector-run-trigger.entity';
import { ConnectorRunTriggerService } from './services/connector/connector-run-trigger.service';
import { ConnectorRunTriggerHandlerService } from './services/connector/connector-run-trigger-handler.service';
import { ReportRunTrigger } from './entities/report-run-trigger.entity';
import { ReportRunTriggerService } from './services/report-run-trigger.service';
import { ReportRunTriggerHandlerService } from './services/report-run-trigger-handler.service';
import { ProjectSetupProgress } from './entities/project-setup-progress.entity';
import { ProjectSetupUserProgress } from './entities/project-setup-user-progress.entity';
import { ProjectSetupProgressService } from './services/project-setup-progress.service';
import { ProjectSetupProgressListenerService } from './services/project-setup-progress-listener.service';
import { ProjectSetupProgressController } from './controllers/project-setup-progress.controller';
import { GetProjectSetupProgressService } from './use-cases/get-project-setup-progress.service';
import { ProjectSetupProgressMapper } from './mappers/project-setup-progress.mapper';
import { DataMartRelationship } from './entities/data-mart-relationship.entity';
import { DataMartRelationshipService } from './services/data-mart-relationship.service';
import { BlendableSchemaService } from './services/blendable-schema.service';
import { OutputControlsCapabilityService } from './services/output-controls-capability.service';
import { OutputControlsValidatorService } from './services/output-controls-validator.service';
import { BigQueryClauseRenderer } from './data-storage-types/bigquery/services/bigquery-clause-renderer';
import { BlendedReportDataService } from './services/blended-report-data.service';
import { ReportSqlComposerService } from './services/report-sql-composer.service';
import { ReportTotalsService } from './services/report-totals.service';
import { SourceDataLastUpdatedService } from './services/source-data-last-updated.service';
import { RelationshipMapper } from './mappers/relationship.mapper';
import { CreateDataMartRelationshipService } from './use-cases/create-data-mart-relationship.service';
import { UpdateDataMartRelationshipService } from './use-cases/update-data-mart-relationship.service';
import { DeleteDataMartRelationshipService } from './use-cases/delete-data-mart-relationship.service';
import { ListRelationshipsByStorageService } from './use-cases/list-relationships-by-storage.service';
import { GetDataMartRelationshipGraphService } from './use-cases/get-data-mart-relationship-graph.service';
import { GetBlendableSchemaService } from './use-cases/get-blendable-schema.service';
import { GetJoinPathChildrenService } from './use-cases/get-join-path-children.service';
import { ResolveJoinPathsService } from './use-cases/resolve-join-paths.service';
import { SearchJoinPathsService } from './use-cases/search-join-paths.service';
import { GetConnectorTargetConflictService } from './use-cases/get-connector-target-conflict.service';
import { GetReportGeneratedSqlService } from './use-cases/get-report-generated-sql.service';
import { GetReportOutputSchemaService } from './use-cases/get-report-output-schema.service';
import { CopyReportAsDataMartService } from './use-cases/copy-report-as-data-mart.service';
import { DataMartRelationshipController } from './controllers/data-mart-relationship.controller';
import { DataStorageRelationshipController } from './controllers/data-storage-relationship.controller';
import { Context } from './entities/context.entity';
import { DataMartContext } from './entities/data-mart-context.entity';
import { StorageContext } from './entities/storage-context.entity';
import { DestinationContext } from './entities/destination-context.entity';
import { MemberRoleScope } from './entities/member-role-scope.entity';
import { MemberRoleContext } from './entities/member-role-context.entity';
import { UserProvisioningContextSettings } from './entities/user-provisioning-context-settings.entity';
import { UserProvisioningContextSettingsContext } from './entities/user-provisioning-context-settings-context.entity';
import { ContextService } from './services/context/context.service';
import { ContextAccessService } from './services/context/context-access.service';
import { UserProvisioningContextSettingsService } from './services/context/user-provisioning-context-settings.service';
import { ApplyUserProvisioningContextDefaultsService } from './services/context/apply-user-provisioning-context-defaults.service';
import { ContextMapper } from './mappers/context.mapper';
import { ProjectMembersMapper } from './mappers/project-members.mapper';
import { ContextController } from './controllers/context.controller';
import { ProjectMembersController } from './controllers/project-members.controller';
import { RequestAccessController } from './controllers/request-access.controller';
import { ListProjectMembersService } from './use-cases/project-members/list-project-members.service';
import { InviteProjectMemberService } from './use-cases/project-members/invite-project-member.service';
import { UpdateProjectMemberService } from './use-cases/project-members/update-project-member.service';
import { RemoveProjectMemberService } from './use-cases/project-members/remove-project-member.service';
import { GetUserProvisioningSettingsService } from './use-cases/project-members/get-user-provisioning-settings.service';
import { UpdateUserProvisioningSettingsService } from './use-cases/project-members/update-user-provisioning-settings.service';
import { GetRequestAccessContextService } from './use-cases/project-members/get-request-access-context.service';
import { RequestProjectAccessService } from './use-cases/project-members/request-project-access.service';
import { CreateNewProjectService } from './use-cases/project-members/create-new-project.service';
import { ListMembershipRequestsService } from './use-cases/project-members/list-membership-requests.service';
import { ApproveMembershipRequestService } from './use-cases/project-members/approve-membership-request.service';
import { DeclineMembershipRequestService } from './use-cases/project-members/decline-membership-request.service';
import { SetContextMembersService } from './use-cases/contexts/set-context-members.service';
import { ListCustomConnectorsService } from './use-cases/custom-connectors/list-custom-connectors.service';
import { ListCustomConnectorSummariesService } from './use-cases/custom-connectors/list-custom-connector-summaries.service';
import { GetCustomConnectorService } from './use-cases/custom-connectors/get-custom-connector.service';
import { CreateCustomConnectorService } from './use-cases/custom-connectors/create-custom-connector.service';
import { UpdateCustomConnectorMetadataService } from './use-cases/custom-connectors/update-custom-connector-metadata.service';
import { GetCustomConnectorVersionService } from './use-cases/custom-connectors/get-custom-connector-version.service';
import { SaveCustomConnectorDraftService } from './use-cases/custom-connectors/save-custom-connector-draft.service';
import { PublishCustomConnectorService } from './use-cases/custom-connectors/publish-custom-connector.service';
import { ActivateCustomConnectorVersionService } from './use-cases/custom-connectors/activate-custom-connector-version.service';
import { DeleteCustomConnectorService } from './use-cases/custom-connectors/delete-custom-connector.service';
import { GetCustomConnectorSpecificationService } from './use-cases/custom-connectors/get-custom-connector-specification.service';
import { GetCustomConnectorFieldsService } from './use-cases/custom-connectors/get-custom-connector-fields.service';
import { TestCustomConnectorService } from './use-cases/custom-connectors/test-custom-connector.service';
import { TestCustomConnectorOptionsService } from './use-cases/custom-connectors/test-custom-connector-options.service';
import { CreateContextService } from './use-cases/contexts/create-context.service';
import { UpdateContextMetadataService } from './use-cases/contexts/update-context-metadata.service';
import { GetContextImpactService } from './use-cases/contexts/get-context-impact.service';
import { DeleteContextService } from './use-cases/contexts/delete-context.service';
import { ListContextsService } from './use-cases/contexts/list-contexts.service';
import { ValidateContextIdsService } from './use-cases/contexts/validate-context-ids.service';
import { GetDataMartContextsService } from './use-cases/contexts/get-data-mart-contexts.service';
import { ProjectMemberApiKeysController } from './controllers/project-member-api-keys.controller';
import { ListProjectMemberApiKeysService } from './use-cases/project-member-api-keys/list-project-member-api-keys.service';
import { CreateProjectMemberApiKeyService } from './use-cases/project-member-api-keys/create-project-member-api-key.service';
import { UpdateProjectMemberApiKeyService } from './use-cases/project-member-api-keys/update-project-member-api-key.service';
import { RevokeProjectMemberApiKeyService } from './use-cases/project-member-api-keys/revoke-project-member-api-key.service';
import { ProjectMemberApiKeysMapper } from './mappers/project-member-api-keys.mapper';
import { ProjectMemberApiKeysModule } from '../project-member-api-keys/project-member-api-keys.module';
import { ModelCanvasController } from './controllers/model-canvas.controller';
import { ModelCanvasMapper } from './mappers/model-canvas.mapper';
import { GetModelCanvasDataMartsService } from './use-cases/get-model-canvas-data-marts.service';
import { GetModelCanvasEdgesService } from './use-cases/get-model-canvas-edges.service';
import { DataQualityQueryExecutorService } from './data-quality/data-quality-query-executor.service';
import { DataQualitySnapshotTableReferenceService } from './data-quality/data-quality-snapshot-table-reference.service';
import {
  DataQualityBatchController,
  DataQualityController,
} from './controllers/data-quality.controller';
import { DataQualityApiMapper } from './mappers/data-quality-api.mapper';
import { DataQualityApiService } from './services/data-quality-api.service';
import { DataQualitySummaryService } from './services/data-quality-summary.service';
import { DataQualityRunService } from './services/data-quality-run.service';
import { DataQualityRunRequestService } from './services/data-quality-run-request.service';
import { DataQualityRunTriggerService } from './services/data-quality-run-trigger.service';
import { DataQualityRunTriggerHandlerService } from './services/data-quality-run-trigger-handler.service';
import { RunDataQualityService } from './use-cases/run-data-quality.service';
import { DataQualityCheckCompiler } from './data-quality/data-quality-check-compiler';
import { DataQualityResultParser } from './data-quality/data-quality-result-parser';
import { DataQualitySqlDialect } from './data-quality/data-quality-sql-dialect';
import { TypeResolver } from '../common/resolver/type-resolver';
import { DataStorageType } from './data-storage-types/enums/data-storage-type.enum';
import { PLUGIN_ENTITY_AUTHORIZATION_FACADE } from './facades/plugin-entity-authorization.facade';
import { PluginEntityAuthorizationFacadeImpl } from './facades/plugin-entity-authorization.facade.impl';
import { STORAGE_CREDENTIAL_IDENTITIES_FACADE } from './facades/storage-credential-identities.facade';
import { DESTINATION_CREDENTIAL_IDENTITIES_FACADE } from './facades/destination-credential-identities.facade';
import { DestinationCredentialIdentitiesFacadeImpl } from './facades/destination-credential-identities.facade.impl';
import { PROJECT_CREDITS_FACADE } from './facades/project-credits.facade';
import { ProjectCreditsFacadeImpl } from './facades/project-credits.facade.impl';
import { StorageCredentialIdentitiesFacadeImpl } from './facades/storage-credential-identities.facade.impl';
import { Credential } from './credentials/entities/credential.entity';
import { CredentialOwner } from './credentials/entities/credential-owner.entity';
import { CredentialContext } from './credentials/entities/credential-context.entity';
import { CredentialExternalDefinition } from './credentials/entities/credential-external-definition.entity';
import { CredentialDefinitionVersion } from './credentials/entities/credential-definition-version.entity';
import { CredentialConsumerBinding } from './credentials/entities/credential-consumer-binding.entity';
import { CredentialsController } from './credentials/controllers/credentials.controller';
import { CredentialDefinitionService } from './credentials/services/credential-definition.service';
import { CredentialService } from './credentials/services/credential.service';
import { CredentialBindingService } from './credentials/services/credential-binding.service';
import { CredentialViewService } from './credentials/services/credential-view.service';
import { CredentialMapper } from './credentials/mappers/credential.mapper';
import { CreateCredentialService } from './credentials/use-cases/create-credential.service';
import { GetCredentialService } from './credentials/use-cases/get-credential.service';
import { ListCredentialsService } from './credentials/use-cases/list-credentials.service';
import { ListFittingCustomConnectorCredentialsService } from './use-cases/custom-connectors/list-fitting-custom-connector-credentials.service';
import { UpdateCredentialService } from './credentials/use-cases/update-credential.service';
import { DeleteCredentialService } from './credentials/use-cases/delete-credential.service';
import { ValidateCredentialService } from './credentials/use-cases/validate-credential.service';
import { CREDENTIAL_CONSUMER_BINDING_FACADE } from './credentials/facades/credential-consumer-binding.facade';
import { CredentialConsumerBindingFacadeImpl } from './credentials/facades/credential-consumer-binding.facade.impl';
import { CredentialFetchService } from './credentials/services/credential-fetch.service';
import { GoogleServiceAccountTokenService } from './credentials/services/google-service-account-token.service';
import { CredentialAiService } from './credentials/services/credential-ai.service';
import { OwoxAiModelService } from './credentials/services/owox-ai-model.service';
import { OWOX_AI_FACADE } from './credentials/facades/owox-ai.facade';
import { OwoxAiFacadeImpl } from './credentials/facades/owox-ai.facade.impl';
import { CredentialValidationProbeService } from './credentials/services/credential-validation-probe.service';
import { CredentialGoogleOAuthService } from './credentials/services/credential-google-oauth.service';
import { AuthorizeGoogleOAuthCredentialService } from './credentials/use-cases/authorize-google-oauth-credential.service';
import { ConnectGoogleOAuthCredentialService } from './credentials/use-cases/connect-google-oauth-credential.service';
import { CredentialExternalDefinitionRegistryService } from './credentials/services/credential-external-definition-registry.service';
import { CredentialConsumerTitlesService } from './credentials/services/credential-consumer-titles.service';
import { ConsentCredentialDefinitionService } from './credentials/use-cases/consent-credential-definition.service';
import { CredentialSetup } from './credentials/entities/credential-setup.entity';
import { CredentialSetupService } from './credentials/services/credential-setup.service';
import { CredentialSetupMapper } from './credentials/mappers/credential-setup.mapper';
import { CredentialSetupController } from './credentials/controllers/credential-setup.controller';
import { StartCredentialSetupService } from './credentials/use-cases/start-credential-setup.service';
import { GetCredentialSetupService } from './credentials/use-cases/get-credential-setup.service';
import { CompleteCredentialSetupService } from './credentials/use-cases/complete-credential-setup.service';
import { CancelCredentialSetupService } from './credentials/use-cases/cancel-credential-setup.service';
import { WaitCredentialSetupService } from './credentials/use-cases/wait-credential-setup.service';
import { CleanupCredentialSetupsService } from './credentials/use-cases/cleanup-credential-setups.service';
import { CleanupCredentialSetupsProcessor } from './system-triggers/processors/cleanup-credential-setups-processor';
import { ListCredentialDefinitionsService } from './credentials/use-cases/list-credential-definitions.service';
import { McpCredentialMapper } from './credentials/mappers/mcp-credential.mapper';
import { MCP_CREDENTIALS_FACADE } from './credentials/facades/mcp-credentials.facade';
import { McpCredentialsFacadeImpl } from './credentials/facades/mcp-credentials.facade.impl';

@Module({
  imports: [
    ProjectMemberApiKeysModule,
    TypeOrmModule.forFeature([
      SearchReindexTrigger,
      SearchDataMartProjectReindexTrigger,
      SearchDataStorageProjectReindexTrigger,
      SearchDataDestinationProjectReindexTrigger,
      SearchReportProjectReindexTrigger,
      DataMart,
      DataMartBusinessOwner,
      DataMartTechnicalOwner,
      StorageOwner,
      ManagedStorage,
      DestinationOwner,
      ReportOwner,
      DataStorage,
      DataDestination,
      Report,
      Insight,
      InsightArtifact,
      InsightArtifactSqlPreviewTrigger,
      InsightTemplate,
      InsightTemplateSourceEntity,
      DataMartRun,
      DataQualityRunTrigger,
      DataMartScheduledTrigger,
      ConnectorState,
      ReportDataCache,
      SqlDryRunTrigger,
      SchemaActualizeTrigger,
      PublishDraftsTrigger,
      AiHelperTrigger,
      InsightRunTrigger,
      InsightTemplateRunTrigger,
      ConnectorSourceCredentials,
      DataStorageCredential,
      DataDestinationCredential,
      SyncDataMartsByGcpTrigger,
      SyncGcpStoragesForProjectTrigger,
      AiAssistantSession,
      AiAssistantMessage,
      AiAssistantContext,
      AiAssistantRunTrigger,
      AiAssistantApplyAction,
      ConnectorRunTrigger,
      ReportRunTrigger,
      ProjectSetupProgress,
      ProjectSetupUserProgress,
      DataMartRelationship,
      Context,
      DataMartContext,
      StorageContext,
      DestinationContext,
      MemberRoleScope,
      MemberRoleContext,
      UserProvisioningContextSettings,
      UserProvisioningContextSettingsContext,
      Credential,
      CredentialSetup,
      CredentialOwner,
      CredentialContext,
      CredentialExternalDefinition,
      CredentialDefinitionVersion,
      CredentialConsumerBinding,
      ConnectorDefinition,
      ConnectorDefinitionVersion,
    ]),
    CommonModule,
    IdpModule,
  ],
  controllers: [
    DataQualityBatchController,
    DataQualityController,
    ProjectDataMartRunsController,
    ProjectScheduledTriggersController,
    ProjectInsightTemplatesController,
    ProjectReportsController,
    DataMartController,
    DataStorageController,
    DataDestinationController,
    ReportController,
    InsightController,
    AiAssistantController,
    AiAssistantRunTriggerController,
    InsightArtifactController,
    InsightArtifactSqlPreviewTriggerController,
    InsightTemplateController,
    ConnectorController,
    ConnectorDefinitionController,
    ScheduledTriggerController,
    LookerStudioConnectorController,
    SqlDryRunTriggerController,
    SchemaActualizeTriggerController,
    DataMartPreviewController,
    PublishDraftsTriggerController,
    AiHelperTriggerController,
    InsightRunTriggerController,
    InsightTemplateRunTriggerController,
    MarkdownParserController,
    LegacyDataMartsSyncController,
    ProjectSetupProgressController,
    DataMartRelationshipController,
    ModelCanvasController,
    DataStorageRelationshipController,
    ContextController,
    ProjectMembersController,
    ProjectMemberApiKeysController,
    HttpDataController,
    RequestAccessController,
    CredentialsController,
    CredentialSetupController,
  ],
  providers: [
    McpConnectorConfigurationService,
    McpConnectorMapper,
    McpDataMartManagementMapper,
    McpDataMartExecutionMapper,
    McpDataMartModelMapper,
    { provide: MCP_CONNECTORS_FACADE, useClass: McpConnectorsFacadeImpl },
    { provide: MCP_DATA_MART_MANAGEMENT_FACADE, useClass: McpDataMartManagementFacadeImpl },
    { provide: MCP_DATA_MART_EXECUTION_FACADE, useClass: McpDataMartExecutionFacadeImpl },
    { provide: MCP_DATA_MART_MODEL_FACADE, useClass: McpDataMartModelFacadeImpl },

    McpStorageMapper,
    McpDestinationMapper,
    {
      provide: MCP_STORAGE_MANAGEMENT_FACADE,
      useClass: McpStorageManagementFacadeImpl,
    },
    ManagedStorageService,
    OwoxStorageIdentity,
    OwoxStorageReadinessService,
    OwoxStorageProvisioningClient,
    { provide: MANAGED_STORAGE_ENGINE, useClass: BigQueryManagedStorageEngine },
    OwoxStorageUsageService,
    OwoxStorageLifecycleService,
    CredentialConsumerBindingFacadeImpl,
    {
      provide: CREDENTIAL_CONSUMER_BINDING_FACADE,
      useExisting: CredentialConsumerBindingFacadeImpl,
    },
    PluginEntityAuthorizationFacadeImpl,
    {
      provide: PLUGIN_ENTITY_AUTHORIZATION_FACADE,
      useExisting: PluginEntityAuthorizationFacadeImpl,
    },
    StorageCredentialIdentitiesFacadeImpl,
    {
      provide: STORAGE_CREDENTIAL_IDENTITIES_FACADE,
      useExisting: StorageCredentialIdentitiesFacadeImpl,
    },
    ProjectCreditsFacadeImpl,
    { provide: PROJECT_CREDITS_FACADE, useExisting: ProjectCreditsFacadeImpl },
    DestinationCredentialIdentitiesFacadeImpl,
    {
      provide: DESTINATION_CREDENTIAL_IDENTITIES_FACADE,
      useExisting: DestinationCredentialIdentitiesFacadeImpl,
    },
    ...dataStorageResolverProviders,
    ...dataStorageFacadesProviders,
    ...dataDestinationResolverProviders,
    ...dataDestinationFacadesProviders,
    ...scheduledTriggerProviders,
    ...scheduledTriggerFacadesProviders,
    ...aiInsightsProviders,
    DataMartService,
    DataQualityQueryExecutorService,
    DataQualitySnapshotTableReferenceService,
    {
      provide: DataQualityCheckCompiler,
      useFactory: (
        resolver: TypeResolver<DataStorageType, DataQualitySqlDialect>
      ): DataQualityCheckCompiler => new DataQualityCheckCompiler(resolver),
      inject: [DATA_QUALITY_SQL_DIALECT_RESOLVER],
    },
    {
      provide: DataQualityResultParser,
      useFactory: (
        resolver: TypeResolver<DataStorageType, DataQualitySqlDialect>
      ): DataQualityResultParser => new DataQualityResultParser(resolver),
      inject: [DATA_QUALITY_SQL_DIALECT_RESOLVER],
    },
    DataQualityRunService,
    DataQualityRunRequestService,
    DataQualityRunTriggerService,
    RunDataQualityService,
    DataQualityRunTriggerHandlerService,
    DataQualityApiMapper,
    DataQualityApiService,
    DataQualitySummaryService,
    McpDataCatalogSummaryService,
    { provide: MCP_CONTEXTS_FACADE, useClass: McpContextsFacadeImpl },
    { provide: MCP_CUSTOM_CONNECTORS_FACADE, useClass: McpCustomConnectorsFacadeImpl },
    { provide: MCP_PROJECT_MEMBERS_FACADE, useClass: McpProjectMembersFacadeImpl },
    CreateDataMartService,
    ListDataMartsService,
    GetModelCanvasDataMartsService,
    GetModelCanvasEdgesService,
    QueryDataMartService,
    PreviewDataMartService,
    SummarizeMcpDataCatalogService,
    {
      provide: MCP_DATA_MARTS_FACADE,
      useClass: McpDataMartsFacadeImpl,
    },
    {
      provide: MCP_DATA_DESTINATIONS_FACADE,
      useClass: McpDataDestinationsFacadeImpl,
    },
    {
      provide: MCP_REPORTS_FACADE,
      useClass: McpReportsFacadeImpl,
    },
    {
      provide: MCP_SCHEDULED_TRIGGERS_FACADE,
      useClass: McpScheduledTriggersFacadeImpl,
    },
    ListDataMartsByConnectorNameService,
    GetDataMartService,
    GetDataMartInputSourceChangeImpactService,
    GetDataMartMemberAccessService,
    ListDataMartRunsService,
    ListProjectDataMartRunsService,
    ListProjectInsightTemplatesService,
    ListProjectScheduledTriggersService,
    UpdateDataMartDefinitionService,
    PublishDataMartService,
    UpdateBlendedFieldsConfigService,
    UpdateDataMartDescriptionService,
    UpdateDataMartIconService,
    UpdateDataMartOwnersService,
    UpdateDataMartTitleService,
    DataMartMapper,
    DataStorageService,
    DataStorageMapper,
    DataDestinationService,
    ValidateDataMartDefinitionService,
    DataMartSchemaParserFacade,
    DataDestinationMapper,
    ListDataStoragesService,
    ListDataDestinationsService,
    DeleteDataStorageService,
    PublishDataStorageDraftsService,
    DeleteDataDestinationService,
    GetDataDestinationImpactService,
    RotateSecretKeyService,
    DataDestinationSecretKeyRotatorFacade,
    DeleteDataMartService,
    GetDataStorageService,
    GetDataDestinationService,
    CreateDataStorageService,
    CreateOwoxStorageService,
    GetOwoxStorageUsageService,
    DeleteOwoxStorageTableService,
    RestoreOwoxStorageService,
    CreateDataDestinationService,
    UpdateDataStorageService,
    UpdateDataDestinationService,
    ReportMapper,
    CreateReportService,
    GetReportService,
    ListReportsByDataMartService,
    ListReportsByProjectService,
    ListReportsByInsightTemplateService,
    DeleteReportService,
    ReportExecutionPolicyResolver,
    RunReportService,
    UpdateReportService,
    InsightMapper,
    InsightArtifactMapper,
    InsightTemplateMapper,
    InsightTemplateSourceMapper,
    AiAssistantMapper,
    AiAssistantRunTriggerMapper,
    AiAssistantTurnProcessedEventMapper,
    AiAssistantApplyActionMapper,
    AgentFlowRequestMapper,
    InsightService,
    InsightArtifactRepository,
    DataMartRelationshipRepository,
    McpDataCatalogSummaryRepository,
    InsightArtifactService,
    InsightArtifactSqlPreviewTriggerService,
    InsightArtifactSqlPreviewTriggerHandlerService,
    InsightTemplateService,
    InsightTemplateSourceService,
    InsightTemplateSourceUsageService,
    InsightTemplateValidationService,
    TemplatePlaceholderValidator,
    TemplateTagContractValidator,
    TemplateTagRenderer,
    TemplateTemplateAssembler,
    TemplateFinalValidator,
    TemplatePlaceholderTagsRendererService,
    TemplateFullReplaceApplyService,
    TemplateToPlaceholderTagsConverterService,
    CreateInsightService,
    CreateInsightWithAiService,
    GetInsightService,
    ListInsightsService,
    UpdateInsightService,
    UpdateInsightTitleService,
    DeleteInsightService,
    CreateInsightArtifactService,
    GetInsightArtifactService,
    ListInsightArtifactsService,
    RunInsightArtifactSqlPreviewService,
    UpdateInsightArtifactService,
    UpdateInsightArtifactTitleService,
    DeleteInsightArtifactService,
    CreateInsightTemplateService,
    GetInsightTemplateService,
    ListInsightTemplatesService,
    ListInsightTemplateSourcesService,
    UpdateInsightTemplateService,
    UpdateInsightTemplateTitleService,
    CreateInsightTemplateSourceService,
    UpdateInsightTemplateSourceService,
    DeleteInsightTemplateSourceService,
    DeleteInsightTemplateService,
    InsightExecutionService,
    RunInsightService,
    InsightTemplateExecutionService,
    RunInsightTemplateService,
    DataMartTemplateFacadeImpl,
    InsightTemplateSourceDataService,
    DataMartTableReferenceService,
    DataMartSqlReferenceResolver,
    { provide: DATA_MART_DEFINITION_RESOLVER, useExisting: DataMartSqlReferenceResolver },
    DataMartSqlReferenceValidator,
    DataMartSchemaInheritanceService,
    DataMartSqlTableService,
    DataMartSampleDataService,
    GetDataMartRunService,
    AvailableConnectorService,
    ConnectorService,
    ConnectorDefinitionService,
    ConnectorTestService,
    ListFittingCustomConnectorCredentialsService,
    ConnectorExecutionService,
    ConnectorRunService,
    ConnectorExecutorService,
    ConnectorProcessSpawnerService,
    ConnectorStorageConfigService,
    ConnectorSourceConfigService,
    ConnectorCredentialInjectorService,
    SourceCredentialInjectorService,
    SourceCredentialRotationLeaseService,
    ConnectorPreviewCredentialsService,
    ConnectorMapper,
    ConnectorDefinitionMapper,
    SpecificationConnectorService,
    FieldsConnectorService,
    ConnectorFieldsPreviewService,
    ConnectorFieldOptionsPreviewService,
    RunDataMartService,
    CancelDataMartRunService,
    SqlDryRunService,
    SqlRunService,
    CreateViewService,
    ActualizeDataMartSchemaService,
    UpdateDataMartSchemaService,
    ValidateFormulaService,
    CalculatedFieldValidatorService,
    GenerateDataMartMetadataService,
    ScheduledTriggersHandlerService,
    SqlDryRunTriggerService,
    SqlDryRunTriggerHandlerService,
    ConnectorRunTriggerService,
    ConnectorRunTriggerHandlerService,
    ReportRunTriggerService,
    ReportRunTriggerHandlerService,
    SchemaActualizeTriggerService,
    SchemaActualizeTriggerHandlerService,
    PublishDraftsTriggerService,
    PublishDraftsTriggerHandlerService,
    AiHelperTriggerService,
    AiHelperTriggerHandlerService,
    RetryInterruptedConnectorRunsProcessor,
    HttpDataRunStaleSweepProcessor,
    RepairBackfillChainsProcessor,
    OwoxStorageLifecycleProcessor,
    LegacyStorageCredentialReader,
    ScheduledTriggerService,
    ScheduledTriggerMapper,
    CreateScheduledTriggerService,
    GetScheduledTriggerService,
    ListScheduledTriggersService,
    UpdateScheduledTriggerService,
    DeleteScheduledTriggerService,
    ReportService,
    LookerStudioReportService,
    ReportAccessService,
    AccessDecisionService,
    AdvancedSearchIndexSyncService,
    DataMartSearchIndexInvalidationService,
    UpdateAvailabilityService,
    MemberOwnershipWarningsService,
    ReportDataCacheService,
    ConnectorOutputCaptureService,
    ConnectorMessageParserService,
    ConnectorStateService,
    InternalProjectBillingService,
    OwoxStorageConfigService,
    LicenseProjectBillingService,
    RestrictedProjectBillingService,
    projectBillingProvider,
    LegacyDataMartsService,
    LegacyDataStorageService,
    LegacySyncTriggersService,
    ConnectorSecretService,
    DataMartRunService,
    ReportRunService,
    ConnectorLoadReportsService,
    LookerStudioReportRunService,
    InsightRunTriggerService,
    InsightRunTriggerHandlerService,
    InsightTemplateRunTriggerService,
    InsightTemplateRunTriggerHandlerService,
    ConnectorSourceCredentialsService,
    AiAssistantSessionService,
    AiAssistantContextService,
    AiSourceApplyService,
    AiSourceApplyExecutionService,
    AiAssistantRunTriggerService,
    AiAssistantRunTriggerHandlerService,
    CreateAiAssistantSessionService,
    ListAiAssistantSessionsService,
    GetAiAssistantSessionService,
    UpdateAiAssistantSessionTitleService,
    DeleteAiAssistantSessionService,
    CreateAiAssistantMessageService,
    ApplyAiAssistantSessionService,
    RunAiAssistantService,

    SourceResolverToolsService,
    BaseSqlHandleResolverService,
    AiAssistantSqlOrchestratorService,
    ConnectorOauthService,
    ConnectSourceOAuthCredentialService,
    UserProjectionsFetcherService,
    DeleteLegacyDataMartService,
    MoveLegacyDataStorageService,
    SyncLegacyDataMartService,
    SyncLegacyDataMartsByGcpService,
    SyncLegacyGcpStoragesForProjectService,
    SyncDataMartsByGcpTriggerHandler,
    SyncGcpStoragesForProjectTriggerHandler,
    ValidateDataStorageAccessService,
    ListDataStoragesByTypeService,
    ListStorageResourcesService,
    StorageResourceBrowserFacade,
    ListDataDestinationsByTypeService,
    ResolveExcelDestinationService,
    BatchDataMartHealthStatusService,
    RefreshDataMartDataLastUpdatedService,
    AgentFlowService,
    AgentFlowAgent,
    AgentFlowPolicySanitizerService,
    AgentFlowCreateSourceKeyValidatorService,
    AgentFlowProposedActionsTemplateValidatorService,
    AgentFlowTemplateEditIntentValidatorService,
    AgentFlowTemplateValidationFeedbackService,
    AgentFlowValidationRetryRulesService,
    AgentFlowValidationRetryEngineService,
    AgentFlowToolsRegistrar,
    AgentFlowContextManager,
    AgentFlowPromptBuilder,
    AgentFlowHistorySnapshotAgent,
    ListTemplateSourcesTool,
    GetTemplateContentTool,
    ProposeRemoveSourceTool,
    GenerateSqlTool,
    GenerateSqlTool,
    TemplateTagsService,
    TableTagHandler,
    ValueTagHandler,
    ListAvailableTagsTool,
    DataStorageCredentialsResolver,
    StorageCredentialBindingService,
    CredentialStorageConsumersService,
    DataDestinationCredentialsResolver,
    DestinationCredentialBindingService,
    CredentialDestinationConsumersService,
    SourceCredentialBindingService,
    CredentialSourceConsumersService,
    DataStorageCredentialService,
    DataDestinationCredentialService,
    GoogleOAuthFlowService,
    GoogleOAuthClientService,
    GoogleOAuthConfigService,
    CreateGoogleSheetDocumentService,
    ReconnectGoogleSheetService,
    AddGoogleSheetToSpreadsheetService,
    ProjectSetupProgressService,
    ProjectSetupProgressListenerService,
    GetProjectSetupProgressService,
    ProjectSetupProgressMapper,
    DataMartRelationshipService,
    BlendableSchemaService,
    OutputControlsCapabilityService,
    OutputControlsValidatorService,
    BigQueryClauseRenderer,
    BlendedReportDataService,
    ReportSqlComposerService,
    ReportTotalsService,
    SourceDataLastUpdatedService,
    RelationshipMapper,
    ModelCanvasMapper,
    McpDataCatalogSummaryMapper,
    CreateDataMartRelationshipService,
    UpdateDataMartRelationshipService,
    DeleteDataMartRelationshipService,
    ListRelationshipsByStorageService,
    GetDataMartRelationshipGraphService,
    GetBlendableSchemaService,
    GetJoinPathChildrenService,
    ResolveJoinPathsService,
    SearchJoinPathsService,
    GetConnectorTargetConflictService,
    GetReportGeneratedSqlService,
    GetReportOutputSchemaService,
    CopyReportAsDataMartService,
    ContextService,
    ContextAccessService,
    UserProvisioningContextSettingsService,
    ApplyUserProvisioningContextDefaultsService,
    ContextMapper,
    ProjectMembersMapper,
    ListProjectMembersService,
    InviteProjectMemberService,
    UpdateProjectMemberService,
    RemoveProjectMemberService,
    GetUserProvisioningSettingsService,
    UpdateUserProvisioningSettingsService,
    GetRequestAccessContextService,
    RequestProjectAccessService,
    CreateNewProjectService,
    ListMembershipRequestsService,
    ApproveMembershipRequestService,
    DeclineMembershipRequestService,
    SetContextMembersService,
    ListCustomConnectorsService,
    ListCustomConnectorSummariesService,
    GetCustomConnectorService,
    CreateCustomConnectorService,
    UpdateCustomConnectorMetadataService,
    GetCustomConnectorVersionService,
    SaveCustomConnectorDraftService,
    PublishCustomConnectorService,
    ActivateCustomConnectorVersionService,
    DeleteCustomConnectorService,
    GetCustomConnectorSpecificationService,
    GetCustomConnectorFieldsService,
    TestCustomConnectorService,
    TestCustomConnectorOptionsService,
    CreateContextService,
    UpdateContextMetadataService,
    GetContextImpactService,
    DeleteContextService,
    ListContextsService,
    ValidateContextIdsService,
    GetDataMartContextsService,
    ListProjectMemberApiKeysService,
    CreateProjectMemberApiKeyService,
    UpdateProjectMemberApiKeyService,
    RevokeProjectMemberApiKeyService,
    ProjectMemberApiKeysMapper,
    HttpDataMapper,
    StreamHttpDataService,
    HttpDataStreamWriter,
    HttpDataRequestValidator,
    HttpDataColumnResolver,
    HttpDataColumnValidator,
    CredentialDefinitionService,
    CredentialService,
    CredentialBindingService,
    CredentialViewService,
    CredentialMapper,
    CredentialSetupService,
    CredentialSetupMapper,
    StartCredentialSetupService,
    GetCredentialSetupService,
    CompleteCredentialSetupService,
    CancelCredentialSetupService,
    WaitCredentialSetupService,
    CleanupCredentialSetupsService,
    CleanupCredentialSetupsProcessor,
    ListCredentialDefinitionsService,
    McpCredentialMapper,
    { provide: MCP_CREDENTIALS_FACADE, useClass: McpCredentialsFacadeImpl },
    CreateCredentialService,
    GetCredentialService,
    ListCredentialsService,
    UpdateCredentialService,
    DeleteCredentialService,
    ValidateCredentialService,
    CredentialFetchService,
    GoogleServiceAccountTokenService,
    CredentialAiService,
    OwoxAiModelService,
    { provide: OWOX_AI_FACADE, useClass: OwoxAiFacadeImpl },
    CredentialValidationProbeService,
    CredentialGoogleOAuthService,
    AuthorizeGoogleOAuthCredentialService,
    ConnectGoogleOAuthCredentialService,
    CredentialExternalDefinitionRegistryService,
    CredentialConsumerTitlesService,
    ConsentCredentialDefinitionService,
  ],
  exports: [
    MCP_CONNECTORS_FACADE,
    MCP_DATA_MART_MANAGEMENT_FACADE,
    MCP_DATA_MART_EXECUTION_FACADE,
    MCP_DATA_MART_MODEL_FACADE,

    MCP_STORAGE_MANAGEMENT_FACADE,
    MCP_CREDENTIALS_FACADE,
    MCP_CONTEXTS_FACADE,
    MCP_CUSTOM_CONNECTORS_FACADE,
    MCP_PROJECT_MEMBERS_FACADE,
    CREDENTIAL_CONSUMER_BINDING_FACADE,
    OWOX_AI_FACADE,
    CredentialFetchService,
    CredentialAiService,
    CredentialExternalDefinitionRegistryService,
    CredentialConsumerTitlesService,
    PLUGIN_ENTITY_AUTHORIZATION_FACADE,
    STORAGE_CREDENTIAL_IDENTITIES_FACADE,
    PROJECT_CREDITS_FACADE,
    DESTINATION_CREDENTIAL_IDENTITIES_FACADE,
    InternalProjectBillingService,
    UserProjectionsFetcherService,
    MCP_DATA_MARTS_FACADE,
    MCP_DATA_DESTINATIONS_FACADE,
    MCP_REPORTS_FACADE,
    MCP_SCHEDULED_TRIGGERS_FACADE,
    ContextAccessService,
    AdvancedSearchIndexSyncService,
  ],
})
export class DataMartsModule {
  configure(consumer: MiddlewareConsumer) {
    configureOperationTimeouts(consumer);
  }
}
