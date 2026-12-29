import { afterEach, describe, expect, it } from 'vitest';
import path from 'path';
import { fileURLToPath } from 'url';
import { loadGasClass } from '../../support/loadGasClass.js';
import { FacebookMarketingSource } from '../../../src/Sources/FacebookMarketing/Source.js';

// The retry code reads FB_RETRYABLE_ERROR_CODES as a bare global, as the bundle supplies it.
loadGasClass(
  path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../../src/Sources/FacebookMarketing/Constants/ErrorCodes.js'
  )
);

class ConnectorConfigurationException extends Error {}
class OauthFlowException extends Error {}
Object.assign(globalThis, {
  FacebookMarketingFieldsSchema: {},
  ConnectorConfigurationException,
  OauthFlowException,
  OauthCredentialsDto: {
    builder() {
      const value = {};
      const builder = {
        withUser: user => ((value.user = user), builder),
        withSecret: secret => ((value.secret = secret), builder),
        withExpiresIn: expiresIn => ((value.expiresIn = expiresIn), builder),
        withWarnings: warnings => ((value.warnings = warnings), builder),
        withAdditional: additional => ((value.additional = additional), builder),
        build: () => ({ toObject: () => value }),
      };
      return builder;
    },
  },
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
});

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

const json = body =>
  new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });

function createSource() {
  const parameters = { AccessToken: { value: 'fake-token' }, MaxFetchRetries: { value: 1 } };
  return new FacebookMarketingSource({
    getParameter: name => parameters[name] ?? null,
    registerParameters() {},
    emit() {},
    log() {},
  });
}

function stubFetch(responder) {
  const urls = [];
  globalThis.fetch = async url => {
    urls.push(String(url));
    return responder(String(url), urls.length);
  };
  return urls;
}

const rows = (from, count) =>
  Array.from({ length: count }, (_, i) => ({
    account_id: String(from + i),
    name: `Account ${from + i}`,
    account_status: 1,
  }));

describe('Facebook Ads AccountIDs options', () => {
  it('declares AccountIDs as a dynamic multiple field', () => {
    expect(createSource().parameters.AccountIDs.attributes).toEqual([
      'DYNAMIC_OPTIONS',
      'MULTIPLE',
    ]);
  });

  it('lists accounts from one request with the documented query', async () => {
    const urls = stubFetch(() =>
      json({ data: [{ account_id: '1', name: 'One', account_status: 1 }] })
    );

    const result = await createSource().fetchFieldOptions('AccountIDs');

    expect(result).toEqual({ options: [{ value: '1', label: 'One' }], truncated: false });
    const url = new URL(urls[0]);
    expect(url.pathname).toBe('/v26.0/me/adaccounts');
    expect(url.searchParams.get('fields')).toBe('account_id,name,account_status');
    expect(url.searchParams.get('limit')).toBe('200');
  });

  it('follows paging.next', async () => {
    const urls = stubFetch((_url, n) =>
      n === 1
        ? json({ data: rows(1, 1), paging: { next: 'https://graph.facebook.com/page2' } })
        : json({ data: rows(2, 1) })
    );

    const { options } = await createSource().fetchFieldOptions('AccountIDs');

    expect(options.map(o => o.value)).toEqual(['1', '2']);
    expect(urls[1]).toBe('https://graph.facebook.com/page2');
  });

  it('labels inactive accounts and lists them last', async () => {
    stubFetch(() =>
      json({
        data: [
          { account_id: '1', name: 'Closed', account_status: 101 },
          { account_id: '2', name: 'Live', account_status: 1 },
          { account_id: '3', name: 'Off', account_status: 2 },
          { account_id: '4', name: 'Grace', account_status: 9 },
        ],
      })
    );

    const { options } = await createSource().fetchFieldOptions('AccountIDs');

    expect(options).toEqual([
      { value: '2', label: 'Live' },
      { value: '1', label: 'Closed (closed)' },
      { value: '3', label: 'Off (disabled)' },
      { value: '4', label: 'Grace (grace period)' },
    ]);
  });

  it('stops at 2000 options and reports truncated', async () => {
    const urls = stubFetch((_url, n) =>
      json({ data: rows(n * 1000, 1000), paging: { next: `https://graph.facebook.com/p${n + 1}` } })
    );

    const result = await createSource().fetchFieldOptions('AccountIDs');

    expect(result.options).toHaveLength(2000);
    expect(result.truncated).toBe(true);
    expect(urls).toHaveLength(3);
  });

  it('does not report truncated at exactly 2000 options', async () => {
    stubFetch(() => json({ data: rows(1, 2000) }));

    const result = await createSource().fetchFieldOptions('AccountIDs');

    expect(result.truncated).toBe(false);
  });

  it('stops before the next request when the signal is aborted', async () => {
    const controller = new AbortController();
    const urls = stubFetch(() => {
      controller.abort();
      return json({ data: rows(1, 1), paging: { next: 'https://graph.facebook.com/page2' } });
    });

    await expect(
      createSource().fetchFieldOptions('AccountIDs', controller.signal)
    ).rejects.toThrow();
    expect(urls).toHaveLength(1);
  });

  it('fails on an API error', async () => {
    stubFetch(
      () =>
        new Response(JSON.stringify({ error: { message: 'Invalid token', code: 190 } }), {
          status: 400,
        })
    );

    await expect(createSource().fetchFieldOptions('AccountIDs')).rejects.toThrow(/Invalid token/);
  });

  it('rejects another field', async () => {
    await expect(createSource().fetchFieldOptions('StartDate')).rejects.toThrow(
      /does not provide dynamic options/
    );
  });
});

describe('Facebook Ads exchangeOauthCredentials', () => {
  it('makes no /me/adaccounts request', async () => {
    const urls = stubFetch(url => {
      if (url.includes('debug_token')) return json({ data: { is_valid: true } });
      if (url.includes('/me?')) return json({ id: '7', name: 'User' });
      return json({ access_token: 'long', expires_in: 100 });
    });

    const result = await createSource().exchangeOauthCredentials(
      { code: 'c' },
      { AppId: 'a', AppSecret: 's' }
    );

    expect(urls.some(url => url.includes('/me/adaccounts'))).toBe(false);
    expect(result.secret).toEqual({ accessToken: 'long' });
  });
});
