import { applyDecorators } from '@nestjs/common';
import {
  ApiOperation,
  ApiResponse,
  ApiBody,
  ApiParam,
  ApiOkResponse,
  ApiNoContentResponse,
  ApiQuery,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
} from '@nestjs/swagger';
import { CreateDataMartRequestApiDto } from '../../dto/presentation/create-data-mart-request-api.dto';
import { DataMartResponseApiDto } from '../../dto/presentation/data-mart-response-api.dto';
import { CreateDataMartResponseApiDto } from '../../dto/presentation/create-data-mart-response-api.dto';
import { BatchDataMartHealthStatusRequestApiDto } from '../../dto/presentation/batch-data-mart-health-status-request-api.dto';
import { BatchDataMartHealthStatusResponseApiDto } from '../../dto/presentation/batch-data-mart-health-status-response-api.dto';
import { UpdateDataMartDescriptionApiDto } from '../../dto/presentation/update-data-mart-description-api.dto';
import { UpdateDataMartIconApiDto } from '../../dto/presentation/update-data-mart-icon-api.dto';
import { UpdateDataMartTitleApiDto } from '../../dto/presentation/update-data-mart-title-api.dto';
import { ConnectorTargetConflictResponseApiDto } from '../../dto/presentation/connector-target-conflict-api.dto';
import {
  BlendableSchemaDto,
  JoinPathLevelDto,
  JoinPathSearchDto,
} from '../../dto/domain/blendable-schema.dto';
import { ResolveJoinPathsRequestApiDto } from '../../dto/presentation/resolve-join-paths-request-api.dto';
import { UpdateBlendedFieldsConfigApiDto } from '../../dto/presentation/update-blended-fields-config-api.dto';
import { DataMartMemberAccessResponseApiDto } from '../../dto/presentation/data-mart-member-access-response-api.dto';
import { UpdateDataMartDefinitionApiDto } from '../../dto/presentation/update-data-mart-definition-api.dto';
import {
  UpdateDataMartSchemaApiDto,
  UpdateDataMartSchemaResponseApiDto,
} from '../../dto/presentation/update-data-mart-schema-api.dto';
import {
  ValidateFormulaApiDto,
  ValidateFormulaResponseApiDto,
} from '../../dto/presentation/validate-formula.api.dto';
import { DataMartAiHelperAvailabilityResponseApiDto } from '../../dto/presentation/data-mart-ai-helper-availability-response-api.dto';
import { DataMartValidationResponseApiDto } from '../../dto/presentation/data-mart-validation-response-api.dto';
import { DataMartInputSourceChangeImpactResponseApiDto } from '../../dto/presentation/data-mart-input-source-change-impact-response-api.dto';
import { DataMartRunsResponseApiDto } from '../../dto/presentation/data-mart-runs-response-api.dto';
import { DataMartRunDetailResponseApiDto } from '../../dto/presentation/data-mart-run-response-api.dto';
import { UpdateDataMartOwnersApiDto } from '../../dto/presentation/update-data-mart-owners-api.dto';
import { PaginatedDataMartsResponseApiDto } from '../../dto/presentation/paginated-data-marts-response-api.dto';
import { RunDataMartRequestApiDto } from '../../dto/presentation/run-data-mart-request-api.dto';
import { RunDataMartResponseApiDto } from '../../dto/presentation/run-data-mart-response-api.dto';
import { UpdateDataMartAvailabilityApiDto } from '../../dto/presentation/update-availability-api.dto';
import { UpdateEntityContextsRequestApiDto } from '../../dto/presentation/context-api.dto';
import { DATA_MARTS_PAGE_SIZE } from '../../use-cases/list-data-marts.service';
import { BatchDataMartDataLastUpdatedResponseApiDto } from '../../dto/presentation/data-mart-data-last-updated-response-api.dto';
import { RefreshDataMartDataLastUpdatedRequestApiDto } from '../../dto/presentation/refresh-data-mart-data-last-updated-request-api.dto';
import { DEFAULT_PROJECT_LIST_LIMIT } from '../../utils/normalize-project-list-pagination';

