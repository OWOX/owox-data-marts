import type { AxiosRequestConfig } from '../../../../app/api';
import { ApiService } from '../../../../services';
import type { TaskStatus } from '../../../../shared/types/task-status.enum.ts';
import type {
  CreateDataStorageRequestDto,
  DataStorageListResponseDto,
  DataStorageResponseDto,
  ListStorageResourcesResponseDto,
  OwoxStorageLocation,
  OwoxStorageUsageResponseDto,
  PublishDataStorageDraftsResponseDto,
  StorageLocationSummaryDto,
  StorageNamespaceNodeDto,
  StorageResourceFilter,
  StorageResourceLeafDto,
  StorageWarehouseDto,
  UpdateDataStorageRequestDto,
} from './types';

interface TaskStatusResponseDto {
  status: TaskStatus;
}

export type DataStorageValidationCode =
  | 'UNCONFIGURED'
  | 'INVALID_CONFIGURATION'
  | 'CREDENTIAL_UNAVAILABLE'
  | 'OAUTH_REAUTH_REQUIRED'
  | 'OWOX_STORAGE_SETTING_UP';

export interface DataStorageValidationResponseDto {
  valid: boolean;
  errorMessage?: string;
  code?: DataStorageValidationCode;
}

export class DataStorageApiService extends ApiService {
  constructor() {
    super('/data-storages');
  }

  /**
   * Fetches a list of data storages.
   *
   * @return {Promise<DataStorageListResponseDto>} A promise that resolves to an object representing the list of data storages.
   */
  async getDataStorages(config?: AxiosRequestConfig): Promise<DataStorageListResponseDto> {
    return this.get<DataStorageListResponseDto>('/', undefined, config);
  }

  /**
   * Retrieves the data storage information associated with the specified identifier.
   *
   * @param {string} id - The unique identifier of the data storage to retrieve.
   * @return {Promise<DataStorageResponseDto>} A promise resolving to the details of the requested data storage.
   */
  async getDataStorageById(
    id: string,
    config?: AxiosRequestConfig
  ): Promise<DataStorageResponseDto> {
    return this.get<DataStorageResponseDto>(`/${id}`, undefined, config);
  }

  /**
   * Creates a new data storage using the provided details.
   *
   * @param {CreateDataStorageRequestDto} data - The request data required to create a new data storage.
   * @return {Promise<DataStorageResponseDto>} A promise that resolves to the response data of the created data storage.
   */
  async createDataStorage(data: CreateDataStorageRequestDto): Promise<DataStorageResponseDto> {
    return this.post<DataStorageResponseDto>('', data);
  }

  async createOwoxStorage(data: {
    title: string;
    location: OwoxStorageLocation;
    ownerIds?: string[];
  }): Promise<DataStorageResponseDto> {
    // Provisioning can take about 90 s; the storage form reports the error itself.
    return this.post<DataStorageResponseDto>('/owox-storage', data, {
      timeout: 180000,
      skipErrorToast: true,
    } as AxiosRequestConfig);
  }

  /** `fresh` reads the table list again instead of the list the backend caches for 60 s. */
  async getOwoxStorageUsage(
    storageId: string,
    fresh = false
  ): Promise<OwoxStorageUsageResponseDto> {
    // The usage panel shows its own error with a retry.
    return this.get<OwoxStorageUsageResponseDto>(
      `/${storageId}/owox-storage`,
      fresh ? { fresh: true } : undefined,
      {
        skipErrorToast: true,
      } as AxiosRequestConfig
    );
  }

  async deleteOwoxStorageTable(storageId: string, tableName: string): Promise<void> {
    await this.delete(`/${storageId}/owox-storage/tables/${encodeURIComponent(tableName)}`);
  }

  async restoreOwoxStorage(storageId: string): Promise<void> {
    // Recreating the datasets and the account takes as long as creating them.
    await this.post(`/${storageId}/owox-storage/restore`, undefined, {
      timeout: 180000,
    } as AxiosRequestConfig);
  }

  /**
   * Updates an existing data storage resource with the provided data.
   *
   * @param {string} id - The unique identifier for the data storage resource to update.
   * @param {UpdateDataStorageRequestDto} data - The new data to update the storage resource with.
   * @return {Promise<DataStorageResponseDto>} A promise that resolves to the updated data storage resource.
   */
  async updateDataStorage(
    id: string,
    data: UpdateDataStorageRequestDto
  ): Promise<DataStorageResponseDto> {
    return this.put<DataStorageResponseDto>(`/${id}`, data);
  }

  /**
   * Deletes the data storage resource with the specified identifier.
   *
   * @param {string} id - The unique identifier for the data storage resource to delete.
   * @return {Promise<void>} A promise that resolves when the data storage resource has been deleted.
   */
  async deleteDataStorage(id: string): Promise<void> {
    // Deleting an OWOX Storage waits for Integrated Backend; the backend allows 180 s too.
    return this.delete(`/${id}`, { timeout: 180000 } as AxiosRequestConfig);
  }

