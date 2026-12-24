import path from 'path';
import vm from 'vm';
import { fileURLToPath } from 'url';
import { afterEach, describe, expect, it } from 'vitest';
import { loadGasClass } from '../../support/loadGasClass.js';
import { MicrosoftAdsSource } from '../../../src/Sources/MicrosoftAds/Source.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
loadGasClass(path.join(__dirname, '../../../src/Sources/MicrosoftAds/Helper.js'));

class ConnectorConfigurationException extends Error {}
Object.assign(globalThis, {
  ConnectorConfigurationException,
  MicrosoftAdsHelper: vm.runInThisContext('MicrosoftAdsHelper'),
  LOG_LEVEL: { INFO: 'info', WARN: 'warn', ERROR: 'error' },
  HTTP_STATUS: { UNAUTHORIZED: 401, FORBIDDEN: 403, TOO_MANY_REQUESTS: 429 },
  PARAMETER_OWNER: { SOURCE: 'source', STORAGE: 'storage' },
  GENERATED_REFRESH_TOKEN_CREDENTIAL_FIELD: 'generated_refresh_token',
  GENERATED_REFRESH_TOKEN_CONFIG_FIELD: 'GeneratedRefreshToken',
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
  MicrosoftAdsFieldsSchema: {},
});

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const TOKEN_URL = 'https://login.microsoftonline.com/common/oauth2/v2.0/token';
const SEARCH_URL =
  'https://clientcenter.api.bingads.microsoft.com/CustomerManagement/v13/Accounts/Search';

function createSource() {
  const credentialUpdates = [];
  const parameters = {
    MaxFetchRetries: { value: 1 },
    AccessToken: { value: undefined },
    AuthType: {
      value: 'oauth2',
      items: {
        ClientId: { value: '00000000-0000-0000-0000-000000000000' },
        ClientSecret: { value: 'secret' },
        RefreshToken: { value: 'old-rt' },
        DeveloperToken: { value: 'dev-token' },
      },
    },
  };
  const source = new MicrosoftAdsSource({
    getParameter: name => parameters[name] ?? null,
    sourceConfig: {},
    registerParameters() {},
    emit() {},
    log() {},
    updateCredentials: update => credentialUpdates.push(update),
  });
  return { source, credentialUpdates };
}

const account = (id, over = {}) => ({
  Id: id,
  Name: `Account ${id}`,
  ParentCustomerId: 900,
  AccountLifeCycleStatus: 'Active',
  ...over,
});

// Token, GetUser and SearchAccounts, answered in turn; `pages` are the SearchAccounts answers.
function stubFetch({ pages, tokenBody, searchStatus = 200 }) {
  const calls = [];
  globalThis.fetch = async (url, options) => {
    const u = String(url);
    calls.push({ url: u, options });
    if (u === TOKEN_URL) {
      return json(tokenBody ?? { access_token: 'at-1', refresh_token: 'new-rt' });
    }
    if (u.endsWith('/User/Query')) return json({ User: { Id: 77 } });
    const body = JSON.parse(options.body);
    return json({ Accounts: pages[body.PageInfo.Index] ?? [] }, searchStatus);
  };
  return calls;
}
const searchCalls = calls => calls.filter(c => c.url === SEARCH_URL);

describe('Microsoft Ads AccountIDs options', () => {
  it('declares the field', () => {
    const { AccountIDs } = createSource().source.parameters;
    expect(AccountIDs.attributes).toEqual(['DYNAMIC_OPTIONS', 'MULTIPLE']);
  });

  it('lists the accounts of the signed-in user with the customer in label and fills', async () => {
    const calls = stubFetch({ pages: [[account(1), account(2, { ParentCustomerId: 901 })]] });
    const { source } = createSource();

    const result = await source.fetchFieldOptions('AccountIDs');

    expect(result).toEqual({
      options: [
        { value: '1', label: 'Account 1 (customer: 900)', fills: { CustomerID: '900' } },
        { value: '2', label: 'Account 2 (customer: 901)', fills: { CustomerID: '901' } },
      ],
      truncated: false,
    });
    const search = JSON.parse(searchCalls(calls)[0].options.body);
    expect(search.Predicates).toEqual([{ Field: 'UserId', Operator: 'Equals', Value: '77' }]);
    expect(search.PageInfo).toEqual({ Index: 0, Size: 1000 });
    expect(searchCalls(calls)[0].options.headers).toMatchObject({
      Authorization: 'Bearer at-1',
      DeveloperToken: 'dev-token',
    });
  });

  it('sends the rotated refresh token with updateCredentials', async () => {
    stubFetch({ pages: [[account(1)]] });
    const { source, credentialUpdates } = createSource();

    await source.fetchFieldOptions('AccountIDs');

    expect(credentialUpdates).toEqual([{ generated_refresh_token: 'new-rt' }]);
  });

  it('reads the next page while a page is full', async () => {
    const full = Array.from({ length: 1000 }, (_, i) => account(i + 1));
    const calls = stubFetch({ pages: [full, [account(5000)]] });
    const { source } = createSource();

    const { options } = await source.fetchFieldOptions('AccountIDs');

    expect(options).toHaveLength(1001);
    expect(searchCalls(calls)).toHaveLength(2);
  });

  it('puts inactive accounts last with a lowercase status', async () => {
    stubFetch({
      pages: [[account(1, { AccountLifeCycleStatus: 'Pause' }), account(2)]],
    });
    const { source } = createSource();

    const { options } = await source.fetchFieldOptions('AccountIDs');

    expect(options.map(o => o.label)).toEqual([
      'Account 2 (customer: 900)',
      'Account 1 (customer: 900) (pause)',
    ]);
  });

  it('stops requesting past 2,000 and cuts the list', async () => {
    const page = start => Array.from({ length: 1000 }, (_, i) => account(start + i));
    const calls = stubFetch({ pages: [page(0), page(1000), page(2000), page(3000)] });
    const { source } = createSource();

    const result = await source.fetchFieldOptions('AccountIDs');

    expect(result.truncated).toBe(true);
    expect(result.options).toHaveLength(2000);
    expect(searchCalls(calls)).toHaveLength(3);
  });

  it('does not truncate exactly 2,000', async () => {
    const page = start => Array.from({ length: 1000 }, (_, i) => account(start + i));
    stubFetch({ pages: [page(0), page(1000)] });
    const { source } = createSource();

    const result = await source.fetchFieldOptions('AccountIDs');

    expect(result.truncated).toBe(false);
  });

  it('stops before the next request when the signal is aborted', async () => {
    const calls = stubFetch({ pages: [] });
    const { source } = createSource();
    const controller = new AbortController();
    controller.abort();

    await expect(source.fetchFieldOptions('AccountIDs', controller.signal)).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });

  it('fails with the API error', async () => {
    stubFetch({ pages: [], searchStatus: 500 });
    const { source } = createSource();

    await expect(source.fetchFieldOptions('AccountIDs')).rejects.toThrow();
  });

  it('refuses another field', async () => {
    const { source } = createSource();
    await expect(source.fetchFieldOptions('CustomerID')).rejects.toThrow(
      ConnectorConfigurationException
    );
  });
});