export function CreateDataMartSpec() {
  return applyDecorators(
    ApiOperation({ summary: 'Create a new DataMart' }),
    ApiBody({ type: CreateDataMartRequestApiDto }),
    ApiResponse({ status: 201, type: CreateDataMartResponseApiDto })
  );
}

export function ListDataMartsSpec() {
  return applyDecorators(
    ApiOperation({
      summary: 'List visible Data Marts',
      description:
        'Returns Data Marts visible to the current project member. Viewer access is required. ' +
        `Each response page contains at most ${DATA_MARTS_PAGE_SIZE} items.`,
    }),
    ApiOkResponse({
      description: 'A page of visible Data Marts with the next offset when more items exist.',
      type: PaginatedDataMartsResponseApiDto,
    })
  );
}

export function GetDataMartSpec() {
  return applyDecorators(
    ApiOperation({ summary: 'Get a DataMart by ID' }),
    ApiParam({ name: 'id', description: 'DataMart ID' }),
    ApiResponse({ status: 200, type: DataMartResponseApiDto })
  );
}

export function GetDataMartInputSourceChangeImpactSpec() {
  return applyDecorators(
    ApiOperation({
      summary: 'Count what depends on a DataMart before its input source is changed',
      description:
        'Returns how many relationships reference this DataMart in each direction, how many reports are built on it, and which SQL DataMarts reference it in their query, so the caller can show the blast radius of changing its input source or deleting it. Referencing DataMarts the caller cannot see are counted but not named.',
    }),
    ApiParam({ name: 'id', description: 'DataMart ID' }),
    ApiOkResponse({ type: DataMartInputSourceChangeImpactResponseApiDto })
  );
}

export function GetDataMartMemberAccessSpec() {
  return applyDecorators(
    ApiOperation({
      summary: 'List what each project member can do with a DataMart, and why',
      description:
        "Returns every project member with their place in this DataMart's Ownership and whether they may take each group of actions on it — See and Use; Edit, Delete and Manage Triggers; Configure Sharing and Manage Owners — with the rule that decides each: role, ownership, sharing, or the member's contexts. MCP additionally lists only published DataMarts.",
    }),
    ApiParam({ name: 'id', description: 'DataMart ID' }),
    ApiOkResponse({ type: DataMartMemberAccessResponseApiDto })
  );
}

export function RefreshDataMartDataLastUpdatedSpec() {
  return applyDecorators(
    ApiOperation({
      summary: 'Refresh the Data Last Updated snapshot for one or more DataMarts',
      description:
        'Measures live, against the warehouse, when the source tables behind each DataMart last changed, and persists what resolves as the last-known value. Ids sharing a storage are measured together, so that storage’s client is built once. Free of consumption; best effort — ids that could not be measured are simply absent from the response and keep their previous value.',
    }),
    ApiBody({ type: RefreshDataMartDataLastUpdatedRequestApiDto }),
    ApiOkResponse({ type: BatchDataMartDataLastUpdatedResponseApiDto })
  );
}

export function BatchDataMartHealthStatusSpec() {
  return applyDecorators(
    ApiOperation({
      summary: 'Batch get DataMart health status',
      description:
        'Returns an item only for each Data Mart the caller can see. Other IDs are left out. Items follow the order of the request, and each ID appears once.',
    }),
    ApiBody({ type: BatchDataMartHealthStatusRequestApiDto }),
    ApiOkResponse({ type: BatchDataMartHealthStatusResponseApiDto })
  );
}

export function UpdateDataMartDefinitionSpec() {
  return applyDecorators(
    ApiOperation({ summary: 'Update DataMart definition' }),
    ApiParam({ name: 'id', description: 'DataMart ID' }),
    ApiBody({ type: UpdateDataMartDefinitionApiDto }),
    ApiOkResponse({ type: DataMartResponseApiDto })
  );
}

export function PublishDataMartSpec() {
  return applyDecorators(
    ApiOperation({ summary: 'Publish DataMart' }),
    ApiParam({ name: 'id', description: 'DataMart ID' }),
    ApiOkResponse({ type: DataMartResponseApiDto })
  );
}

export function UpdateDataMartDescriptionSpec() {
  return applyDecorators(
    ApiOperation({ summary: 'Update DataMart description' }),
    ApiParam({ name: 'id', description: 'DataMart ID' }),
    ApiBody({ type: UpdateDataMartDescriptionApiDto }),
    ApiOkResponse({ type: DataMartResponseApiDto })
  );
}

