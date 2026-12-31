import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { loadGasClass } from '../support/loadGasClass.js';
import { FacebookMarketingSource } from '../../src/Sources/FacebookMarketing/Source.js';
import { GitHubSource } from '../../src/Sources/GitHub/Source.js';
import { InstagramInsightsSource } from '../../src/Sources/InstagramInsights/Source.js';
import { OpenExchangeRatesSource } from '../../src/Sources/OpenExchangeRates/Source.js';
import { OpenHolidaysSource } from '../../src/Sources/OpenHolidays/Source.js';
import { RedditAdsSource } from '../../src/Sources/RedditAds/Source.js';
import { XAdsSource } from '../../src/Sources/XAds/Source.js';

for (const file of ['Core/Utils/ShortLinksUtils.js', 'Sources/RedditAds/Helper.js']) {
  loadGasClass(fileURLToPath(new URL(`../../src/${file}`, import.meta.url)));
}

// An ID or a name from the settings is a part of the request path, so it must not change the path.
const OTHER_PATHS = ['..', '.', '1/../../me', '1/me', '1?a=b', '1#', '%2e%2e', 'a b', '1&a=b', ''];
// What a person types when the list shows usernames.
const NOT_AN_ID = { 'Instagram Insights': ['@brand', 'brand', 'https://www.instagram.com/brand/'] };

const createSource = (Source, parameters, fieldsSchema) =>
  Object.assign(Object.create(Source.prototype), {
    context: { getParameter: name => ({ value: parameters[name] }), log() {} },
    fieldsSchema,
  });

describe('values of the settings in a request path', () => {
  globalThis.HTTP_STATUS = { UNAUTHORIZED: 401 };
  globalThis.AsyncUtils = { delay: async () => {} };
  globalThis.LOG_LEVEL = { INFO: 'info', WARN: 'warn', ERROR: 'error' };

  const byAccount = {
    'Facebook Ads': [
      FacebookMarketingSource,
      'ad-account/adcreatives',
      '123',
      /Account ID must be a number without the act_ prefix/,
    ],
    'Instagram Insights': [
      InstagramInsightsSource,
      'account',
      '17841400000000000',
      /Account ID must be a number, not a username/,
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
      _catalogFetch: next,
      urlFetchWithRetry: async () => {
        await next();
        return Response.json({ data: [] });
      },
      urlFetchJsonWithRetry: async () => {
        await next();
        return { data: [] };
      },
      _getOAuthConfig: () => ({}),
      _refreshAccessToken: async () => 'token',
    });
    return { next, run: source.fetchData({ nodeName, accountId, fields: ['id'] }) };
  };

  it.each(Object.keys(byAccount))('%s: refuses an account ID that changes the path', async name => {
    for (const accountId of [...OTHER_PATHS, ...(NOT_AN_ID[name] ?? [])]) {
      const { next, run } = request(name, accountId);
      // A warning: the next run cannot succeed either, so the other accounts keep their checkpoint.
      await expect(run, accountId).rejects.toMatchObject({
        message: expect.stringMatching(byAccount[name][3]),
        isWarning: true,
      });
      expect(next).not.toHaveBeenCalled();
    }
  });

  it.each(Object.keys(byAccount))('%s: accepts an account ID of the API', async name => {
    const { next, run } = request(name, byAccount[name][2]);
    await run;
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

  it('GitHub: does not repeat a wrong repository name in the error', async () => {
    await expect(
      github('https://key@github.com/owner/repo').fetchData({ nodeName: 'repository' })
    ).rejects.toThrow(/^((?!key@).)*$/);
  });

  it('Reddit Ads: skips an empty item of the account list', () => {
    const context = { getParameter: () => ({ value: 'a2_x1, ,t2_y2,' }) };

    expect(createSource(RedditAdsSource, {}, {}).getAccounts(context)).toEqual([
      { id: 'a2_x1' },
      { id: 't2_y2' },
    ]);
  });

  it.each(['12', ' 12 '])('X Ads: uses the API version %j', async Version => {
    const source = createSource(XAdsSource, { Version }, {});
    Object.assign(source, {
      BASE_URL: 'https://ads-api.x.com/',
      _generateOAuthHeader: () => 'OAuth',
      urlFetchWithRetry: vi.fn(async () => Response.json({})),
    });

    await source._rawFetch('accounts');
    await source._rawPostFetch('accounts');

    expect(source.urlFetchWithRetry.mock.calls.map(([url]) => url)).toEqual([
      'https://ads-api.x.com/12/accounts',
      'https://ads-api.x.com/12/accounts',
    ]);
  });

  it('X Ads: refuses an API version that is not a number', async () => {
    for (const Version of ['12/../11', '..', '12?a=b', '']) {
      const source = createSource(XAdsSource, { Version }, {});
      await expect(source._rawFetch('accounts'), Version).rejects.toThrow(/API Version/);
      await expect(source._rawPostFetch('accounts'), Version).rejects.toThrow(/API Version/);
    }
  });

  it('OpenExchangeRates and OpenHolidays: keep a value inside its query parameter', async () => {
    const value = 'USD&app_id=1#';
    const rates = createSource(OpenExchangeRatesSource, { base: value, AppId: 'id' }, {});
    const holidays = createSource(
      OpenHolidaysSource,
      { countryIsoCode: value, languageIsoCode: value },
      { publicHolidays: { fields: {} } }
    );
    rates.urlFetchWithRetry = vi.fn(async () => Response.json({ rates: {} }));
    holidays.urlFetchWithRetry = vi.fn(async () => Response.json([]));

    await rates.fetchData({ nodeName: 'historical', fields: [], startDate: '2026-12-01' });
    await holidays.fetchData({ nodeName: 'publicHolidays', startDate: 'a', endDate: 'b' });

    const ratesUrl = new URL(rates.urlFetchWithRetry.mock.calls[0][0]);
    expect(Object.fromEntries(ratesUrl.searchParams)).toEqual({ base: value, app_id: 'id' });
    const holidaysUrl = new URL(holidays.urlFetchWithRetry.mock.calls[0][0]);
    expect(Object.fromEntries(holidaysUrl.searchParams)).toEqual({
      countryIsoCode: value,
      languageIsoCode: value,
      validFrom: 'a',
      validTo: 'b',
    });
  });
});
