import type { DataMart } from '../types';
import type {
  CreateDataMartRequestDto,
  RunDataMartRequestDto,
  UpdateDataMartRequestDto,
  FormulaViolationDto,
} from '../../../shared/types/api';
import type {
  SchemaGuardRegistration,
  GuardedAction,
  SchemaGuardIntent,
} from '../hooks/use-schema-unsaved-guard';
import type { DataMartResponseDto } from '../../../shared/types/api/response/data-mart.response.dto';
import type { DataMartDefinitionType } from '../../../shared';
import type { DataMartDefinitionConfig } from '../types';
import type { ApiError, AxiosRequestConfig } from '../../../../../app/api';
import type { DataMartSchema } from '../../../shared/types/data-mart-schema.types';
import type { DataMartRunItem } from '../types';
import type { DataMartIconValue } from '../../../shared/enums/data-mart-icon.enum';

export interface DataMartState {
  dataMart: DataMart | null;
  isLoading: boolean;
  isLoadingMoreRuns: boolean;
  error: ApiError | null;
  runs: DataMartRunItem[];
  isManualRunTriggered: boolean;
  manualRunId: string | null;
  hasMoreRunsToLoad: boolean;
  hasActiveRuns: boolean;
}

export type DataMartAction =
  | { type: 'FETCH_DATA_MART_START' }
  | { type: 'FETCH_DATA_MART_SUCCESS'; payload: DataMart }
  | { type: 'FETCH_DATA_MART_ERROR'; payload: ApiError }
  | { type: 'CREATE_DATA_MART_START' }
  | { type: 'CREATE_DATA_MART_SUCCESS'; payload: Pick<DataMart, 'id' | 'title'> }
  | { type: 'CREATE_DATA_MART_ERROR'; payload: ApiError }
  | { type: 'UPDATE_DATA_MART_START' }
  | { type: 'UPDATE_DATA_MART_SUCCESS'; payload: DataMart }
  | { type: 'UPDATE_DATA_MART_ERROR'; payload: ApiError }
  | { type: 'UPDATE_DATA_MART_TITLE_START' }
  | { type: 'UPDATE_DATA_MART_TITLE_SUCCESS'; payload: string }
  | { type: 'UPDATE_DATA_MART_TITLE_ERROR'; payload: ApiError }
  | { type: 'UPDATE_DATA_MART_DESCRIPTION_START' }
  | { type: 'UPDATE_DATA_MART_DESCRIPTION_SUCCESS'; payload: string }
  | { type: 'UPDATE_DATA_MART_DESCRIPTION_ERROR'; payload: ApiError }
  | { type: 'UPDATE_DATA_MART_ICON_START' }
  | { type: 'UPDATE_DATA_MART_ICON_SUCCESS'; payload: DataMartIconValue | null }
  | { type: 'UPDATE_DATA_MART_ICON_ERROR'; payload: ApiError }
  | { type: 'UPDATE_DATA_MART_STORAGE'; payload: DataMart['storage'] }
  | { type: 'UPDATE_DATA_MART_DEFINITION_START' }
  | {
      type: 'UPDATE_DATA_MART_DEFINITION_SUCCESS';
      payload: { definitionType: DataMartDefinitionType; definition: DataMartDefinitionConfig };
    }
  | { type: 'UPDATE_DATA_MART_DEFINITION_ERROR'; payload: ApiError }
  | { type: 'DELETE_DATA_MART_START' }
  | { type: 'DELETE_DATA_MART_SUCCESS' }
  | { type: 'DELETE_DATA_MART_ERROR'; payload: ApiError }
  | { type: 'PUBLISH_DATA_MART_START' }
  | { type: 'PUBLISH_DATA_MART_SUCCESS'; payload: DataMart }
  | { type: 'PUBLISH_DATA_MART_ERROR'; payload: ApiError }
  | { type: 'RUN_DATA_MART_START' }
  | { type: 'RUN_DATA_MART_SUCCESS'; payload: string }
  | { type: 'RUN_DATA_MART_ERROR'; payload: ApiError }
  | { type: 'ACTUALIZE_DATA_MART_SCHEMA_START' }
  | { type: 'ACTUALIZE_DATA_MART_SCHEMA_SUCCESS'; payload: DataMart }
  | { type: 'ACTUALIZE_DATA_MART_SCHEMA_ERROR'; payload: ApiError }
  | { type: 'UPDATE_DATA_MART_SCHEMA_START' }
  | { type: 'UPDATE_DATA_MART_SCHEMA_SUCCESS'; payload: DataMart }
  | { type: 'UPDATE_DATA_MART_SCHEMA_ERROR'; payload: ApiError }
  | { type: 'FETCH_DATA_MART_RUNS_START' }
  | { type: 'FETCH_DATA_MART_RUNS_SUCCESS'; payload: DataMartRunItem[] }
  | { type: 'FETCH_DATA_MART_RUNS_ERROR'; payload: ApiError }
  | { type: 'LOAD_MORE_DATA_MART_RUNS_START' }
  | { type: 'LOAD_MORE_DATA_MART_RUNS_SUCCESS'; payload: DataMartRunItem[] }
  | { type: 'LOAD_MORE_DATA_MART_RUNS_ERROR'; payload: ApiError }
  | { type: 'UPDATE_DATA_MART_OWNERS_START' }
  | { type: 'UPDATE_DATA_MART_OWNERS_SUCCESS'; payload: DataMart }
  | { type: 'UPDATE_DATA_MART_OWNERS_ERROR'; payload: ApiError }
  | { type: 'RESET_MANUAL_RUN_TRIGGERED' }
  | { type: 'RESET' };

