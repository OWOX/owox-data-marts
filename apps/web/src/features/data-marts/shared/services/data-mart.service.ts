import type { AxiosRequestConfig } from '../../../../app/api';
import { ApiService } from '../../../../services';
import type { TaskStatus } from '../../../../shared/types/task-status.enum.ts';
import type {
  CreateDataMartRequestDto,
  CreateDataMartResponseDto,
  DataMartListItemResponseDto,
  DataMartListResponseDto,
  DataMartResponseDto,
  DataMartRunResponseDto,
  DataMartRunListResponseDto,
  ProjectDataMartRunListResponseDto,
  SqlValidationResponseDto,
  UpdateDataMartDefinitionRequestDto,
  UpdateDataMartRequestDto,
  UpdateDataMartSchemaRequestDto,
  UpdateDataMartSchemaResponseDto,
  BatchDataMartHealthStatusResponseDto,
  BatchDataLastUpdatedResponseDto,
  DataMartAiHelperAvailabilityResponseDto,
  CreateAiHelperTriggerRequestDto,
  AiHelperTriggerResponseDto,
  ValidateFormulaRequestDto,
  ValidateFormulaResponseDto,
  PreviewDataMartRequestDto,
  PreviewDataMartResponseDto,
} from '../types/api';
import type { CreateSqlDryRunTaskResponseDto } from '../types/api/response/create-sql-dry-run-task.response.dto.ts';
import type { ConnectorTargetConflictResponseDto } from '../types/api/response/connector-target-conflict.response.dto.ts';
import type { TaskStatusResponseDto } from '../types/api/response/task-status.response.dto.ts';
import type { DataMartInputSourceChangeImpactResponseDto } from '../types/api/response/data-mart-input-source-change-impact.response.dto.ts';
import type { DataMartMemberAccessResponseDto } from '../types/api/response/data-mart-member-access.response.dto.ts';
import type { BaseSchemaField, DataMartSchema } from '../types/data-mart-schema.types.ts';
import type { DataMartIconValue } from '../enums/data-mart-icon.enum';

/**
 * Data Mart Service
 * Specializes in data mart operations using the generic ApiService
 */
export class DataMartService extends ApiService {
  /**
   * Creates a new DataMartService instance
   */
  constructor() {
    super('/data-marts');
  }

  /**
   * Fetch all data marts with automatic pagination.
   * Pagination is handled internally — callers receive the full list.
   * @param filters `storageId` limits the list to one Storage
   * @returns Promise with all data mart items
   */
  async getDataMarts(
    config?: AxiosRequestConfig,
    filters?: { storageId?: string }
  ): Promise<DataMartListItemResponseDto[]> {
    const allItems: DataMartListItemResponseDto[] = [];
    let nextOffset: number | null = 0;

    while (nextOffset !== null) {
      const params: Record<string, unknown> = {};
      if (nextOffset > 0) {
        params.offset = nextOffset;
      }
      if (filters?.storageId) {
        params.storageId = filters.storageId;
      }

      const page = await this.get<DataMartListResponseDto>('/', params, config);

      allItems.push(...page.items);
      nextOffset = page.nextOffset;
    }

    return allItems;
  }

  /** Whether the project has a Data Mart the user can see, from the first page only */
  async hasDataMarts(config?: AxiosRequestConfig): Promise<boolean> {
    const page = await this.get<DataMartListResponseDto>('/', {}, config);
    return page.items.length > 0;
  }

  /**
   * Get a data mart by ID
   * @param id Data mart ID
   * @param config Optional axios config (e.g. `skipLoadingIndicator` for silent refreshes)
   * @returns Promise with data mart response
   */
  async getDataMartById(id: string, config?: AxiosRequestConfig): Promise<DataMartResponseDto> {
    return this.get<DataMartResponseDto>(`/${id}`, undefined, config);
  }

  /**
   * Create a new data mart
   * @param data Data mart creation data
   * @returns Promise with created data mart
   */
  async createDataMart(data: CreateDataMartRequestDto): Promise<CreateDataMartResponseDto> {
    return this.post<CreateDataMartResponseDto>('', data);
  }

  /**
   * Update an existing data mart
   * @param id Data mart ID
   * @param data Data to update
   * @returns Promise with updated data mart
   */
  async updateDataMart(id: string, data: UpdateDataMartRequestDto): Promise<DataMartResponseDto> {
    return this.patch<DataMartResponseDto>(`/${id}`, data);
  }

  /**
   * Delete a data mart
   * @param id Data mart ID
   */
  async deleteDataMart(id: string): Promise<void> {
    return this.delete(`/${id}`);
  }