  /**
   * Validates access to a data storage by its identifier.
   *
   * @param {string} id - The unique identifier of the data storage to validate.
   * @param {AxiosRequestConfig} [config] - Optional Axios request configuration.
   * @return {Promise<DataStorageValidationResponseDto>} A promise resolving to the validation result.
   */
  async validateAccess(
    id: string,
    config?: AxiosRequestConfig
  ): Promise<DataStorageValidationResponseDto> {
    return this.post<DataStorageValidationResponseDto>(`/${id}/validate-access`, {}, config);
  }

  // Publish drafts trigger API
  async createPublishDraftsTrigger(id: string): Promise<{ triggerId: string }> {
    return this.post<{ triggerId: string }>(`/${id}/publish-drafts-triggers`, undefined, {
      skipLoadingIndicator: true,
    } as AxiosRequestConfig);
  }

  async getPublishDraftsTriggerStatus(id: string, triggerId: string): Promise<TaskStatus> {
    const response = await this.get<TaskStatusResponseDto>(
      `/${id}/publish-drafts-triggers/${triggerId}/status`,
      undefined,
      { skipLoadingIndicator: true, skipErrorToast: true } as AxiosRequestConfig
    );
    return response.status;
  }

  async getPublishDraftsTriggerResponse(
    id: string,
    triggerId: string
  ): Promise<PublishDataStorageDraftsResponseDto> {
    return this.get<PublishDataStorageDraftsResponseDto>(
      `/${id}/publish-drafts-triggers/${triggerId}`,
      undefined,
      { skipLoadingIndicator: true, skipErrorToast: true } as AxiosRequestConfig
    );
  }

  async abortPublishDraftsTrigger(id: string, triggerId: string): Promise<void> {
    await this.delete(`/${id}/publish-drafts-triggers/${triggerId}`, {
      skipLoadingIndicator: true,
      skipErrorToast: true,
    } as AxiosRequestConfig);
  }

  async listStorageNamespaces(
    storageId: string,
    credentialId?: string,
    config?: AxiosRequestConfig
  ): Promise<StorageNamespaceNodeDto[]> {
    const response = await this.get<ListStorageResourcesResponseDto>(
      `/${storageId}/resources`,
      { level: 'namespaces', ...(credentialId ? { credentialId } : {}) },
      {
        ...config,
        skipErrorToast: true,
        timeout: STORAGE_RESOURCES_TIMEOUT_MS,
      } as AxiosRequestConfig
    );
    return response.namespaces ?? [];
  }

  async listStorageWarehouses(
    storageId: string,
    host: string,
    credentialId: string,
    config?: AxiosRequestConfig
  ): Promise<StorageWarehouseDto[]> {
    const response = await this.get<ListStorageResourcesResponseDto>(
      `/${storageId}/resources`,
      { level: 'warehouses', host, credentialId },
      {
        ...config,
        skipErrorToast: true,
        timeout: STORAGE_RESOURCES_TIMEOUT_MS,
      } as AxiosRequestConfig
    );
    return response.warehouses ?? [];
  }

  async listStorageLocations(
    storageId: string,
    projectId: string,
    credentialId?: string,
    config?: AxiosRequestConfig
  ): Promise<StorageLocationSummaryDto> {
    const response = await this.get<ListStorageResourcesResponseDto>(
      `/${storageId}/resources`,
      {
        level: 'locations',
        namespaceId: projectId,
        ...(credentialId ? { credentialId } : {}),
      },
      {
        ...config,
        skipErrorToast: true,
        timeout: STORAGE_RESOURCES_TIMEOUT_MS,
      } as AxiosRequestConfig
    );
    return {
      locations: response.locations ?? [],
      suggestedLocation: response.suggestedLocation,
    };
  }

  /**
   * Lists all leaf resources (tables / views) inside a namespace.
   * Returns a flat list; the caller groups by `groupId` for display.
   */
  async listStorageResources(
    storageId: string,
    namespaceId: string,
    resourceType?: StorageResourceFilter
  ): Promise<StorageResourceLeafDto[]> {
    const response = await this.get<ListStorageResourcesResponseDto>(
      `/${storageId}/resources`,
      { level: 'resources', namespaceId, ...(resourceType ? { resourceType } : {}) },
      { skipErrorToast: true, timeout: STORAGE_RESOURCES_TIMEOUT_MS } as AxiosRequestConfig
    );
    return response.resources ?? [];
  }
}

// Storage resource listing calls can take 30s+ on accounts with many namespaces/tables;
// the default 30s axios timeout aborts before the response arrives.
const STORAGE_RESOURCES_TIMEOUT_MS = 120_000;

export const dataStorageApiService = new DataStorageApiService();
