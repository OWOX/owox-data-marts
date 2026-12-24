import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiService } from '../../../../services/api-service';
import { createEmptyManifest } from '../model/manifest.types';
import { ConnectorBuilderApiService } from './connector-builder-api.service';

/**
 * The builder reports a failed write itself, in a toast and in its error state, so the API
 * client must not toast it as well: every failed save or publish used to show two toasts.
 */
describe('ConnectorBuilderApiService writes', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const configsSentBy = async (write: (api: ConnectorBuilderApiService) => Promise<unknown>) => {
    const configs: unknown[] = [];
    for (const method of ['post', 'put', 'patch', 'delete'] as const) {
      vi.spyOn(ApiService.prototype, method).mockImplementation((...args: unknown[]) => {
        configs.push(args.at(-1));
        return Promise.resolve({});
      });
    }
    await write(new ConnectorBuilderApiService());
    return configs;
  };

  it.each([
    [
      'create',
      (api: ConnectorBuilderApiService) =>
        api.create({ name: 'A', title: 'A', manifest: createEmptyManifest() }),
    ],
    [
      'saveDraft',
      (api: ConnectorBuilderApiService) => api.saveDraft('def-1', createEmptyManifest()),
    ],
    ['publish', (api: ConnectorBuilderApiService) => api.publish('def-1')],
    ['activateVersion', (api: ConnectorBuilderApiService) => api.activateVersion('def-1', 1)],
    [
      'fittingCredentials',
      (api: ConnectorBuilderApiService) =>
        api.fittingCredentials({ manifest: createEmptyManifest(), node: 'items' }),
    ],
    [
      'credentialRequirement',
      (api: ConnectorBuilderApiService) =>
        api.credentialRequirement({ manifest: createEmptyManifest() }),
    ],
    ['softDelete', (api: ConnectorBuilderApiService) => api.softDelete('def-1')],
    [
      'testOptions',
      (api: ConnectorBuilderApiService) =>
        api.testOptions({ manifest: createEmptyManifest(), field: 'Account', configuration: {} }),
    ],
  ])('%s leaves reporting a failure to the builder', async (_name, write) => {
    expect(await configsSentBy(write)).toEqual([expect.objectContaining({ skipErrorToast: true })]);
  });
});

describe('ConnectorBuilderApiService.testOptions', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('posts the draft to /test-options with the caller signal', async () => {
    const post = vi
      .spyOn(ApiService.prototype, 'post')
      .mockResolvedValue({ options: [], truncated: false, dropped: 0 });
    const payload = {
      manifest: createEmptyManifest(),
      field: 'Account',
      configuration: { Region: 'eu' },
      credentialId: 'c1',
    };
    const { signal } = new AbortController();

    await new ConnectorBuilderApiService().testOptions(payload, { signal });

    expect(post).toHaveBeenCalledWith('/test-options', payload, { skipErrorToast: true, signal });
  });
});