  /**
   * Update a data mart description
   * @param id Data mart ID
   * @param description New description for the data mart (or null to remove)
   * @returns Promise with updated data mart
   */
  async updateDataMartDescription(
    id: string,
    description: string | null
  ): Promise<DataMartResponseDto> {
    return this.put<DataMartResponseDto>(`/${id}/description`, { description });
  }

  /**
   * Update a data mart icon
   * @param id Data mart ID
   * @param icon Icon key, or null to reset to the default icon
   * @returns Promise with updated data mart
   */
  async updateDataMartIcon(
    id: string,
    icon: DataMartIconValue | null
  ): Promise<DataMartResponseDto> {
    return this.put<DataMartResponseDto>(`/${id}/icon`, { icon });
  }

  /**
   * Update a data mart title
   * @param id Data mart ID
   * @param title New title for the data mart
   * @returns Promise with updated data mart
   */
  async updateDataMartTitle(id: string, title: string): Promise<DataMartResponseDto> {
    return this.put<DataMartResponseDto>(`/${id}/title`, { title });
  }

  /**
   * Update a data mart definition
   * @param id Data mart ID
   * @param data Definition update data (specific type based on definition type)
   * @returns Promise with updated data mart
   */
  async updateDataMartDefinition(
    id: string,
    data: UpdateDataMartDefinitionRequestDto
  ): Promise<DataMartResponseDto> {
    return this.put<DataMartResponseDto>(`/${id}/definition`, data, { timeout: 180000 });
  }

  /**
   * Publish a data mart
   * @param id Data mart ID
   * @returns Promise with updated data mart
   */
  async publishDataMart(id: string): Promise<DataMartResponseDto> {
    return this.put<DataMartResponseDto>(`/${id}/publish`, undefined, { timeout: 180000 });
  }

  /**
   * Check that the data mart's definition can be read from its storage
   * @param id Data mart ID
   */
  async validateDefinition(
    id: string
  ): Promise<{ valid: boolean; errorMessage?: string; code?: string }> {
    return this.post<{ valid: boolean; errorMessage?: string; code?: string }>(
      `/${id}/validate-definition`,
      undefined,
      { skipLoadingIndicator: true, skipErrorToast: true } as AxiosRequestConfig
    );
  }

  /**
   * Run a data mart
   * @param id Data mart ID
   * @param payload Payload for the manual run. If not provided, the data mart will be run with the default payload.
   * The payload is specific to the data mart definition type.
   * For example, for a connector data mart, the payload is the connector configuration fields with unknown structure.
   * @returns Promise with the created run id
   */
  async runDataMart(id: string, payload: Record<string, unknown>): Promise<{ runId: string }> {
    return this.post<{ runId: string }>(`/${id}/manual-run`, { payload });
  }

  /**
   * Read a sample of rows for the Data Setup preview. Every call queries the warehouse; it is not a
   * run, so nothing is recorded in Run History. Aborting `signal` cancels the warehouse query.
   */
  async previewDataMart(
    id: string,
    body: PreviewDataMartRequestDto,
    signal?: AbortSignal
  ): Promise<PreviewDataMartResponseDto> {
    return this.post<PreviewDataMartResponseDto>(`/${id}/preview`, body, {
      // Stays above the backend's 150 s preview deadline, so its 504 reaches the panel.
      timeout: 180000,
      signal,
      skipLoadingIndicator: true,
      skipErrorToast: true,
    } as AxiosRequestConfig);
  }

  /**
   * Cancel a data mart run
   * @param id Data mart ID
   * @param runId Run ID
   * @returns Promise<void>
   */
  async cancelDataMartRun(id: string, runId: string): Promise<void> {
    await this.post(`/${id}/runs/${runId}/cancel`, undefined, {
      skipErrorToast: true,
    } as AxiosRequestConfig);
  }

  /**
   * Refresh the Data Last Updated snapshot for one or more data marts.
   *
   * One call measures the whole set, so ids sharing a storage pay for that storage's warehouse
   * client once. Ids absent from the response could not be measured — keep their previous value
   * rather than clearing it.
   * @param ids Data mart IDs to measure
   * @returns Promise with the freshly measured blocks
   */
  async refreshDataLastUpdated(
    ids: string[],
    config?: AxiosRequestConfig
  ): Promise<BatchDataLastUpdatedResponseDto> {
    return this.post<BatchDataLastUpdatedResponseDto>('/data-last-updated/refresh', { ids }, {
      // The backend measures a whole sweep in one call and soft-caps it at two minutes;
      // leave transport headroom above that.
      timeout: 150000,
      skipLoadingIndicator: true,
      ...config,
    } as AxiosRequestConfig);
  }

