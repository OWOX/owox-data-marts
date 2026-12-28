import { afterEach, describe, expect, it } from 'vitest';
import { TikTokAdsSource } from '../../../src/Sources/TikTokAds/Source.js';

class ConnectorConfigurationException extends Error {}
Object.assign(globalThis, {
  ConnectorConfigurationException,
  LOG_LEVEL: { INFO: 'info', WARN: 'warn', ERROR: 'error' },
  HTTP_STATUS: { UNAUTHORIZED: 401, FORBIDDEN: 403, TOO_MANY_REQUESTS: 429 },
  PARAMETER_OWNER: { SOURCE: 'source', STORAGE: 'storage' },
  CONFIG_ATTRIBUTES: {
    SECRET: 'SECRET',
    ADVANCED: 'ADVANCED',
    DEPRECATED: 'DEPRECATED',
    HIDE_IN_CONFIG_FORM: 'HIDE_IN_CONFIG_FORM',
    OAUTH_FLOW: 'OAUTH_FLOW',
    MANUAL_BACKFILL: 'MANUAL_BACKFILL',
    DYNAMIC_OPTIONS: 'DYNAMIC_OPTIONS',
    MULTIPLE: 'MULTIPLE',
  },
  OAUTH_CONSTANTS: { UI: 'UI', SECRET: 'SECRET', REQUIRED: 'REQUIRED' },
  TikTokAdsFieldsSchema: {},
  TikTokAdsHelper: {},
});

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

const json = body =>
  new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });

function stubFetch(responder) {
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    return responder(String(url), calls.length);
  };
  return calls;
}

function createSource(parameters = {}) {
  const all = {
    MaxFetchRetries: { value: 1 },
    AuthType: {
      value: 'oauth2',
      items: {
        AccessToken: { value: 'fake-token' },
        AppId: { value: 'app-1' },
        AppSecret: { value: 'fake-secret' },
      },
    },
    ...parameters,
  };
  return new TikTokAdsSource({
    getParameter: name => all[name] ?? null,
    registerParameters() {},
    emit() {},
    log() {},
  });
}

const advertisers = (from, count) =>
  Array.from({ length: count }, (_, i) => ({
    advertiser_id: String(from + i),
    advertiser_name: `Advertiser ${from + i}`,
  }));
const ok = list => json({ code: 0, data: { list } });

describe('TikTok Ads AdvertiserIDs options', () => {
  it('declares AdvertiserIDs as a dynamic multiple field', () => {
    expect(createSource().parameters.AdvertiserIDs.attributes).toEqual([
      'DYNAMIC_OPTIONS',
      'MULTIPLE',
    ]);
  });

  it('lists advertisers without advertiser_ids, in the order the API returns them', async () => {
    const calls = stubFetch(() => ok([...advertisers(2, 1), ...advertisers(1, 1)]));

    const result = await createSource().fetchFieldOptions('AdvertiserIDs');

    expect(result).toEqual({
      options: [
        { value: '2', label: 'Advertiser 2' },
        { value: '1', label: 'Advertiser 1' },
      ],
      truncated: false,
    });
    expect(calls).toHaveLength(1);
    const url = new URL(calls[0].url);
    expect(url.origin + url.pathname).toBe(
      'https://business-api.tiktok.com/open_api/v1.3/oauth2/advertiser/get/'
    );
    expect(url.searchParams.get('app_id')).toBe('app-1');
    expect(url.searchParams.get('secret')).toBe('fake-secret');
    expect(url.searchParams.has('advertiser_ids')).toBe(false);
    expect(calls[0].options.headers['Access-Token']).toBe('fake-token');
  });

  it('reads App ID and secret from the server env when the Credential has none', async () => {
    process.env.OAUTH_TIKTOK_ADS_APP_ID = 'env-app';
    process.env.OAUTH_TIKTOK_ADS_APP_SECRET = 'env-secret';
    try {
      const calls = stubFetch(() => ok(advertisers(1, 1)));
      const source = createSource({
        AuthType: { value: 'oauth2', items: { AccessToken: { value: 'fake-token' } } },
      });

      await source.fetchFieldOptions('AdvertiserIDs');

      const url = new URL(calls[0].url);
      expect(url.searchParams.get('app_id')).toBe('env-app');
      expect(url.searchParams.get('secret')).toBe('env-secret');
    } finally {
      delete process.env.OAUTH_TIKTOK_ADS_APP_ID;
      delete process.env.OAUTH_TIKTOK_ADS_APP_SECRET;
    }
  });

  it('stops at 2000 options and reports truncated', async () => {
    stubFetch(() => ok(advertisers(1, 2001)));

    const result = await createSource().fetchFieldOptions('AdvertiserIDs');

    expect(result.options).toHaveLength(2000);
    expect(result.truncated).toBe(true);
  });

  it('does not report truncated at exactly 2000 options', async () => {
    stubFetch(() => ok(advertisers(1, 2000)));

    expect((await createSource().fetchFieldOptions('AdvertiserIDs')).truncated).toBe(false);
  });

  it('makes no request when the signal is already aborted', async () => {
    const calls = stubFetch(() => ok([]));
    const controller = new AbortController();
    controller.abort();

    await expect(
      createSource().fetchFieldOptions('AdvertiserIDs', controller.signal)
    ).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });

  it('aborts the request when the signal fires during it', async () => {
    const controller = new AbortController();
    globalThis.fetch = async (url, options) => {
      controller.abort();
      options.signal.throwIfAborted();
      return ok([]);
    };

    await expect(
      createSource().fetchFieldOptions('AdvertiserIDs', controller.signal)
    ).rejects.toThrow();
  });

  it('fails with the API message when TikTok returns an error code', async () => {
    stubFetch(() => json({ code: 40105, message: 'Access token is invalid' }));

    const failure = createSource().fetchFieldOptions('AdvertiserIDs');
    await expect(failure).rejects.toThrow(/Access token is invalid/);
    // The preview shows a configuration error as 400 with the provider message.
    await expect(failure).rejects.toBeInstanceOf(ConnectorConfigurationException);
  });

  it('fails on an HTTP error', async () => {
    stubFetch(() => new Response('{}', { status: 500 }));

    await expect(createSource().fetchFieldOptions('AdvertiserIDs')).rejects.toThrow(/500/);
  });

  it('fails when the App ID or secret is missing', async () => {
    const source = createSource({
      AuthType: { value: 'oauth2', items: { AccessToken: { value: 'fake-token' } } },
    });

    await expect(source.fetchFieldOptions('AdvertiserIDs')).rejects.toThrow(
      /App ID and App Secret/
    );
  });

  it('rejects another field', async () => {
    await expect(createSource().fetchFieldOptions('DataLevel')).rejects.toThrow(
      /does not provide dynamic options/
    );
  });
});
