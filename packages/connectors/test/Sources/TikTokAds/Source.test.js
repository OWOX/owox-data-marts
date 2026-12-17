import path from 'path';
import { fileURLToPath } from 'url';
import { afterEach, describe, expect, it } from 'vitest';
import { loadGasClass } from '../../support/loadGasClass.js';
import { TikTokAdsSource } from '../../../src/Sources/TikTokAds/Source.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// fetchData calls omitShortLinkTargets, a bare global in the built bundle.
loadGasClass(path.join(__dirname, '../../../src/Core/Utils/ShortLinksUtils.js'));

// Sources are ESM modules, so the class comes straight from the import and its
// `extends AbstractSource` / `super.getFieldsSchema()` resolve against the real
// implementation rather than a hand-copied stub that could drift from it. We never
// instantiate, so constructor-only globals (CONFIG_ATTRIBUTES, etc.) never need to
// be real. Read at module scope so describe-body code below can use `proto` too —
// describe callbacks run during collection, before any beforeAll hook fires.
const proto = TikTokAdsSource.prototype;

describe('getDimensionsForDataLevel', () => {
  it.each([
    ['AUCTION_ADVERTISER', ['stat_time_day']],
    ['AUCTION_CAMPAIGN', ['campaign_id', 'stat_time_day']],
    ['AUCTION_ADGROUP', ['adgroup_id', 'stat_time_day']],
    ['AUCTION_AD', ['ad_id', 'stat_time_day']],
  ])('%s -> %j', (dataLevel, expected) => {
    expect(proto.getDimensionsForDataLevel.call(null, dataLevel)).toEqual(expected);
  });

  it('falls back to AUCTION_AD dimensions for an unknown level', () => {
    expect(proto.getDimensionsForDataLevel.call(null, 'NOT_A_LEVEL')).toEqual([
      'ad_id',
      'stat_time_day',
    ]);
  });
});

describe('getUniqueKeysForNode', () => {
  const fakeSource = {
    getDimensionsForDataLevel: proto.getDimensionsForDataLevel,
    populateDimensions: proto.populateDimensions,
    fieldsSchema: { ads: { uniqueKeys: ['ad_id'] } },
  };
  const uniqueKeysFor = (nodeName, dataLevel) =>
    proto.getUniqueKeysForNode.call(fakeSource, nodeName, dataLevel);

  // advertiser_id is always included: AdvertiserIDs can list several advertisers writing
  // into the same destination table, and AUCTION_ADVERTISER has no other dimension to
  // separate them, so the BigQuery MERGE key would collide across advertisers without it.
  it('ad_insights drops ad_id but keeps advertiser_id at AUCTION_ADVERTISER', () => {
    expect(uniqueKeysFor('ad_insights', 'AUCTION_ADVERTISER')).toEqual([
      'stat_time_day',
      'advertiser_id',
    ]);
  });

  it('ad_insights keeps ad_id and advertiser_id at AUCTION_AD', () => {
    expect(uniqueKeysFor('ad_insights', 'AUCTION_AD')).toEqual([
      'ad_id',
      'stat_time_day',
      'advertiser_id',
    ]);
  });

  it('ad_insights_by_country adds country_code and advertiser_id on top of the data-level dimensions', () => {
    expect(uniqueKeysFor('ad_insights_by_country', 'AUCTION_ADVERTISER')).toEqual([
      'stat_time_day',
      'country_code',
      'advertiser_id',
    ]);
    expect(uniqueKeysFor('ad_insights_by_country', 'AUCTION_CAMPAIGN')).toEqual([
      'campaign_id',
      'stat_time_day',
      'country_code',
      'advertiser_id',
    ]);
  });

  it('falls back to the static schema uniqueKeys for non-insights nodes', () => {
    expect(uniqueKeysFor('ads', null)).toEqual(['ad_id']);
  });
});

