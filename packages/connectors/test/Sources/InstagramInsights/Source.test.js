import path from 'path';
import { fileURLToPath } from 'url';
import { afterEach, describe, expect, it } from 'vitest';
import { loadGasClass } from '../../support/loadGasClass.js';
import * as commonConstants from '../../../src/Constants/CommonConstants.js';
import { OauthCredentialsDto } from '../../../src/Core/Dto/OauthCredentialsDto.js';
import { InstagramInsightsSource } from '../../../src/Sources/InstagramInsights/Source.js';

// The bundle supplies the constants, DateUtils and the fields schema to a source as bare globals.
const src = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../src');
class ConnectorConfigurationException extends Error {}
Object.assign(globalThis, commonConstants, {
  ConnectorConfigurationException,
  OauthCredentialsDto,
});
loadGasClass(path.join(src, 'Constants/DataTypes.js'));
loadGasClass(path.join(src, 'Core/Utils/DateUtils.js'));
loadGasClass(path.join(src, 'Core/Exceptions.js'));
for (const file of [
  'accountFields.js',
  'accountInsightsFields.js',
  'mediaInsightsFields.js',
  'InstagramInsightsFieldsSchema.js',
]) {
  loadGasClass(path.join(src, 'Sources/InstagramInsights/InstagramAPIReference', file));
}

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const graphError = (code, extra = {}) =>
  json({ error: { message: `error ${code}`, type: 'OAuthException', code, ...extra } }, 400);

function createSource(overrides = {}) {
  const parameters = {
    AuthType: { value: 'oauth2', items: { AccessToken: { value: 'fake-token' } } },
    MaxFetchRetries: { value: 1 },
    ...overrides,
  };
  const logs = [];
  const source = new InstagramInsightsSource({
    getParameter: name => parameters[name] ?? null,
    registerParameters() {},
    emit() {},
    log: (level, message) => logs.push({ level, message }),
  });
  return { source, logs };
}

/** Answers every request through `responder(url)` and records the requested URLs. */
function stubFetch(responder) {
  const urls = [];
  globalThis.fetch = async url => {
    urls.push(new URL(String(url)));
    return responder(urls.at(-1), urls.length);
  };
  return urls;
}

const media = (id, productType, timestamp, extra = {}) => ({
  id,
  media_product_type: productType,
  media_type: 'IMAGE',
  timestamp,
  ...extra,
});
const insights = values => ({
  data: Object.entries(values).map(([name, value]) => ({
    name,
    period: 'lifetime',
    values: [{ value }],
  })),
});

describe('Instagram Insights configuration', () => {
  it('declares AccountIDs as a dynamic multiple field', () => {
    const { AccountIDs } = createSource().source.parameters;

    expect(AccountIDs.attributes).toEqual(['DYNAMIC_OPTIONS', 'MULTIPLE']);
    // A pasted token can leave the list empty, and the picker shows usernames.
    expect(AccountIDs.description).toContain('type the numeric account ID');
  });

  it('splits AccountIDs by commas and semicolons', () => {
    const { source } = createSource();
    const context = { getParameter: () => ({ value: '111, 222;333,' }) };

    expect(source.getAccounts(context)).toEqual([{ id: '111' }, { id: '222' }, { id: '333' }]);
  });

  it('reads account insights day by day and media by publication window', () => {
    const { source } = createSource();

    expect(source.getDateStrategy('account_insights')).toBe('day-by-day');
    expect(source.getDateStrategy('post_insights')).toBe('range');
    expect(source.getDateStrategy('reel_insights')).toBe('range');
  });
});

