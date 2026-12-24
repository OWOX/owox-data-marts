import type { AxiosRequestConfig } from '../../../../app/api';
import { ApiService } from '../../../../services/api-service';
import type { BuilderManifest } from '../model/manifest.types';
import type {
  ActivateVersionResultDto,
  ConnectorTestOptionsResultDto,
  ConnectorTestResultDto,
  CreateCustomConnectorPayload,
  CustomConnectorDetailDto,
  CustomConnectorListItemDto,
  CredentialRequirementDto,
  CustomConnectorVersionDto,
  CustomConnectorVersionSummaryDto,
  FittingCredentialDto,
  FittingCredentialsQuery,
  PublishCustomConnectorResultDto,
  TestConnectorOptionsPayload,
  TestConnectorPayload,
} from './types';

/**
 * For the writes the builder reports itself, in a toast and in its error state. Without it
 * the API client toasted the same failure too, so each one showed twice.
 */
const REPORTED_BY_BUILDER: AxiosRequestConfig = { skipErrorToast: true };

export class ConnectorBuilderApiService extends ApiService {
  constructor() {
    super('/connectors/custom');
  }

  async list(config?: AxiosRequestConfig): Promise<CustomConnectorListItemDto[]> {
    return this.get<CustomConnectorListItemDto[]>('/', undefined, config);
  }

  async getById(id: string, config?: AxiosRequestConfig): Promise<CustomConnectorDetailDto> {
    return this.get<CustomConnectorDetailDto>(`/${encodeURIComponent(id)}`, undefined, config);
  }

  async getVersion(
    id: string,
    version: number,
    config?: AxiosRequestConfig
  ): Promise<CustomConnectorVersionDto> {
    return this.get<CustomConnectorVersionDto>(
      `/${encodeURIComponent(id)}/versions/${version}`,
      undefined,
      config
    );
  }

  async create(
    payload: CreateCustomConnectorPayload
  ): Promise<{ id: string; name: string; title: string }> {
    return this.post<{ id: string; name: string; title: string }>(
      '/',
      payload,
      REPORTED_BY_BUILDER
    );
  }

  async saveDraft(
    id: string,
    manifest: BuilderManifest
  ): Promise<CustomConnectorVersionSummaryDto> {
    return this.put<CustomConnectorVersionSummaryDto>(
      `/${id}/draft`,
      { manifest },
      REPORTED_BY_BUILDER
    );
  }

  async updateLogo(id: string, logo: string | null): Promise<void> {
    await this.patch(`/${id}`, { logo }, REPORTED_BY_BUILDER);
  }

  async publish(id: string): Promise<PublishCustomConnectorResultDto> {
    return this.post<PublishCustomConnectorResultDto>(
      `/${id}/publish`,
      undefined,
      REPORTED_BY_BUILDER
    );
  }

  async test(payload: TestConnectorPayload): Promise<ConnectorTestResultDto> {
    return this.post<ConnectorTestResultDto>('/test', payload);
  }

  async testOptions(
    payload: TestConnectorOptionsPayload,
    config?: AxiosRequestConfig
  ): Promise<ConnectorTestOptionsResultDto> {
    return this.post<ConnectorTestOptionsResultDto>('/test-options', payload, {
      ...REPORTED_BY_BUILDER,
      ...config,
    });
  }

  async fittingCredentials(query: FittingCredentialsQuery): Promise<FittingCredentialDto[]> {
    return this.post<FittingCredentialDto[]>('/fitting-credentials', query, REPORTED_BY_BUILDER);
  }

  async credentialRequirement(query: FittingCredentialsQuery): Promise<CredentialRequirementDto> {
    return this.post<CredentialRequirementDto>(
      '/credential-requirement',
      query,
      REPORTED_BY_BUILDER
    );
  }

  async activateVersion(id: string, version: number): Promise<ActivateVersionResultDto> {
    return this.post<ActivateVersionResultDto>(
      `/${id}/versions/${version}/activate`,
      undefined,
      REPORTED_BY_BUILDER
    );
  }

  async softDelete(id: string): Promise<void> {
    await this.delete(`/${id}`, REPORTED_BY_BUILDER);
  }
}