export function UpdateDataMartIconSpec() {
  return applyDecorators(
    ApiOperation({ summary: 'Update DataMart icon' }),
    ApiParam({ name: 'id', description: 'DataMart ID' }),
    ApiBody({ type: UpdateDataMartIconApiDto }),
    ApiOkResponse({ type: DataMartResponseApiDto })
  );
}

export function UpdateDataMartTitleSpec() {
  return applyDecorators(
    ApiOperation({ summary: 'Update DataMart title' }),
    ApiParam({ name: 'id', description: 'DataMart ID' }),
    ApiBody({ type: UpdateDataMartTitleApiDto }),
    ApiOkResponse({ type: DataMartResponseApiDto })
  );
}

export function UpdateDataMartOwnersSpec() {
  return applyDecorators(
    ApiOperation({ summary: 'Update DataMart owners' }),
    ApiParam({ name: 'id', description: 'DataMart ID' }),
    ApiBody({ type: UpdateDataMartOwnersApiDto }),
    ApiOkResponse({ type: DataMartResponseApiDto })
  );
}

export function UpdateDataMartContextsSpec() {
  return applyDecorators(
    ApiOperation({
      summary: 'Replace the contexts attached to a Data Mart',
      description:
        'Data Owners may only attach contexts they themselves are bound to. Project Admins may attach any context.',
    }),
    ApiParam({ name: 'id', description: 'Data Mart ID' }),
    ApiBody({ type: UpdateEntityContextsRequestApiDto }),
    ApiOkResponse({ description: 'Data Mart contexts updated' }),
    ApiResponse({
      status: 403,
      description: 'Caller is not allowed to attach one of the contexts',
    }),
    ApiResponse({ status: 404, description: 'Data Mart or Context not found' })
  );
}

export function DeleteDataMartSpec() {
  return applyDecorators(
    ApiOperation({ summary: 'Soft delete DataMart' }),
    ApiParam({ name: 'id', description: 'DataMart ID' }),
    ApiOkResponse({ description: 'DataMart deleted' })
  );
}

export function RunDataMartSpec() {
  return applyDecorators(
    ApiOperation({
      summary: 'Start a manual Data Mart run',
      description:
        'Starts a connector Data Mart run. Requires the Data Owner role and edit access to the Data Mart.',
    }),
    ApiParam({ name: 'id', description: 'Data Mart ID' }),
    ApiBody({ type: RunDataMartRequestApiDto, required: false }),
    ApiResponse({
      status: 201,
      description: 'DataMart run created',
      type: RunDataMartResponseApiDto,
    }),
    ApiResponse({
      status: 400,
      description: 'Invalid payload, unsupported Data Mart type, or unpublished Data Mart',
    }),
    ApiResponse({ status: 404, description: 'Data Mart not found' })
  );
}

export function ValidateDataMartDefinitionSpec() {
  return applyDecorators(
    ApiOperation({ summary: 'Validate DataMart definition' }),
    ApiParam({ name: 'id', description: 'DataMart ID' }),
    ApiOkResponse({ type: DataMartValidationResponseApiDto })
  );
}

export function UpdateDataMartSchemaSpec() {
  return applyDecorators(
    ApiOperation({ summary: 'Update DataMart schema' }),
    ApiParam({ name: 'id', description: 'DataMart ID' }),
    ApiBody({ type: UpdateDataMartSchemaApiDto }),
    ApiOkResponse({ type: UpdateDataMartSchemaResponseApiDto })
  );
}

export function ValidateFormulaSpec() {
  return applyDecorators(
    ApiOperation({
      summary: 'Validate one calculated-field formula',
      description:
        'Checks a single formula against the Data Mart it belongs to and returns every violation ' +
        'and advisory the schema save would raise for it — minus the warehouse dry run, which ' +
        'this endpoint never performs. Edit access to the Data Mart is required: this answers ' +
        'whether a save would be accepted, so it is available to whoever can make that save.',
    }),
    ApiParam({ name: 'id', description: 'DataMart ID' }),
    ApiBody({ type: ValidateFormulaApiDto }),
    ApiOkResponse({ type: ValidateFormulaResponseApiDto }),
    ApiResponse({ status: 403, description: 'No access to this Data Mart' }),
    ApiResponse({ status: 404, description: 'Data Mart not found' })
  );
}