describe('Instagram Insights sign-in', () => {
  const variables = { AppId: 'app-1', AppSecret: 'app-secret' };
  const exchange = credentials =>
    createSource().source.exchangeOauthCredentials(credentials, variables);
  /** Answers the code exchange, /me and the account list of a sign-in. */
  const signIn = ({ token = { access_token: 'business-token' }, usernames = ['brand'] } = {}) =>
    stubFetch(url => {
      if (url.pathname.endsWith('/oauth/access_token')) return json(token);
      // Both follow-up requests must carry the token the exchange returned.
      if (url.searchParams.get('access_token') !== token.access_token) return graphError(190);
      if (url.pathname.endsWith('/me')) return json({ id: 'system-user-1' });
      if (url.pathname.endsWith('/me/assigned_instagram_accounts')) {
        return json({
          data: usernames.map((username, index) => ({ id: `ig-${index}`, username })),
        });
      }
      return graphError(100);
    });

  it('offers the sign-in with the app and its login configuration, never the app secret', () => {
    const { vars, mapping } = createSource().source.parameters.AuthType.oneOf[0].oauthParams;

    expect(createSource().source.parameters.AuthType.oneOf[0].attributes).toEqual(['OAUTH_FLOW']);
    expect(vars.AppId.key).toBe('OAUTH_INSTAGRAM_INSIGHTS_APP_ID');
    expect(vars.ConfigId.key).toBe('OAUTH_INSTAGRAM_INSIGHTS_CONFIG_ID');
    expect(vars.AppSecret.key).toBe('OAUTH_INSTAGRAM_INSIGHTS_APP_SECRET');
    expect(vars.AppSecret.attributes).not.toContain('UI');
    expect(mapping.AccessToken.key).toBe('accessToken');
  });

  it('exchanges the code once, without a redirect address, and names the shared account', async () => {
    const urls = signIn();

    const result = await exchange({ code: 'one-time-code' });

    const exchanges = urls.filter(url => url.pathname.endsWith('/oauth/access_token'));
    expect(exchanges).toHaveLength(1);
    expect(Object.fromEntries(exchanges[0].searchParams)).toEqual({
      client_id: 'app-1',
      client_secret: 'app-secret',
      code: 'one-time-code',
    });
    expect(result.secret).toEqual({ accessToken: 'business-token' });
    expect(result.user).toEqual({ id: 'system-user-1', name: '@brand' });
    expect(result.expiresIn).toBeNull();
  });

  it('shortens the name when many accounts are shared and keeps a reported lifetime', async () => {
    signIn({
      token: { access_token: 'business-token', expires_in: 5184000 },
      usernames: ['a', 'b', 'c', 'd'],
    });

    const result = await exchange({ code: 'one-time-code' });

    expect(result.user.name).toBe('@a, @b, @c and more');
    expect(result.expiresIn).toBe(5184000);
  });

  it('names an account that has no username by its ID', async () => {
    signIn({ usernames: [undefined] });

    expect((await exchange({ code: 'one-time-code' })).user.name).toBe('ig-0');
  });

  it('refuses a sign-in that shared no Instagram account', async () => {
    signIn({ usernames: [] });

    await expect(exchange({ code: 'one-time-code' })).rejects.toThrow(
      /No Instagram account was shared/
    );
  });

  it('reports the reason Meta gives and makes no further request', async () => {
    const urls = stubFetch(() =>
      graphError(100, { message: 'This authorization code has expired.' })
    );

    await expect(exchange({ code: 'spent-code' })).rejects.toThrow(
      'Meta refused the Instagram sign-in: This authorization code has expired.'
    );
    expect(urls).toHaveLength(1);
  });

  it('makes no request when the code is missing, and reports a network failure in fixed words', async () => {
    const urls = stubFetch(() => json({}));
    await expect(exchange({})).rejects.toThrow('Missing authorization code');
    expect(urls).toHaveLength(0);

    globalThis.fetch = async () => {
      throw new Error('fetch failed');
    };
    const failure = await exchange({ code: 'one-time-code' }).catch(error => error);
    expect(failure.message).toBe('Failed to exchange the Instagram sign-in code');
  });
});

describe('Instagram Insights AccountIDs options', () => {
  it('lists the accounts the token can read, following paging.next', async () => {
    const urls = stubFetch((_url, n) =>
      n === 1
        ? json({
            data: [{ id: '111', username: 'owox' }],
            paging: { next: 'https://graph.facebook.com/page2' },
          })
        : json({ data: [{ id: '222' }] })
    );

    const result = await createSource().source.fetchFieldOptions('AccountIDs');

    expect(result).toEqual({
      options: [
        { value: '111', label: '@owox', url: 'https://www.instagram.com/owox/' },
        { value: '222', label: '222' },
      ],
      truncated: false,
    });
    expect(urls[0].pathname).toBe('/v27.0/me/assigned_instagram_accounts');
    expect(urls[0].searchParams.get('fields')).toBe('id,username');
    expect(urls[1].href).toBe('https://graph.facebook.com/page2');
  });

  it('refuses a field that has no options', async () => {
    await expect(createSource().source.fetchFieldOptions('Fields')).rejects.toThrow(
      "Field 'Fields' does not provide dynamic options"
    );
  });
});

