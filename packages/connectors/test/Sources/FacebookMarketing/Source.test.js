import path from 'path';
import { fileURLToPath } from 'url';
import { describe, expect, it, vi } from 'vitest';
import { loadGasClass } from '../../support/loadGasClass.js';
import { FacebookMarketingSource } from '../../../src/Sources/FacebookMarketing/Source.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const httpConstantsPath = path.join(__dirname, '../../../src/Constants/HttpConstants.js');
const errorCodesPath = path.join(
  __dirname,
  '../../../src/Sources/FacebookMarketing/Constants/ErrorCodes.js'
);

// HTTP_STATUS, FB_RETRYABLE_ERROR_CODES and LOG_LEVEL stay bare globals, the way the built
// bundle supplies them to every source; the source and its base class are ES modules and
// are imported instead.
loadGasClass(httpConstantsPath);
loadGasClass(errorCodesPath);
globalThis.LOG_LEVEL = { INFO: 'info', WARN: 'warn', ERROR: 'error' };
const proto = FacebookMarketingSource.prototype;

const fbError = (code, extra = {}) => ({
  statusCode: 400,
  payload: { error: { code, type: 'OAuthException', ...extra } },
});

// _isAuthError now defers to the retry logic, so `this` must resolve the real
// prototype methods rather than being a bare object.
const stub = Object.assign(Object.create(proto), { context: { log: () => {} } });

describe('_isAuthError', () => {
  // Codes below are taken from real production error payloads.
  it.each([
    ['session expired / app deleted', 190],
    ['missing ads_management or business_management permission', 200],
  ])('flags credential failure: %s (code %i)', (_label, code) => {
    expect(proto._isAuthError.call(stub, fbError(code))).toBe(true);
  });

  // Facebook reuses OAuthException for throttling and outages. Those are listed in
  // FB_RETRYABLE_ERROR_CODES, so exhausting retries on them is a real failure to alert on.
  it.each([
    ['ad-account rate limit', 80004],
    ['temporary service unavailability', 2],
  ])('does not flag retryable condition: %s (code %i)', (_label, code) => {
    expect(proto._isAuthError.call(stub, fbError(code))).toBe(false);
  });

  it('does not flag an OAuthException whose retryable marker is the subcode', () => {
    expect(proto._isAuthError.call(stub, fbError(1, { error_subcode: 1504018 }))).toBe(false);
  });

  // isValidToRetry treats these as retryable, so exhausting the attempts on them is a
  // real failure. Classifying them as warnings would silence the alert instead.
  it('does not flag an OAuthException Facebook marked is_transient', () => {
    expect(proto._isAuthError.call(stub, fbError(1, { is_transient: true }))).toBe(false);
  });

  it('does not flag a 5xx carrying an OAuthException payload', () => {
    const error = { statusCode: 500, payload: { error: { code: 1, type: 'OAuthException' } } };
    expect(proto._isAuthError.call(stub, error)).toBe(false);
  });

  it('does not flag a network-level error with no statusCode', () => {
    const error = { payload: { error: { code: 1, type: 'OAuthException' } } };
    expect(proto._isAuthError.call(stub, error)).toBe(false);
  });

  it('still falls back to the default 401/403 check for non-Facebook-shaped errors', () => {
    expect(proto._isAuthError.call(stub, { statusCode: 401 })).toBe(true);
  });

  it('does not flag a non-OAuth Facebook error (reduce-data, code 1 without type)', () => {
    const error = {
      statusCode: 400,
      payload: {
        error: { code: 1, message: "Please reduce the amount of data you're asking for" },
      },
    };
    expect(proto._isAuthError.call(stub, error)).toBe(false);
  });

  it('does not flag a plain server error', () => {
    expect(proto._isAuthError.call(stub, { statusCode: 500 })).toBe(false);
  });
});

describe('_buildInsightsUrl with Action Attribution Windows', () => {
  const buildUrl = windows => {
    const parameters = {
      Limit: { value: 100 },
      AccessToken: { value: 'token' },
      ActionAttributionWindows: { value: windows },
    };
    const source = Object.assign(Object.create(proto), {
      context: { getParameter: name => parameters[name] },
    });
    return source._buildInsightsUrl({
      accountId: '123',
      fields: ['conversions'],
      breakdowns: ['country'],
      timeRange: 'DAY',
      level: 'ad',
      url: 'https://graph.facebook.com/v26.0/',
    });
  };

  // Without the parameter Meta returns only `value`, which is what every existing Data Mart gets.
  it.each([[undefined], [''], [' , ; ']])('leaves the request unchanged for %j', windows => {
    expect(buildUrl(windows)).toBe(
      'https://graph.facebook.com/v26.0/act_123/insights?level=ad&period=day&time_range=DAY&fields=conversions&limit=100&breakdowns=country&access_token=token'
    );
  });

  it('asks Meta for each listed window', () => {
    const url = new URL(buildUrl('1d_click, 7d_click;1d_view'));

    expect(url.searchParams.get('action_attribution_windows')).toBe(
      '["1d_click","7d_click","1d_view"]'
    );
    expect(url.searchParams.get('breakdowns')).toBe('country');
    expect(url.searchParams.get('access_token')).toBe('token');
  });
});

