// packages/connectors/tests/regression/criteoads-statistics-breakdown-keys.test.js
//
// A Criteo statistics report requested with a breakdown dimension (Device, Os,
// Channel, Category, Coupon, MarketingObjective) returns one row per ad, day
// AND breakdown value. The node's static uniqueKeys stop at the ad and the day,
// so those rows shared one merge key: storage buffers rows in a map keyed by
// the unique key and MERGEs on it, and each next breakdown row overwrote the
// previous one. The table kept one arbitrary breakdown value per ad and day --
// about a third of the clicks, displays and cost on a Device report -- and the
// run still reported success.
//
// Loads the built bundle: CriteoAdsSource reads bundle-time globals.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as path from 'node:path';
import { withBuildLock, buildBundle } from '../buildBundleOnce.js';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, '..', '..');

const STATIC_KEYS = ['CampaignId', 'AdvertiserId', 'AdsetId', 'AdId', 'Day'];
const METRICS = ['Clicks', 'Displays', 'AdvertiserCost'];

let OWOX;

before(() => {
  withBuildLock(() => {
    buildBundle(pkgRoot);
    OWOX = require(path.join(pkgRoot, 'dist', 'index.cjs'));
  });
});

function makeSource(fieldsValue) {
  const { Core, CriteoAds } = OWOX;
  const context = new Core.AbstractContext({
    source: {
      name: 'CriteoAds',
      config: {
        AdvertiserIDs: { value: '1' },
        ClientId: { value: 'client-id' },
        ClientSecret: { value: 'client-secret' },
        Fields: { value: fieldsValue },
      },
    },
    storage: { name: 'GoogleBigQueryStorage', config: {} },
    runConfig: null,
    env: { datamartId: 'dm', runId: 'run' },
  });
  context.log = () => {};
  return { context, source: new CriteoAds.CriteoAdsSource(context) };
}

function statisticsFields(fields) {
  return fields.map(field => `statistics ${field}`).join(', ');
}

function deviceRow(device, displays) {
  return {
    CampaignId: 'c-1',
    AdvertiserId: '1',
    AdsetId: 's-1',
    AdId: 'a-1',
    Day: '2026-11-01',
    Device: device,
    Clicks: '1',
    Displays: String(displays),
    AdvertiserCost: '1.5',
  };
}

// The buffer GoogleBigQueryStorage fills before a MERGE: one entry per unique key.
function bufferRows(uniqueKeys, rows) {
  const { Storages } = OWOX;
  const storage = Object.create(Storages.GoogleBigQuery.GoogleBigQueryStorage.prototype);
  storage.uniqueKeyColumns = uniqueKeys;
  storage.updatedRecordsBuffer = {};
  for (const row of rows) storage.addRecordToBuffer(row);
  return Object.values(storage.updatedRecordsBuffer);
}

test('statistics without a breakdown dimension keeps the static unique keys', () => {
  const { source } = makeSource(statisticsFields([...STATIC_KEYS, ...METRICS]));

  assert.deepEqual(source.getUniqueKeysForNode('statistics'), STATIC_KEYS);
});

test('a source built without a field selection keeps the static unique keys', () => {
  const { source } = makeSource('');

  assert.deepEqual(source.getUniqueKeysForNode('statistics'), STATIC_KEYS);
});

test('a selected breakdown dimension joins the statistics unique keys', () => {
  const { source } = makeSource(statisticsFields([...STATIC_KEYS, ...METRICS, 'Device', 'Os']));

  assert.deepEqual(source.getUniqueKeysForNode('statistics'), [...STATIC_KEYS, 'Device', 'Os']);
});

test('a breakdown is keyed by its ID when selected, otherwise by its label', () => {
  const withId = makeSource(statisticsFields([...STATIC_KEYS, 'Category', 'CategoryId'])).source;
  const labelOnly = makeSource(statisticsFields([...STATIC_KEYS, 'Category'])).source;

  // A renamed category must update its rows on re-import, not add a second set.
  assert.deepEqual(withId.getUniqueKeysForNode('statistics'), [...STATIC_KEYS, 'CategoryId']);
  assert.deepEqual(labelOnly.getUniqueKeysForNode('statistics'), [...STATIC_KEYS, 'Category']);
});

test('labels of the entities already in the key never join it', () => {
  const { source } = makeSource(
    statisticsFields([...STATIC_KEYS, 'Campaign', 'Advertiser', 'Adset', 'Ad', 'Currency'])
  );

  assert.deepEqual(source.getUniqueKeysForNode('statistics'), STATIC_KEYS);
});

test('the other nodes keep their static unique keys', () => {
  const { source } = makeSource(statisticsFields([...STATIC_KEYS, 'Device']));

  assert.deepEqual(source.getUniqueKeysForNode('placements'), [
    'advertiserId',
    'adsetId',
    'day',
    'environment',
    'placement',
  ]);
  assert.deepEqual(source.getUniqueKeysForNode('transactions'), ['advertiserId', 'transactionId']);
});

test('the keys survive the engine re-pointing Fields at another node', () => {
  const { context, source } = makeSource(
    `${statisticsFields([...STATIC_KEYS, 'Device'])}, placements advertiserId, placements clicks`
  );

  // AbstractConnector._wireSelectedFields rewrites the shared Fields parameter to
  // the node about to be written, and asks for the next node's keys before
  // re-pointing it back.
  context.getParameter('Fields').value = 'placements advertiserId, placements clicks';

  assert.deepEqual(source.getUniqueKeysForNode('statistics'), [...STATIC_KEYS, 'Device']);
});

test('the engine hands the breakdown keys to storage, so every device row is kept', () => {
  const { Core } = OWOX;
  const fields = [...STATIC_KEYS, ...METRICS, 'Device'];
  const { context, source } = makeSource(statisticsFields(fields));
  const connector = new Core.AbstractConnector(context, source, class {});

  const uniqueKeys = connector.getUniqueKeysForNode('statistics', source.fieldsSchema.statistics);
  const rows = source.parseApiResponse({
    apiResponse: {
      Rows: [deviceRow('Desktop', 100), deviceRow('Smartphone', 80), deviceRow('Tablet', 2)],
    },
    date: '2026-11-01',
    fields,
    nodeName: 'statistics',
  });
  const stored = bufferRows(uniqueKeys, rows);

  assert.deepEqual(stored.map(row => row.Device).sort(), ['Desktop', 'Smartphone', 'Tablet']);
  assert.equal(
    stored.reduce((total, row) => total + Number(row.Displays), 0),
    182
  );
});

test('a missing breakdown value is stored as an empty string, never as NULL', () => {
  const fields = [...STATIC_KEYS, ...METRICS, 'Device', 'CouponId'];
  const { source } = makeSource(statisticsFields(fields));

  // NULL never equals NULL in a MERGE condition, so a NULL key would insert the
  // same row again on every re-import.
  const [row] = source.parseApiResponse({
    apiResponse: [{ ...deviceRow(null, 5) }],
    date: '2026-11-01',
    fields,
    nodeName: 'statistics',
  });

  assert.equal(row.Device, '');
  assert.equal(row.CouponId, '');
  assert.equal(row.AdId, 'a-1');
});
