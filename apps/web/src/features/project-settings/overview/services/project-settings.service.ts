import type { AxiosRequestConfig } from '../../../../app/api/apiClient';
import { ApiService } from '../../../../services';
import type {
  ProjectCreditsStatus,
  ProjectSettings,
  UpdateProjectDescriptionRequest,
} from '../types';

export class ProjectSettingsApiService extends ApiService {
  constructor() {
    super('/projects/settings');
  }

  async getSettings(): Promise<ProjectSettings> {
    return this.get<ProjectSettings>('');
  }

  async getCreditsStatus(): Promise<ProjectCreditsStatus> {
    const config: AxiosRequestConfig = {
      skipErrorToast: true,
      skipLogoutOnUnauthorizedRetry: true,
      skipLoadingIndicator: true,
    };
    return this.get<ProjectCreditsStatus>('/credits-status', undefined, config);
  }

  async updateDescription(description: string | null): Promise<ProjectSettings> {
    const request: UpdateProjectDescriptionRequest = { description };
    return this.put<ProjectSettings>('/description', request);
  }
}

export const projectSettingsApiService = new ProjectSettingsApiService();
