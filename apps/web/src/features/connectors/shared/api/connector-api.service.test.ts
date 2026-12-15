import { beforeEach, describe, expect, it, vi } from 'vitest';
import apiClient from '../../../../app/api/apiClient';
import { ConnectorApiService } from './connector-api.service';

vi.mock('../../../../app/api/apiClient', () => ({
  default: { get: vi.fn(), post: vi.fn() },
}));

const options = [{ value: '1', label: 'Shop EU' }];

describe('ConnectorApiService.previewConnectorFieldOptions', () => {
  beforeEach(() => {
    vi.mocked(apiClient.post).mockReset();
  });

  it('reads X-Options-Truncated into truncated and sends the version', async () => {
    vi.mocked(apiClient.post).mockResolvedValue({
      data: options,
      headers: { 'x-options-truncated': 'true' },
    });
    const config = { skipErrorToast: true };

    const result = await new ConnectorApiService().previewConnectorFieldOptions(
      'MyApi',
      'Account',
      { Region: 'eu' },
      config,
      'dm-1',
      3
    );

    expect(result).toEqual({ options, truncated: true });
    expect(apiClient.post).toHaveBeenCalledWith(
      '/connectors/MyApi/options/preview',
      { field: 'Account', configuration: { Region: 'eu' }, dataMartId: 'dm-1', version: 3 },
      config
    );
  });

  it('reports a list without the header as complete', async () => {
    vi.mocked(apiClient.post).mockResolvedValue({ data: options, headers: {} });

    const result = await new ConnectorApiService().previewConnectorFieldOptions(
      'GoogleSheets',
      'SheetName',
      {}
    );

    expect(result).toEqual({ options, truncated: false });
  });
});
