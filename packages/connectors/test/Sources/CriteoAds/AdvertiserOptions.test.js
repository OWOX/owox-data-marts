import { afterEach, describe, expect, it } from 'vitest';
import { CriteoAdsSource } from '../../../src/Sources/CriteoAds/Source.js';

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
  CriteoAdsFieldsSchema: {},
  CriteoAdsHelper: {},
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

const ADVERTISERS_URL = 'https://api.criteo.com/2026-07/advertisers/me';

function createSource(storedToken) {
  const parameters = {
    MaxFetchRetries: { value: 1 },
    AccessToken: { value: storedToken },
    ClientId: { value: 'client-1' },
    ClientSecret: { value: 'fake-secret' },
  };
  return new CriteoAdsSource({
    getParameter: name => parameters[name] ?? null,
    registerParameters() {},
    emit() {},
    log() {},
  });
}

const advertisers = (from, count) =>
  Array.from({ length: count }, (_, i) => ({
    id: String(from + i),
    attributes: { advertiserName: `Advertiser ${from + i}` },
  }));

const criteoApi = list => url =>
  url.endsWith('/oauth2/token')
    ? json({ access_token: 'fake-token', expires_in: 900 })
    : json({ data: list });

describe('Criteo AdvertiserIDs options', () => {
  it('declares AdvertiserIDs as a dynamic multiple field', () => {
    expect(createSource().parameters.AdvertiserIDs.attributes).toEqual([
      'DYNAMIC_OPTIONS',
      'MULTIPLE',
    ]);
  });

  it('lists advertisers in the API order with the Bearer token from getAccessToken', async () => {
    const calls = stubFetch(criteoApi([...advertisers(2, 1), ...advertisers(1, 1)]));

    const result = await createSource().fetchFieldOptions('AdvertiserIDs');

    expect(result).toEqual({
      options: [
        { value: '2', label: 'Advertiser 2' },
        { value: '1', label: 'Advertiser 1' },
      ],
      truncated: false,
    });
    expect(calls.map(c => c.url)).toEqual(['https://api.criteo.com/oauth2/token', ADVERTISERS_URL]);
    expect(calls[1].options.headers.authorization).toBe('Bearer fake-token');
  });

  it('stops at 2000 options and reports truncated', async () => {
    stubFetch(criteoApi(advertisers(1, 2001)));

    const result = await createSource().fetchFieldOptions('AdvertiserIDs');

    expect(result.options).toHaveLength(2000);
    expect(result.truncated).toBe(true);
  });

  it('does not report truncated at exactly 2000 options', async () => {
    stubFetch(criteoApi(advertisers(1, 2000)));

    expect((await createSource().fetchFieldOptions('AdvertiserIDs')).truncated).toBe(false);
  });

  it('makes no request when the signal is already aborted', async () => {
    const calls = stubFetch(criteoApi([]));
    const controller = new AbortController();
    controller.abort();

    await expect(
      createSource().fetchFieldOptions('AdvertiserIDs', controller.signal)
    ).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });

  it('stops before the list request when the signal is aborted during the token request', async () => {
    const controller = new AbortController();
    const calls = stubFetch(url => {
      controller.abort();
      return criteoApi([])(url);
    });

    await expect(
      createSource().fetchFieldOptions('AdvertiserIDs', controller.signal)
    ).rejects.toThrow();
    expect(calls).toHaveLength(1);
  });

  it('refreshes an expired stored token once and lists with the new one', async () => {
    const calls = stubFetch((url, count) => {
      if (url.endsWith('/oauth2/token'))
        return json({ access_token: 'fake-token', expires_in: 900 });
      return count === 1
        ? new Response(JSON.stringify({ errors: [{ code: 'authorization-token-expired' }] }), {
            status: 401,
          })
        : json({ data: advertisers(1, 1) });
    });

    const result = await createSource('stored-token').fetchFieldOptions('AdvertiserIDs');

    expect(result.options).toEqual([{ value: '1', label: 'Advertiser 1' }]);
    expect(calls.map(c => c.url)).toEqual([
      ADVERTISERS_URL,
      'https://api.criteo.com/oauth2/token',
      ADVERTISERS_URL,
    ]);
    expect(calls[0].options.headers.authorization).toBe('Bearer stored-token');
    expect(calls[2].options.headers.authorization).toBe('Bearer fake-token');
  });

  it('fails on a 401 that is not an expired token, without a refresh', async () => {
    const calls = stubFetch(
      () =>
        new Response(JSON.stringify({ errors: [{ code: 'authentication-failed' }] }), {
          status: 401,
        })
    );

    await expect(createSource('stored-token').fetchFieldOptions('AdvertiserIDs')).rejects.toThrow(
      /401/
    );
    expect(calls.map(c => c.url)).toEqual([ADVERTISERS_URL]);
  });

  it('fails on an API error', async () => {
    stubFetch(url =>
      url.endsWith('/oauth2/token')
        ? json({ access_token: 'fake-token', expires_in: 900 })
        : new Response(JSON.stringify({ errors: [{ code: 'forbidden' }] }), { status: 403 })
    );

    await expect(createSource().fetchFieldOptions('AdvertiserIDs')).rejects.toThrow(/403/);
  });

  it('rejects another field', async () => {
    await expect(createSource().fetchFieldOptions('Fields')).rejects.toThrow(
      /does not provide dynamic options/
    );
  });
});
