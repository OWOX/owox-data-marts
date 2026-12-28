import assert from 'node:assert';
import { describe, it, beforeEach, afterEach } from 'node:test';
import { DeclarativeSource } from '../../src/Core/Declarative/DeclarativeSource.js';
import { ManifestParser } from '../../src/Core/Declarative/ManifestParser.js';
import { AbstractContext } from '../../src/Core/AbstractContext.js';

const okResponse = body => ({
  ok: true,
  status: 200,
  headers: { get: () => null },
  async json() {
    return body;
  },
});

const failResponse = status => ({
  ok: false,
  status,
  statusText: 'Refused',
  headers: { get: () => null },
  async json() {
    return {};
  },
});

const optionsBlock = (over = {}) => ({
  request: { method: 'GET', path: '/accounts' },
  recordSelector: { recordPath: ['data'] },
  value: '{{ record.id }}',
  label: '{{ record.name }}',
  ...over,
});

const manifestWith = ({ block = optionsBlock(), param = {}, accounts, authentication } = {}) =>
  JSON.stringify({
    version: '1.0',
    name: 'Picker',
    baseUrl: 'https://api.example.com',
    ...(authentication ? { allowedHosts: ['oauth.example.com'] } : {}),
    authentication: authentication ?? {
      type: 'apiKey',
      inject: { into: 'header', name: 'X-Key', format: '{{ parameters.ApiKey }}' },
    },
    ...(accounts ? { accounts } : {}),
    parameters: {
      ApiKey: { requiredType: 'string' },
      AccountId: { requiredType: 'string', optionsFrom: block, ...param },
    },
    nodes: {
      items: {
        uniqueKeys: ['id'],
        fields: { id: { dataPath: 'id', type: 'string' } },
        request: { method: 'GET', path: '/items' },
        recordSelector: { recordPath: ['data'] },
      },
    },
  });

const makeSource = (manifest, config = { ApiKey: { value: 'KEY' } }, extra = {}) => {
  const context = new AbstractContext({
    source: { name: 'Picker', config },
    storage: { name: 'MockStorage', config: {} },
    runConfig: { type: 'INCREMENTAL', data: [], state: {} },
    env: { datamartId: 'dm', runId: 'run' },
    ...extra,
  });
  return new DeclarativeSource(context, new ManifestParser().parse(manifest));
};

const rows = (count, from = 1) =>
  Array.from({ length: count }, (_, i) => ({ id: String(from + i), name: `Name ${from + i}` }));