export interface DataMartContextType extends DataMartState {
  /** Resolves with the freshly loaded Data Mart, or undefined when the load failed. */
  getDataMart: (id: string) => Promise<DataMart | undefined>;
  syncDataMartFromResponse: (response: DataMartResponseDto) => Promise<void>;
  refreshDataMart: (id: string) => Promise<void>;
  createDataMart: (data: CreateDataMartRequestDto) => Promise<Pick<DataMart, 'id' | 'title'>>;
  updateDataMart: (id: string, data: UpdateDataMartRequestDto) => Promise<void>;
  deleteDataMart: (id: string) => Promise<void>;
  updateDataMartTitle: (id: string, title: string) => Promise<void>;
  updateDataMartDescription: (id: string, description: string | null) => Promise<void>;
  updateDataMartIcon: (id: string, icon: DataMartIconValue | null) => Promise<void>;
  updateDataMartStorage: (storage: DataMart['storage']) => void;
  updateDataMartDefinition: (
    id: string,
    definitionType: DataMartDefinitionType,
    definition: DataMartDefinitionConfig
  ) => Promise<void>;
  publishDataMart: (id: string) => Promise<void>;
  runDataMart: (data: RunDataMartRequestDto) => Promise<string | null>;
  cancelDataMartRun: (id: string, runId: string) => Promise<void>;
  actualizeDataMartSchema: (id: string) => Promise<void>;
  /**
   * Returns the save's non-blocking calculated-field `warnings` (empty when there are none) so a
   * caller like `useCalculatedFieldSave` can surface them — the save already succeeded by the
   * time they arrive. `config` lets a caller opt out of the generic 400 toast (`skipErrorToast`)
   * when it renders its own, field-grouped error UI instead. `schema` is the saved copy the
   * server returned: the backend can change a field's type on save.
   */
  updateDataMartSchema: (
    id: string,
    schema: DataMartSchema,
    config?: AxiosRequestConfig
  ) => Promise<{ warnings: FormulaViolationDto[]; schema?: DataMartSchema }>;
  getDataMartRuns: (
    id: string,
    limit?: number,
    offset?: number,
    options?: { silent?: boolean }
  ) => Promise<DataMartRunItem[]>;
  loadMoreDataMartRuns: (id: string, offset: number, limit?: number) => Promise<DataMartRunItem[]>;
  updateDataMartOwners: (
    id: string,
    businessOwnerIds: string[],
    technicalOwnerIds: string[]
  ) => Promise<void>;
  /** `manual` marks a Refresh schema click: it may run after a successful connector run. */
  runSchemaActualization?: (options?: { manual?: boolean }) => Promise<void>;
  isSchemaActualizationLoading?: boolean;
  /** Publishes through the Data Mart page flow and returns whether it succeeded. */
  publishDataMartWithEffects?: () => Promise<boolean>;
  registerSchemaGuard?: (registration: SchemaGuardRegistration | null) => void;
  runGuarded?: (action: GuardedAction, opts: { intent: SchemaGuardIntent }) => void;
  error: ApiError | null;
  getErrorMessage: () => string | null;
  resetManualRunTriggered: () => void;
  reset: () => void;
}
