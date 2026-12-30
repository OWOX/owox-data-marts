// A manifest parameter cannot take the name of a destination storage's setting: the two share
// one context and the storage's value wins. The parser keeps its own list of those names, so
// this checks it against what every bundled storage declares, and fails the day a storage
// gains a setting the list does not know.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as path from 'node:path';
import { withBuildLock, buildBundle } from '../buildBundleOnce.js';
import { RESERVED_PARAMETER_NAMES } from '../../src/Core/Declarative/ManifestParser.js';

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

const bundledClasses = suffix =>
  Object.values(OWOX)
    .filter(module => module && typeof module === 'object')
    .flatMap(module => Object.entries(module))
    .filter(([name, value]) => typeof value === 'function' && name.endsWith(suffix));

test('every setting a bundled storage declares is a reserved parameter name', () => {
  const storages = bundledClasses('Storage');
  assert.ok(storages.length >= 5, `found only ${storages.length} storages in the bundle`);

  const missing = storages.flatMap(([storage, StorageClass]) =>
    Object.keys(StorageClass.parameters || {})
      .filter(name => !RESERVED_PARAMETER_NAMES.has(name))
      .map(name => `${storage}.${name}`)
  );
  assert.deepEqual(missing, []);
});

// The parser does not see the sources written by hand, and nothing refuses the name at run time:
// the source would silently get the setting of the Storage instead of its own value.
test('no bundled source declares a parameter with the name of a storage setting', () => {
  const settings = new Set(
    bundledClasses('Storage').flatMap(([, StorageClass]) =>
      Object.keys(StorageClass.parameters || {})
    )
  );
  assert.ok(settings.has('ProjectID'), 'found no storage settings in the bundle');

  // A connector with only a manifest has no class, and the parser checks its names at build time.
  const connectors = Object.keys(OWOX.Connectors).filter(
    name => OWOX.Connectors[name][`${name}Source`]
  );
  assert.ok(connectors.length >= 15, `found only ${connectors.length} sources in the bundle`);

  const taken = connectors.flatMap(name => {
    const context = new OWOX.Core.AbstractContext({
      source: { name, config: {} },
      storage: { name: 'TestStorage', config: {} },
    });
    // Sources declare their parameters in the constructor.
    const { parameters } = new OWOX.Connectors[name][`${name}Source`](context);
    // The engine adds the two retry settings to every source.
    const names = Object.keys(parameters).filter(
      parameter => !['MaxFetchRetries', 'InitialRetryDelay'].includes(parameter)
    );
    assert.ok(names.length > 0, `${name} declares no parameters of its own`);
    return names
      .filter(parameter => settings.has(parameter))
      .map(parameter => `${name}.${parameter}`);
  });
  assert.deepEqual(taken, []);
});