export function GetDataMartRunsSpec() {
  return applyDecorators(
    ApiOperation({
      summary: 'List Data Mart runs',
      description:
        'Returns newest-first run history for one visible Data Mart. Business User access is required.',
    }),
    ApiParam({ name: 'id', description: 'Data Mart ID' }),
    ApiQuery({
      name: 'limit',
      required: false,
      type: Number,
      default: DEFAULT_PROJECT_LIST_LIMIT,
      description: 'Maximum number of runs to return. Defaults to 100 when omitted.',
    }),
    ApiQuery({
      name: 'offset',
      required: false,
      type: Number,
      default: 0,
      description: 'Number of runs to skip. Defaults to zero when omitted.',
    }),
    ApiOkResponse({
      description: 'Newest-first page of Data Mart runs.',
      type: DataMartRunsResponseApiDto,
    }),
    ApiResponse({ status: 404, description: 'Data Mart not found' })
  );
}

export function CancelDataMartRunSpec() {
  return applyDecorators(
    ApiOperation({
      summary: 'Cancel a Data Mart run',
      description:
        'Cancels an active connector, standard report, or Data Quality run. Requires the Data Owner role and edit access to the Data Mart.',
    }),
    ApiParam({ name: 'id', description: 'Data Mart ID' }),
    ApiParam({ name: 'runId', description: 'Run ID' }),
    ApiNoContentResponse({ description: 'Data Mart run cancelled' }),
    ApiResponse({ status: 400, description: 'The run type cannot be cancelled' }),
    ApiResponse({ status: 404, description: 'Data Mart or run not found' }),
    ApiResponse({ status: 409, description: 'The run is no longer active' })
  );
}

export function ListDataMartsByConnectorNameSpec() {
  return applyDecorators(
    ApiOperation({
      summary: 'List DataMarts by connector name',
      description: 'Returns the connector Data Marts of the project that the member can see.',
    }),
    ApiParam({ name: 'connectorName', description: 'Connector name' }),
    ApiOkResponse({ type: DataMartResponseApiDto, isArray: true })
  );
}

export function GetDataMartRunByIdSpec() {
  return applyDecorators(
    ApiOperation({
      summary: 'Get a Data Mart run',
      description:
        'Returns one run belonging to a visible Data Mart, including Data Quality detail when applicable. Business User access is required.',
    }),
    ApiParam({ name: 'id', description: 'Data Mart ID' }),
    ApiParam({ name: 'runId', description: 'Run ID' }),
    ApiOkResponse({ type: DataMartRunDetailResponseApiDto }),
    ApiResponse({ status: 404, description: 'Data Mart or run not found' })
  );
}

export function GetMemberOwnershipWarningsSpec() {
  return applyDecorators(
    ApiOperation({ summary: 'List member ownership warnings' }),
    ApiOkResponse({
      description: 'Data Owner warnings for project members whose role makes ownership ineffective',
      schema: {
        type: 'array',
        items: {
          type: 'object',
          required: ['userId', 'warning'],
          properties: {
            userId: {
              type: 'string',
              example: 'user-123',
            },
            warning: {
              type: 'string',
              example: 'Data Owner — requires the Data Owner role to be effective',
            },
          },
        },
      },
    })
  );
}

export function UpdateDataMartAvailabilitySpec() {
  return applyDecorators(
    ApiOperation({ summary: 'Update DataMart availability' }),
    ApiParam({ name: 'id', description: 'DataMart ID' }),
    ApiBody({ type: UpdateDataMartAvailabilityApiDto }),
    ApiNoContentResponse({ description: 'DataMart availability updated' })
  );
}

export function UpdateBlendedFieldsConfigSpec() {
  return applyDecorators(
    ApiOperation({ summary: 'Update DataMart blended fields config' }),
    ApiParam({ name: 'id', description: 'DataMart ID' }),
    ApiBody({ type: UpdateBlendedFieldsConfigApiDto }),
    ApiOkResponse({ type: DataMartResponseApiDto })
  );
}