  /**
   * Every project member with whether they can see this Data Mart, and why. Admin-only.
   */
  async getMemberAccess(
    id: string,
    config?: AxiosRequestConfig
  ): Promise<DataMartMemberAccessResponseDto> {
    return this.get<DataMartMemberAccessResponseDto>(`/${id}/member-access`, undefined, config);
  }

  /**
   * Count what depends on a data mart before its input source is changed.
   * @param id Data mart ID
   * @returns Promise with relationship and report counts
   */
  async getInputSourceChangeImpact(
    id: string,
    config?: AxiosRequestConfig
  ): Promise<DataMartInputSourceChangeImpactResponseDto> {
    return this.get<DataMartInputSourceChangeImpactResponseDto>(
      `/${id}/input-source-change-impact`,
      undefined,
      config
    );
  }

  /**
   * Actualize a data mart schema
   * @param id Data mart ID
   * @returns Promise with updated data mart
   */
  async actualizeDataMartSchema(id: string): Promise<DataMartResponseDto> {
    return this.post<DataMartResponseDto>(`/${id}/actualize-schema`, undefined, {
      timeout: 180000,
    });
  }

  /**
   * Update a data mart schema
   * @param id Data mart ID
   * @param data Schema update data
   * @param config Optional axios config — e.g. `skipErrorToast` for a caller (useCalculatedFieldSave)
   * that renders its own, field-grouped error UI instead of the generic 400 toast
   * @returns Promise with the updated data mart, plus non-blocking calculated-field `warnings` on
   * a successful save
   */
  async updateDataMartSchema(
    id: string,
    data: { schema: DataMartSchema },
    config?: AxiosRequestConfig
  ): Promise<UpdateDataMartSchemaResponseDto> {
    const request: UpdateDataMartSchemaRequestDto = {
      schema: withoutFieldConnectionStatuses(data.schema),
    };
    return this.put<UpdateDataMartSchemaResponseDto>(`/${id}/schema`, request, {
      timeout: 180000,
      ...config,
    });
  }

  /**
   * Check ONE calculated field's formula without saving anything. The backend runs the same rules
   * the schema save runs, minus the warehouse dry run, so this is safe to call while the analyst
   * is still typing.
   *
   * Silent by construction: `skipLoadingIndicator` (a global spinner for a keystroke is noise) and
   * `skipErrorToast` (a live check that cannot reach the server shows nothing — the save still
   * refuses if the formula is genuinely broken). Pass `signal` to cancel a superseded check.
   *
   * @param id Data mart ID
   * @param data The candidate field: its name, its output type, and the formula in STORED form
   * @param config Optional axios config — `signal` above all
   * @returns Promise with the violations this formula would produce, errors and warnings apart
   */
  async validateFormula(
    id: string,
    data: ValidateFormulaRequestDto,
    config?: AxiosRequestConfig
  ): Promise<ValidateFormulaResponseDto> {
    return this.post<ValidateFormulaResponseDto>(`/${id}/schema/validate-formula`, data, {
      skipLoadingIndicator: true,
      skipErrorToast: true,
      ...config,
    } as AxiosRequestConfig);
  }

  /**
   * Ask whether another Data Mart already writes the same connector target table.
   * Silent: it only drives a warning, so no spinner and no error toast.
   */
  async getConnectorTargetConflict(
    id: string,
    fullyQualifiedName: string,
    config?: AxiosRequestConfig
  ): Promise<ConnectorTargetConflictResponseDto> {
    return this.get<ConnectorTargetConflictResponseDto>(
      `/${id}/connector-target-conflict`,
      { fullyQualifiedName },
      { skipLoadingIndicator: true, skipErrorToast: true, ...config } as AxiosRequestConfig
    );
  }

  /**
   * Create SQL dry run trigger
   * @param id Data mart ID
   * @param sql SQL query to validate
   * @returns Promise with trigger ID
   */
  async createSqlDryRunTrigger(id: string, sql: string): Promise<CreateSqlDryRunTaskResponseDto> {
    return this.post<CreateSqlDryRunTaskResponseDto>(`/${id}/sql-dry-run-triggers`, { sql }, {
      skipLoadingIndicator: true,
      skipErrorToast: true,
    } as AxiosRequestConfig);
  }

