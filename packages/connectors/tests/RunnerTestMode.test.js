import test, { after } from 'node:test';
import http from 'node:http';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { buildBundle, withBuildLockAsync } from './buildBundleOnce.js';

const require = createRequire(import.meta.url);

const spawnRunner = ({ manifest, sourceConfig = {}, env = {}, noStorage = false }) => {
  const runnerPath = require.resolve('@owox/connectors/runner');
  const childEnv = {
    ...process.env,
    OW_DATAMART_ID: 'test',
    OW_RUN_ID: 'test',
    OW_TEST: '1',
    OW_TEST_MAX_ROWS: '5',
    OW_TEST_MAX_PAGES: '1',
    OW_MANIFEST: JSON.stringify(manifest),
    OW_CONFIG: JSON.stringify({
      source: { name: 'Smoke', config: sourceConfig },
      ...(noStorage ? {} : { storage: { name: 'NoSuch', config: {} } }),
    }),
    OW_RUN_CONFIG: JSON.stringify({ type: 'INCREMENTAL', data: [], state: {} }),
    ...env,
  };
  return new Promise(resolve => {
    const child = spawn('node', ['--no-deprecation', runnerPath], {
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let buf = '';
    child.stdout.on('data', d => (buf += d.toString()));
    child.stderr.on('data', d => (buf += d.toString()));
    child.on('close', () => resolve(buf));
    setTimeout(() => {
      child.kill('SIGKILL');
      resolve(buf);
    }, 15000);
  });
};

// Under the build lock: a sibling test file's rebuild deletes dist/ before it writes it again.
const runRunner = options =>
  withBuildLockAsync(() => {
    if (!existsSync(new URL('../dist/connector-runner.cjs', import.meta.url))) {
      buildBundle(fileURLToPath(new URL('..', import.meta.url)));
    }
    return spawnRunner(options);
  });

const smokeManifest = (extra = {}) => ({
  version: '1.0',
  name: 'Smoke',
  baseUrl: 'https://127.0.0.1',
  parameters: {},
  nodes: {
    items: {
      request: { method: 'GET', path: '/x' },
      recordSelector: { recordPath: ['data'] },
      fields: { a: { type: 'string' } },
    },
  },
  ...extra,
});

test('runner OW_TEST mode skips real-storage resolution (uses TestStorage)', async () => {
  const out = await runRunner({ manifest: smokeManifest() });
  assert.ok(!/Storage class .* not found/.test(out), `unexpected storage error:\n${out}`);
});

test('OW_KEY_PARAMETERS is passed to DeclarativeSource', async () => {
  const manifest = smokeManifest({
    parameters: { ApiKey: { requiredType: 'string' } },
    accounts: { from: '{{ parameters.ApiKey }}' },
  });
  const sourceConfig = { ApiKey: { value: 'sk_live_4f2b9a' } };

  const restricted = await runRunner({
    manifest,
    sourceConfig,
    env: { OW_KEY_PARAMETERS: '["ApiKey"]' },
  });
  assert.match(restricted, /Key parameter \\?"ApiKey\\?" cannot be used in accounts\.from/);
  assert.doesNotMatch(restricted, /sk_live_4f2b9a/);

  const unrestricted = await runRunner({ manifest, sourceConfig });
  assert.doesNotMatch(unrestricted, /Key parameter/);
});

test('fails the run when OW_KEY_PARAMETERS is not a JSON array of names', async () => {
  for (const value of ['', 'ApiKey', '{"ApiKey":true}', '[1]']) {
    const out = await runRunner({
      manifest: smokeManifest(),
      env: { OW_KEY_PARAMETERS: value },
    });
    assert.match(out, /OW_KEY_PARAMETERS must be a JSON array of parameter names/, value);
  }
});

const optionsManifest = () => ({
  version: '1.0',
  name: 'Picker',
  baseUrl: 'http://127.0.0.1',
  parameters: {
    ApiKey: { requiredType: 'string' },
    AccountId: {
      requiredType: 'string',
      optionsFrom: {
        request: { method: 'GET', path: '/accounts' },
        recordSelector: { recordPath: ['data'] },
        value: '{{ record.id }}',
        label: '{{ record.name }}',
      },
    },
  },
  nodes: {
    items: {
      request: { method: 'GET', path: '/x' },
      recordSelector: { recordPath: ['data'] },
      fields: { a: { type: 'string' } },
    },
  },
});

const servers = [];
const serveAccounts = async data => {
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ data }));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  servers.push(server);
  return `http://127.0.0.1:${server.address().port}`;
};
after(() => servers.forEach(server => server.close()));

// The helper merges stderr; the requester also emits TRACE lines.
const eventsOf = out =>
  out
    .split('\n')
    .filter(line => line.startsWith('{"type"'))
    .map(line => JSON.parse(line))
    .filter(event => event.type === 'FIELD_OPTIONS');

const runOptions = async ({ data, env = {}, manifest = optionsManifest(), storage = false }) => {
  manifest.baseUrl = await serveAccounts(data);
  const out = await runRunner({
    manifest,
    sourceConfig: { ApiKey: { value: 'sk_live_4f2b9a' } },
    env: { OW_ALLOW_LOCAL_EGRESS: '1', OW_FIELD_OPTIONS: 'AccountId', ...env },
    ...(storage ? {} : { noStorage: true }),
  });
  return out;
};

test('OW_FIELD_OPTIONS emits one FIELD_OPTIONS event without a storage or a run', async () => {
  const out = await runOptions({
    data: [
      { id: 'a1', name: 'First' },
      { id: 'a2', name: 'Second' },
    ],
  });
  const lines = eventsOf(out);
  assert.equal(lines.length, 1, out);
  assert.equal(lines[0].type, 'FIELD_OPTIONS');
  assert.deepEqual(lines[0].options, [
    { value: 'a1', label: 'First' },
    { value: 'a2', label: 'Second' },
  ]);
  assert.equal(lines[0].truncated, false);
  assert.equal(lines[0].dropped, 0);
});

test('OW_FIELD_OPTIONS drops a value that masking changes and keeps a masked label', async () => {
  const out = await runOptions({
    data: [
      { id: 'ok', name: 'Plain' },
      { id: 'acct_sk_live_4f2b9a_eu', name: 'Masked value' },
      { id: 'b2', name: 'Name sk_live_4f2b9a' },
    ],
    env: { OW_KEY_PARAMETERS: '["ApiKey"]' },
  });
  const event = eventsOf(out)[0];
  assert.equal(event.dropped, 1);
  assert.deepEqual(event.options, [
    { value: 'ok', label: 'Plain' },
    { value: 'b2', label: 'Name ***' },
  ]);
  assert.doesNotMatch(out, /sk_live_4f2b9a/);
});

test('OW_FIELD_OPTIONS writes the failure envelope for a parameter without a list', async () => {
  const out = await runOptions({ data: [], env: { OW_FIELD_OPTIONS: 'ApiKey' } });
  assert.match(out, /does not list its values/);
  assert.doesNotMatch(out, /FIELD_OPTIONS/);
});

test('OW_FIELD_OPTIONS is refused without OW_MANIFEST', async () => {
  const out = await runRunner({
    manifest: optionsManifest(),
    env: { OW_MANIFEST: '', OW_FIELD_OPTIONS: 'AccountId' },
  });
  assert.match(out, /OW_FIELD_OPTIONS needs OW_MANIFEST/);
});