describe('Instagram Insights account node', () => {
  it('requests the selected profile fields and always the id', async () => {
    const urls = stubFetch(() =>
      json({ id: '111', username: 'owox', followers_count: 1200, extra: 'ignored' })
    );

    const rows = await createSource().source.fetchData({
      nodeName: 'account',
      accountId: '111',
      fields: ['username', 'followers_count'],
    });

    expect(rows).toEqual([{ id: '111', username: 'owox', followers_count: 1200 }]);
    expect(urls[0].pathname).toBe('/v27.0/111');
    expect(urls[0].searchParams.get('fields')).toBe('id,username,followers_count');
    expect(urls[0].searchParams.get('access_token')).toBe('fake-token');
  });
});

describe('Instagram Insights account_insights node', () => {
  const fetchDay = (source, fields) =>
    source.fetchData({
      nodeName: 'account_insights',
      accountId: '111',
      fields,
      startDate: '2026-12-01',
      endDate: '2026-12-01',
    });

  it('turns the totals of one day into one row', async () => {
    const urls = stubFetch(url =>
      url.searchParams.get('breakdown')
        ? json({
            data: [
              {
                name: 'follows_and_unfollows',
                total_value: {
                  breakdowns: [
                    {
                      dimension_keys: ['follow_type'],
                      results: [
                        { dimension_values: ['FOLLOWER'], value: 7 },
                        { dimension_values: ['NON_FOLLOWER'], value: 2 },
                      ],
                    },
                  ],
                },
              },
            ],
          })
        : json({
            data: [
              { name: 'reach', total_value: { value: 224 } },
              { name: 'views', total_value: { value: 0 } },
            ],
          })
    );

    const rows = await fetchDay(createSource().source, ['reach', 'views', 'follows', 'unfollows']);

    expect(rows).toEqual([
      {
        date: new Date('2026-12-01T00:00:00Z'),
        account_id: '111',
        reach: 224,
        views: 0,
        follows: 7,
        unfollows: 2,
      },
    ]);
    expect(urls).toHaveLength(2);
    const [plain, split] = urls;
    expect(plain.pathname).toBe('/v27.0/111/insights');
    expect(plain.searchParams.get('metric')).toBe('reach,views');
    expect(plain.searchParams.get('period')).toBe('day');
    expect(plain.searchParams.get('metric_type')).toBe('total_value');
    expect(plain.searchParams.get('since')).toBe(String(Date.UTC(2026, 11, 1) / 1000));
    expect(plain.searchParams.get('until')).toBe(String(Date.UTC(2026, 11, 2) / 1000));
    expect(plain.searchParams.has('breakdown')).toBe(false);
    // Both fields read one metric, so it is requested once.
    expect(split.searchParams.get('metric')).toBe('follows_and_unfollows');
    expect(split.searchParams.get('breakdown')).toBe('follow_type');
  });

  const dayOf = msAgo => new Date(Date.now() - msAgo).toISOString().slice(0, 10);
  const DAY_MS = 24 * 60 * 60 * 1000;
  const fetchDate = (source, fields, date) =>
    source.fetchData({
      nodeName: 'account_insights',
      accountId: '111',
      fields,
      startDate: date,
      endDate: date,
    });

  // The engine writes a missing field as empty, and that replaces a value imported earlier.
  it('warns once when an older day comes back with a part of the selected metrics', async () => {
    stubFetch(() => json({ data: [{ name: 'reach', total_value: { value: 5 } }] }));
    const { source, logs } = createSource();

    const rows = await fetchDate(source, ['reach', 'viewers'], dayOf(300 * DAY_MS));
    await fetchDate(source, ['reach', 'viewers'], dayOf(301 * DAY_MS));

    expect(rows).toHaveLength(1);
    expect(rows[0]).not.toHaveProperty('viewers');
    const warnings = logs.filter(log => log.level === 'warn');
    expect(warnings).toHaveLength(1);
    expect(warnings[0].message).toContain('no viewers for some older days');
  });

  it('does not warn about a recent day, which Meta can still complete', async () => {
    stubFetch(() => json({ data: [{ name: 'reach', total_value: { value: 5 } }] }));
    const { source, logs } = createSource();

    expect(await fetchDate(source, ['reach', 'viewers'], dayOf(DAY_MS))).toHaveLength(1);
    expect(logs.filter(log => log.level === 'warn')).toEqual([]);
  });

  it('leaves out a metric Meta refuses and does not ask for it again in the run', async () => {
    const urls = stubFetch(url =>
      url.searchParams.get('metric').includes('profile_views')
        ? graphError(100)
        : json({ data: [{ name: 'reach', total_value: { value: 5 } }] })
    );
    const { source, logs } = createSource();

    const first = await fetchDay(source, ['reach', 'profile_views']);
    const second = await fetchDay(source, ['reach', 'profile_views']);

    expect(first).toEqual(second);
    expect(first[0]).toMatchObject({ reach: 5 });
    expect(first[0]).not.toHaveProperty('profile_views');
    // Together, then each alone on the first day; reach alone on the second.
    expect(urls.map(url => url.searchParams.get('metric'))).toEqual([
      'reach,profile_views',
      'reach',
      'profile_views',
      'reach',
    ]);
    expect(
      logs.filter(log => log.level === 'warn' && log.message.includes('does not return'))
    ).toHaveLength(1);
  });

  // Then the request is wrong, not a metric: an import that passed with empty rows would hide it.
  it.each([
    ['every metric', ['reach', 'views'], 3],
    ['the only metric', ['reach'], 1],
  ])('fails when Meta refuses %s of a day', async (_label, fields, requests) => {
    const urls = stubFetch(() => graphError(100));
    const { source } = createSource();

    await expect(fetchDay(source, fields)).rejects.toMatchObject({
      payload: { error: { code: 100 } },
    });
    expect(urls).toHaveLength(requests);
    // Nothing is remembered as refused, so the next day asks for everything again.
    await expect(fetchDay(source, fields)).rejects.toThrow();
    expect(urls.at(-requests).searchParams.get('metric')).toBe(fields.join(','));
  });

  it('writes no row for a day Meta has no data for', async () => {
    stubFetch(() => json({ data: [] }));
    const { source, logs } = createSource();

    expect(await fetchDay(source, ['reach'])).toEqual([]);
    expect(await fetchDay(source, ['reach'])).toEqual([]);
    // The note is written once for the run, not once for each empty day.
    expect(logs.filter(log => log.message.includes('no account insights'))).toHaveLength(1);
  });
});