  /**
   * Get SQL dry run trigger status
   * @param id Data mart ID
   * @param triggerId Trigger ID
   * @returns Promise with trigger status
   */
  async getSqlDryRunTriggerStatus(id: string, triggerId: string): Promise<TaskStatus> {
    const response = await this.get<TaskStatusResponseDto>(
      `/${id}/sql-dry-run-triggers/${triggerId}/status`,
      undefined,
      { skipLoadingIndicator: true, skipErrorToast: true } as AxiosRequestConfig
    );
    return response.status;
  }

  /**
   * Get SQL dry run trigger response (result)
   * @param id Data mart ID
   * @param triggerId Trigger ID
   * @returns Promise with validation result
   */
  async getSqlDryRunTriggerResponse(
    id: string,
    triggerId: string
  ): Promise<SqlValidationResponseDto> {
    return this.get<SqlValidationResponseDto>(
      `/${id}/sql-dry-run-triggers/${triggerId}`,
      undefined,
      { skipLoadingIndicator: true, skipErrorToast: true } as AxiosRequestConfig
    );
  }

  /**
   * Abort SQL dry run trigger
   * @param id Data mart ID
   * @param triggerId Trigger ID
   * @returns Promise<void>
   */
  async abortSqlDryRunTrigger(id: string, triggerId: string): Promise<void> {
    await this.delete(`/${id}/sql-dry-run-triggers/${triggerId}`, {
      skipLoadingIndicator: true,
      skipErrorToast: true,
    } as AxiosRequestConfig);
  }

  // Schema actualize trigger API
  async createSchemaActualizeTrigger(id: string): Promise<{ triggerId: string }> {
    return this.post<{ triggerId: string }>(`/${id}/schema-actualize-triggers`, undefined, {
      skipLoadingIndicator: true,
    } as AxiosRequestConfig);
  }

  async getSchemaActualizeTriggerStatus(id: string, triggerId: string): Promise<TaskStatus> {
    const response = await this.get<TaskStatusResponseDto>(
      `/${id}/schema-actualize-triggers/${triggerId}/status`,
      undefined,
      { skipLoadingIndicator: true, skipErrorToast: true } as AxiosRequestConfig
    );
    return response.status;
  }

  async getSchemaActualizeTriggerResponse(
    id: string,
    triggerId: string
  ): Promise<{ success: boolean; error?: string; code?: string }> {
    return this.get<{ success: boolean; error?: string; code?: string }>(
      `/${id}/schema-actualize-triggers/${triggerId}`,
      undefined,
      { skipLoadingIndicator: true, skipErrorToast: true } as AxiosRequestConfig
    );
  }

  async abortSchemaActualizeTrigger(id: string, triggerId: string): Promise<void> {
    await this.delete(`/${id}/schema-actualize-triggers/${triggerId}`, {
      skipLoadingIndicator: true,
      skipErrorToast: true,
    } as AxiosRequestConfig);
  }

  /**
   * Update data mart availability settings
   * @param id Data mart ID
   * @param data Availability settings
   */
  async updateDataMartAvailability(
    id: string,
    data: { availableForReporting: boolean; availableForMaintenance: boolean }
  ): Promise<void> {
    await this.put(`/${id}/availability`, data);
  }

  /**
   * Update data mart owners
   * @param id Data mart ID
   * @param data Owner IDs
   * @returns Promise with updated data mart
   */
  async updateDataMartOwners(
    id: string,
    data: { businessOwnerIds: string[]; technicalOwnerIds: string[] }
  ): Promise<DataMartResponseDto> {
    return this.put<DataMartResponseDto>(`/${id}/owners`, data);
  }

  /**
   * Get run history for a data mart
   * @param id Data mart ID
   * @param limit Number of runs to fetch (default: 5)
   * @param offset Number of runs to skip (default: 0)
   * @param config
   * @returns Promise with run history
   */
  async getDataMartRuns(
    id: string,
    limit = 5,
    offset = 0,
    config?: AxiosRequestConfig
  ): Promise<DataMartRunListResponseDto> {
    return await this.get<DataMartRunListResponseDto>(`/${id}/runs`, { limit, offset }, config);
  }

  /**
   * Get run history across all Data Marts visible in the current project.
   */
  async getProjectDataMartRuns(
    limit = 100,
    offset = 0,
    config?: AxiosRequestConfig
  ): Promise<ProjectDataMartRunListResponseDto> {
    return await this.get<ProjectDataMartRunListResponseDto>('/runs', { limit, offset }, config);
  }

  /**
   * Get a specific data mart run details by IDs
   */
  async getDataMartRunById(
    dataMartId: string,
    runId: string,
    config?: AxiosRequestConfig
  ): Promise<DataMartRunResponseDto> {
    return this.get<DataMartRunResponseDto>(`/${dataMartId}/runs/${runId}`, undefined, config);
  }