describe('getFieldsSchema', () => {
  const fakeSource = {
    getDimensionsForDataLevel: proto.getDimensionsForDataLevel,
    populateDimensions: proto.populateDimensions,
    getUniqueKeysForNode: proto.getUniqueKeysForNode,
    fieldsSchema: {
      ads: { uniqueKeys: ['ad_id'], fields: { ad_id: {} } },
      ad_insights: {
        uniqueKeys: ['ad_id', 'stat_time_day', 'advertiser_id'],
        fields: { ad_id: {}, stat_time_day: {}, advertiser_id: {} },
      },
      ad_insights_by_country: {
        uniqueKeys: ['ad_id', 'stat_time_day', 'country_code', 'advertiser_id'],
        fields: { ad_id: {}, stat_time_day: {}, country_code: {}, advertiser_id: {} },
      },
      catalog_only: {}, // no `fields` -> excluded by the base getFieldsSchema filter
    },
  };
  const schema = () => proto.getFieldsSchema.call(fakeSource);

  it('excludes nodes without a fields map, like the base implementation', () => {
    expect(schema().catalog_only).toBeUndefined();
  });

  it('leaves non-insights nodes untouched', () => {
    expect(schema().ads).toEqual({ uniqueKeys: ['ad_id'], fields: { ad_id: {} } });
  });

  it('attaches uniqueKeysByDataLevel for every data level on ad_insights, always including advertiser_id', () => {
    expect(schema().ad_insights.uniqueKeysByDataLevel).toEqual({
      AUCTION_ADVERTISER: ['stat_time_day', 'advertiser_id'],
      AUCTION_CAMPAIGN: ['campaign_id', 'stat_time_day', 'advertiser_id'],
      AUCTION_ADGROUP: ['adgroup_id', 'stat_time_day', 'advertiser_id'],
      AUCTION_AD: ['ad_id', 'stat_time_day', 'advertiser_id'],
    });
  });

  it('attaches country_code- and advertiser_id-inclusive uniqueKeysByDataLevel for ad_insights_by_country', () => {
    expect(schema().ad_insights_by_country.uniqueKeysByDataLevel).toEqual({
      AUCTION_ADVERTISER: ['stat_time_day', 'country_code', 'advertiser_id'],
      AUCTION_CAMPAIGN: ['campaign_id', 'stat_time_day', 'country_code', 'advertiser_id'],
      AUCTION_ADGROUP: ['adgroup_id', 'stat_time_day', 'country_code', 'advertiser_id'],
      AUCTION_AD: ['ad_id', 'stat_time_day', 'country_code', 'advertiser_id'],
    });
  });

  it('does not mutate the source fieldsSchema it read from', () => {
    schema();
    expect(fakeSource.fieldsSchema.ad_insights.uniqueKeysByDataLevel).toBeUndefined();
  });
});

describe('fetchData unique-key validation', () => {
  const createSource = () => ({
    fieldsSchema: {
      ad_insights: {
        uniqueKeys: ['ad_id', 'stat_time_day', 'advertiser_id'],
        fields: {
          ad_id: {},
          stat_time_day: {},
          advertiser_id: {},
        },
      },
      // Non-insights node so getUniqueKeysForNode's static fallback path stays exercisable
      // if a future test targets a catalog node.
      ads: { uniqueKeys: ['ad_id'], fields: { ad_id: {} } },
    },
    context: { getParameter: () => undefined, log: () => {} },
    getValidatedDataLevel: () => 'AUCTION_AD',
    getUniqueKeysForNode: proto.getUniqueKeysForNode,
    getDimensionsForDataLevel: proto.getDimensionsForDataLevel,
    populateDimensions: proto.populateDimensions,
    getFilteredMetrics: proto.getFilteredMetrics,
    castFields: (nodeName, record) => record,
    _retryBudget: () => ({ maxAttempts: 2, initialDelay: 7 }),
    _getAppId: () => '',
    _getAccessToken: () => '',
    _getAppSecret: () => '',
  });

  it('allows advertiser_id to be omitted because castFields injects it', async () => {
    const originalProvider = globalThis.TiktokMarketingApiProvider;
    globalThis.TiktokMarketingApiProvider = class {
      getValidAdInsightsMetrics() {
        return [];
      }

      async getAdInsights() {
        return [];
      }
    };

    try {
      await expect(
        proto.fetchData.call(createSource(), {
          nodeName: 'ad_insights',
          accountId: 'advertiser-1',
          fields: ['ad_id', 'stat_time_day'],
        })
      ).resolves.toHaveLength(0);
    } finally {
      globalThis.TiktokMarketingApiProvider = originalProvider;
    }
  });

  it('gives the provider the retry budget of the connector settings', async () => {
    const originalProvider = globalThis.TiktokMarketingApiProvider;
    let providerArguments;
    globalThis.TiktokMarketingApiProvider = class {
      constructor(...args) {
        providerArguments = args;
      }

      async getAds() {
        return [];
      }
    };

    try {
      await proto.fetchData.call(createSource(), {
        nodeName: 'ads',
        accountId: 'advertiser-1',
        fields: ['ad_id'],
      });
    } finally {
      globalThis.TiktokMarketingApiProvider = originalProvider;
    }

    expect(providerArguments.at(-1)).toEqual({ maxAttempts: 2, initialDelay: 7 });
  });

  it('still rejects unique keys that must be returned by the API', async () => {
    await expect(
      proto.fetchData.call(createSource(), {
        nodeName: 'ad_insights',
        accountId: 'advertiser-1',
        fields: ['stat_time_day', 'advertiser_id'],
      })
    ).rejects.toThrow(
      "Missing required unique fields for endpoint 'ad_insights'. Missing fields: ad_id"
    );
  });
});

