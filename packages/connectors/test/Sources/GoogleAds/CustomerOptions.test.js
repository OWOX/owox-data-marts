import { afterEach, describe, expect, it } from 'vitest';
import { GoogleAdsSource } from '../../../src/Sources/GoogleAds/Source.js';

class ConnectorConfigurationException extends Error {}
Object.assign(globalThis, {
  ConnectorConfigurationException,
  LOG_LEVEL: { INFO: 'info', WARN: 'warn', ERROR: 'error' },
  HTTP_STATUS: { UNAUTHORIZED: 401, FORBIDDEN: 403, TOO_MANY_REQUESTS: 429 },
  PARAMETER_OWNER: { SOURCE: 'source', STORAGE: 'storage' },
  CONFIG_ATTRIBUTES: {
    SECRET: 'SECRET',
    ADVANCED: 'ADVANCED',
    PINNED: 'PINNED',
    HIDE_IN_CONFIG_FORM: 'HIDE_IN_CONFIG_FORM',
    OAUTH_FLOW: 'OAUTH_FLOW',
    MANUAL_BACKFILL: 'MANUAL_BACKFILL',
    DYNAMIC_OPTIONS: 'DYNAMIC_OPTIONS',
    MULTIPLE: 'MULTIPLE',
  },
  OAUTH_CONSTANTS: { UI: 'UI', SECRET: 'SECRET', REQUIRED: 'REQUIRED' },
  GoogleAdsFieldsSchema: {},
});

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function createSource() {
  const parameters = {
    MaxFetchRetries: { value: 1 },
    AuthType: { value: 'oauth2', items: { DeveloperToken: { value: 'dev-token' } } },
  };
  const source = new GoogleAdsSource({
    getParameter: name => parameters[name] ?? null,
    registerParameters() {},
    emit() {},
    log() {},
  });
  source.getAccessToken = async () => 'fake-token';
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

const API = 'https://googleads.googleapis.com/v25';
const row = (id, over = {}) => ({
  customerClient: {
    id: String(id),
    descriptiveName: `Name ${id}`,
    manager: false,
    status: 'ENABLED',
    hidden: false,
    testAccount: false,
    ...over,
  },
});
const accessible = (...ids) => json({ resourceNames: ids.map(id => `customers/${id}`) });
const customerOf = url => url.match(/customers\/(\d+)\/googleAds:search/)?.[1];

describe('Google Ads CustomerId options', () => {
  it('declares the fields', () => {
    const { CustomerId, LoginCustomerId } = createSource().parameters;
    expect(CustomerId.attributes).toEqual(['DYNAMIC_OPTIONS', 'MULTIPLE']);
    expect(CustomerId.parse).toEqual({ strip: '-' });
    expect(LoginCustomerId.parse).toEqual({ strip: '-' });
  });

  it('lists a direct customer and queries every level of it with the headers', async () => {
    const calls = stubFetch(url =>
      url.endsWith('listAccessibleCustomers') ? accessible(111) : json({ results: [row(111)] })
    );

    const result = await createSource().fetchFieldOptions('CustomerId');

    expect(result).toEqual({ options: [{ value: '111', label: 'Name 111' }], truncated: false });
    expect(calls[0].url).toBe(`${API}/customers:listAccessibleCustomers`);
    expect(calls[1].url).toBe(`${API}/customers/111/googleAds:search`);
    const { query } = JSON.parse(calls[1].options.body);
    expect(query).toContain('FROM customer_client');
    expect(query).not.toContain('level');
    expect(query).not.toContain('hidden');
    expect(calls[1].options.headers['developer-token']).toBe('dev-token');
    expect(calls[1].options.headers['login-customer-id']).toBeUndefined();
    expect(calls[1].options.headers.Authorization).toBe('Bearer fake-token');
  });

  it('lists clients of a manager with fills, managers last, and labels', async () => {
    stubFetch(url =>
      url.endsWith('listAccessibleCustomers')
        ? accessible(900)
        : json({
            results: [
              row(900, { manager: true, descriptiveName: 'Agency' }),
              row(1, { descriptiveName: 'Suspended', status: 'SUSPENDED' }),
              row(2, { descriptiveName: 'Sandbox', testAccount: true }),
              row(4, { descriptiveName: 'Fine' }),
            ],
          })
    );

    const { options } = await createSource().fetchFieldOptions('CustomerId');

    expect(options).toEqual([
      { value: '2', label: 'Sandbox (manager: 900) (test)', fills: { LoginCustomerId: '900' } },
      { value: '4', label: 'Fine (manager: 900)', fills: { LoginCustomerId: '900' } },
      {
        value: '1',
        label: 'Suspended (manager: 900) (suspended)',
        fills: { LoginCustomerId: '900' },
      },
      { value: '900', label: 'Agency (manager)' },
    ]);
  });

  it('fills the manager for a sub-manager reached through it', async () => {
    stubFetch(url =>
      url.endsWith('listAccessibleCustomers')
        ? accessible(900)
        : json({
            results: [
              row(900, { manager: true, descriptiveName: 'Agency' }),
              row(7, { manager: true, descriptiveName: 'Sub' }),
            ],
          })
    );

    const { options } = await createSource().fetchFieldOptions('CustomerId');

    expect(options).toContainEqual({
      value: '7',
      label: 'Sub (manager)',
      fills: { LoginCustomerId: '900' },
    });
  });

  it('lists a client under a sub-manager with the accessible manager as its login', async () => {
    const levels = [
      [0, row(900, { manager: true, descriptiveName: 'Agency' })],
      [1, row(7, { manager: true, descriptiveName: 'Sub' })],
      [2, row(8, { descriptiveName: 'Deep' })],
    ];
    const calls = stubFetch(url => {
      if (url.endsWith('listAccessibleCustomers')) return accessible(900);
      // As the API does, a level filter in the query leaves the deeper clients out.
      const max = JSON.parse(calls.at(-1).options.body).query.match(/level <= (\d+)/)?.[1];
      return json({
        results: levels.filter(([level]) => max === undefined || level <= max).map(([, r]) => r),
      });
    });

    const { options } = await createSource().fetchFieldOptions('CustomerId');

    expect(options).toContainEqual({
      value: '8',
      label: 'Deep (manager: 900)',
      fills: { LoginCustomerId: '900' },
    });
  });

  it('lists a hidden client', async () => {
    stubFetch(url =>
      url.endsWith('listAccessibleCustomers')
        ? accessible(900)
        : json({
            results: [
              row(900, { manager: true, descriptiveName: 'Agency' }),
              row(3, { descriptiveName: 'Hidden', hidden: true }),
            ],
          })
    );

    const { options } = await createSource().fetchFieldOptions('CustomerId');

    expect(options).toContainEqual({
      value: '3',
      label: 'Hidden (manager: 900)',
      fills: { LoginCustomerId: '900' },
    });
  });

  it('sends a run request to the same API version with the same developer token', async () => {
    const calls = stubFetch(() => json({}));

    await createSource().makeRequest({ customerId: '111', query: 'SELECT x', nodeName: 'n' });

    expect(calls[0].url).toBe(`${API}/customers/111/googleAds:search`);
    expect(calls[0].options.headers['developer-token']).toBe('dev-token');
  });

  it('lists a client reachable directly and through a manager once, without fills', async () => {
    stubFetch(url => {
      if (url.endsWith('listAccessibleCustomers')) return accessible(900, 5);
      return customerOf(url) === '900'
        ? json({ results: [row(900, { manager: true }), row(5)] })
        : json({ results: [row(5)] });
    });

    const { options } = await createSource().fetchFieldOptions('CustomerId');

    expect(options.filter(o => o.value === '5')).toEqual([{ value: '5', label: 'Name 5' }]);
  });

  it('skips a customer whose query fails', async () => {
    stubFetch(url => {
      if (url.endsWith('listAccessibleCustomers')) return accessible(1, 2);
      return customerOf(url) === '1'
        ? json({ error: { message: 'CUSTOMER_NOT_ENABLED' } }, 403)
        : json({ results: [row(2)] });
    });

    const { options } = await createSource().fetchFieldOptions('CustomerId');

    expect(options.map(o => o.value)).toEqual(['2']);
  });

  it('fails when a customer query fails with a server error, not a refusal', async () => {
    stubFetch(url => {
      if (url.endsWith('listAccessibleCustomers')) return accessible(1, 2);
      return customerOf(url) === '1'
        ? json({ error: { message: 'backend error' } }, 500)
        : json({ results: [row(2)] });
    });

    await expect(createSource().fetchFieldOptions('CustomerId')).rejects.toThrow(/500/);
  });

  it('fails when a customer query has a network error', async () => {
    stubFetch(url => {
      if (url.endsWith('listAccessibleCustomers')) return accessible(1, 2);
      if (customerOf(url) === '1') throw new TypeError('fetch failed');
      return json({ results: [row(2)] });
    });

    await expect(createSource().fetchFieldOptions('CustomerId')).rejects.toThrow(/fetch failed/);
  });

  it('fails when every customer query fails', async () => {
    stubFetch(url =>
      url.endsWith('listAccessibleCustomers')
        ? accessible(1)
        : new Response(JSON.stringify({ error: { message: 'denied' } }), { status: 403 })
    );

    await expect(createSource().fetchFieldOptions('CustomerId')).rejects.toThrow(/403/);
  });

  it('stops at 2000 options and reports truncated', async () => {
    stubFetch(url =>
      url.endsWith('listAccessibleCustomers')
        ? accessible(1)
        : json({ results: Array.from({ length: 2001 }, (_, i) => row(i + 10)) })
    );

    const result = await createSource().fetchFieldOptions('CustomerId');

    expect(result.options).toHaveLength(2000);
    expect(result.truncated).toBe(true);
  });

  it('stops reading pages and customers once the cap is passed', async () => {
    const calls = stubFetch(url => {
      if (url.endsWith('listAccessibleCustomers')) return accessible(1, 2);
      const page = calls.filter(c => c.url.includes('googleAds:search')).length;
      const from = (page - 1) * 1000 + 10;
      return json({
        results: Array.from({ length: 1000 }, (_, i) => row(from + i)),
        nextPageToken: `p${page}`,
      });
    });

    const result = await createSource().fetchFieldOptions('CustomerId');

    expect(result.options).toHaveLength(2000);
    expect(result.truncated).toBe(true);
    // 2,001st distinct value arrives on page 3; no page 4 and no second customer.
    expect(calls).toHaveLength(4);
  });

  it('does not report truncated at exactly 2000 options', async () => {
    stubFetch(url =>
      url.endsWith('listAccessibleCustomers')
        ? accessible(1)
        : json({ results: Array.from({ length: 2000 }, (_, i) => row(i + 10)) })
    );

    expect((await createSource().fetchFieldOptions('CustomerId')).truncated).toBe(false);
  });

  it('stops before the next request when the signal is aborted', async () => {
    const controller = new AbortController();
    const calls = stubFetch(() => {
      controller.abort();
      return accessible(1, 2);
    });

    await expect(
      createSource().fetchFieldOptions('CustomerId', controller.signal)
    ).rejects.toThrow();
    expect(calls).toHaveLength(1);
  });

  it('rejects another field', async () => {
    await expect(createSource().fetchFieldOptions('StartDate')).rejects.toThrow(
      /does not provide dynamic options/
    );
  });
});
