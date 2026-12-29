// A source's configuration and its storage's settings share one context. The settings come from
// the Storage, so a key of the same name in a Data Mart's configuration must not replace them.
import { test, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as path from 'node:path';
import { withBuildLock, buildBundle } from '../buildBundleOnce.js';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, '..', '..');

let OWOX;

before(() => {
  withBuildLock(() => {
    buildBundle(pkgRoot);
    OWOX = require(path.join(pkgRoot, 'dist', 'index.cjs'));
  });
});

const valuesOf = (names, value) => Object.fromEntries(names.map(name => [name, { value }]));

const storageClass = name => OWOX.Storages[name][`${name}Storage`];

const createContext = (storageName, storageConfig, sourceConfig) =>
  new OWOX.Core.AbstractContext({
    source: { name: 'TestSource', config: sourceConfig },
    storage: { name: storageName, config: storageConfig },
  });

describe('settings of the Storage come before the source configuration', () => {
  for (const name of [
    'AwsAthena',
    'AwsRedshift',
    'Databricks',
    'DuckDB',
    'GoogleBigQuery',
    'Snowflake',
  ]) {
    test(`${name}: every setting the Storage has`, () => {
      const { parameters } = storageClass(name);
      const names = Object.keys(parameters);
      const context = createContext(
        name,
        valuesOf(names, 'from storage'),
        valuesOf(names, 'from source')
      );
      // As the storage constructor does; the AWS ones also need the AWS SDK.
      context.registerParameters(parameters, 'storage');

      const read = names.map(parameter => [parameter, context.getParameter(parameter)?.value]);
      assert.deepEqual(
        read,
        names.map(parameter => [parameter, 'from storage'])
      );
    });

    test(`${name}: a setting the Storage has no value for keeps its default`, () => {
      const { parameters } = storageClass(name);
      const names = Object.keys(parameters);
      const context = createContext(name, {}, valuesOf(names, 'from source'));
      context.registerParameters(parameters, 'storage');

      const read = names.map(parameter => [parameter, context.getParameter(parameter)?.value]);
      assert.deepEqual(
        read,
        names.map(parameter => [parameter, parameters[parameter].default])
      );
    });
  }

  test('the table that a run writes to never comes from the source configuration', () => {
    const context = createContext(
      'GoogleBigQuery',
      {},
      valuesOf(['DestinationTableNameOverride'], 'orders other_table')
    );
    const source = new OWOX.Core.AbstractSource(context);

    assert.equal(source.getDestinationName('orders', { destinationName: 'orders' }), 'orders');
  });

  test('Databricks connects to the workspace of the Storage', async () => {
    const connections = [];
    globalThis.databricks = {
      DBSQLClient: class {
        async connect(options) {
          connections.push(options);
        }
        async openSession() {
          return {};
        }
      },
    };
    try {
      const context = createContext(
        'Databricks',
        {
          DatabricksHost: { value: 'storage.example' },
          DatabricksHttpPath: { value: '/sql/storage' },
          DatabricksToken: { value: 'storage-token' },
          DatabricksCatalog: { value: 'main' },
          DatabricksSchema: { value: 'default' },
        },
        {
          DatabricksHost: { value: 'other.example' },
          DatabricksHttpPath: { value: '/sql/other' },
        }
      );
      context.log = () => {};

      const DatabricksStorage = storageClass('Databricks');
      await new DatabricksStorage(context, ['id']).createConnection();

      assert.deepEqual(connections, [
        { host: 'storage.example', path: '/sql/storage', token: 'storage-token' },
      ]);
    } finally {
      delete globalThis.databricks;
    }
  });
});