describe('Instagram Insights media nodes', () => {
  const fetchPosts = (source, extra = {}) =>
    source.fetchData({
      nodeName: 'post_insights',
      accountId: '111',
      fields: ['caption', 'timestamp', 'account_id', 'reach', 'likes'],
      startDate: '2026-12-01',
      endDate: '2026-12-03',
      ...extra,
    });

  it('keeps the feed posts of the window and reads the insights of each', async () => {
    const urls = stubFetch(url => {
      if (url.pathname.endsWith('/111/media')) {
        return json({
          data: [
            media('p1', 'FEED', '2026-12-02T10:00:00+0000', { caption: 'Hello' }),
            media('r1', 'REELS', '2026-12-02T11:00:00+0000'),
            media('old', 'FEED', '2026-11-30T23:59:59+0000'),
          ],
        });
      }
      return json(insights({ reach: 50, likes: 4 }));
    });

    const rows = await fetchPosts(createSource().source);

    expect(rows).toEqual([
      {
        published_date: new Date('2026-12-02T00:00:00Z'),
        media_id: 'p1',
        caption: 'Hello',
        timestamp: new Date('2026-12-02T10:00:00Z'),
        account_id: '111',
        reach: 50,
        likes: 4,
      },
    ]);
    const [list, ...insightsUrls] = urls;
    expect(list.searchParams.get('fields')).toBe(
      'id,timestamp,media_type,media_product_type,caption'
    );
    expect(list.searchParams.get('since')).toBe(String(Date.UTC(2026, 11, 1) / 1000));
    expect(list.searchParams.get('until')).toBe(String(Date.UTC(2026, 11, 4) / 1000));
    // Only the post that is kept costs an insights request.
    expect(insightsUrls.map(url => url.pathname)).toEqual(['/v27.0/p1/insights']);
    expect(insightsUrls[0].searchParams.get('metric')).toBe('reach,likes');
  });

  it('keeps Reels for the reel_insights node', async () => {
    stubFetch(url =>
      url.pathname.endsWith('/media')
        ? json({
            data: [
              media('p1', 'FEED', '2026-12-02T10:00:00+0000'),
              media('r1', 'REELS', '2026-12-02T11:00:00+0000'),
            ],
          })
        : json(insights({ ig_reels_avg_watch_time: 3500 }))
    );

    const rows = await createSource().source.fetchData({
      nodeName: 'reel_insights',
      accountId: '111',
      fields: ['ig_reels_avg_watch_time'],
      startDate: '2026-12-01',
      endDate: '2026-12-03',
    });

    expect(rows.map(row => row.media_id)).toEqual(['r1']);
    expect(rows[0].ig_reels_avg_watch_time).toBe(3500);
  });

  it('hands each page to onBatch and follows paging.next', async () => {
    const urls = stubFetch(url => {
      if (url.pathname.endsWith('/media')) {
        return json({
          data: [media('p1', 'FEED', '2026-12-02T10:00:00+0000')],
          paging: { next: 'https://graph.facebook.com/v27.0/111/page2' },
        });
      }
      if (url.pathname.endsWith('/page2')) {
        return json({ data: [media('p2', 'FEED', '2026-12-01T10:00:00+0000')] });
      }
      return json(insights({ reach: 1 }));
    });
    const batches = [];

    const rows = await fetchPosts(createSource().source, {
      onBatch: async batch => batches.push(batch.map(row => row.media_id)),
    });

    expect(batches).toEqual([['p1'], ['p2']]);
    expect(rows).toEqual([]);
    expect(urls.map(url => url.pathname)).toEqual([
      '/v27.0/111/media',
      '/v27.0/p1/insights',
      '/v27.0/111/page2',
      '/v27.0/p2/insights',
    ]);
  });

  it('keeps a post Meta has no insights for, with empty metrics', async () => {
    stubFetch(url => {
      if (url.pathname.endsWith('/media')) {
        return json({
          data: [
            media('before', 'FEED', '2026-12-02T10:00:00+0000'),
            media('p2', 'FEED', '2026-12-01T10:00:00+0000'),
          ],
        });
      }
      return url.pathname.includes('/before/')
        ? graphError(100, { error_subcode: 2108006 })
        : json(insights({ reach: 9, likes: 1 }));
    });
    const { source, logs } = createSource();

    const rows = await fetchPosts(source);

    expect(rows.map(row => [row.media_id, row.reach, row.likes])).toEqual([
      ['before', null, null],
      ['p2', 9, 1],
    ]);
    expect(logs.at(-1).message).toContain('1 of 2');
  });

  it('asks for the metrics one by one when Meta refuses them together', async () => {
    const urls = stubFetch(url => {
      if (url.pathname.endsWith('/media')) {
        return json({
          data: [
            media('p1', 'FEED', '2026-12-02T10:00:00+0000', { media_type: 'CAROUSEL_ALBUM' }),
            media('p2', 'FEED', '2026-12-01T10:00:00+0000', { media_type: 'CAROUSEL_ALBUM' }),
          ],
        });
      }
      const metric = url.searchParams.get('metric');
      return metric.includes('likes') ? graphError(100) : json(insights({ reach: 30 }));
    });
    const { source, logs } = createSource();

    const rows = await fetchPosts(source);

    expect(rows.map(row => [row.reach, row.likes])).toEqual([
      [30, null],
      [30, null],
    ]);
    // Together, then reach and likes apart for the first post. Likes is then known to be the
    // refused one for this kind of media, so the second post costs one request.
    expect(urls.filter(url => url.pathname.endsWith('/insights'))).toHaveLength(4);
    const warnings = logs.filter(log => log.level === 'warn');
    expect(warnings).toHaveLength(1);
    expect(warnings[0].message).toContain('likes');
    expect(warnings[0].message).toContain('CAROUSEL_ALBUM');
  });

  // A run that failed here would fail on this post every time and never reach the next one.
  it.each([
    ['every selected metric', ['reach', 'likes'], 3],
    ['the only selected metric', ['reach'], 1],
  ])('keeps a post with empty metrics when Meta refuses %s', async (_label, metrics, requests) => {
    const urls = stubFetch(url =>
      url.pathname.endsWith('/media')
        ? json({ data: [media('p1', 'FEED', '2026-12-02T10:00:00+0000')] })
        : graphError(100)
    );
    const { source, logs } = createSource();

    const rows = await fetchPosts(source, { fields: metrics });

    expect(rows).toHaveLength(1);
    expect(metrics.map(metric => rows[0][metric])).toEqual(metrics.map(() => null));
    expect(urls.filter(url => url.pathname.endsWith('/insights'))).toHaveLength(requests);
    expect(logs.filter(log => log.level === 'warn')).toHaveLength(metrics.length);
  });

  // A row of empty metrics would replace the totals of earlier runs for good.
  it('writes no row for a post deleted during the import', async () => {
    stubFetch(url => {
      if (url.pathname.endsWith('/media')) {
        return json({
          data: [
            media('gone', 'FEED', '2026-12-02T10:00:00+0000'),
            media('p2', 'FEED', '2026-12-01T10:00:00+0000'),
          ],
        });
      }
      return url.pathname.includes('/gone/')
        ? graphError(100, { error_subcode: 33 })
        : json(insights({ reach: 9, likes: 1 }));
    });
    const { source, logs } = createSource();

    const rows = await fetchPosts(source);

    expect(rows.map(row => [row.media_id, row.reach])).toEqual([['p2', 9]]);
    const warnings = logs.filter(log => log.level === 'warn');
    expect(warnings).toHaveLength(1);
    expect(warnings[0].message).toContain('1 media in post_insights got no row');
  });

  it('fails on an error that is not about the metrics', async () => {
    stubFetch(url =>
      url.pathname.endsWith('/media')
        ? json({ data: [media('p1', 'FEED', '2026-12-02T10:00:00+0000')] })
        : graphError(190)
    );

    await expect(fetchPosts(createSource().source)).rejects.toMatchObject({ isWarning: true });
  });
});