  /** The connector Data Marts of the project that the member can open. Its caller reports a failure. */
  async getDataMartsByConnectorName(connectorName: string): Promise<DataMartResponseDto[]> {
    const config: AxiosRequestConfig = { skipErrorToast: true };
    return this.get<DataMartResponseDto[]>(
      `/by-connector/${encodeURIComponent(connectorName)}`,
      undefined,
      config
    );
  }

  /**
   * Batch get health status for multiple data marts
   * @param ids Array of Data Mart IDs
   * @param config Optional Axios request config
   * @returns Promise with batch health status response
   */
  async getBatchDataMartHealthStatus(
    ids: string[],
    config?: AxiosRequestConfig
  ): Promise<BatchDataMartHealthStatusResponseDto> {
    return this.post<BatchDataMartHealthStatusResponseDto>('/health-status', { ids }, config);
  }

  /**
   * Replace the set of contexts attached to a data mart.
   */
  async updateContexts(id: string, contextIds: string[]): Promise<void> {
    return this.put(`/${id}/contexts`, { contextIds });
  }

  /**
   * Check whether the AI helper is configured on this deployment.
   * Returns { enabled: false } on self-hosted instances that did not set AI_* env vars.
   */
  async getAiHelperAvailability(): Promise<DataMartAiHelperAvailabilityResponseDto> {
    return this.get<DataMartAiHelperAvailabilityResponseDto>(`/ai-helper/availability`, undefined, {
      skipLoadingIndicator: true,
      skipErrorToast: true,
    } as AxiosRequestConfig);
  }

  /**
   * Create an AI helper trigger for asynchronous metadata generation.
   * The trigger runs in the background; poll status, then fetch the response.
   *
   * @param id Data mart ID
   * @param data Trigger request (scope, useSample, optional fieldName)
   * @returns Promise with the created trigger ID
   */
  async createAiHelperTrigger(
    id: string,
    data: CreateAiHelperTriggerRequestDto
  ): Promise<{ triggerId: string }> {
    return this.post<{ triggerId: string }>(`/${id}/ai-helper/triggers`, data, {
      skipLoadingIndicator: true,
      skipErrorToast: true,
    } as AxiosRequestConfig);
  }

  /**
   * Get the current status of an AI helper trigger.
   */
  async getAiHelperTriggerStatus(id: string, triggerId: string): Promise<TaskStatus> {
    const response = await this.get<TaskStatusResponseDto>(
      `/${id}/ai-helper/triggers/${triggerId}/status`,
      undefined,
      { skipLoadingIndicator: true, skipErrorToast: true } as AxiosRequestConfig
    );
    return response.status;
  }

  /**
   * Fetch the trigger response when generation is complete.
   *
   * A failed generation normally arrives as HTTP 200 with `{ error }`: the trigger
   * handler swallows the error into `uiResponse` and the scheduler runner then flips
   * the trigger to SUCCESS. HTTP 400 with `{ error }` occurs only for triggers that
   * reached a terminal ERROR/CANCELLED status (e.g. stuck-run recovery, abort).
   */
  async getAiHelperTriggerResponse(
    id: string,
    triggerId: string
  ): Promise<AiHelperTriggerResponseDto> {
    return this.get<AiHelperTriggerResponseDto>(
      `/${id}/ai-helper/triggers/${triggerId}`,
      undefined,
      { skipLoadingIndicator: true, skipErrorToast: true } as AxiosRequestConfig
    );
  }

  async abortAiHelperTrigger(id: string, triggerId: string): Promise<void> {
    await this.delete(`/${id}/ai-helper/triggers/${triggerId}`, {
      skipLoadingIndicator: true,
      skipErrorToast: true,
    } as AxiosRequestConfig);
  }
}

type SchemaFieldWithChildren = BaseSchemaField & { fields?: SchemaFieldWithChildren[] };

function withoutFieldConnectionStatuses(
  schema: DataMartSchema
): UpdateDataMartSchemaRequestDto['schema'] {
  const withoutStatus = ({ fields, ...field }: SchemaFieldWithChildren): object => {
    delete (field as Partial<BaseSchemaField>).status;
    return fields === undefined
      ? field
      : { ...field, fields: fields.map(nestedField => withoutStatus(nestedField)) };
  };

  return {
    ...schema,
    fields: (schema.fields as SchemaFieldWithChildren[]).map(field => withoutStatus(field)),
  } as UpdateDataMartSchemaRequestDto['schema'];
}
export const dataMartService = new DataMartService();
