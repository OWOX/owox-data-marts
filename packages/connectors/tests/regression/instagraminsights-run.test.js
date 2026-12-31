// packages/connectors/tests/regression/instagraminsights-run.test.js
//
// Runs Instagram Insights through the engine from the built bundle, with Meta's answers
// stubbed. The unit tests import the source as an ES module and supply its globals by hand;
// only the bundle shows that the source finds the retry rules, DateUtils and its fields
// schema in the bundle's scope, and that the engine accepts its rows and unique keys. It pins
// - account insights: one row per day of the window, and the cursor at the last day;
// - a media node: one list request for the window, one row per media of its product type;
// - the catalog node: one row per account.
import { test, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as path from 'node:path';
import { withBuildLock, buildBundle } from '../buildBundleOnce.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, '..', '..');
const DAY_MS = 24 * 60 * 60 * 1000;
const today = new Date().toISOString().slice(0, 10);
const yesterday = new Date(Date.now() - DAY_MS).toISOString().slice(0, 10);

let runFixture;
let originalFetch;
let paths;

before(async () => {
  withBuildLock(() => buildBundle(pkgRoot));
  // The runner loads the bundle when it is imported, so it is imported after the build.
  ({ runFixture } = await import('../fixture-runner.js'));
});

beforeEach(() => {
  originalFetch = global.fetch;
  paths = [];
});

afterEach(() => {
  global.fetch = originalFetch;
});

const json = body =>
  new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });

function stubFetch(responder) {
  global.fetch = async url => {
    const parsed = new URL(String(url));
    paths.push(parsed.pathname);
    return responder(parsed);
  };
}

// An incremental run whose cursor is today reads yesterday and today with a lookback of one day.
function run(node, fields) {
  return runFixture({
    definitionRun: { connector: { source: { name: 'InstagramInsights', node, fields } } },
    sourceCredentials: {
      AuthType: { value: 'oauth2', items: { AccessToken: { value: 'fake-token' } } },
      AccountIDs: '111, 222',
      ReimportLookbackWindow: 1,
      MaxFetchRetries: 1,
    },
    runState: { lastRequestedDate: today },
  });
}

test('account insights: one row per account and day, and the cursor reaches today', async () => {
  stubFetch(url =>
    url.searchParams.get('breakdown')
      ? json({
          data: [
            {
              name: 'follows_and_unfollows',
              total_value: {
                breakdowns: [{ results: [{ dimension_values: ['FOLLOWER'], value: 3 }] }],
              },
            },
          ],
        })
      : json({ data: [{ name: 'reach', total_value: { value: 10 } }] })
  );

  const result = await run('account_insights', ['date', 'account_id', 'reach', 'follows']);

  assert.equal(result.runError, null);
  assert.equal(result.finalControlAction, 'completed');
  assert.equal(result.totalRecords, 4);
  assert.equal(result.lastState.lastRequestedDate, today);
  // Two accounts, two days, a plain request and a breakdown request for each.
  assert.equal(paths.length, 8);
});

test('post insights: one list request per account for the window, one row per feed post', async () => {
  stubFetch(url => {
    if (url.pathname.endsWith('/media')) {
      assert.equal(
        url.searchParams.get('since'),
        String(Date.parse(`${yesterday}T00:00:00Z`) / 1000)
      );
      return json({
        data: [
          { id: 'p1', media_product_type: 'FEED', timestamp: `${today}T00:00:01+0000` },
          { id: 'r1', media_product_type: 'REELS', timestamp: `${today}T00:00:02+0000` },
        ],
      });
    }
    return json({ data: [{ name: 'reach', period: 'lifetime', values: [{ value: 5 }] }] });
  });

  const result = await run('post_insights', ['timestamp', 'reach', 'fetched_at']);

  assert.equal(result.runError, null);
  assert.equal(result.finalControlAction, 'completed');
  assert.equal(result.totalRecords, 2);
  assert.deepEqual(paths, [
    '/v27.0/111/media',
    '/v27.0/p1/insights',
    '/v27.0/222/media',
    '/v27.0/p1/insights',
  ]);
  assert.equal(result.lastState.lastRequestedDate, today);
});

test('account: one row per account', async () => {
  stubFetch(url => json({ id: url.pathname.split('/').pop(), username: 'owox' }));

  const result = await run('account', ['id', 'username']);

  assert.equal(result.runError, null);
  assert.equal(result.finalControlAction, 'completed');
  assert.equal(result.totalRecords, 2);
  assert.deepEqual(paths, ['/v27.0/111', '/v27.0/222']);
});
