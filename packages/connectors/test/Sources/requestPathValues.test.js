import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { loadGasClass } from '../support/loadGasClass.js';
import { FacebookMarketingSource } from '../../src/Sources/FacebookMarketing/Source.js';
import { GitHubSource } from '../../src/Sources/GitHub/Source.js';
import { RedditAdsSource } from '../../src/Sources/RedditAds/Source.js';
import { XAdsSource } from '../../src/Sources/XAds/Source.js';

loadGasClass(fileURLToPath(new URL('../../src/Core/Utils/ShortLinksUtils.js', import.meta.url)));

// An ID or a name from the settings is a part of the request path, so it must not change the path.
const OTHER_PATHS = ['..', '.', '1/../../me', '1/me', '1?a=b', '1#', '%2e%2e', 'a b', '1&a=b', ''];

const createSource = (Source, parameters, fieldsSchema) =>
  Object.assign(Object.create(Source.prototype), {
    context: { getParameter: name => ({ value: parameters[name] }), log() {} },
    fieldsSchema,
  });

describe('values of the settings in a request path', () => {
  globalThis.LOG_LEVEL = { INFO: 'info', WARN: 'warn', ERROR: 'error' };

  const byAccount = {
    'Facebook Ads': [
      FacebookMarketingSource,
      'ad-account/adcreatives',
      '123',
      /Account ID must be a number without the act_ prefix/,
    ],
    'Reddit Ads': [RedditAdsSource, 'campaigns', 'a2_x1', /Account ID can have only letters/],
    'X Ads': [XAdsSource, 'campaigns', '18ce54d4x5t', /Account ID can have only letters/],
  };
  const request = (name, accountId) => {
    const [Source, nodeName] = byAccount[name];
    const source = createSource(Source, {}, { [nodeName]: { fields: { id: {} } } });
    // The step after the check of the ID.
    const next = vi.fn(async () => []);
    Object.assign(source, {
      _fetchPaginatedData: next,
      _getOAuthConfig: next,
      _catalogFetch: next,
    });
    source._refreshAccessToken = async () => 'token';
    return { next, run: source.fetchData({ nodeName, accountId, fields: ['id'] }) };
  };

  it.each(Object.keys(byAccount))('%s: refuses an account ID that changes the path', async name => {
    for (const accountId of OTHER_PATHS) {
      const { next, run } = request(name, accountId);
      await expect(run, accountId).rejects.toThrow(byAccount[name][3]);
      expect(next).not.toHaveBeenCalled();
    }
  });

  it.each(Object.keys(byAccount))('%s: accepts an account ID of the API', async name => {
    const { next, run } = request(name, byAccount[name][2]);
    await run.catch(() => undefined); // the stubs do not complete the import
    expect(next).toHaveBeenCalled();
  });

  const github = RepositoryName =>
    Object.assign(createSource(GitHubSource, { RepositoryName }, { repository: {} }), {
      urlFetchWithRetry: vi.fn(async () => Response.json({})),
    });

  it.each(['OWOX/owox-data-marts', 'user_corp/.github', ' owner/repo.js '])(
    'GitHub: asks for the repository %s',
    async name => {
      const source = github(name);
      await source.fetchData({ nodeName: 'repository' });

      const [url] = source.urlFetchWithRetry.mock.calls[0];
      expect(new URL(url).pathname).toBe(`/repos/${name.trim()}`);
    }
  );

  it('GitHub: refuses a repository name that changes the path', async () => {
    const names = ['owner', '../user/repos?x=', 'owner/..', 'owner/.', 'owner/repo/issues', ''];
    for (const name of names) {
      const source = github(name);
      await expect(source.fetchData({ nodeName: 'repository' }), name).rejects.toThrow(
        /format: owner\/repo/
      );
      expect(source.urlFetchWithRetry).not.toHaveBeenCalled();
    }
  });
});
