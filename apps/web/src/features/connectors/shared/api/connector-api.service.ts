import { ApiService } from '../../../../services/api-service';
import apiClient from '../../../../app/api/apiClient';
import type { AxiosRequestConfig } from '../../../../app/api';
import type { OAuthExchangeCredentialTarget } from './types/request';
import type {
  ConnectorDefinitionDto,
  ConnectorSpecificationResponseApiDto,
  ConnectorFieldsResponseApiDto,
  ConnectorFieldOptionResponseApiDto,
  OAuthCallbackResponseDto,
  OAuthStatusResponseDto,
  OAuthSettingsResponseDto,
} from './types/response';

export class ConnectorApiService extends ApiService {
  constructor() {
    super('/connectors');
  }

  async getAvailableConnectors(): Promise<ConnectorDefinitionDto[]> {
    return this.get<ConnectorDefinitionDto[]>('/');
  }

  async getConnectorSpecification(
    connectorName: string
  ): Promise<ConnectorSpecificationResponseApiDto[]> {
    return this.get<ConnectorSpecificationResponseApiDto[]>(`/${connectorName}/specification`);
  }

  async getConnectorFields(connectorName: string): Promise<ConnectorFieldsResponseApiDto[]> {
    return this.get<ConnectorFieldsResponseApiDto[]>(`/${connectorName}/fields`);
  }

  /** `dataMartId` lets an editor of the Data Mart preview a configuration bound to a Credential. */
  async previewConnectorFields(
    connectorName: string,
    configuration: Record<string, unknown>,
    config?: AxiosRequestConfig,
    dataMartId?: string
  ): Promise<ConnectorFieldsResponseApiDto[]> {
    return this.post<ConnectorFieldsResponseApiDto[]>(
      `/${connectorName}/fields/preview`,
      { configuration, dataMartId },
      config
    );
  }

  /** `version` is a custom connector's pinned version; `truncated` tells a list cut at the cap. */
  async previewConnectorFieldOptions(
    connectorName: string,
    field: string,
    configuration: Record<string, unknown>,
    config?: AxiosRequestConfig,
    dataMartId?: string,
    version?: number
  ): Promise<{ options: ConnectorFieldOptionResponseApiDto[]; truncated: boolean }> {
    // `post` returns only the body, and the cut is reported in a header.
    const response = await apiClient.post<ConnectorFieldOptionResponseApiDto[]>(
      this.createUrl(`/${connectorName}/options/preview`),
      { field, configuration, dataMartId, version },
      config
    );
    return {
      options: response.data,
      truncated: response.headers['x-options-truncated'] === 'true',
    };
  }

  async getCustomConnectorSpecification(
    id: string,
    version?: number
  ): Promise<ConnectorSpecificationResponseApiDto[]> {
    const q = version !== undefined ? `?version=${version}` : '';
    return this.get<ConnectorSpecificationResponseApiDto[]>(`/custom/${id}/specification${q}`);
  }

  async getCustomConnectorFields(
    id: string,
    version?: number
  ): Promise<ConnectorFieldsResponseApiDto[]> {
    const q = version !== undefined ? `?version=${version}` : '';
    return this.get<ConnectorFieldsResponseApiDto[]>(`/custom/${id}/fields${q}`);
  }

  async exchangeCredentials(
    connectorName: string,
    payload: {
      fieldPath: string;
      payload: Record<string, unknown>;
      credential?: OAuthExchangeCredentialTarget;
    }
  ): Promise<OAuthCallbackResponseDto> {
    return this.post<OAuthCallbackResponseDto>(`/${connectorName}/oauth/exchange`, payload);
  }

  async checkOAuthStatus(
    connectorName: string,
    credentialId: string
  ): Promise<OAuthStatusResponseDto> {
    return this.get<OAuthStatusResponseDto>(`/${connectorName}/oauth/status/${credentialId}`);
  }

  async getOAuthSettings(connectorName: string, path: string): Promise<OAuthSettingsResponseDto> {
    return this.get<OAuthSettingsResponseDto>(
      `/${connectorName}/oauth/settings?path=${encodeURIComponent(path)}`
    );
  }
}
