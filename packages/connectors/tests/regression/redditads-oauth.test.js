// packages/connectors/tests/regression/redditads-oauth.test.js
//
// Reddit Ads signs in with OAuth: the Credential lives under AuthType.oauth2. These tests pin
// - the code exchange: Basic client auth, a descriptive User-Agent, the form body, and the
//   five secret values it returns;
// - a refused exchange: Reddit's own message in an OauthFlowException;
// - the signed-in user: read from /me, with a fallback when /me fails;
// - a run: the token refresh reads the AuthType.oauth2 values and the API gets the new token.
// - a refused refresh: the run fails with the reason from Reddit.
import { test, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as path from 'node:path';
import { withBuildLock, buildBundle } from '../buildBundleOnce.js';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, '..', '..');

const TOKEN_URL = 'https://www.reddit.com/api/v1/access_token';
const ME_URL = 'https://ads-api.reddit.com/api/v3/me';
const VARS = {
  ClientId: 'client-id',
  ClientSecret: 'client-secret',
  RedirectUri: 'https://app.example.com/oauth/reddit-ads/callback',
};

let OWOX;
let originalFetch;
let requests;

before(() => {
  withBuildLock(() => {
    buildBundle(pkgRoot);
    OWOX = require(path.join(pkgRoot, 'dist', 'index.cjs'));
  });
});

beforeEach(() => {
  originalFetch = global.fetch;
  requests = [];
});

afterEach(() => {
  global.fetch = originalFetch;
});

