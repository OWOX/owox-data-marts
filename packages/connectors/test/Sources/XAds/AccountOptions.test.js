import { afterEach, describe, expect, it } from 'vitest';
import { XAdsSource } from '../../../src/Sources/XAds/Source.js';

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
  XAdsFieldsSchema: {},
  XAdsHelper: {},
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

function createSource(rawFetch) {
  const parameters = { MaxFetchRetries: { value: 1 }, Version: { value: '12' } };
  const source = new XAdsSource({
    getParameter: name => parameters[name] ?? null,
    registerParameters() {},
    emit() {},
    log() {},
  });
  if (rawFetch) source._rawFetch = rawFetch;
  return source;
}

const accounts = (from, count) =>
  Array.from({ length: count }, (_, i) => ({ id: `acc${from + i}`, name: `Account ${from + i}` }));

describe('X Ads AccountIDs options', () => {
  it('declares AccountIDs as a dynamic multiple field', () => {
    expect(createSource().parameters.AccountIDs.attributes).toEqual([
      'DYNAMIC_OPTIONS',
      'MULTIPLE',
    ]);
  });

  it('lists accounts in the order the API returns them and pages by cursor', async () => {
    const calls = [];
    const source = createSource(async (path, params) => {
      calls.push({ path, params });
      return params.cursor
        ? { data: accounts(1, 1) }
        : { data: [...accounts(3, 1), ...accounts(2, 1)], next_cursor: 'c1' };
    });

    const result = await source.fetchFieldOptions('AccountIDs');

    expect(result).toEqual({
      options: [
        { value: 'acc3', label: 'Account 3' },
        { value: 'acc2', label: 'Account 2' },
        { value: 'acc1', label: 'Account 1' },
      ],
      truncated: false,
    });
    expect(calls).toEqual([
      { path: 'accounts', params: { count: 1000 } },
      { path: 'accounts', params: { count: 1000, cursor: 'c1' } },
    ]);
  });

  it('stops requesting once more than 2000 distinct accounts are held', async () => {
    let requests = 0;
    const source = createSource(async () => {
      requests += 1;
      return { data: accounts(requests * 1000, 1000), next_cursor: `c${requests}` };
    });

    const result = await source.fetchFieldOptions('AccountIDs');

    expect(requests).toBe(3);
    expect(result.options).toHaveLength(2000);
    expect(result.truncated).toBe(true);
  });

  it('does not report truncated at exactly 2000 accounts', async () => {
    const source = createSource(async () => ({ data: accounts(1, 2000) }));

    expect((await source.fetchFieldOptions('AccountIDs')).truncated).toBe(false);
  });

  it('makes no request when the signal is already aborted', async () => {
    let requests = 0;
    const source = createSource(async () => {
      requests += 1;
      return { data: [] };
    });
    const controller = new AbortController();
    controller.abort();

    await expect(source.fetchFieldOptions('AccountIDs', controller.signal)).rejects.toThrow();
    expect(requests).toBe(0);
  });

  it('stops before the next page when the signal is aborted between requests', async () => {
    const controller = new AbortController();
    let requests = 0;
    const source = createSource(async () => {
      requests += 1;
      controller.abort();
      return { data: accounts(1, 1), next_cursor: 'c1' };
    });

    await expect(source.fetchFieldOptions('AccountIDs', controller.signal)).rejects.toThrow();
    expect(requests).toBe(1);
  });

  it('fails with the API message when X returns errors', async () => {
    const source = createSource(async () => ({
      errors: [{ code: 'UNAUTHORIZED_ACCESS', message: 'Unauthorized' }],
    }));

    const failure = source.fetchFieldOptions('AccountIDs');
    await expect(failure).rejects.toThrow(/Unauthorized/);
    // The preview shows a configuration error as 400 with the provider message.
    await expect(failure).rejects.toBeInstanceOf(ConnectorConfigurationException);
  });

  it('passes a request failure through', async () => {
    const source = createSource(async () => {
      throw new Error('HTTP 401');
    });

    await expect(source.fetchFieldOptions('AccountIDs')).rejects.toThrow(/HTTP 401/);
  });

  it('rejects another field', async () => {
    await expect(createSource().fetchFieldOptions('Fields')).rejects.toThrow(
      /does not provide dynamic options/
    );
  });
});