describe('onAccountError', () => {
  const failWith = (account, error) => {
    const logs = [];
    globalThis.LOG_LEVEL = { INFO: 'INFO' };
    proto.onAccountError.call(
      { context: { log: (level, message) => logs.push({ level, message }) } },
      account,
      error
    );
    return logs;
  };

  afterEach(() => {
    delete globalThis.LOG_LEVEL;
  });

  it('names the TikTok request and the advertiser behind a failure', () => {
    const error = Object.assign(new Error('TikTok API error: x (code 50002)'), {
      requestId: 'R1',
      isWarning: false,
    });

    expect(failWith({ id: '123' }, error)).toEqual([
      { level: 'INFO', message: 'TikTok request ID of the failed call for advertiser 123: R1' },
    ]);
  });

  it('stays silent for a skipped advertiser', () => {
    const error = Object.assign(new Error('No permission'), { requestId: 'R1', isWarning: true });

    expect(failWith({ id: '123' }, error)).toEqual([]);
  });

  it('stays silent when the failure has no TikTok request behind it', () => {
    expect(failWith({ id: '123' }, new TypeError('fetch failed'))).toEqual([]);
  });
});

describe('onImportComplete', () => {
  // The engine reports failed and skipped accounts itself (_reportAccountOutcomes).
  it('adds no summary of its own to a run with a failed advertiser', () => {
    const logs = [];
    const source = {
      context: { getParameter: () => undefined },
      _cleanUpExpiredData: proto._cleanUpExpiredData,
    };
    proto.onAccountError.call(source, { id: '1' }, new Error('TikTok API error: x'));

    proto.onImportComplete.call(source, {
      getParameter: () => undefined,
      log: (level, message) => logs.push({ level, message }),
    });

    expect(logs).toEqual([]);
  });
});

describe('exchangeOauthCredentials', () => {
  // The advertiser lookup only fetches a display name and has a fallback, so the
  // person waiting in the browser must not sit through retries.
  it('looks the advertiser name up with a single attempt', async () => {
    const originals = {
      fetch: globalThis.fetch,
      provider: globalThis.TiktokMarketingApiProvider,
      dto: globalThis.OauthCredentialsDto,
    };
    let providerArguments;
    globalThis.fetch = async () => ({
      json: async () => ({ code: 0, data: { access_token: 'token', advertiser_ids: ['9'] } }),
    });
    globalThis.TiktokMarketingApiProvider = class {
      constructor(...args) {
        providerArguments = args;
      }

      async getAdvertisers() {
        throw new Error('TikTok API error: System error (code 50000)');
      }
    };
    const built = {};
    const builder = {
      withUser: user => Object.assign(built, { user }) && builder,
      withSecret: secret => Object.assign(built, { secret }) && builder,
      withExpiresIn: () => builder,
      build: () => ({ toObject: () => built }),
    };
    globalThis.OauthCredentialsDto = { builder: () => builder };

    try {
      const result = await proto.exchangeOauthCredentials.call(
        { context: {} },
        { authCode: 'code' },
        { AppId: 'app', AppSecret: 'secret' }
      );

      expect(providerArguments.at(-1)).toEqual({ maxAttempts: 1 });
      expect(result.user).toEqual({ id: '9', name: 'TikTok Ads User' });
    } finally {
      globalThis.fetch = originals.fetch;
      globalThis.TiktokMarketingApiProvider = originals.provider;
      globalThis.OauthCredentialsDto = originals.dto;
    }
  });
});