describe('Action Attribution Windows input', () => {
  const parse = value =>
    proto._getActionAttributionWindows.call({ context: { getParameter: () => ({ value }) } });

  // Meta's reference writes the list as ['1d_click','7d_click'], and users paste it as is.
  it.each([
    ["['1d_click','7d_click']", ['1d_click', '7d_click']],
    ['"1D_Click", "7d_click"', ['1d_click', '7d_click']],
    ['1d_click 7d_click', ['1d_click', '7d_click']],
    ['1d_click,7d_click,1d_click', ['1d_click', '7d_click']],
  ])('reads %j as %j', (value, expected) => {
    expect(parse(value)).toEqual(expected);
  });

  it('names the setting when a window is malformed', () => {
    expect(() => parse('1d_click,7d-click')).toThrow(
      /Action Attribution Windows has an invalid value: 7d-click/
    );
  });

  // Meta answers a well-formed but unknown window with an OAuthException. Flagging it as a
  // credential failure would send the user to reconnect Facebook instead of fixing the setting.
  it('does not treat a window Meta rejects as a credential failure', () => {
    const error = fbError(100, {
      message: '(#100) action_attribution_windows[0] must be one of the following values',
    });
    expect(proto._isAuthError.call(stub, error)).toBe(false);
  });
});

describe('_fetchPaginatedData with onBatch', () => {
  // main saved a catalog page by page (#1130), so a failure on page N keeps pages 1..N-1.
  it('hands each page to onBatch and keeps none', async () => {
    const pages = [
      { data: [{ id: '1' }], paging: { next: 'https://graph.facebook.com/page-2' } },
      { data: [{ id: '2' }] },
    ];
    const source = Object.assign(Object.create(proto), {
      context: { log: () => {} },
      _mapResultToColumns: record => record,
      castRecordFields: (_nodeName, record) => record,
      urlFetchJsonWithRetry: vi.fn(async () => pages.shift()),
    });
    const batches = [];

    const result = await source._fetchPaginatedData(
      'https://graph.facebook.com/page-1',
      'ad-account/ads',
      ['id'],
      async batch => {
        batches.push(batch.map(record => record.id));
      }
    );

    expect(result).toEqual([]);
    expect(batches).toEqual([['1'], ['2']]);
  });

  // The failure this guards: a mid-import page arrived as valid JSON plus trailing bytes,
  // the parse threw outside the retry budget, and an import that had already written 88
  // pages failed outright. Parsing now happens inside urlFetchJsonWithRetry's retry loop,
  // so a transient body costs one extra request instead of the whole run.
  it('survives a page body that is valid JSON plus trailing bytes', async () => {
    const attempts = [];
    const source = Object.assign(Object.create(proto), {
      context: {
        getParameter: name => (name === 'MaxFetchRetries' ? { value: 3 } : undefined),
        log: () => {},
        emit: () => {},
      },
      _mapResultToColumns: record => record,
      castRecordFields: (_nodeName, record) => record,
      _delay: () => Promise.resolve(),
    });
    // One corrupted body, then the real page — the production sequence.
    const bodies = ['{"data":[{"id":"1"}]}garbage', '{"data":[{"id":"1"}]}'];
    globalThis.fetch = async url => {
      attempts.push(url);
      return { ok: true, status: 200, statusText: 'OK', text: async () => bodies.shift() };
    };

    const result = await source._fetchPaginatedData(
      'https://graph.facebook.com/page-1',
      'ad-account/ads',
      ['id']
    );

    expect(result).toEqual([{ id: '1' }]);
    expect(attempts).toHaveLength(2);
  });
});

describe('fetchData request', () => {
  loadGasClass(path.join(__dirname, '../../../src/Core/Utils/ShortLinksUtils.js'));
  const nodes = ['ad-account', 'ad-account-user', 'ad-account/ads', 'ad-account/adcreatives'];
  const request = async (nodeName, accountId, fields) => {
    const parameters = { Limit: { value: 100 }, AccessToken: { value: 'token' } };
    const fetchPages = vi.fn(async () => []);
    const source = Object.assign(Object.create(proto), {
      context: { getParameter: name => parameters[name], log: () => {} },
      fieldsSchema: { [nodeName]: { fields: { id: {}, name: {} } } },
      _fetchPaginatedData: fetchPages,
    });
    await source.fetchData({ nodeName, accountId, fields, startDate: '2026-12-01' });
    return new URL(fetchPages.mock.calls[0][0]);
  };

  it.each(nodes)('%s: asks for the account and the fields of the schema', async nodeName => {
    const url = await request(nodeName, '123', ['id', 'name', 'id&limit=1#', 'owner{email}']);

    expect(url.pathname).toMatch(/^\/v26\.0\/act_123(\/|$)/);
    expect(url.searchParams.get('fields')).toBe('id,name');
    expect(url.searchParams.get('access_token')).toBe('token');
  });

  it.each([...nodes, 'ad-account/insights', 'ad-group'])(
    '%s: refuses an account ID that is not a number',
    async nodeName => {
      for (const accountId of ['1/../../me?fields=id&x=', 'act_123', '123?x=1', '']) {
        await expect(request(nodeName, accountId, ['id'])).rejects.toThrow(
          /Account ID must be a number without the act_ prefix/
        );
      }
    }
  );
});