describe('DeclarativeSource.fetchFieldOptions', () => {
  let originalFetch;
  let urls;
  let headers;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    urls = [];
    headers = [];
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  const respondWith = handler => {
    globalThis.fetch = async (url, options) => {
      urls.push(String(url));
      headers.push(options?.headers ?? {});
      return handler(String(url), options);
    };
  };

  it('lists value and label from a JSON list', async () => {
    respondWith(() => okResponse({ data: rows(2) }));
    const result = await makeSource(manifestWith()).fetchFieldOptions('AccountId');
    assert.deepStrictEqual(result, {
      options: [
        { value: '1', label: 'Name 1' },
        { value: '2', label: 'Name 2' },
      ],
      truncated: false,
      dropped: 0,
    });
  });

  it('uses the default of a parameter whose value is empty, as a run does', async () => {
    const manifest = JSON.parse(
      manifestWith({
        block: optionsBlock({ request: { method: 'GET', path: '/{{ parameters.Version }}/me' } }),
      })
    );
    manifest.parameters.Version = { requiredType: 'string', default: 'v2' };
    respondWith(() => okResponse({ data: rows(1) }));
    await makeSource(JSON.stringify(manifest), {
      ApiKey: { value: 'KEY' },
      Version: { value: '' },
    }).fetchFieldOptions('AccountId');
    assert.deepStrictEqual(urls, ['https://api.example.com/v2/me']);
  });

  it('follows cursor pagination', async () => {
    respondWith(url =>
      okResponse(
        url.includes('after=p2') ? { data: rows(1, 3) } : { data: rows(2), paging: { next: 'p2' } }
      )
    );
    const block = optionsBlock({
      pagination: { type: 'cursor', cursorPath: ['paging', 'next'], cursorParam: 'after' },
    });
    const result = await makeSource(manifestWith({ block })).fetchFieldOptions('AccountId');
    assert.deepStrictEqual(
      result.options.map(o => o.value),
      ['1', '2', '3']
    );
    assert.strictEqual(result.truncated, false);
  });

  it('keeps exactly 2000 options without truncation', async () => {
    respondWith(() => okResponse({ data: rows(2000) }));
    const result = await makeSource(manifestWith()).fetchFieldOptions('AccountId');
    assert.strictEqual(result.options.length, 2000);
    assert.strictEqual(result.truncated, false);
  });

  it('returns the first 2000 of 2001 options and marks them truncated', async () => {
    respondWith(() => okResponse({ data: rows(2001) }));
    const result = await makeSource(manifestWith()).fetchFieldOptions('AccountId');
    assert.strictEqual(result.options.length, 2000);
    assert.strictEqual(result.options[1999].value, '2000');
    assert.strictEqual(result.truncated, true);
  });

  it('stops reading pages once 2001 options exist', async () => {
    respondWith(url => {
      const page = Number(new URL(url).searchParams.get('after') ?? 0);
      return okResponse({ data: rows(100, page * 100 + 1), paging: { next: String(page + 1) } });
    });
    const block = optionsBlock({
      pagination: { type: 'cursor', cursorPath: ['paging', 'next'], cursorParam: 'after' },
    });
    const result = await makeSource(manifestWith({ block })).fetchFieldOptions('AccountId');
    assert.ok(urls.length <= 21, `read ${urls.length} pages`);
    assert.strictEqual(result.options.length, 2000);
    assert.strictEqual(result.truncated, true);
  });

  it('reads no later parent after the stop inside a substream child list', async () => {
    respondWith(url => {
      if (url.endsWith('/parents'))
        return okResponse({ data: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] });
      const parent = url.split('/')[4];
      return okResponse({
        data: Array.from({ length: parent === 'a' ? 1500 : 1000 }, (_, i) => ({
          id: `${parent}${i}`,
          name: 'n',
        })),
      });
    });
    const block = optionsBlock({
      request: { method: 'GET', path: '/parents/{{ stream_slice.pid }}/children' },
      partitionRouter: {
        type: 'substream',
        partitionField: 'pid',
        parent: { request: { method: 'GET', path: '/parents' }, key: 'id', recordPath: ['data'] },
      },
    });
    const result = await makeSource(manifestWith({ block })).fetchFieldOptions('AccountId');
    assert.strictEqual(result.options.length, 2000);
    assert.strictEqual(result.truncated, true);
    assert.ok(urls.some(u => u.includes('/parents/b/')));
    assert.ok(!urls.some(u => u.includes('/parents/c/')));
  });

  it('marks the list truncated when the page limit stops the read', async () => {
    let page = 0;
    respondWith(() =>
      okResponse({ data: [{ id: String(++page), name: 'n' }], paging: { next: `c${page}` } })
    );
    const block = optionsBlock({
      pagination: { type: 'cursor', cursorPath: ['paging', 'next'], cursorParam: 'after' },
    });
    const result = await makeSource(manifestWith({ block })).fetchFieldOptions('AccountId');
    assert.strictEqual(urls.length, 100);
    assert.strictEqual(result.options.length, 100);
    assert.strictEqual(result.truncated, true);
  });

  it('marks the list truncated when the slice limit stops the read', async () => {
    respondWith(url =>
      okResponse({ data: [{ id: new URL(url).searchParams.get('parent'), name: 'n' }] })
    );
    const block = optionsBlock({
      request: {
        method: 'GET',
        path: '/children',
        queryParameters: { parent: '{{ stream_slice.p }}' },
      },
      partitionRouter: {
        type: 'list',
        partitionField: 'p',
        values: Array.from({ length: 101 }, (_, i) => `s${i}`),
      },
    });
    const result = await makeSource(manifestWith({ block })).fetchFieldOptions('AccountId');
    assert.strictEqual(urls.length, 100);
    assert.strictEqual(result.options.length, 100);
    assert.strictEqual(result.truncated, true);
  });

  it('does not mark 100 slices as truncated', async () => {
    respondWith(url =>
      okResponse({ data: [{ id: new URL(url).searchParams.get('parent'), name: 'n' }] })
    );
    const block = optionsBlock({
      request: {
        method: 'GET',
        path: '/children',
        queryParameters: { parent: '{{ stream_slice.p }}' },
      },
      partitionRouter: {
        type: 'list',
        partitionField: 'p',
        values: Array.from({ length: 100 }, (_, i) => `s${i}`),
      },
    });
    const result = await makeSource(manifestWith({ block })).fetchFieldOptions('AccountId');
    assert.strictEqual(result.options.length, 100);
    assert.strictEqual(result.truncated, false);
  });

  it('counts only kept options toward the cap', async () => {
    respondWith(() =>
      okResponse({ data: [...rows(3000).map(r => ({ ...r, hidden: true })), ...rows(5, 5000)] })
    );
    const block = optionsBlock({
      recordFilter: { path: ['hidden'], operator: 'isNull' },
    });
    const result = await makeSource(manifestWith({ block })).fetchFieldOptions('AccountId');
    assert.deepStrictEqual(
      result.options.map(o => o.value),
      ['5000', '5001', '5002', '5003', '5004']
    );
    assert.strictEqual(result.truncated, false);
    assert.strictEqual(result.dropped, 0);
  });

  it('applies the block errorHandler', async () => {
    respondWith(() => failResponse(403));
    const block = optionsBlock({
      errorHandler: { responseFilters: [{ httpCodes: [403], action: 'IGNORE' }] },
    });
    const result = await makeSource(manifestWith({ block })).fetchFieldOptions('AccountId');
    assert.deepStrictEqual(result, { options: [], truncated: false, dropped: 0 });
  });

  it('lists the children of each parent of a substream partitionRouter', async () => {
    respondWith(url =>
      okResponse(
        url.endsWith('/parents')
          ? { data: [{ id: 'a' }, { id: 'b' }] }
          : { data: [{ id: `${url.split('/')[4]}-child`, name: 'c' }] }
      )
    );
    const block = optionsBlock({
      request: { method: 'GET', path: '/parents/{{ stream_slice.pid }}/children' },
      partitionRouter: {
        type: 'substream',
        partitionField: 'pid',
        parent: { request: { method: 'GET', path: '/parents' }, key: 'id', recordPath: ['data'] },
      },
    });
    const result = await makeSource(manifestWith({ block })).fetchFieldOptions('AccountId');
    assert.deepStrictEqual(
      result.options.map(o => o.value),
      ['a-child', 'b-child']
    );
  });

  it('drops records the rules refuse, and counts each drop but a copy', async () => {
    const long = 'x'.repeat(201);
    respondWith(() =>
      okResponse({
        data: [
          { id: 'ok', name: 'Fine' },
          { name: 'No id' },
          { id: long, name: 'Too long' },
          { id: 'ok', name: 'Repeat' },
          { id: 'nolabel' },
          { id: 'longlabel', name: 'l'.repeat(300) },
        ],
      })
    );
    const result = await makeSource(manifestWith()).fetchFieldOptions('AccountId');
    assert.deepStrictEqual(
      result.options.map(o => o.value),
      ['ok', 'nolabel', 'longlabel']
    );
    assert.strictEqual(result.options[0].label, 'Fine');
    assert.strictEqual(result.options[1].label, 'nolabel');
    assert.strictEqual(result.options[2].label.length, 200);
    assert.strictEqual(result.dropped, 2);
  });

  it('keeps an option whose value is 0 or false', async () => {
    respondWith(() =>
      okResponse({
        data: [
          { id: 0, name: 'Zero' },
          { id: false, name: 'No' },
        ],
      })
    );
    const result = await makeSource(manifestWith()).fetchFieldOptions('AccountId');
    assert.deepStrictEqual(result.options, [
      { value: '0', label: 'Zero' },
      { value: 'false', label: 'No' },
    ]);
    assert.strictEqual(result.dropped, 0);
  });

  it('removes the accounts prefix from the values of a multiple parameter', async () => {
    respondWith(() =>
      okResponse({
        data: [
          { id: 'act_1', name: 'A' },
          { id: '2', name: 'B' },
        ],
      })
    );
    const manifest = manifestWith({
      accounts: { from: '{{ parameters.AccountId }}', parse: { prefix: 'act_' } },
    });
    const source = makeSource(manifest, { ApiKey: { value: 'KEY' } });
    const result = await source.fetchFieldOptions('AccountId');
    assert.deepStrictEqual(
      result.options.map(o => o.value),
      ['1', '2']
    );
  });

  it('keeps the prefix when the parameter is not the accounts source', async () => {
    respondWith(() => okResponse({ data: [{ id: 'act_1', name: 'A' }] }));
    const manifest = manifestWith({ accounts: { from: 'fixed', parse: { prefix: 'act_' } } });
    const result = await makeSource(manifest).fetchFieldOptions('AccountId');
    assert.strictEqual(result.options[0].value, 'act_1');
  });

  it('keeps the prefix for a multiple parameter that is not the accounts source', async () => {
    respondWith(() => okResponse({ data: [{ id: 'act_1', name: 'A' }] }));
    const manifest = manifestWith({
      param: { attributes: ['MULTIPLE'] },
      accounts: { from: 'fixed', parse: { prefix: 'act_' } },
    });
    const result = await makeSource(manifest).fetchFieldOptions('AccountId');
    assert.strictEqual(result.options[0].value, 'act_1');
  });

  it('throws on a value template error and drops only an unresolved value', async () => {
    respondWith(() => okResponse({ data: [{ id: '1' }] }));
    const bad = manifestWith({ block: optionsBlock({ value: '{{ record.__proto__ }}' }) });
    await assert.rejects(
      () => makeSource(bad).fetchFieldOptions('AccountId'),
      /unsafe segment "__proto__"/
    );
    const missing = manifestWith({ block: optionsBlock({ value: '{{ record.nope }}' }) });
    const result = await makeSource(missing).fetchFieldOptions('AccountId');
    assert.deepStrictEqual(result, { options: [], truncated: false, dropped: 1 });
  });

  it('drops a value with a comma or semicolon for a multiple parameter only', async () => {
    const data = [{ id: 'a,b' }, { id: 'c;d' }, { id: 'e' }];
    respondWith(() => okResponse({ data }));
    const multiple = makeSource(manifestWith({ accounts: { from: '{{ parameters.AccountId }}' } }));
    const dropped = await multiple.fetchFieldOptions('AccountId');
    assert.deepStrictEqual(
      dropped.options.map(o => o.value),
      ['e']
    );
    assert.strictEqual(dropped.dropped, 2);
    const single = await makeSource(manifestWith()).fetchFieldOptions('AccountId');
    assert.strictEqual(single.options.length, 3);
  });

  it('sends the authentication header and reuses the token', async () => {
    respondWith(url =>
      url.includes('oauth.example.com')
        ? okResponse({ access_token: 'AT1', expires_in: 3600 })
        : okResponse({ data: rows(1) })
    );
    const manifest = manifestWith({
      authentication: {
        type: 'oauth2',
        tokenUrl: 'https://oauth.example.com/token',
        clientId: '{{ parameters.ApiKey }}',
        clientSecret: '{{ parameters.ApiKey }}',
        refreshToken: '{{ parameters.ApiKey }}',
        inject: { into: 'header', name: 'Authorization', format: 'Bearer {{ auth.token }}' },
      },
    });
    const source = makeSource(manifest);
    await source.fetchFieldOptions('AccountId');
    await source.fetchFieldOptions('AccountId');
    assert.strictEqual(urls.filter(u => u.includes('oauth.example.com')).length, 1);
    const sent = headers.filter((_, i) => urls[i].includes('/accounts'));
    assert.strictEqual(sent.length, 2);
    assert.ok(sent.every(h => h.Authorization === 'Bearer AT1'));
  });

  it('sends an apiKey header', async () => {
    respondWith(() => okResponse({ data: rows(1) }));
    await makeSource(manifestWith()).fetchFieldOptions('AccountId');
    assert.strictEqual(headers[0]['X-Key'], 'KEY');
  });

  it('refuses a field without optionsFrom', async () => {
    const source = makeSource(manifestWith());
    await assert.rejects(() => source.fetchFieldOptions('ApiKey'), /does not list its values/);
    await assert.rejects(() => source.fetchFieldOptions('Nope'), /does not list its values/);
  });

  it('refuses a key parameter in value', async () => {
    respondWith(() => okResponse({ data: rows(1) }));
    const manifest = manifestWith({ block: optionsBlock({ value: '{{ parameters.ApiKey }}' }) });
    const source = makeSource(
      manifest,
      { ApiKey: { value: 'KEY' } },
      {
        keyParameters: new Set(['ApiKey']),
      }
    );
    await assert.rejects(
      () => source.fetchFieldOptions('AccountId'),
      /Key parameter "ApiKey" cannot be used in value of node "optionsFrom:AccountId"/
    );
    assert.strictEqual(urls.length, 0);
  });

  describe('with a Credential value in a record', () => {
    const KEY = 'sk_live_4f2b9a77c1d0e5';
    const keySource = manifest =>
      makeSource(manifest, { ApiKey: { value: KEY } }, { keyParameters: new Set(['ApiKey']) });

    it('drops a value that holds the key before the accounts prefix is removed', async () => {
      respondWith(() =>
        okResponse({
          data: [
            { id: KEY, name: 'Leak' },
            { id: 'sk_live_1', name: 'Fine' },
          ],
        })
      );
      const manifest = manifestWith({
        accounts: { from: '{{ parameters.AccountId }}', parse: { prefix: 'sk_live_' } },
      });
      const result = await keySource(manifest).fetchFieldOptions('AccountId');
      assert.deepStrictEqual(result.options, [{ value: '1', label: 'Fine' }]);
      assert.strictEqual(result.dropped, 1);
    });

    it('masks the key in a label before the cut to 200 characters', async () => {
      const name = 'n'.repeat(190);
      respondWith(() => okResponse({ data: [{ id: '1', name, token: KEY }] }));
      const manifest = manifestWith({
        block: optionsBlock({ label: '{{ record.name }} {{ record.token }}' }),
      });
      const [option] = (await keySource(manifest).fetchFieldOptions('AccountId')).options;
      assert.strictEqual(option.label, `${name} ***`);
      assert.ok(!option.label.includes('sk_live'));
    });

    it('keeps a short label masked', async () => {
      respondWith(() => okResponse({ data: [{ id: '1', name: 'short', token: KEY }] }));
      const manifest = manifestWith({
        block: optionsBlock({ label: '{{ record.name }} {{ record.token }}' }),
      });
      const [option] = (await keySource(manifest).fetchFieldOptions('AccountId')).options;
      assert.strictEqual(option.label, 'short ***');
    });
  });
});