export function GetBlendableSchemaSpec() {
  return applyDecorators(
    ApiOperation({
      summary: 'Get blendable schema for a DataMart',
      description:
        'Returns native fields, blended fields pulled from joined DataMarts, and the list of available sources reachable via relationships.',
    }),
    ApiParam({ name: 'id', description: 'DataMart ID' }),
    ApiQuery({
      name: 'includeDraftTargets',
      required: false,
      schema: { type: 'boolean', default: false },
      description:
        'Include draft relationship targets and disconnected target fields for configuration. Reporting consumers should keep the default so only published targets and report-eligible fields are returned.',
    }),
    ApiQuery({
      name: 'lazyJoinPaths',
      required: false,
      schema: { type: 'boolean', default: false },
      description:
        'Opt in to lazy join paths. On a large relationship graph the response holds only the first level of joined sources and sets joinPathMode to lazy; without it such a graph is rejected with TOO_MANY_JOIN_PATHS.',
    }),
    ApiOkResponse({ type: BlendableSchemaDto })
  );
}

const includeDraftTargetsQuery = ApiQuery({
  name: 'includeDraftTargets',
  required: false,
  schema: { type: 'boolean', default: false },
});

export function GetJoinPathChildrenSpec() {
  return applyDecorators(
    ApiOperation({ summary: 'Get the joined sources one level below a join path' }),
    ApiParam({ name: 'id', description: 'DataMart ID' }),
    ApiQuery({
      name: 'path',
      required: false,
      description: 'Alias path of the parent source; empty for the main DataMart',
    }),
    includeDraftTargetsQuery,
    ApiOkResponse({ type: JoinPathLevelDto })
  );
}

export function ResolveJoinPathsSpec() {
  return applyDecorators(
    ApiOperation({
      summary: 'Resolve blended columns and join paths into a scoped blendable schema',
    }),
    ApiParam({ name: 'id', description: 'DataMart ID' }),
    ApiBody({ type: ResolveJoinPathsRequestApiDto }),
    ApiOkResponse({ type: BlendableSchemaDto }),
    ApiResponse({
      status: 400,
      description:
        'TOO_MANY_JOIN_PATH_CANDIDATES: the column names match more than 20,000 join paths. Rename the relationship aliases that make one column name match many join paths.',
    })
  );
}

export function SearchJoinPathsSpec() {
  return applyDecorators(
    ApiOperation({ summary: 'Search joined sources and fields, shallow paths first' }),
    ApiParam({ name: 'id', description: 'DataMart ID' }),
    ApiQuery({ name: 'q', required: true, description: 'At least 2 characters' }),
    ApiQuery({ name: 'cursor', required: false, description: 'nextCursor of the previous page' }),
    ApiQuery({ name: 'limit', required: false, schema: { type: 'integer', default: 100 } }),
    includeDraftTargetsQuery,
    ApiOkResponse({ type: JoinPathSearchDto })
  );
}

export function GetConnectorTargetConflictSpec() {
  return applyDecorators(
    ApiOperation({
      summary: 'Check whether another Data Mart writes the same connector target table',
      description:
        'Compares the target name without quotes and brackets. BigQuery names keep their case; Snowflake upper-cases only an unquoted database, because the connector always quotes the schema and the table; other storages ignore case. The other Data Mart is named only when the caller can see it.',
    }),
    ApiParam({ name: 'id', description: 'DataMart ID' }),
    ApiOkResponse({ type: ConnectorTargetConflictResponseApiDto }),
    ApiForbiddenResponse({ description: 'EDIT access is required' }),
    ApiNotFoundResponse({ description: 'Data Mart was not found in the current project' })
  );
}

export function DataMartAiHelperAvailabilitySpec() {
  return applyDecorators(
    ApiOperation({
      summary: 'Check whether the AI helper is configured on this deployment',
      description:
        'Returns { enabled: true } when AI keys are present and metadata generation is available; { enabled: false } otherwise. Frontend uses this to decide whether to render AI-helper buttons.',
    }),
    ApiOkResponse({ type: DataMartAiHelperAvailabilityResponseApiDto })
  );
}
