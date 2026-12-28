import { afterEach, describe, expect, it } from 'vitest';
import { RedditAdsSource } from '../../../src/Sources/RedditAds/Source.js';

class ConnectorConfigurationException extends Error {}
Object.assign(globalThis, {
  ConnectorConfigurationException,
  RedditFieldsSchema: {},
  LOG_LEVEL: { INFO: 'info', WARN: 'warn', ERROR: 'error' },
  HTTP_STATUS: { UNAUTHORIZED: 401, FORBIDDEN: 403, TOO_MANY_REQUESTS: 429 },
  PARAMETER_OWNER: { SOURCE: 'source', STORAGE: 'storage' },
  CONFIG_ATTRIBUTES: {
    SECRET: 'SECRET',
    ADVANCED: 'ADVANCED',
    HIDE_IN_CONFIG_FORM: 'HIDE_IN_CONFIG_FORM',
    OAUTH_FLOW: 'OAUTH_FLOW',
    MANUAL_BACKFILL: 'MANUAL_BACKFILL',
    DYNAMIC_OPTIONS: 'DYNAMIC_OPTIONS',
    MULTIPLE: 'MULTIPLE',
  },
  OAUTH_CONSTANTS: { UI: 'UI', SECRET: 'SECRET', REQUIRED: 'REQUIRED' },
});

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

const json = body =>
  new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });

function createSource() {
  const parameters = { MaxFetchRetries: { value: 1 } };
  const source = new RedditAdsSource({
    getParameter: name => parameters[name] ?? null,
    registerParameters() {},
    emit() {},
    log() {},
  });
  source._getOAuthConfig = () => ({});
  source._refreshAccessToken = async () => 'fake-token';
  return source;
}

function stubFetch(responder) {
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    return responder(String(url), calls.length);
  };
  return calls;
}

const API = 'https://ads-api.reddit.com/api/v3';
const accounts = (from, count) =>
  Array.from({ length: count }, (_, i) => ({ id: `a2_${from + i}`, name: `Account ${from + i}` }));

describe('Reddit Ads AccountIDs options', () => {
  it('declares AccountIDs as a dynamic multiple field', () => {
    expect(createSource().parameters.AccountIDs.attributes).toEqual([
      'DYNAMIC_OPTIONS',
      'MULTIPLE',
    ]);
  });

  it('lists the ad accounts of each business with the access token', async () => {
    const calls = stubFetch(url => {
      if (url.includes('/me/businesses')) return json({ data: [{ id: 'b1' }, { id: 'b2' }] });
      if (url.includes('/businesses/b1/')) return json({ data: accounts(1, 1) });
      return json({ data: accounts(2, 1) });
    });

    const result = await createSource().fetchFieldOptions('AccountIDs');

    expect(result).toEqual({
      options: [
        { value: 'a2_1', label: 'Account 1' },
        { value: 'a2_2', label: 'Account 2' },
      ],
      truncated: false,
    });
    expect(calls.map(c => c.url)).toEqual([
      `${API}/me/businesses?page.size=700`,
      `${API}/businesses/b1/ad_accounts?page.size=1000`,
      `${API}/businesses/b2/ad_accounts?page.size=1000`,
    ]);
    expect(calls[0].options.headers.Authorization).toBe('Bearer fake-token');
  });

  it('follows next_url for businesses and for ad accounts', async () => {
    const calls = stubFetch(url => {
      if (url.endsWith('/me/businesses?p=2')) return json({ data: [{ id: 'b2' }] });
      if (url.includes('/me/businesses?')) {
        return json({ data: [{ id: 'b1' }], pagination: { next_url: `${API}/me/businesses?p=2` } });
      }
      if (url.includes('/businesses/b1/')) {
        return json({ data: accounts(1, 1), pagination: { next_url: `${API}/next-accounts` } });
      }
      if (url.endsWith('/next-accounts')) return json({ data: accounts(2, 1) });
      return json({ data: accounts(3, 1) });
    });

    const { options } = await createSource().fetchFieldOptions('AccountIDs');

    expect(options.map(o => o.value)).toEqual(['a2_1', 'a2_2', 'a2_3']);
    expect(calls).toHaveLength(5);
  });

  it('stops at 2000 options and reports truncated', async () => {
    stubFetch(url =>
      url.includes('/me/businesses')
        ? json({ data: [{ id: 'b1' }] })
        : json({ data: accounts(1, 2001) })
    );

    const result = await createSource().fetchFieldOptions('AccountIDs');

    expect(result.options).toHaveLength(2000);
    expect(result.truncated).toBe(true);
  });

  it('does not report truncated at exactly 2000 options', async () => {
    stubFetch(url =>
      url.includes('/me/businesses')
        ? json({ data: [{ id: 'b1' }] })
        : json({ data: accounts(1, 2000) })
    );

    expect((await createSource().fetchFieldOptions('AccountIDs')).truncated).toBe(false);
  });

  it('stops before the next request when the signal is aborted', async () => {
    const controller = new AbortController();
    const calls = stubFetch(() => {
      controller.abort();
      return json({ data: [{ id: 'b1' }] });
    });

    await expect(
      createSource().fetchFieldOptions('AccountIDs', controller.signal)
    ).rejects.toThrow();
    expect(calls).toHaveLength(1);
  });

  it('fails on an API error', async () => {
    stubFetch(
      () => new Response(JSON.stringify({ error: { message: 'Forbidden' } }), { status: 403 })
    );

    await expect(createSource().fetchFieldOptions('AccountIDs')).rejects.toThrow(/403/);
  });

  it('rejects another field', async () => {
    await expect(createSource().fetchFieldOptions('StartDate')).rejects.toThrow(
      /does not provide dynamic options/
    );
  });
});