function makeSource({ withAccessToken = true, withAuthType = true } = {}) {
  const { Core, RedditAds } = OWOX;
  const ctx = new Core.AbstractContext({
    source: {
      name: 'RedditAds',
      config: {
        ...(withAuthType && {
          AuthType: {
            value: 'oauth2',
            items: {
              ClientId: { value: VARS.ClientId },
              ClientSecret: { value: VARS.ClientSecret },
              RedirectUri: { value: VARS.RedirectUri },
              RefreshToken: { value: 'refresh-token' },
              ...(withAccessToken && { AccessToken: { value: 'old-access-token' } }),
            },
          },
        }),
        UserAgent: { value: 'web:test:1.0' },
        AccountIDs: { value: 'a2_account' },
        Fields: { value: ['ad-account-user id'] },
      },
    },
    storage: { name: 'GoogleBigQueryStorage', config: {} },
    runConfig: null,
    env: { datamartId: 'dm', runId: 'run' },
  });
  return { ctx, source: new RedditAds.RedditAdsSource(ctx) };
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** Records each request with its headers and form body, and answers with route(url). */
function stubFetch(route) {
  global.fetch = async (url, options = {}) => {
    const href = String(url);
    const body = typeof options.body === 'string' ? options.body : '';
    requests.push({
      url: href,
      headers: options.headers ?? {},
      body: Object.fromEntries(new URLSearchParams(body)),
    });
    return route(href);
  };
}

const basic = `Basic ${Buffer.from(`${VARS.ClientId}:${VARS.ClientSecret}`).toString('base64')}`;

test('the exchange sends Basic auth, a User-Agent and the code, and returns the five secrets', async () => {
  const { source } = makeSource();
  stubFetch(url =>
    url === TOKEN_URL
      ? jsonResponse({ access_token: 'access', refresh_token: 'refresh', expires_in: 86400 })
      : jsonResponse({
          data: { reddit_user_id: 't2_abc', reddit_username: 'ads_user', email: 'ads@example.com' },
        })
  );

  const result = await source.exchangeOauthCredentials({ code: 'auth-code' }, VARS);

  assert.equal(requests.length, 2);
  const [request, me] = requests;
  assert.equal(me.url, ME_URL);
  assert.equal(me.headers.Authorization, 'Bearer access');
  assert.equal(me.headers['User-Agent'], 'web:owox-data-marts:1.0');
  assert.equal(request.url, TOKEN_URL);
  assert.equal(request.headers['Content-Type'], 'application/x-www-form-urlencoded');
  assert.equal(request.headers.Authorization, basic);
  assert.equal(request.headers['User-Agent'], 'web:owox-data-marts:1.0');
  assert.equal(source.parameters.UserAgent.default, request.headers['User-Agent']);
  assert.deepEqual(request.body, {
    grant_type: 'authorization_code',
    code: 'auth-code',
    redirect_uri: VARS.RedirectUri,
  });
  assert.deepEqual(result.secret, {
    refresh_token: 'refresh',
    access_token: 'access',
    client_id: VARS.ClientId,
    client_secret: VARS.ClientSecret,
    redirect_uri: VARS.RedirectUri,
  });
  assert.deepEqual(result.user, { id: 't2_abc', name: 'ads_user', email: 'ads@example.com' });
});

test('an exchange answer without a refresh token throws OauthFlowException with Reddit message', async () => {
  const { source } = makeSource();
  const answer = { error: 'invalid_grant', error_description: 'The code has expired' };
  stubFetch(() => jsonResponse(answer, 400));

  await assert.rejects(source.exchangeOauthCredentials({ code: 'auth-code' }, VARS), error => {
    assert.equal(error.name, 'OauthFlowException');
    assert.equal(error.message, 'The code has expired');
    assert.deepEqual(error.payload, answer);
    return true;
  });
});

test('a run refreshes the token with the AuthType.oauth2 values and sends it as Bearer', async () => {
  const { ctx, source } = makeSource();
  stubFetch(url =>
    url === TOKEN_URL
      ? jsonResponse({ access_token: 'new-access-token' })
      : jsonResponse({ data: { id: 'user-1' } })
  );

  const rows = await source.fetchData({
    nodeName: 'ad-account-user',
    accountId: 'a2_account',
    fields: ['id'],
  });

  assert.deepEqual(rows, [{ id: 'user-1' }]);
  const [refresh, api] = requests;
  assert.equal(refresh.url, TOKEN_URL);
  assert.equal(refresh.headers.Authorization, basic);
  assert.deepEqual(refresh.body, {
    grant_type: 'refresh_token',
    redirect_uri: VARS.RedirectUri,
    refresh_token: 'refresh-token',
  });
  assert.equal(api.url, 'https://ads-api.reddit.com/api/v3/me');
  assert.equal(api.headers.Authorization, 'Bearer new-access-token');
  assert.equal(ctx.getParameter('AuthType').items.AccessToken.value, 'new-access-token');
});

test('a run without a stored AccessToken item still sends the refreshed token as Bearer', async () => {
  const { ctx, source } = makeSource({ withAccessToken: false });
  stubFetch(url =>
    url === TOKEN_URL
      ? jsonResponse({ access_token: 'new-access-token' })
      : jsonResponse({ data: { id: 'user-1' } })
  );

  await source.fetchData({ nodeName: 'ad-account-user', accountId: 'a2_account', fields: ['id'] });

  const [, api] = requests;
  assert.equal(api.headers.Authorization, 'Bearer new-access-token');
  assert.equal(ctx.getParameter('AuthType').items.AccessToken.value, 'new-access-token');
});

test('a failed /me call keeps the fallback user and the exchange still succeeds', async () => {
  const { source } = makeSource();
  stubFetch(url =>
    url === TOKEN_URL
      ? jsonResponse({ access_token: 'access', refresh_token: 'refresh' })
      : jsonResponse({ message: 'Forbidden' }, 403)
  );

  const result = await source.exchangeOauthCredentials({ code: 'auth-code' }, VARS);

  assert.deepEqual(result.user, { id: 'unknown', name: 'Reddit Ads User' });
  assert.equal(result.secret.refresh_token, 'refresh');
});

test('a refused exchange without error text names the Reddit message instead of the error code', async () => {
  const { source } = makeSource();
  stubFetch(() => jsonResponse({ message: 'Unauthorized', error: 401 }, 401));

  await assert.rejects(
    source.exchangeOauthCredentials({ code: 'auth-code' }, VARS),
    error => error.name === 'OauthFlowException' && error.message === 'Unauthorized'
  );
});

test('a configuration without Reddit keys fails validation with a message to select a Credential', () => {
  const { ctx } = makeSource({ withAuthType: false });

  assert.throws(() => ctx.validate(), {
    message: 'Reddit Ads keys are missing. Select a Credential in the connector configuration.',
  });
});

test('a refused token refresh fails the run with the Reddit reason and calls no API', async () => {
  const { source } = makeSource();
  stubFetch(url =>
    url === TOKEN_URL ? jsonResponse({ error: 'invalid_grant' }, 400) : jsonResponse({})
  );

  await assert.rejects(
    source.fetchData({ nodeName: 'ad-account-user', accountId: 'a2_account', fields: ['id'] }),
    {
      message:
        'Reddit Ads did not refresh the access token (invalid_grant). Reconnect the Credential.',
    }
  );
  assert.equal(requests.filter(r => r.url === ME_URL).length, 0);
});

test('a refused refresh after a 401 fails the run with the Reddit reason', async () => {
  const { source } = makeSource();
  source._delay = () => Promise.resolve();
  let tokenCalls = 0;
  stubFetch(url => {
    if (url !== TOKEN_URL) return jsonResponse({}, 401);
    tokenCalls++;
    return tokenCalls === 1
      ? jsonResponse({ access_token: 'token-1' })
      : jsonResponse({ message: 'Unauthorized', error: 401 }, 401);
  });

  await assert.rejects(
    source.fetchData({ nodeName: 'ad-account-user', accountId: 'a2_account', fields: ['id'] }),
    {
      message:
        'Reddit Ads did not refresh the access token (Unauthorized). Reconnect the Credential.',
    }
  );
  assert.equal(tokenCalls, 2);
});

test('a 401 refreshes the token once and the same request retries with the new token', async () => {
  const { source } = makeSource();
  source._delay = () => Promise.resolve();
  let tokenCalls = 0;
  stubFetch(url => {
    if (url === TOKEN_URL) {
      tokenCalls++;
      return jsonResponse({ access_token: `token-${tokenCalls}` });
    }
    // The retry helper repeats a 401 itself, so the old token fails until the refresh
    return tokenCalls < 2 ? jsonResponse({}, 401) : jsonResponse({ data: { id: 'user-1' } });
  });

  const rows = await source.fetchData({
    nodeName: 'ad-account-user',
    accountId: 'a2_account',
    fields: ['id'],
  });

  assert.deepEqual(rows, [{ id: 'user-1' }]);
  const tokenRequests = requests.filter(r => r.url === TOKEN_URL);
  assert.equal(tokenRequests.length, 2);
  assert.equal(tokenRequests[1].headers.Authorization, basic);
  assert.deepEqual(tokenRequests[1].body, {
    grant_type: 'refresh_token',
    redirect_uri: VARS.RedirectUri,
    refresh_token: 'refresh-token',
  });
  const apiRequests = requests.filter(r => r.url === ME_URL);
  assert.equal(apiRequests.at(-1).headers.Authorization, 'Bearer token-2');
});

test('an API that always answers 401 fails the run after one extra refresh', async () => {
  const { source } = makeSource();
  source._delay = () => Promise.resolve();
  stubFetch(url =>
    url === TOKEN_URL ? jsonResponse({ access_token: 'new' }) : jsonResponse({}, 401)
  );

  await assert.rejects(
    source.fetchData({ nodeName: 'ad-account-user', accountId: 'a2_account', fields: ['id'] }),
    error => error.statusCode === 401
  );
  assert.equal(requests.filter(r => r.url === TOKEN_URL).length, 2);
});