describe('Instagram Insights error classification', () => {
  const { source } = createSource();
  const error = (code, extra = {}) => ({
    statusCode: 400,
    payload: { error: { code, type: 'OAuthException', ...extra } },
  });

  it.each([
    ['expired or revoked token', 190],
    ['account is not professional, or a permission is missing', 10],
    ['permission error', 200],
  ])('treats %s (code %i) as a credential problem', (_label, code) => {
    expect(source._isAuthError(error(code))).toBe(true);
    expect(source.isValidToRetry(error(code))).toBe(false);
  });

  // Meta types an invalid parameter as OAuthException too. It is a request to fix, so it
  // must fail the run, not skip the account with a warning.
  it('does not treat an invalid parameter (code 100) as a credential problem', () => {
    expect(source._isAuthError(error(100))).toBe(false);
    expect(source.isValidToRetry(error(100))).toBe(false);
  });

  it.each([
    ['Instagram rate limit', error(80002)],
    ['server error', { statusCode: 500 }],
    ['network error', {}],
    ['transient error', error(1, { is_transient: true })],
  ])('retries a %s and does not call it a credential problem', (_label, failure) => {
    expect(source.isValidToRetry(failure)).toBe(true);
    expect(source._isAuthError(failure)).toBe(false);
  });

  it('keeps the default 401 and 403 check', () => {
    expect(source._isAuthError({ statusCode: 401 })).toBe(true);
  });
});
