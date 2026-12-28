import assert from 'node:assert';
import { describe, it } from 'node:test';
import { ManifestParser } from '../../src/Core/Declarative/ManifestParser.js';
import { SsrfGuard } from '../../src/Core/Declarative/SsrfGuard.js';

const valid = {
  version: '1.0',
  name: 'Demo',
  baseUrl: 'https://api.example.com',
  authentication: {
    type: 'apiKey',
    inject: { into: 'query', name: 'k', format: '{{ parameters.AppId }}' },
  },
  parameters: { AppId: { requiredType: 'string', isRequired: true } },
  nodes: {
    rates: {
      destinationName: 'demo_rates',
      isTimeSeries: true,
      uniqueKeys: ['date'],
      fields: { date: { apiName: 'date', type: 'date' } },
      incremental: { strategy: 'day-by-day', cursorField: 'date' },
      request: { method: 'GET', path: '/x' },
      recordSelector: { recordPath: ['rates'] },
    },
  },
};

describe('ManifestParser', () => {
  it('finds authentication credentials without validating or mutating a draft', () => {
    const authentication = {
      type: 'selective',
      selectionParameter: 'Mode',
      authenticators: {
        bearer: {
          type: 'bearer',
          inject: { into: 'header', name: 'Authorization', format: 'Bearer {{ parameters.Pat }}' },
        },
        basic: {
          type: 'basic',
          username: '{{ parameters.User }}',
          password: '{{ parameters.Pass }}',
        },
        key: { type: 'basic', username: '{{ parameters.Key }}' },
        oauth: {
          type: 'oauth2',
          tokenUrl: '{{ parameters.Endpoint }}',
          clientId: '{{ parameters.Client }}',
          clientSecret: '{{ parameters.Value }}',
        },
      },
    };
    const before = JSON.stringify(authentication);
    assert.deepStrictEqual(
      new ManifestParser().getAuthenticationParameterNames(authentication).sort(),
      ['Key', 'Pass', 'Pat', 'Value']
    );
    assert.strictEqual(JSON.stringify(authentication), before);
    for (const auth of [undefined, null, 'unfinished', []]) {
      assert.deepStrictEqual(new ManifestParser().getAuthenticationParameterNames(auth), []);
    }
  });

  it('maps credential positions while preserving authentication metadata and the original object', () => {
    const authentication = {
      type: 'selective',
      selectionParameter: 'Mode',
      authenticators: {
        basic: { type: 'basic', username: 'public-user', password: 'private-password' },
        key: { type: 'basic', username: 'private-key' },
        exchange: {
          type: 'tokenExchange',
          exchange: {
            url: 'https://example.com/token',
            method: 'POST',
            tokenPath: ['access_token'],
            ttlSeconds: 300,
            body: { value: 'private-value' },
          },
          inject: { into: 'header', name: 'Authorization', format: 'Bearer {{ auth.token }}' },
        },
      },
    };
    const before = structuredClone(authentication);
    const parser = new ManifestParser();

    assert.deepStrictEqual(
      parser.mapAuthenticationCredentials(authentication, () => '[MASKED]'),
      {
        type: 'selective',
        selectionParameter: 'Mode',
        authenticators: {
          basic: { type: 'basic', username: 'public-user', password: '[MASKED]' },
          key: { type: 'basic', username: '[MASKED]' },
          exchange: {
            type: 'tokenExchange',
            exchange: {
              url: 'https://example.com/token',
              method: 'POST',
              tokenPath: ['access_token'],
              ttlSeconds: 300,
              body: '[MASKED]',
            },
            inject: { into: 'header', name: 'Authorization', format: '[MASKED]' },
          },
        },
      }
    );
    assert.deepStrictEqual(authentication, before);
    for (const auth of [undefined, null, 'unfinished', []]) {
      assert.deepStrictEqual(
        parser.mapAuthenticationCredentials(auth, () => '[MASKED]'),
        auth == null ? auth : '[MASKED]'
      );
    }
  });

  it('sends malformed authentication values through credential masking', () => {
    const parser = new ManifestParser();
    for (const auth of [
      'private-value',
      ['private-value'],
      { inject: 'private-value' },
      { inject: ['private-value'] },
      { exchange: 'private-value' },
      { authenticators: ['private-value'] },
    ]) {
      const result = parser.mapAuthenticationCredentials(auth, () => '[MASKED]');
      assert.ok(!JSON.stringify(result).includes('private-value'));
    }
  });

  it('parses a valid manifest and exposes allowedHosts', () => {
    const model = new ManifestParser().parse(JSON.stringify(valid));
    assert.strictEqual(model.name, 'Demo');
    assert.deepStrictEqual(model.allowedHosts, ['api.example.com']);
    assert.strictEqual(model.nodes.rates.isTimeSeries, true);
  });

  it('throws on invalid JSON', () => {
    assert.throws(() => new ManifestParser().parse('{bad'), /invalid JSON/);
  });

  it('throws when a required top-level key is missing', () => {
    const bad = { ...valid };
    delete bad.baseUrl;
    assert.throws(() => new ManifestParser().parse(JSON.stringify(bad)), /baseUrl/);
  });

  it('throws on an unknown authentication type', () => {
    const bad = JSON.parse(JSON.stringify(valid));
    bad.authentication.type = 'magic';
    assert.throws(
      () => new ManifestParser().parse(JSON.stringify(bad)),
      /authentication\.type "magic"/
    );
  });

  it('throws when a node is missing a request', () => {
    const bad = JSON.parse(JSON.stringify(valid));
    delete bad.nodes.rates.request;
    assert.throws(() => new ManifestParser().parse(JSON.stringify(bad)), /node "rates".*request/);
  });

  it('throws on a JSON value that is not an object (null / array / scalar)', () => {
    assert.throws(() => new ManifestParser().parse('null'), /must be a JSON object/);
    assert.throws(() => new ManifestParser().parse('[]'), /must be a JSON object/);
    assert.throws(() => new ManifestParser().parse('"x"'), /must be a JSON object/);
  });

  it('throws when nodes is not a non-null object', () => {
    const bad = JSON.parse(JSON.stringify(valid));
    bad.nodes = 42;
    assert.throws(
      () => new ManifestParser().parse(JSON.stringify(bad)),
      /"nodes" must be a non-null object/
    );
  });

  it('throws when parameters is null', () => {
    const bad = JSON.parse(JSON.stringify(valid));
    bad.parameters = null;
    assert.throws(
      () => new ManifestParser().parse(JSON.stringify(bad)),
      /"parameters" must be a non-null object/
    );
  });

  // The host keeps its own bookkeeping keys in a configuration under a leading underscore
  // (_id, _secrets_id) and passes any such key through untouched, so a secret named that way
  // was stored in plain text and shown to viewers.
  it('refuses a parameter name that starts with an underscore', () => {
    const bad = JSON.parse(JSON.stringify(valid));
    bad.parameters._ApiKey = { requiredType: 'string', attributes: ['SECRET'] };
    assert.throws(
      () => new ManifestParser().parse(JSON.stringify(bad)),
      /parameter "_ApiKey" must start with a letter/
    );
  });

  it('refuses a parameter name a template cannot refer to', () => {
    const bad = JSON.parse(JSON.stringify(valid));
    bad.parameters['Api Key'] = { requiredType: 'string' };
    assert.throws(
      () => new ManifestParser().parse(JSON.stringify(bad)),
      /parameter "Api Key" must start with a letter and contain only letters, digits and underscores/
    );
  });

  // A source's parameters and its storage's settings share one context, and the source's win:
  // a parameter named DestinationTableName redirected every write of every Data Mart on the
  // connector, and one named like a storage setting failed every run, while Test and Publish
  // both passed.
  for (const name of [
    'DestinationTableName',
    'DestinationTableNameOverride',
    'Fields',
    'LastRequestedDate',
    'Schema',
    'ProjectID',
    'DatabasePath',
    'DestinationSchemaName',
  ]) {
    it(`refuses a parameter named ${name}, which the engine or a storage uses`, () => {
      const bad = JSON.parse(JSON.stringify(valid));
      bad.parameters[name] = { requiredType: 'string', default: 'other_table' };
      assert.throws(
        () => new ManifestParser().parse(JSON.stringify(bad)),
        new RegExp(`parameter "${name}" is a name the engine or a destination storage uses`)
      );
    });
  }

  // A node's and a field's names travel in the Data Mart's field selection ("node field, …"),
  // which splits on spaces and commas, and become table and column names in the storages'
  // SQL. "Daily stats" ran as node "Daily" and imported nothing.
  it('refuses a node name that is not an identifier', () => {
    const bad = JSON.parse(JSON.stringify(valid));
    bad.nodes['Daily stats'] = bad.nodes.rates;
    delete bad.nodes.rates;
    assert.throws(
      () => new ManifestParser().parse(JSON.stringify(bad)),
      /node "Daily stats" must start with a letter and contain only letters, digits and underscores/
    );
  });

  // Authors name a node after the endpoint it calls and read the refusal as a problem with
  // the path; the message has to say the path belongs elsewhere.
  it('says where the API path goes when a node is named like one', () => {
    const bad = JSON.parse(JSON.stringify(valid));
    bad.nodes['v1/balance/history'] = bad.nodes.rates;
    delete bad.nodes.rates;
    assert.throws(
      () => new ManifestParser().parse(JSON.stringify(bad)),
      /node "v1\/balance\/history" must start with a letter .*; the API path goes in the node's request\.path/
    );
  });

  it('refuses a field name that is not an identifier', () => {
    const bad = JSON.parse(JSON.stringify(valid));
    bad.nodes.rates.fields['created-at'] = { type: 'string' };
    assert.throws(
      () => new ManifestParser().parse(JSON.stringify(bad)),
      /field "created-at" of node "rates" must start with a letter or underscore/
    );
  });

  it('refuses a table name that is not an identifier', () => {
    const bad = JSON.parse(JSON.stringify(valid));
    bad.nodes.rates.destinationName = 'rates`; DROP TABLE x; --';
    assert.throws(
      () => new ManifestParser().parse(JSON.stringify(bad)),
      /node "rates" destinationName must start with a letter or underscore/
    );
  });

  it('refuses unique keys and default fields that are not fields of the node', () => {
    for (const key of ['uniqueKeys', 'defaultFields']) {
      const bad = JSON.parse(JSON.stringify(valid));
      bad.nodes.rates[key] = ['date', 'missing'];
      assert.throws(
        () => new ManifestParser().parse(JSON.stringify(bad)),
        new RegExp(`node "rates" ${key} names "missing", which is not one of its fields`)
      );
    }
  });

  it('throws when a node is missing recordSelector', () => {
    const bad = JSON.parse(JSON.stringify(valid));
    delete bad.nodes.rates.recordSelector;
    assert.throws(
      () => new ManifestParser().parse(JSON.stringify(bad)),
      /node "rates".*recordSelector/
    );
  });

  it('throws on an unsupported retriever.type and incremental.strategy', () => {
    const badR = JSON.parse(JSON.stringify(valid));
    badR.nodes.rates.retriever = { type: 'streaming' };
    assert.throws(
      () => new ManifestParser().parse(JSON.stringify(badR)),
      /retriever\.type "streaming"/
    );

    const badS = JSON.parse(JSON.stringify(valid));
    badS.nodes.rates.incremental = { strategy: 'cursor' };
    assert.throws(
      () => new ManifestParser().parse(JSON.stringify(badS)),
      /incremental\.strategy "cursor"/
    );
  });

  it('collects allowedHosts from auth tokenUrl in addition to baseUrl', () => {
    const m = JSON.parse(JSON.stringify(valid));
    m.authentication = {
      type: 'bearer',
      tokenUrl: 'https://auth.example.org/token',
      inject: { into: 'header', name: 'Authorization', format: 'Bearer {{ auth.token }}' },
    };
    const model = new ManifestParser().parse(JSON.stringify(m));
    assert.ok(model.allowedHosts.includes('api.example.com'));
    assert.ok(model.allowedHosts.includes('auth.example.org'));
  });

  describe('plainHttpHosts', () => {
    const parse = over => new ManifestParser().parse(JSON.stringify({ ...valid, ...over }));
    const inject = { into: 'header', name: 'Authorization', format: 'Bearer {{ auth.token }}' };
    const exchangeAt = url => ({
      type: 'tokenExchange',
      exchange: { url, body: {}, tokenPath: ['token'] },
      inject,
    });
    const oauthAt = tokenUrl => ({
      type: 'oauth2',
      grantType: 'client_credentials',
      tokenUrl,
      clientId: 'id',
      clientSecret: 'secret',
      inject,
    });

    it('reports the hosts that the manifest writes with http://', () => {
      const httpBase = parse({
        baseUrl: 'http://tracker.example.com',
        authentication: oauthAt('https://auth.example.com/token'),
      });
      assert.deepStrictEqual(httpBase.plainHttpHosts, ['tracker.example.com']);
      assert.deepStrictEqual(httpBase.allowedHosts, ['tracker.example.com', 'auth.example.com']);

      for (const authentication of [
        oauthAt('http://auth.example.com/token'),
        exchangeAt('http://auth.example.com/token'),
      ]) {
        const { plainHttpHosts } = parse({ authentication });
        assert.deepStrictEqual(plainHttpHosts, ['auth.example.com'], authentication.type);
      }
    });

    it('reports the token and exchange hosts of each selective branch', () => {
      const branches = (exchangeUrl, tokenUrl) => ({
        authentication: {
          type: 'selective',
          selectionParameter: 'AuthMethod',
          authenticators: { key: exchangeAt(exchangeUrl), oauth: oauthAt(tokenUrl) },
        },
      });
      assert.deepStrictEqual(
        parse(branches('http://key.example.com/t', 'https://oauth.example.com/t')).plainHttpHosts,
        ['key.example.com']
      );
      assert.deepStrictEqual(
        parse(branches('https://key.example.com/t', 'http://oauth.example.com/t')).plainHttpHosts,
        ['oauth.example.com']
      );
    });

    it('reports no plain HTTP host for a manifest that writes only https://', () => {
      const model = parse({ authentication: oauthAt('https://auth.example.com/token') });
      assert.deepStrictEqual(model.plainHttpHosts, []);
    });

    it('gives the guard a host in capitals with a trailing dot', async () => {
      const model = parse({ baseUrl: 'http://Tracker.Example.COM./' });
      const guard = new SsrfGuard(model.allowedHosts, {
        plainHttpHosts: model.plainHttpHosts,
        lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      });
      await assert.doesNotReject(() => guard.assertAllowed('http://tracker.example.com/x'));
    });
  });

  it('accepts tokenExchange auth and async retriever', () => {
    const m = JSON.parse(JSON.stringify(valid));
    m.authentication = {
      type: 'tokenExchange',
      exchange: {
        method: 'POST',
        url: 'https://api.example.com/auth',
        body: {},
        tokenPath: ['token'],
        ttlSeconds: 3600,
      },
      inject: { into: 'header', name: 'Authorization', format: 'Bearer {{ auth.token }}' },
    };
    m.nodes.rates.retriever = {
      type: 'async',
      submit: { method: 'POST', path: '/r', body: {}, jobIdPath: ['id'] },
      poll: {
        method: 'GET',
        path: '/r/{{ job.id }}/status',
        statusPath: ['status'],
        readyValue: 'READY',
        resultUrlPath: ['location_json'],
      },
      download: { format: 'json', recordPath: ['rows'] },
    };
    delete m.nodes.rates.request;
    const model = new ManifestParser().parse(JSON.stringify(m));
    assert.strictEqual(model.nodes.rates.retriever.type, 'async');
    assert.ok(model.allowedHosts.includes('api.example.com'));
  });

  it('throws when an async node is missing submit/poll/download', () => {
    const m = JSON.parse(JSON.stringify(valid));
    m.nodes.rates.retriever = { type: 'async', submit: { path: '/r' } };
    delete m.nodes.rates.request;
    assert.throws(() => new ManifestParser().parse(JSON.stringify(m)), /async.*requires.*poll/);
  });

  // The dot-string-vs-array mixup the reference calls "a common, silent bug". On
  // statusPath it is the expensive one: getPath iterates a string CHARACTER by
  // character, so every poll reads undefined, never matches readyValue or
  // failedValue, and the loop burns all 180 attempts (~44 min holding a
  // concurrency slot) before throwing "did not become ready".
  const asyncNodeWith = overrides => {
    const m = JSON.parse(JSON.stringify(valid));
    m.nodes.rates.retriever = {
      type: 'async',
      submit: { method: 'POST', path: '/r', body: {}, jobIdPath: ['id'] },
      poll: {
        method: 'GET',
        path: '/r/{{ job.id }}/status',
        statusPath: ['status'],
        readyValue: 'READY',
        resultUrlPath: ['location_json'],
      },
      download: { format: 'json', recordPath: ['rows'] },
    };
    delete m.nodes.rates.request;
    const r = m.nodes.rates.retriever;
    if (overrides.jobIdPath !== undefined) r.submit.jobIdPath = overrides.jobIdPath;
    if (overrides.statusPath !== undefined) r.poll.statusPath = overrides.statusPath;
    if (overrides.resultUrlPath !== undefined) r.poll.resultUrlPath = overrides.resultUrlPath;
    return m;
  };

  it('rejects a dot-string jobIdPath / statusPath / resultUrlPath on an async node', () => {
    assert.throws(
      () => new ManifestParser().parse(JSON.stringify(asyncNodeWith({ jobIdPath: 'data.id' }))),
      /retriever\.submit\.jobIdPath must be an array of keys.*not a string/s
    );
    assert.throws(
      () =>
        new ManifestParser().parse(JSON.stringify(asyncNodeWith({ statusPath: 'data.status' }))),
      /retriever\.poll\.statusPath must be an array of keys.*not a string/s
    );
    assert.throws(
      () =>
        new ManifestParser().parse(JSON.stringify(asyncNodeWith({ resultUrlPath: 'data.url' }))),
      /retriever\.poll\.resultUrlPath must be an array of keys.*not a string/s
    );
  });

  it('accepts array async paths, including a numeric segment', () => {
    assert.doesNotThrow(() => new ManifestParser().parse(JSON.stringify(asyncNodeWith({}))));
    assert.doesNotThrow(() =>
      new ManifestParser().parse(
        JSON.stringify(asyncNodeWith({ jobIdPath: ['data', 0, 'id'], statusPath: ['data', 0] }))
      )
    );
  });

  // An empty or missing path makes getPath return the WHOLE response: a status that is the
  // whole body never equals readyValue, so the poll loop burns all its attempts. The builder
  // starts every one of these empty.
  it('requires every async job path to name at least one key', () => {
    for (const [where, overrides] of [
      ['submit.jobIdPath', { jobIdPath: [] }],
      ['poll.statusPath', { statusPath: [] }],
      ['poll.resultUrlPath', { resultUrlPath: [] }],
    ]) {
      assert.throws(
        () => new ManifestParser().parse(JSON.stringify(asyncNodeWith(overrides))),
        new RegExp(`async retriever requires a non-empty "${where.replace('.', '\\.')}"`),
        where
      );
    }
    const missing = asyncNodeWith({});
    delete missing.nodes.rates.retriever.poll.statusPath;
    assert.throws(
      () => new ManifestParser().parse(JSON.stringify(missing)),
      /async retriever requires a non-empty "poll\.statusPath"/
    );
  });

  // A value that is not a positive number made every wait NaN, which setTimeout reads as no
  // wait at all: the job was polled as fast as the API answered, up to 180 times.
  it('refuses a poll.backoff that is not a positive number', () => {
    for (const backoff of [
      { initialMs: 'soon' },
      { maxMs: -1 },
      { maxAttempts: 2.5 },
      { maxAttempts: 0 },
    ]) {
      const m = asyncNodeWith({});
      m.nodes.rates.retriever.poll.backoff = backoff;
      assert.throws(
        () => new ManifestParser().parse(JSON.stringify(m)),
        /poll\.backoff\./,
        JSON.stringify(backoff)
      );
    }
    const fine = asyncNodeWith({});
    fine.nodes.rates.retriever.poll.backoff = { maxAttempts: 10, initialMs: 1000, maxMs: 5000 };
    assert.doesNotThrow(() => new ManifestParser().parse(JSON.stringify(fine)));
  });

  it('requires the status value that means the async job is done', () => {
    for (const readyValue of ['', undefined, null]) {
      const m = asyncNodeWith({});
      m.nodes.rates.retriever.poll.readyValue = readyValue;
      assert.throws(
        () => new ManifestParser().parse(JSON.stringify(m)),
        /async retriever requires "poll\.readyValue"/,
        String(readyValue)
      );
    }
    const numeric = asyncNodeWith({});
    numeric.nodes.rates.retriever.poll.readyValue = 2;
    assert.doesNotThrow(() => new ManifestParser().parse(JSON.stringify(numeric)));
  });

  // errorHandler is wired for SYNC retrievers only (DeclarativeSource.fetchData
  // gates it on `retriever.type !== "async"`), so on an async node the author's
  // RETRY/IGNORE rules and waitTimeFromHeader backoff never run. Same policy the
  // parser already applies to partitionRouter + async: an inert block is an
  // error at publish, not a surprise in production.
  it('rejects an errorHandler on an async node', () => {
    const m = asyncNodeWith({});
    m.nodes.rates.errorHandler = {
      responseFilters: [{ httpCodes: [429], action: 'RETRY' }],
    };
    assert.throws(
      () => new ManifestParser().parse(JSON.stringify(m)),
      /errorHandler is not supported with an async retriever/
    );
  });

  it('accepts a known pagination.type on a sync node', () => {
    const m = JSON.parse(JSON.stringify(valid));
    m.nodes.rates.pagination = { type: 'cursor', cursorPath: ['next'], cursorParam: 'c' };
    const model = new ManifestParser().parse(JSON.stringify(m));
    assert.strictEqual(model.nodes.rates.pagination.type, 'cursor');
  });

  it('throws on an unknown pagination.type', () => {
    const m = JSON.parse(JSON.stringify(valid));
    m.nodes.rates.pagination = { type: 'keyset' };
    assert.throws(() => new ManifestParser().parse(JSON.stringify(m)), /pagination\.type "keyset"/);
  });

  it('accepts authentication.type "basic"', () => {
    const m = JSON.parse(JSON.stringify(valid));
    m.authentication = {
      type: 'basic',
      username: '{{ parameters.User }}',
      password: '{{ parameters.Pass }}',
    };
    const model = new ManifestParser().parse(JSON.stringify(m));
    assert.strictEqual(model.authentication.type, 'basic');
  });

  it('accepts a valid transformations array', () => {
    const m = JSON.parse(JSON.stringify(valid));
    m.nodes.rates.transformations = [
      { type: 'add', field: 'label', value: '{{ record.date }}' },
      { type: 'remove', field: 'debug' },
      { type: 'keysToLower' },
      { type: 'flatten', separator: '_' },
    ];
    const model = new ManifestParser().parse(JSON.stringify(m));
    assert.strictEqual(model.nodes.rates.transformations.length, 4);
  });

  it('throws on an unknown transformation type', () => {
    const m = JSON.parse(JSON.stringify(valid));
    m.nodes.rates.transformations = [{ type: 'magic' }];
    assert.throws(
      () => new ManifestParser().parse(JSON.stringify(m)),
      /unknown transformation type "magic"/
    );
  });

  it('throws when an "add" transformation is missing field or value', () => {
    const m = JSON.parse(JSON.stringify(valid));
    m.nodes.rates.transformations = [{ type: 'add', field: 'x' }];
    assert.throws(
      () => new ManifestParser().parse(JSON.stringify(m)),
      /"add" transformation requires field and value/
    );
  });

  it('throws when transformations is not an array', () => {
    const m = JSON.parse(JSON.stringify(valid));
    m.nodes.rates.transformations = { type: 'add' };
    assert.throws(
      () => new ManifestParser().parse(JSON.stringify(m)),
      /transformations must be an array/
    );
  });

  it('accepts a valid errorHandler', () => {
    const m = JSON.parse(JSON.stringify(valid));
    m.nodes.rates.errorHandler = {
      responseFilters: [
        { httpCodes: [429], action: 'RETRY' },
        { httpCodes: [404], action: 'IGNORE' },
      ],
      backoff: { type: 'waitTimeFromHeader', header: 'Retry-After' },
    };
    const model = new ManifestParser().parse(JSON.stringify(m));
    assert.strictEqual(model.nodes.rates.errorHandler.responseFilters.length, 2);
  });

  it('throws on an invalid errorHandler action', () => {
    const m = JSON.parse(JSON.stringify(valid));
    m.nodes.rates.errorHandler = { responseFilters: [{ httpCodes: [429], action: 'BOOM' }] };
    assert.throws(() => new ManifestParser().parse(JSON.stringify(m)), /invalid action "BOOM"/);
  });

  it('throws when errorHandler.responseFilters is not an array', () => {
    const m = JSON.parse(JSON.stringify(valid));
    m.nodes.rates.errorHandler = { responseFilters: { httpCodes: [429], action: 'RETRY' } };
    assert.throws(
      () => new ManifestParser().parse(JSON.stringify(m)),
      /responseFilters must be an array/
    );
  });

  it('throws on an unsupported errorHandler.backoff.type', () => {
    const m = JSON.parse(JSON.stringify(valid));
    m.nodes.rates.errorHandler = { responseFilters: [], backoff: { type: 'invalid' } };
    assert.throws(
      () => new ManifestParser().parse(JSON.stringify(m)),
      /backoff\.type must be one of/
    );
  });

  it('accepts a valid recordSelector.responseFormat', () => {
    const m = JSON.parse(JSON.stringify(valid));
    m.nodes.rates.recordSelector.responseFormat = 'csv';
    const model = new ManifestParser().parse(JSON.stringify(m));
    assert.strictEqual(model.nodes.rates.recordSelector.responseFormat, 'csv');
  });

  it('throws on an unsupported recordSelector.responseFormat', () => {
    const m = JSON.parse(JSON.stringify(valid));
    m.nodes.rates.recordSelector.responseFormat = 'xml';
    assert.throws(
      () => new ManifestParser().parse(JSON.stringify(m)),
      /responseFormat "xml" not supported/
    );
  });

  // RecordSelector does `Array.isArray(recordPath) ? recordPath : []`, so a string
  // is not an error — it silently becomes the EMPTY path, which selects the whole
  // response envelope as ONE record. Every declared field then reads null and every
  // real row is lost, with the run still reporting success.
  it('rejects a recordSelector.recordPath given as a string', () => {
    const m = JSON.parse(JSON.stringify(valid));
    m.nodes.rates.recordSelector.recordPath = 'rates';
    assert.throws(
      () => new ManifestParser().parse(JSON.stringify(m)),
      /recordSelector\.recordPath must be an array of keys.*not a string/s
    );
  });

  it('rejects a string recordPath on an async download and on a substream parent', () => {
    const asyncNode = JSON.parse(JSON.stringify(valid));
    asyncNode.nodes.rates.retriever = {
      type: 'async',
      submit: { method: 'POST', path: '/r', body: {}, jobIdPath: ['id'] },
      poll: { method: 'GET', path: '/r/1', statusPath: ['status'], readyValue: 'READY' },
      download: { format: 'json', recordPath: 'rows' },
    };
    assert.throws(
      () => new ManifestParser().parse(JSON.stringify(asyncNode)),
      /retriever\.download\.recordPath must be an array of keys/
    );

    const substream = JSON.parse(JSON.stringify(valid));
    substream.nodes.rates.partitionRouter = {
      type: 'substream',
      partitionField: 'account_id',
      parent: { request: { method: 'GET', path: '/accounts' }, key: 'id', recordPath: 'data' },
    };
    assert.throws(
      () => new ManifestParser().parse(JSON.stringify(substream)),
      /partitionRouter\.parent\.recordPath must be an array of keys/
    );
  });

  // A positional index into an array-shaped row ([[timestamp, price], ...]) is a
  // legitimate segment, so segments are NOT required to be strings.
  it('accepts an empty recordPath and one with a numeric segment', () => {
    const empty = JSON.parse(JSON.stringify(valid));
    empty.nodes.rates.recordSelector.recordPath = [];
    assert.doesNotThrow(() => new ManifestParser().parse(JSON.stringify(empty)));

    const indexed = JSON.parse(JSON.stringify(valid));
    indexed.nodes.rates.recordSelector.recordPath = ['result', 0, 'rows'];
    assert.doesNotThrow(() => new ManifestParser().parse(JSON.stringify(indexed)));
  });

  it('accepts a valid partitionRouter', () => {
    const m = JSON.parse(JSON.stringify(valid));
    m.nodes.rates.partitionRouter = {
      type: 'substream',
      parent: { request: { method: 'GET', path: '/p' }, recordPath: ['d'], key: 'id' },
      partitionField: 'pid',
    };
    m.nodes.rates.request = { method: 'GET', path: '/x/{{ stream_slice.pid }}' };
    const model = new ManifestParser().parse(JSON.stringify(m));
    assert.strictEqual(model.nodes.rates.partitionRouter.partitionField, 'pid');
  });

  it('throws on a partitionRouter missing parent.key', () => {
    const m = JSON.parse(JSON.stringify(valid));
    m.nodes.rates.partitionRouter = {
      type: 'substream',
      parent: { request: { method: 'GET', path: '/p' } },
      partitionField: 'pid',
    };
    assert.throws(
      () => new ManifestParser().parse(JSON.stringify(m)),
      /partitionRouter\.parent requires a key/
    );
  });

  it('throws on an invalid partitionRouter type (neither substream nor list)', () => {
    const m = JSON.parse(JSON.stringify(valid));
    m.nodes.rates.partitionRouter = { type: 'invalid', partitionField: 'pid' };
    assert.throws(
      () => new ManifestParser().parse(JSON.stringify(m)),
      /partitionRouter\.type must be "substream" or "list"/
    );
  });

  it('throws on a partitionRouter combined with an async retriever', () => {
    const m = JSON.parse(JSON.stringify(valid));
    m.nodes.rates.partitionRouter = {
      type: 'substream',
      parent: { request: { method: 'GET', path: '/p' }, key: 'id' },
      partitionField: 'pid',
    };
    m.nodes.rates.retriever = { type: 'async', submit: {}, poll: {}, download: {} };
    assert.throws(
      () => new ManifestParser().parse(JSON.stringify(m)),
      /partitionRouter is not supported with an async retriever/
    );
  });

  const ehManifest = errorHandler =>
    JSON.stringify({
      version: '1.0',
      name: 'Demo',
      baseUrl: 'https://api.example.com',
      authentication: { type: 'apiKey', inject: { into: 'query', name: 'k', format: 'x' } },
      parameters: {},
      nodes: {
        items: {
          destinationName: 'd',
          isTimeSeries: false,
          uniqueKeys: ['id'],
          fields: { id: { dataPath: 'id', type: 'string' } },
          request: { method: 'GET', path: '/items' },
          recordSelector: { recordPath: ['data'] },
          errorHandler,
        },
      },
    });

  it('accepts a body-match filter and the four backoff types', () => {
    const m = ehManifest({
      responseFilters: [
        {
          httpCodes: [429],
          action: 'RETRY',
          backoff: { type: 'waitTimeFromHeader', header: 'Retry-After' },
        },
        { httpCodes: [400], messageContains: 'No changes', action: 'IGNORE' },
        { bodyMatch: { path: ['error', 'type'], equals: 'INVALID' }, action: 'FAIL' },
        {
          httpCodes: [503],
          action: 'RETRY',
          backoff: { type: 'exponential', factor: 2, baseMs: 1000 },
        },
      ],
      backoff: { type: 'waitUntilTimeFromHeader', header: 'X-Reset', regex: '(\\d+)', minMs: 1000 },
    });
    assert.doesNotThrow(() => new ManifestParser().parse(m));
  });

  it('still accepts the legacy status-code-only error handler', () => {
    const m = ehManifest({
      responseFilters: [{ httpCodes: [404], action: 'IGNORE' }],
      backoff: { type: 'waitTimeFromHeader' },
    });
    assert.doesNotThrow(() => new ManifestParser().parse(m));
  });

  it('rejects a filter with no condition', () => {
    assert.throws(
      () => new ManifestParser().parse(ehManifest({ responseFilters: [{ action: 'RETRY' }] })),
      /at least one of/
    );
  });

  it('rejects a bodyMatch without equals or contains', () => {
    assert.throws(
      () =>
        new ManifestParser().parse(
          ehManifest({ responseFilters: [{ bodyMatch: { path: ['a'] }, action: 'IGNORE' }] })
        ),
      /equals or contains/
    );
  });

  it('rejects an unknown backoff type and a constant without delayMs', () => {
    assert.throws(
      () =>
        new ManifestParser().parse(
          ehManifest({
            responseFilters: [{ httpCodes: [500], action: 'RETRY' }],
            backoff: { type: 'bogus' },
          })
        ),
      /backoff\.type/
    );
    assert.throws(
      () =>
        new ManifestParser().parse(
          ehManifest({
            responseFilters: [{ httpCodes: [500], action: 'RETRY', backoff: { type: 'constant' } }],
          })
        ),
      /constant backoff requires/
    );
  });

  it('rejects waitUntilTimeFromHeader without a header', () => {
    assert.throws(
      () =>
        new ManifestParser().parse(
          ehManifest({
            responseFilters: [{ httpCodes: [500], action: 'RETRY' }],
            backoff: { type: 'waitUntilTimeFromHeader' },
          })
        ),
      /waitUntilTimeFromHeader requires a header/
    );
  });

  it('rejects a non-string header on waitTimeFromHeader backoff', () => {
    assert.throws(
      () =>
        new ManifestParser().parse(
          ehManifest({
            responseFilters: [{ httpCodes: [429], action: 'RETRY' }],
            backoff: { type: 'waitTimeFromHeader', header: 42 },
          })
        ),
      /waitTimeFromHeader header must be a string/
    );
  });

  const nodeManifest = extra =>
    JSON.stringify({
      version: '1.0',
      name: 'Demo',
      baseUrl: 'https://api.example.com',
      authentication: { type: 'apiKey', inject: { into: 'query', name: 'k', format: 'x' } },
      parameters: {},
      nodes: {
        items: {
          destinationName: 'd',
          isTimeSeries: false,
          uniqueKeys: ['id'],
          fields: { id: { dataPath: 'id', type: 'string' } },
          request: { method: 'GET', path: '/items' },
          recordSelector: { recordPath: ['data'] },
          ...extra,
        },
      },
    });

  it('accepts a valid list partitionRouter (values and valuesFromParameter)', () => {
    assert.doesNotThrow(() =>
      new ManifestParser().parse(
        nodeManifest({
          partitionRouter: { type: 'list', values: ['US', 'UK'], partitionField: 'country' },
        })
      )
    );
    assert.doesNotThrow(() =>
      new ManifestParser().parse(
        nodeManifest({
          partitionRouter: {
            type: 'list',
            valuesFromParameter: 'Accs',
            partitionField: 'account_id',
          },
        })
      )
    );
  });

  it('rejects a list partitionRouter missing partitionField, with both/neither source, or with a parent', () => {
    assert.throws(
      () =>
        new ManifestParser().parse(
          nodeManifest({ partitionRouter: { type: 'list', values: ['A'] } })
        ),
      /requires partitionField/
    );
    assert.throws(
      () =>
        new ManifestParser().parse(
          nodeManifest({
            partitionRouter: {
              type: 'list',
              values: ['A'],
              valuesFromParameter: 'X',
              partitionField: 'c',
            },
          })
        ),
      /exactly one of values/
    );
    assert.throws(
      () =>
        new ManifestParser().parse(
          nodeManifest({ partitionRouter: { type: 'list', partitionField: 'c' } })
        ),
      /exactly one of values/
    );
    assert.throws(
      () =>
        new ManifestParser().parse(
          nodeManifest({
            partitionRouter: { type: 'list', values: ['A'], partitionField: 'c', parent: {} },
          })
        ),
      /must not have a parent/
    );
    assert.throws(
      () =>
        new ManifestParser().parse(
          nodeManifest({ partitionRouter: { type: 'list', values: [], partitionField: 'c' } })
        ),
      /non-empty array of strings/
    );
  });

  it('accepts valid recordFilters and rejects malformed ones', () => {
    assert.doesNotThrow(() =>
      new ManifestParser().parse(
        nodeManifest({ recordFilter: { path: ['t'], operator: 'equals', value: 'GRID' } })
      )
    );
    assert.doesNotThrow(() =>
      new ManifestParser().parse(
        nodeManifest({ recordFilter: { path: ['m'], operator: 'isNotNull' } })
      )
    );
    assert.doesNotThrow(() =>
      new ManifestParser().parse(
        nodeManifest({
          recordFilter: { path: ['id'], operator: 'inList', valuesFromParameter: 'S' },
        })
      )
    );
    assert.throws(
      () =>
        new ManifestParser().parse(
          nodeManifest({ recordFilter: { path: ['t'], operator: 'bogus' } })
        ),
      /operator "bogus" is not supported/
    );
    assert.throws(
      () =>
        new ManifestParser().parse(
          nodeManifest({ recordFilter: { path: ['t'], operator: 'equals' } })
        ),
      /requires a string value/
    );
    assert.throws(
      () =>
        new ManifestParser().parse(
          nodeManifest({ recordFilter: { path: [], operator: 'isNull' } })
        ),
      /non-empty string path/
    );
    assert.throws(
      () =>
        new ManifestParser().parse(
          nodeManifest({
            recordFilter: {
              path: ['id'],
              operator: 'inList',
              value: '1',
              valuesFromParameter: 'S',
            },
          })
        ),
      /exactly one of value/
    );
  });

  it('accepts an array of recordFilter conditions and checks each one', () => {
    const parse = recordFilter => new ManifestParser().parse(nodeManifest({ recordFilter }));
    assert.doesNotThrow(() =>
      parse([
        { path: ['t'], operator: 'equals', value: 'GRID' },
        { path: ['m'], operator: 'isNotNull' },
      ])
    );
    assert.throws(
      () =>
        parse([
          { path: ['t'], operator: 'isNull' },
          { path: ['m'], operator: 'bogus' },
        ]),
      /recordFilter\[1\] operator "bogus" is not supported/
    );
    assert.throws(() => parse([]), /at least one condition/);
    assert.throws(() => parse([[{ path: ['t'], operator: 'isNull' }]]), /must be an object/);
    assert.throws(() => parse(null), /must be an object/);
  });

  const pgManifest = pagination =>
    JSON.stringify({
      version: '1.0',
      name: 'Demo',
      baseUrl: 'https://api.example.com',
      authentication: { type: 'apiKey', inject: { into: 'query', name: 'k', format: 'x' } },
      parameters: {},
      nodes: {
        items: {
          destinationName: 'd',
          isTimeSeries: false,
          uniqueKeys: ['id'],
          fields: { id: { dataPath: 'id', type: 'string' } },
          request: { method: 'GET', path: '/items' },
          recordSelector: { recordPath: ['data'] },
          pagination,
        },
      },
    });

  it('accepts a GraphQL-style and a Link-header pagination', () => {
    assert.doesNotThrow(() =>
      new ManifestParser().parse(
        pgManifest({
          type: 'cursor',
          cursor: { from: 'body', path: ['data', 'pageInfo', 'endCursor'] },
          inject: { into: 'body', path: ['variables', 'after'] },
          stopCondition: { path: ['data', 'pageInfo', 'hasNextPage'], equals: false },
        })
      )
    );
    assert.doesNotThrow(() =>
      new ManifestParser().parse(
        pgManifest({
          type: 'cursor',
          cursor: { from: 'header', header: 'Link', linkRel: 'next' },
          inject: { into: 'path' },
        })
      )
    );
  });

  it('still accepts a legacy query cursor', () => {
    assert.doesNotThrow(() =>
      new ManifestParser().parse(
        pgManifest({ type: 'cursor', cursorPath: ['next'], cursorParam: 'cursor' })
      )
    );
  });

  it('rejects malformed inject / cursor / stopCondition', () => {
    assert.throws(
      () => new ManifestParser().parse(pgManifest({ type: 'cursor', inject: { into: 'bogus' } })),
      /inject\.into must be one of/
    );
    assert.throws(
      () => new ManifestParser().parse(pgManifest({ type: 'cursor', inject: { into: 'body' } })),
      /inject body requires/
    );
    assert.throws(
      () => new ManifestParser().parse(pgManifest({ type: 'cursor', inject: { into: 'header' } })),
      /requires a name/
    );
    assert.throws(
      () => new ManifestParser().parse(pgManifest({ type: 'cursor', cursor: { from: 'header' } })),
      /header requires a header name/
    );
    assert.throws(
      () =>
        new ManifestParser().parse(pgManifest({ type: 'cursor', cursor: { from: 'sideways' } })),
      /cursor\.from must be/
    );
    assert.throws(
      () =>
        new ManifestParser().parse(
          pgManifest({ type: 'cursor', stopCondition: { path: [], equals: false } })
        ),
      /stopCondition requires/
    );
    assert.throws(
      () =>
        new ManifestParser().parse(
          pgManifest({ type: 'cursor', stopCondition: { path: ['a'], equals: {} } })
        ),
      /stopCondition\.equals must be/
    );
  });

  it('rejects a body cursor with an empty path', () => {
    assert.throws(
      () =>
        new ManifestParser().parse(
          pgManifest({ type: 'cursor', cursor: { from: 'body', path: [] } })
        ),
      /cursor body requires a non-empty string path/
    );
  });

  // The three configurations below all PARSE cleanly today and then fail silently
  // at run time — the node imports page one only, or re-requests the same page
  // until maxPages — while the run still reports COMPLETED. Publish time is the
  // only moment an author can be told.
  it('rejects an offset pagination without a usable pageSize', () => {
    // Paginator: `if (!Number.isFinite(pageSize) || pageSize <= 0) return null`,
    // i.e. no second page at all.
    for (const pagination of [
      { type: 'offset', inject: { into: 'query', name: 'offset' } },
      { type: 'offset', pageSize: 0, inject: { into: 'query', name: 'offset' } },
      { type: 'offset', pageSize: '100', inject: { into: 'query', name: 'offset' } },
    ]) {
      assert.throws(
        () => new ManifestParser().parse(pgManifest(pagination)),
        /pagination type "offset" requires a positive numeric "pageSize"/
      );
    }
    assert.doesNotThrow(() =>
      new ManifestParser().parse(
        pgManifest({ type: 'offset', pageSize: 100, inject: { into: 'query', name: 'offset' } })
      )
    );
  });

  it('rejects a cursor pagination with no cursor block and no legacy cursorPath', () => {
    // Paginator._readCursor falls through to getPath(response, []), which returns
    // the WHOLE body — always truthy, so paging never terminates.
    assert.throws(
      () =>
        new ManifestParser().parse(
          pgManifest({ type: 'cursor', inject: { into: 'query', name: 'after' } })
        ),
      /pagination type "cursor" requires a "cursor" block/
    );
  });

  it('rejects a legacy cursorPath that is empty or not an array', () => {
    for (const cursorPath of [[], 'next', {}]) {
      const m = pgManifest({ type: 'cursor', cursorPath, cursorParam: 'c' });
      assert.throws(
        () => new ManifestParser().parse(m),
        /pagination "cursorPath" must be a non-empty array of string keys/
      );
    }
  });

  it('rejects a pagination with nothing naming where the value is injected', () => {
    // Paginator._inject falls back to the legacy param name; with neither it is
    // `undefined`, and the request goes out as "?undefined=2".
    assert.throws(
      () => new ManifestParser().parse(pgManifest({ type: 'page' })),
      /pagination type "page" requires an "inject" block \(or the legacy "pageParam"\)/
    );
    assert.throws(
      () => new ManifestParser().parse(pgManifest({ type: 'offset', pageSize: 50 })),
      /pagination type "offset" requires an "inject" block \(or the legacy "offsetParam"\)/
    );
    assert.throws(
      () => new ManifestParser().parse(pgManifest({ type: 'cursor', cursorPath: ['next'] })),
      /pagination type "cursor" requires an "inject" block \(or the legacy "cursorParam"\)/
    );
    // An inject block that needs no name (`into: "path"`) is still enough.
    assert.doesNotThrow(() =>
      new ManifestParser().parse(
        pgManifest({
          type: 'cursor',
          cursor: { from: 'header', header: 'Link', linkRel: 'next' },
          inject: { into: 'path' },
        })
      )
    );
  });

  const authManifest = authentication =>
    JSON.stringify({
      version: '1.0',
      name: 'Demo',
      baseUrl: 'https://api.example.com',
      authentication,
      parameters: {},
      nodes: {
        items: {
          destinationName: 'd',
          isTimeSeries: false,
          uniqueKeys: ['id'],
          fields: { id: { dataPath: 'id', type: 'string' } },
          request: { method: 'GET', path: '/items' },
          recordSelector: { recordPath: ['data'] },
        },
      },
    });

  it('accepts a valid selective authentication', () => {
    assert.doesNotThrow(() =>
      new ManifestParser().parse(
        authManifest({
          type: 'selective',
          selectionParameter: 'AuthMethod',
          authenticators: {
            apikey: { type: 'apiKey', inject: { into: 'query', name: 'k', format: 'x' } },
            basic: { type: 'basic', username: 'u' },
          },
        })
      )
    );
  });

  it('rejects malformed selective authentication', () => {
    assert.throws(
      () =>
        new ManifestParser().parse(
          authManifest({ type: 'selective', authenticators: { a: { type: 'apiKey', inject: {} } } })
        ),
      /requires a selectionParameter/
    );
    assert.throws(
      () =>
        new ManifestParser().parse(
          authManifest({ type: 'selective', selectionParameter: 'M', authenticators: {} })
        ),
      /non-empty authenticators/
    );
    assert.throws(
      () =>
        new ManifestParser().parse(
          authManifest({
            type: 'selective',
            selectionParameter: 'M',
            authenticators: { a: { type: 'weird' } },
          })
        ),
      /branch "a" has an unsupported type/
    );
    assert.throws(
      () =>
        new ManifestParser().parse(
          authManifest({
            type: 'selective',
            selectionParameter: 'M',
            authenticators: { a: { type: 'selective' } },
          })
        ),
      /branch "a" has an unsupported type/
    );
  });

  it('collects a selective tokenExchange branch host into the allowlist', () => {
    const model = new ManifestParser().parse(
      authManifest({
        type: 'selective',
        selectionParameter: 'AuthMethod',
        authenticators: {
          oauth: {
            type: 'tokenExchange',
            exchange: { url: 'https://auth.other.com/token', tokenPath: ['t'], body: {} },
            inject: { into: 'header', name: 'Authorization', format: 'Bearer {{ auth.token }}' },
          },
        },
      })
    );
    assert.ok(model.allowedHosts.includes('auth.other.com'));
  });
});

describe('ManifestParser rateLimit', () => {
  const base = (extra = {}) =>
    JSON.stringify({
      version: '1.0',
      name: 'RL',
      baseUrl: 'https://api.example.com',
      parameters: {},
      nodes: {
        items: {
          fields: { id: { type: 'string' } },
          request: { method: 'GET', path: '/x' },
          recordSelector: { recordPath: ['data'] },
        },
      },
      ...extra,
    });

  it('accepts a valid rateLimit and carries it onto the model', () => {
    const model = new ManifestParser().parse(
      base({ rateLimit: { requests: 100, perSeconds: 60 } })
    );
    assert.deepStrictEqual(model.rateLimit, { requests: 100, perSeconds: 60 });
  });

  it('leaves model.rateLimit undefined when absent', () => {
    const model = new ManifestParser().parse(base());
    assert.strictEqual(model.rateLimit, undefined);
  });

  it('rejects a non-object rateLimit', () => {
    assert.throws(
      () => new ManifestParser().parse(base({ rateLimit: 5 })),
      /rateLimit must be an object/
    );
  });

  it('rejects a non-positive or non-integer requests', () => {
    assert.throws(
      () => new ManifestParser().parse(base({ rateLimit: { requests: 0, perSeconds: 60 } })),
      /requests must be a positive integer/
    );
    assert.throws(
      () => new ManifestParser().parse(base({ rateLimit: { requests: 1.5, perSeconds: 60 } })),
      /requests must be a positive integer/
    );
  });

  it('rejects a non-positive perSeconds', () => {
    assert.throws(
      () => new ManifestParser().parse(base({ rateLimit: { requests: 5, perSeconds: 0 } })),
      /perSeconds must be a positive number/
    );
  });
});

describe('ManifestParser oauth2', () => {
  const base = auth => ({
    version: '1.0',
    name: 'OAuthConn',
    baseUrl: 'https://api.example.com',
    parameters: { ClientId: { isRequired: true } },
    authentication: auth,
    nodes: {
      items: {
        request: { path: '/items' },
        recordSelector: { fieldPath: ['data'] },
        fields: { id: { type: 'string' } },
      },
    },
  });

  const oauth = (over = {}) => ({
    type: 'oauth2',
    tokenUrl: 'https://oauth.example.com/token',
    clientId: '{{ parameters.ClientId }}',
    clientSecret: '{{ parameters.ClientSecret }}',
    refreshToken: '{{ parameters.RefreshToken }}',
    inject: { into: 'header', name: 'Authorization', format: 'Bearer {{ auth.token }}' },
    ...over,
  });

  it('accepts an oauth2 authenticator', () => {
    const model = new ManifestParser().parse(JSON.stringify(base(oauth())));
    assert.strictEqual(model.authentication.type, 'oauth2');
  });

  it('auto-registers GeneratedRefreshToken as a hidden secret parameter', () => {
    const model = new ManifestParser().parse(JSON.stringify(base(oauth())));
    const p = model.parameters.GeneratedRefreshToken;
    assert.ok(p, 'GeneratedRefreshToken should be auto-registered');
    assert.strictEqual(p.isRequired, false);
    assert.ok(p.attributes.includes('SECRET'));
    assert.ok(p.attributes.includes('HIDE_IN_CONFIG_FORM'));
  });

  it('forces SECRET and HIDE_IN_CONFIG_FORM on an author-declared GeneratedRefreshToken', () => {
    const m = base(oauth());
    m.parameters = {
      ...m.parameters,
      GeneratedRefreshToken: { label: 'Mine', isRequired: true, attributes: [] },
    };
    const p = new ManifestParser().parse(JSON.stringify(m)).parameters.GeneratedRefreshToken;
    assert.strictEqual(p.label, 'Mine');
    assert.strictEqual(p.isRequired, false);
    assert.ok(p.attributes.includes('SECRET'));
    assert.ok(p.attributes.includes('HIDE_IN_CONFIG_FORM'));
  });

  it('auto-registers GeneratedRefreshToken for an oauth2 branch inside selective auth', () => {
    const model = new ManifestParser().parse(
      JSON.stringify(
        base({
          type: 'selective',
          selectionParameter: 'AuthType',
          authenticators: {
            oauth2: oauth(),
            key: {
              type: 'apiKey',
              inject: { into: 'query', name: 'k', format: '{{ parameters.ClientId }}' },
            },
          },
        })
      )
    );
    assert.ok(model.parameters.GeneratedRefreshToken);
  });

  it('rejects an invalid oauth2 branch inside selective authentication', () => {
    assert.throws(
      () =>
        new ManifestParser().parse(
          JSON.stringify(
            base({
              type: 'selective',
              selectionParameter: 'AuthType',
              authenticators: {
                oauth2: oauth({ tokenUrl: undefined }),
                key: {
                  type: 'apiKey',
                  inject: { into: 'query', name: 'k', format: '{{ parameters.ClientId }}' },
                },
              },
            })
          )
        ),
      /authentication\.authenticators\.oauth2 oauth2 requires "tokenUrl"/
    );
  });

  it('does not register GeneratedRefreshToken when no authenticator is oauth2', () => {
    const model = new ManifestParser().parse(
      JSON.stringify(
        base({
          type: 'bearer',
          inject: {
            into: 'header',
            name: 'Authorization',
            format: 'Bearer {{ parameters.ClientId }}',
          },
        })
      )
    );
    assert.strictEqual(model.parameters.GeneratedRefreshToken, undefined);
  });

  it('rejects oauth2 without tokenUrl', () => {
    assert.throws(
      () => new ManifestParser().parse(JSON.stringify(base(oauth({ tokenUrl: undefined })))),
      /tokenUrl/
    );
  });

  it('rejects oauth2 without clientId', () => {
    assert.throws(
      () => new ManifestParser().parse(JSON.stringify(base(oauth({ clientId: undefined })))),
      /clientId/
    );
  });

  it('rejects oauth2 without clientSecret', () => {
    assert.throws(
      () => new ManifestParser().parse(JSON.stringify(base(oauth({ clientSecret: undefined })))),
      /clientSecret/
    );
  });

  it('rejects an unknown grantType', () => {
    assert.throws(
      () => new ManifestParser().parse(JSON.stringify(base(oauth({ grantType: 'password' })))),
      /grantType/
    );
  });

  it('rejects refresh_token grant without refreshToken', () => {
    assert.throws(
      () => new ManifestParser().parse(JSON.stringify(base(oauth({ refreshToken: undefined })))),
      /refreshToken/
    );
  });

  it('allows client_credentials without refreshToken', () => {
    const model = new ManifestParser().parse(
      JSON.stringify(base(oauth({ grantType: 'client_credentials', refreshToken: undefined })))
    );
    assert.strictEqual(model.authentication.grantType, 'client_credentials');
  });

  it('allowlists the oauth2 tokenUrl host', () => {
    const model = new ManifestParser().parse(JSON.stringify(base(oauth())));
    assert.ok(model.allowedHosts.includes('oauth.example.com'));
  });

  it('rejects a non-positive or non-numeric ttlSeconds', () => {
    assert.throws(
      () => new ManifestParser().parse(JSON.stringify(base(oauth({ ttlSeconds: 0 })))),
      /authentication oauth2 ttlSeconds must be a positive number/
    );
    assert.throws(
      () => new ManifestParser().parse(JSON.stringify(base(oauth({ ttlSeconds: -30 })))),
      /authentication oauth2 ttlSeconds must be a positive number/
    );
    assert.throws(
      () => new ManifestParser().parse(JSON.stringify(base(oauth({ ttlSeconds: 'soon' })))),
      /authentication oauth2 ttlSeconds must be a positive number/
    );
  });

  it('accepts a positive ttlSeconds as a cache-TTL fallback', () => {
    const model = new ManifestParser().parse(JSON.stringify(base(oauth({ ttlSeconds: 120 }))));
    assert.strictEqual(model.authentication.ttlSeconds, 120);
  });
});

describe('ManifestParser standard advanced params', () => {
  it('injects CreateEmptyTables + ReimportLookbackWindow with defaults', () => {
    const m = new ManifestParser().parse(
      JSON.stringify({
        version: '1.0',
        name: 'X',
        baseUrl: 'https://api.x.com',
        parameters: {},
        nodes: {
          a: {
            request: { method: 'GET', path: '/a' },
            recordSelector: { recordPath: [] },
            fields: { id: { type: 'integer' } },
          },
        },
      })
    );
    assert.strictEqual(m.parameters.CreateEmptyTables.default, true);
    assert.deepStrictEqual(m.parameters.CreateEmptyTables.attributes, ['ADVANCED']);
    assert.strictEqual(m.parameters.ReimportLookbackWindow.default, 2);
    assert.strictEqual(m.parameters.ReimportLookbackWindow.requiredType, 'number');
    assert.deepStrictEqual(m.parameters.ReimportLookbackWindow.attributes, ['ADVANCED']);
    // No isTimeSeries node => no backfill dates
    assert.strictEqual(m.parameters.StartDate, undefined);
    assert.strictEqual(m.parameters.EndDate, undefined);
  });

  // A node is time-series when it says `isTimeSeries: true` OR when it declares
  // an `incremental` strategy other than `none` (Declarative/timeSeries.js).
  // ManifestParser gates StartDate/EndDate on that shared predicate and
  // DeclarativeSource._compileNodes compiles `schema.isTimeSeries` from it, so
  // the parameters a node gets and the dispatch it takes cannot disagree.

  it('injects StartDate/EndDate when a node has isTimeSeries: true and NO incremental block', () => {
    // This is the crash case the fix repairs: a time-series node with no
    // incremental strategy still reaches processTimeSeriesNode/getDateRange
    // at runtime, so it still needs StartDate/EndDate.
    const m = new ManifestParser().parse(
      JSON.stringify({
        version: '1.0',
        name: 'X',
        baseUrl: 'https://api.x.com',
        parameters: {},
        nodes: {
          a: {
            isTimeSeries: true,
            request: { method: 'GET', path: '/a' },
            recordSelector: { recordPath: [] },
            fields: { id: { type: 'integer' } },
          },
        },
      })
    );
    assert.deepStrictEqual(m.parameters.StartDate.attributes, [
      'MANUAL_BACKFILL',
      'HIDE_IN_CONFIG_FORM',
    ]);
    assert.deepStrictEqual(m.parameters.EndDate.attributes, [
      'MANUAL_BACKFILL',
      'HIDE_IN_CONFIG_FORM',
    ]);
    assert.strictEqual(m.parameters.StartDate.requiredType, 'date');
    assert.strictEqual(m.parameters.EndDate.requiredType, 'date');
  });

  it('injects StartDate/EndDate when a node has isTimeSeries: true and an incremental strategy', () => {
    const m = new ManifestParser().parse(
      JSON.stringify({
        version: '1.0',
        name: 'X',
        baseUrl: 'https://api.x.com',
        parameters: {},
        nodes: {
          a: {
            isTimeSeries: true,
            incremental: {
              strategy: 'day-by-day',
              request: { into: 'query', startName: 'start', format: 'YYYY-MM-DD' },
            },
            request: { method: 'GET', path: '/a' },
            recordSelector: { recordPath: [] },
            fields: { id: { type: 'integer' } },
          },
        },
      })
    );
    assert.deepStrictEqual(m.parameters.StartDate.attributes, [
      'MANUAL_BACKFILL',
      'HIDE_IN_CONFIG_FORM',
    ]);
    assert.deepStrictEqual(m.parameters.EndDate.attributes, [
      'MANUAL_BACKFILL',
      'HIDE_IN_CONFIG_FORM',
    ]);
    assert.strictEqual(m.parameters.StartDate.requiredType, 'date');
  });

  // The builder's exact output shape: it writes `incremental` and never writes
  // `isTimeSeries` (apps/web PaginationIncremental.test.tsx, "selecting an
  // incremental strategy does not change isTimeSeries"), as does the canonical
  // MCP manifest example §19.4. Inference is what makes those manifests work, so
  // the backfill parameters have to follow it — a node walked day by day at run
  // time with no StartDate registered cannot be backfilled at all, because
  // AbstractContext._validateRunConfig refuses a MANUAL_BACKFILL run whose field
  // was never declared.
  //
  // `isTimeSeries: false` does not veto it either: `false` is the
  // absence-equivalent default, `incremental` is a positive declaration.
  it('injects StartDate/EndDate when a node declares incremental and isTimeSeries is absent or false', () => {
    const manifest = extra => ({
      version: '1.0',
      name: 'X',
      baseUrl: 'https://api.x.com',
      parameters: {},
      nodes: {
        a: {
          ...extra,
          incremental: {
            strategy: 'day-by-day',
            request: { into: 'query', startName: 'start', format: 'YYYY-MM-DD' },
          },
          request: { method: 'GET', path: '/a' },
          recordSelector: { recordPath: [] },
          fields: { id: { type: 'integer' } },
        },
      },
    });

    for (const extra of [{}, { isTimeSeries: false }]) {
      const m = new ManifestParser().parse(JSON.stringify(manifest(extra)));
      assert.deepStrictEqual(m.parameters.StartDate.attributes, [
        'MANUAL_BACKFILL',
        'HIDE_IN_CONFIG_FORM',
      ]);
      assert.deepStrictEqual(m.parameters.EndDate.attributes, [
        'MANUAL_BACKFILL',
        'HIDE_IN_CONFIG_FORM',
      ]);
      assert.strictEqual(m.parameters.StartDate.requiredType, 'date');
      assert.strictEqual(m.parameters.EndDate.requiredType, 'date');
    }
  });

  // `strategy: "none"` is a positive statement that there is NO date window, so
  // it must not infer anything — otherwise every catalog node that spells the
  // default out would start collecting backfill parameters it never reads.
  it('does not infer time-series from an incremental block whose strategy is "none"', () => {
    const m = new ManifestParser().parse(
      JSON.stringify({
        version: '1.0',
        name: 'X',
        baseUrl: 'https://api.x.com',
        parameters: {},
        nodes: {
          a: {
            incremental: { strategy: 'none' },
            request: { method: 'GET', path: '/a' },
            recordSelector: { recordPath: [] },
            fields: { id: { type: 'integer' } },
          },
        },
      })
    );
    assert.strictEqual(m.parameters.StartDate, undefined);
    assert.strictEqual(m.parameters.EndDate, undefined);
  });

  // The one pairing inference cannot resolve: isFullRefresh wins in
  // AbstractConnector._planNodes, so the node is handed to processFullRefreshNode
  // and fetchData is called with `startDate: null, endDate: null` — the
  // incremental block is inert and nothing says so at run time. Both sides are
  // stated positively and mean opposite things, so it is refused rather than
  // guessed at.
  it('rejects a node that declares both incremental and isFullRefresh', () => {
    const manifest = extra => ({
      version: '1.0',
      name: 'X',
      baseUrl: 'https://api.x.com',
      parameters: {},
      nodes: {
        a: {
          ...extra,
          incremental: {
            strategy: 'day-by-day',
            request: { into: 'query', startName: 'start', format: 'YYYY-MM-DD' },
          },
          request: { method: 'GET', path: '/a' },
          recordSelector: { recordPath: [] },
          fields: { id: { type: 'integer' } },
        },
      },
    });

    for (const extra of [{ isFullRefresh: true }, { isTimeSeries: true, isFullRefresh: true }]) {
      assert.throws(
        () => new ManifestParser().parse(JSON.stringify(manifest(extra))),
        /node "a" declares both "incremental" and "isFullRefresh", which are mutually exclusive/
      );
    }

    // isFullRefresh on its own, with no date window asked for, stays legal.
    assert.doesNotThrow(() =>
      new ManifestParser().parse(
        JSON.stringify({
          version: '1.0',
          name: 'X',
          baseUrl: 'https://api.x.com',
          parameters: {},
          nodes: {
            a: {
              isFullRefresh: true,
              request: { method: 'GET', path: '/a' },
              recordSelector: { recordPath: [] },
              fields: { id: { type: 'integer' } },
            },
          },
        })
      )
    );
  });

  describe('incremental.endLagDays', () => {
    const withLag = incremental =>
      JSON.stringify({
        ...valid,
        nodes: { rates: { ...valid.nodes.rates, incremental } },
      });
    const parse = incremental => new ManifestParser().parse(withLag(incremental));

    it('accepts a whole number of days from 0 to 30 on a date strategy', () => {
      for (const strategy of ['day-by-day', 'range']) {
        for (const endLagDays of [0, 1, 30]) {
          assert.doesNotThrow(() => parse({ strategy, endLagDays }));
        }
      }
    });

    it('rejects anything else, naming the node', () => {
      for (const endLagDays of [-1, 1.5, 31, '1', null]) {
        assert.throws(
          () => parse({ strategy: 'day-by-day', endLagDays }),
          /node "rates" incremental\.endLagDays must be a whole number of days from 0 to 30/
        );
      }
    });

    it('rejects it on a node with no date strategy, where it would do nothing', () => {
      assert.throws(
        () => parse({ strategy: 'none', endLagDays: 1 }),
        /node "rates" incremental\.endLagDays needs a "day-by-day" or "range" strategy/
      );
    });
  });

  // A node fetched without a date window renders `dateWindow` as nothing, and a request path
  // and body render strictly: the run failed with `Template path "dateWindow.start" is
  // unresolved`, which names neither the node nor the fix. Refused only while authoring
  // (Publish, Test): a run parses the whole stored manifest, and refusing it there would fail
  // every Data Mart on a published version instead of the one node that has the template.
  describe('dateWindow in a node that is never given a date window', () => {
    const manifestWith = node => ({
      version: '1.0',
      name: 'X',
      baseUrl: 'https://api.x.com',
      parameters: {},
      nodes: {
        a: {
          recordSelector: { recordPath: [] },
          fields: { id: { type: 'integer' } },
          ...node,
        },
      },
    });
    const parse = node =>
      new ManifestParser().parse(JSON.stringify(manifestWith(node)), { authoring: true });

    it('rejects it in the request path, naming the node, the place and the fix', () => {
      assert.throws(
        () => parse({ request: { method: 'GET', path: '/report/{{ dateWindow.start }}' } }),
        err =>
          /node "a" uses "\{\{ dateWindow\.start \}\}" in request\.path/.test(err.message) &&
          /Add an "incremental" block/.test(err.message) &&
          !/isTimeSeries/.test(err.message)
      );
    });

    it('rejects it in the body of a request that sends one', () => {
      assert.throws(
        () =>
          parse({
            request: {
              method: 'POST',
              path: '/report',
              body: { range: { from: '{{dateWindow.end}}' } },
            },
          }),
        /node "a" uses "\{\{ dateWindow\.end \}\}" in request\.body/
      );
    });

    // isTimeSeries without an incremental strategy is processed as an undated node.
    it('rejects it in a node that is time-series but declares no strategy', () => {
      assert.throws(
        () =>
          parse({
            isTimeSeries: true,
            request: { method: 'GET', path: '/a/{{ dateWindow.start }}' },
          }),
        /node "a" uses "\{\{ dateWindow\.start \}\}" in request\.path/
      );
    });

    it('rejects it in a full-refresh node, pointing past the isFullRefresh refusal', () => {
      assert.throws(
        () =>
          parse({
            isTimeSeries: true,
            isFullRefresh: true,
            request: { method: 'GET', path: '/a/{{ dateWindow.start }}' },
          }),
        /node "a" uses "\{\{ dateWindow\.start \}\}" in request\.path.*Remove "isFullRefresh" and add an "incremental" block/
      );
    });

    const asyncRetriever = submitBody => ({
      type: 'async',
      submit: { method: 'POST', path: '/jobs', body: submitBody, jobIdPath: ['id'] },
      poll: {
        path: '/jobs/{{ job.id }}',
        statusPath: ['status'],
        readyValue: 'done',
        resultUrlPath: ['url'],
      },
      download: { recordPath: [] },
    });

    it('rejects it in the submit request of an async retriever', () => {
      assert.throws(
        () =>
          parse({
            recordSelector: undefined,
            retriever: asyncRetriever({ start: '{{ dateWindow.start }}' }),
          }),
        /node "a" uses "\{\{ dateWindow\.start \}\}" in retriever\.submit\.body/
      );
    });

    it('leaves alone the request of an async node, which is never sent', () => {
      assert.doesNotThrow(() =>
        parse({
          recordSelector: undefined,
          request: { method: 'GET', path: '/a/{{ dateWindow.start }}' },
          retriever: asyncRetriever({ kind: 'report' }),
        })
      );
    });

    it("rejects it in a substream parent's request", () => {
      assert.throws(
        () =>
          parse({
            request: { method: 'GET', path: '/children/{{ stream_slice.parent_id }}' },
            partitionRouter: {
              type: 'substream',
              parent: {
                request: { method: 'GET', path: '/parents/{{ dateWindow.start }}' },
                recordPath: [],
                key: 'id',
              },
              partitionField: 'parent_id',
            },
          }),
        /node "a" uses "\{\{ dateWindow\.start \}\}" in partitionRouter\.parent\.request\.path/
      );
    });

    it('accepts it in a node with a date strategy', () => {
      assert.doesNotThrow(() =>
        parse({
          incremental: { strategy: 'day-by-day' },
          request: { method: 'GET', path: '/a/{{ dateWindow.start }}' },
        })
      );
    });

    it('leaves alone a GET body, which is never sent', () => {
      assert.doesNotThrow(() =>
        parse({ request: { method: 'GET', path: '/a', body: { from: '{{ dateWindow.start }}' } } })
      );
    });

    it('accepts it when a run parses the stored manifest, so other nodes keep running', () => {
      assert.doesNotThrow(() =>
        new ManifestParser().parse(
          JSON.stringify(
            manifestWith({ request: { method: 'GET', path: '/a/{{ dateWindow.start }}' } })
          )
        )
      );
    });
  });

  // `add` renders an unresolved path as empty text, and an empty unique key merges rows. Refused
  // only while authoring, like dateWindow above.
  describe('stream_slice in transformations.add', () => {
    const manifestWith = node => ({
      version: '1.0',
      name: 'X',
      baseUrl: 'https://api.x.com',
      parameters: {},
      nodes: {
        a: {
          request: { method: 'GET', path: '/stats/{{ stream_slice.page }}' },
          recordSelector: { recordPath: [] },
          fields: { id: { type: 'integer' }, page: { type: 'string' } },
          partitionRouter: { type: 'list', values: ['p1'], partitionField: 'page' },
          ...node,
        },
      },
    });
    const add = value => ({ transformations: [{ type: 'add', field: 'page', value }] });
    const parse = (node, options = { authoring: true }) =>
      new ManifestParser().parse(JSON.stringify(manifestWith(node)), options);

    it('accepts the partition field, also inside other text and a nested value', () => {
      assert.doesNotThrow(() => parse(add('site-{{ stream_slice.page }}')));
      assert.doesNotThrow(() => parse(add({ page: ['{{stream_slice.page}}'] })));
    });

    it('rejects another name than the partition field, naming the fix', () => {
      assert.throws(
        () => parse(add('{{ stream_slice.pageId }}')),
        /node "a" uses "\{\{ stream_slice\.pageId \}\}" in transformations\.add, but its partitionRouter\.partitionField is "page"\. Use "\{\{ stream_slice\.page \}\}"/
      );
      assert.throws(() => parse(add('{{ stream_slice }}')), /uses "\{\{ stream_slice \}\}"/);
    });

    it('rejects it in a node without a partition router', () => {
      assert.throws(
        () =>
          parse({
            request: { method: 'GET', path: '/stats' },
            partitionRouter: undefined,
            ...add('{{ stream_slice.page }}'),
          }),
        /node "a" uses "\{\{ stream_slice\.page \}\}" in transformations\.add, but the node has no partitionRouter/
      );
    });

    it('accepts the same manifest outside authoring, so a stored version still runs', () => {
      assert.doesNotThrow(() => parse(add('{{ stream_slice.pageId }}'), {}));
    });
  });

  it('still accepts a non-time-series node that declares no incremental block', () => {
    const m = new ManifestParser().parse(
      JSON.stringify({
        version: '1.0',
        name: 'X',
        baseUrl: 'https://api.x.com',
        parameters: {},
        nodes: {
          a: {
            isTimeSeries: false,
            request: { method: 'GET', path: '/a' },
            recordSelector: { recordPath: [] },
            fields: { id: { type: 'integer' } },
          },
        },
      })
    );
    assert.strictEqual(m.parameters.StartDate, undefined);
    assert.strictEqual(m.parameters.EndDate, undefined);
  });

  it('aggregates isTimeSeries across nodes: injects dates when only one of several nodes is time-series', () => {
    const m = new ManifestParser().parse(
      JSON.stringify({
        version: '1.0',
        name: 'X',
        baseUrl: 'https://api.x.com',
        parameters: {},
        nodes: {
          a: {
            request: { method: 'GET', path: '/a' },
            recordSelector: { recordPath: [] },
            fields: { id: { type: 'integer' } },
          },
          b: {
            isTimeSeries: true,
            request: { method: 'GET', path: '/b' },
            recordSelector: { recordPath: [] },
            fields: { id: { type: 'integer' } },
          },
        },
      })
    );
    assert.strictEqual(m.parameters.StartDate.requiredType, 'date');
    assert.strictEqual(m.parameters.EndDate.requiredType, 'date');
  });

  it('does not override author-declared standard params (CreateEmptyTables, ReimportLookbackWindow)', () => {
    const m = new ManifestParser().parse(
      JSON.stringify({
        version: '1.0',
        name: 'X',
        baseUrl: 'https://api.x.com',
        parameters: {
          CreateEmptyTables: { requiredType: 'boolean', default: false },
          ReimportLookbackWindow: { requiredType: 'number', default: 7 },
        },
        nodes: {
          a: {
            request: { method: 'GET', path: '/a' },
            recordSelector: { recordPath: [] },
            fields: { id: { type: 'integer' } },
          },
        },
      })
    );
    assert.strictEqual(m.parameters.CreateEmptyTables.default, false); // preserved
    assert.strictEqual(m.parameters.ReimportLookbackWindow.default, 7); // preserved (per-key guard)
  });
});

// A custom connector's specification is user-authored JSON, and the entire
// secret pipeline (externalising credentials out of `data_mart.definition`,
// masking them on the viewer-readable GET) keys off the SECRET attribute in
// that specification. An author who forgets it leaks the credential silently,
// so the parser marks every parameter the manifest interpolates into a
// credential position of `authentication` on the author's behalf.
describe('ManifestParser authentication secrets', () => {
  const base = (authentication, parameters = {}) => ({
    version: '1.0',
    name: 'SecretConn',
    baseUrl: 'https://api.example.com',
    authentication,
    parameters,
    nodes: {
      items: {
        request: { method: 'GET', path: '/items' },
        recordSelector: { recordPath: [] },
        fields: { id: { type: 'string' } },
      },
    },
  });

  const parse = manifest => new ManifestParser().parse(JSON.stringify(manifest));
  const attrs = (model, name) => model.parameters[name]?.attributes ?? [];

  it('marks a bearer token parameter SECRET even when the author declared no attributes', () => {
    const model = parse(
      base(
        {
          type: 'bearer',
          inject: {
            into: 'header',
            name: 'Authorization',
            format: 'Bearer {{ parameters.Token }}',
          },
        },
        { Token: { requiredType: 'string', isRequired: true } }
      )
    );
    assert.deepStrictEqual(attrs(model, 'Token'), ['SECRET']);
  });

  it('marks an apiKey value parameter SECRET but leaves the header name alone', () => {
    const model = parse(
      base(
        {
          type: 'apiKey',
          inject: {
            into: 'header',
            name: '{{ parameters.HeaderName }}',
            format: '{{ parameters.ApiKey }}',
          },
        },
        {
          ApiKey: { requiredType: 'string', isRequired: true },
          HeaderName: { requiredType: 'string' },
        }
      )
    );
    assert.deepStrictEqual(attrs(model, 'ApiKey'), ['SECRET']);
    assert.deepStrictEqual(attrs(model, 'HeaderName'), []);
  });

  it('marks a basic password SECRET and leaves the username unmarked', () => {
    const model = parse(
      base(
        {
          type: 'basic',
          username: '{{ parameters.User }}',
          password: '{{ parameters.Password }}',
        },
        {
          User: { requiredType: 'string', isRequired: true },
          Password: { requiredType: 'string', isRequired: true },
        }
      )
    );
    assert.deepStrictEqual(attrs(model, 'Password'), ['SECRET']);
    assert.deepStrictEqual(attrs(model, 'User'), []);
  });

  // Stripe, Chargebee and Freshdesk take the API key as the Basic username with an empty
  // password, so there the username is the credential.
  it('marks a basic username SECRET when there is no password', () => {
    for (const password of [undefined, '']) {
      const model = parse(
        base(
          { type: 'basic', username: '{{ parameters.ApiKey }}', password },
          { ApiKey: { requiredType: 'string', isRequired: true } }
        )
      );
      assert.deepStrictEqual(attrs(model, 'ApiKey'), ['SECRET'], `password ${password}`);
    }
  });

  it('marks every parameter in a tokenExchange request body SECRET, including nested ones', () => {
    const model = parse(
      base(
        {
          type: 'tokenExchange',
          exchange: {
            url: 'https://auth.example.com/token',
            method: 'POST',
            tokenPath: ['access_token'],
            body: {
              client_id: '{{ parameters.ClientId }}',
              credentials: { secret: '{{ parameters.ClientSecret }}' },
              tokens: ['{{ parameters.RefreshToken }}'],
            },
          },
          inject: { into: 'header', name: 'Authorization', format: 'Bearer {{ auth.token }}' },
        },
        {
          ClientId: { requiredType: 'string' },
          ClientSecret: { requiredType: 'string' },
          RefreshToken: { requiredType: 'string' },
        }
      )
    );
    // Everything the exchange body carries is credential material: the parser
    // cannot tell a client id sent alongside a secret from the secret itself,
    // and the body is what buys the token.
    assert.deepStrictEqual(attrs(model, 'ClientSecret'), ['SECRET']);
    assert.deepStrictEqual(attrs(model, 'RefreshToken'), ['SECRET']);
    assert.deepStrictEqual(attrs(model, 'ClientId'), ['SECRET']);
  });

  it('marks an oauth2 clientSecret and refreshToken SECRET, but not clientId or scope', () => {
    const model = parse(
      base(
        {
          type: 'oauth2',
          tokenUrl: 'https://oauth.example.com/token',
          clientId: '{{ parameters.ClientId }}',
          clientSecret: '{{ parameters.ClientSecret }}',
          refreshToken: '{{ parameters.RefreshToken }}',
          scope: '{{ parameters.Scope }}',
          inject: { into: 'header', name: 'Authorization', format: 'Bearer {{ auth.token }}' },
        },
        {
          ClientId: { requiredType: 'string' },
          ClientSecret: { requiredType: 'string' },
          RefreshToken: { requiredType: 'string' },
          Scope: { requiredType: 'string' },
        }
      )
    );
    assert.deepStrictEqual(attrs(model, 'ClientSecret'), ['SECRET']);
    assert.deepStrictEqual(attrs(model, 'RefreshToken'), ['SECRET']);
    assert.deepStrictEqual(attrs(model, 'ClientId'), []);
    assert.deepStrictEqual(attrs(model, 'Scope'), []);
  });

  it('marks the credentials of every selective branch and leaves the selector parameter alone', () => {
    const model = parse(
      base(
        {
          type: 'selective',
          selectionParameter: 'AuthType',
          authenticators: {
            key: {
              type: 'apiKey',
              inject: { into: 'query', name: 'k', format: '{{ parameters.ApiKey }}' },
            },
            oauth2: {
              type: 'oauth2',
              tokenUrl: 'https://oauth.example.com/token',
              clientId: '{{ parameters.ClientId }}',
              clientSecret: '{{ parameters.ClientSecret }}',
              refreshToken: '{{ parameters.RefreshToken }}',
              inject: { into: 'header', name: 'Authorization', format: 'Bearer {{ auth.token }}' },
            },
          },
        },
        {
          AuthType: { requiredType: 'string' },
          ApiKey: { requiredType: 'string' },
          ClientId: { requiredType: 'string' },
          ClientSecret: { requiredType: 'string' },
          RefreshToken: { requiredType: 'string' },
        }
      )
    );
    assert.deepStrictEqual(attrs(model, 'ApiKey'), ['SECRET']);
    assert.deepStrictEqual(attrs(model, 'ClientSecret'), ['SECRET']);
    assert.deepStrictEqual(attrs(model, 'RefreshToken'), ['SECRET']);
    assert.deepStrictEqual(attrs(model, 'AuthType'), []);
    assert.deepStrictEqual(attrs(model, 'ClientId'), []);
  });

  it('leaves a parameter that authentication never interpolates alone', () => {
    const model = parse({
      version: '1.0',
      name: 'SecretConn',
      baseUrl: 'https://api.example.com',
      authentication: {
        type: 'bearer',
        inject: { into: 'header', name: 'Authorization', format: 'Bearer {{ parameters.Token }}' },
      },
      parameters: {
        Token: { requiredType: 'string' },
        AccountId: { requiredType: 'string' },
      },
      nodes: {
        items: {
          request: { method: 'GET', path: '/accounts/{{ parameters.AccountId }}/items' },
          recordSelector: { recordPath: [] },
          fields: { id: { type: 'string' } },
        },
      },
    });
    assert.deepStrictEqual(attrs(model, 'Token'), ['SECRET']);
    assert.strictEqual(model.parameters.AccountId.attributes, undefined);
  });

  it('does not duplicate SECRET on an explicitly marked parameter and keeps its other attributes', () => {
    const model = parse(
      base(
        {
          type: 'bearer',
          inject: {
            into: 'header',
            name: 'Authorization',
            format: 'Bearer {{ parameters.Token }}',
          },
        },
        {
          Token: {
            requiredType: 'string',
            attributes: ['SECRET', 'HIDE_IN_CONFIG_FORM'],
          },
        }
      )
    );
    assert.deepStrictEqual(attrs(model, 'Token'), ['SECRET', 'HIDE_IN_CONFIG_FORM']);
  });

  it('never mutates the caller-supplied manifest object while marking', () => {
    const manifest = base(
      {
        type: 'bearer',
        inject: { into: 'header', name: 'Authorization', format: 'Bearer {{ parameters.Token }}' },
      },
      { Token: { requiredType: 'string' } }
    );
    const model = new ManifestParser().parse(JSON.stringify(manifest));
    assert.deepStrictEqual(attrs(model, 'Token'), ['SECRET']);
    assert.strictEqual(manifest.parameters.Token.attributes, undefined);
  });

  it('treats an unrecognised authentication key as credential-bearing (fail closed)', () => {
    const model = parse(
      base(
        {
          type: 'bearer',
          signingKey: '{{ parameters.SigningKey }}',
          inject: {
            into: 'header',
            name: 'Authorization',
            format: 'Bearer {{ parameters.Token }}',
          },
        },
        {
          Token: { requiredType: 'string' },
          SigningKey: { requiredType: 'string' },
        }
      )
    );
    assert.deepStrictEqual(attrs(model, 'SigningKey'), ['SECRET']);
  });

  it('reports a credential reference to an undeclared parameter instead of silently dropping it', () => {
    const model = parse(
      base(
        {
          type: 'bearer',
          inject: {
            into: 'header',
            name: 'Authorization',
            format: 'Bearer {{ parameters.Ghost }}',
          },
        },
        {}
      )
    );
    // No descriptor exists to carry the attribute, so the sweep cannot protect
    // it — the caller has to be told rather than left assuming coverage.
    assert.deepStrictEqual(model.undeclaredAuthParameters, ['Ghost']);
  });

  it('reports the parameters it auto-marked and an empty residue for a clean manifest', () => {
    const model = parse(
      base(
        {
          type: 'bearer',
          inject: {
            into: 'header',
            name: 'Authorization',
            format: 'Bearer {{ parameters.Token }}',
          },
        },
        { Token: { requiredType: 'string' } }
      )
    );
    assert.deepStrictEqual(model.autoSecretAuthParameters, ['Token']);
    assert.deepStrictEqual(model.undeclaredAuthParameters, []);
  });

  it('reports nothing to auto-mark for a manifest with no authentication block', () => {
    const model = new ManifestParser().parse(
      JSON.stringify({
        version: '1.0',
        name: 'NoAuth',
        baseUrl: 'https://api.example.com',
        parameters: { AccountId: { requiredType: 'string' } },
        nodes: {
          items: {
            request: { method: 'GET', path: '/items' },
            recordSelector: { recordPath: [] },
            fields: { id: { type: 'string' } },
          },
        },
      })
    );
    assert.deepStrictEqual(model.autoSecretAuthParameters, []);
    assert.deepStrictEqual(model.undeclaredAuthParameters, []);
  });
});

describe('ManifestParser node request secrets', () => {
  const base = (nodes, parameters = {}, extra = {}) => ({
    version: '1.0',
    name: 'RequestConn',
    baseUrl: 'https://api.example.com',
    parameters,
    nodes,
    ...extra,
  });

  const node = request => ({
    request,
    recordSelector: { recordPath: [] },
    fields: { id: { type: 'string' } },
  });

  const parse = manifest => new ManifestParser().parse(JSON.stringify(manifest));
  const attrs = (model, name) => model.parameters[name]?.attributes ?? [];

  // The guard for why this pass REPORTS instead of marking. A node request legitimately
  // interpolates page sizes, dates, account ids and field lists; marking those SECRET
  // would mask ordinary configuration in the UI and push it into the credentials table —
  // a worse bug than the one the report closes. `authentication` is a credential position
  // by definition, which is what makes auto-marking safe there and not here.
  it('neither reports nor marks the ordinary parameters a node request interpolates', () => {
    const model = parse(
      base(
        {
          items: node({
            method: 'GET',
            path: '/accounts/{{ parameters.AccountId }}/items',
            queryParameters: {
              limit: '{{ parameters.PageSize }}',
              since: '{{ parameters.StartDate }}',
            },
          }),
        },
        {
          AccountId: { requiredType: 'string' },
          PageSize: { requiredType: 'string' },
          StartDate: { requiredType: 'string' },
        }
      )
    );
    assert.deepStrictEqual(model.unprotectedRequestParameters, []);
    assert.strictEqual(model.parameters.AccountId.attributes, undefined);
    assert.strictEqual(model.parameters.PageSize.attributes, undefined);
    assert.strictEqual(model.parameters.StartDate.attributes, undefined);
  });

  it('reports a credential-looking request parameter when no authentication block marks it', () => {
    const model = parse(
      base(
        {
          items: node({
            method: 'GET',
            path: '/items',
            queryParameters: { api_key: '{{ parameters.ApiKey }}' },
          }),
        },
        { ApiKey: { requiredType: 'string' } }
      )
    );
    assert.deepStrictEqual(model.unprotectedRequestParameters, [
      { parameter: 'ApiKey', usedIn: ['nodes.items.request.queryParameters.api_key'] },
    ]);
    // Reported, NOT marked: the host warns the author, who stays the one who decides
    // that this parameter is a credential.
    assert.strictEqual(model.parameters.ApiKey.attributes, undefined);
  });

  it('reports a credential-looking parameter interpolated into a literal request header', () => {
    const model = parse(
      base(
        {
          items: node({
            method: 'GET',
            path: '/items',
            headers: { 'X-Auth-Token': 'Bearer {{ parameters.AccessToken }}' },
          }),
        },
        { AccessToken: { requiredType: 'string' } }
      )
    );
    assert.deepStrictEqual(model.unprotectedRequestParameters, [
      { parameter: 'AccessToken', usedIn: ['nodes.items.request.headers.X-Auth-Token'] },
    ]);
  });

  it('reports a credential-looking parameter in a substream parent request', () => {
    const model = parse(
      base(
        {
          items: {
            ...node({ method: 'GET', path: '/items/{{ stream_slice.id }}' }),
            partitionRouter: {
              type: 'substream',
              partitionField: 'id',
              parent: {
                key: 'id',
                request: {
                  method: 'GET',
                  path: '/parents',
                  queryParameters: { token: '{{ parameters.ParentToken }}' },
                },
              },
            },
          },
        },
        { ParentToken: { requiredType: 'string' } }
      )
    );
    assert.deepStrictEqual(model.unprotectedRequestParameters, [
      {
        parameter: 'ParentToken',
        usedIn: ['nodes.items.partitionRouter.parent.request.queryParameters.token'],
      },
    ]);
  });

  it('collects every place one parameter is used into a single report entry', () => {
    const model = parse(
      base(
        {
          items: node({
            method: 'GET',
            path: '/items',
            headers: { Authorization: 'Bearer {{ parameters.ApiKey }}' },
            queryParameters: { api_key: '{{ parameters.ApiKey }}' },
          }),
        },
        { ApiKey: { requiredType: 'string' } }
      )
    );
    assert.deepStrictEqual(model.unprotectedRequestParameters, [
      {
        parameter: 'ApiKey',
        usedIn: [
          'nodes.items.request.headers.Authorization',
          'nodes.items.request.queryParameters.api_key',
        ],
      },
    ]);
  });

  it('stays silent when the author already marked the request parameter SECRET', () => {
    const model = parse(
      base(
        {
          items: node({
            method: 'GET',
            path: '/items',
            queryParameters: { api_key: '{{ parameters.ApiKey }}' },
          }),
        },
        { ApiKey: { requiredType: 'string', attributes: ['SECRET'] } }
      )
    );
    assert.deepStrictEqual(model.unprotectedRequestParameters, []);
  });

  it('stays silent when authentication already auto-marked the parameter the request reuses', () => {
    const model = parse(
      base(
        {
          items: node({
            method: 'GET',
            path: '/items',
            queryParameters: { api_key: '{{ parameters.ApiKey }}' },
          }),
        },
        { ApiKey: { requiredType: 'string' } },
        {
          authentication: {
            type: 'apiKey',
            inject: { into: 'query', name: 'api_key', format: '{{ parameters.ApiKey }}' },
          },
        }
      )
    );
    assert.deepStrictEqual(attrs(model, 'ApiKey'), ['SECRET']);
    assert.deepStrictEqual(model.unprotectedRequestParameters, []);
  });

  it('does not report an undeclared request reference, which never resolves at run time', () => {
    const model = parse(
      base({
        items: node({
          method: 'GET',
          path: '/items',
          queryParameters: { api_key: '{{ parameters.GhostKey }}' },
        }),
      })
    );
    // DeclarativeSource._baseScope exposes only DECLARED parameters, so this placeholder
    // never renders a value — there is no credential to protect and nothing to warn about.
    assert.deepStrictEqual(model.unprotectedRequestParameters, []);
  });
});

// Three shapes that published cleanly and then misbehaved with nothing said at run time.
describe('ManifestParser shapes that fail only at run time', () => {
  const variant = change => {
    const m = JSON.parse(JSON.stringify(valid));
    change(m);
    return JSON.stringify(m);
  };

  // The path writer walked a dot-string one character at a time, so the date landed at
  // {"d":{"a":…}} and never reached the API, which then served its default range.
  it('refuses a dot-string incremental.request.startPath or endPath', () => {
    for (const key of ['startPath', 'endPath']) {
      const manifest = variant(m => {
        m.nodes.rates.incremental = {
          strategy: 'range',
          request: {
            into: 'body',
            startPath: ['date', 'from'],
            endPath: ['date', 'to'],
            [key]: 'date.from',
          },
        };
      });
      assert.throws(
        () => new ManifestParser().parse(manifest),
        new RegExp(`incremental\\.request\\.${key} must be an array of keys`)
      );
    }
  });

  it('refuses a dot-string exchange.tokenPath', () => {
    const manifest = variant(m => {
      m.authentication = {
        type: 'tokenExchange',
        exchange: { method: 'POST', url: 'https://api.example.com/token', tokenPath: 'data.token' },
        inject: { into: 'header', name: 'Authorization', format: 'Bearer {{ auth.token }}' },
      };
    });
    assert.throws(
      () => new ManifestParser().parse(manifest),
      /exchange\.tokenPath must be an array of keys/
    );
  });

  // A string startPage was concatenated instead of incremented: "1" asked for pages 11, 111.
  it('refuses a startPage that is not an integer', () => {
    const manifest = variant(m => {
      m.nodes.rates.pagination = { type: 'page', startPage: '1' };
    });
    assert.throws(
      () => new ManifestParser().parse(manifest),
      /pagination\.startPage must be an integer/
    );
  });

  // A pattern was compiled only when the first run or the first retry needed it.
  it('refuses an accounts.parse.split that is not a regular expression', () => {
    const manifest = variant(m => {
      m.accounts = { from: '{{ parameters.AppId }}', parse: { split: '(' } };
    });
    assert.throws(
      () => new ManifestParser().parse(manifest),
      /accounts\.parse\.split is not a valid regular expression/
    );
  });

  it('refuses a waitUntilTimeFromHeader regex that is not a regular expression', () => {
    const manifest = variant(m => {
      m.nodes.rates.errorHandler = {
        responseFilters: [{ httpCodes: [429], action: 'RETRY' }],
        backoff: { type: 'waitUntilTimeFromHeader', header: 'X-Reset', regex: '(' },
      };
    });
    assert.throws(
      () => new ManifestParser().parse(manifest),
      /waitUntilTimeFromHeader regex is not a valid regular expression/
    );
  });
});

// A run has no deadline, so these bounds are what keeps one publish from holding every
// unpinned Data Mart's run for days.
describe('ManifestParser waiting bounds', () => {
  const variant = change => {
    const m = JSON.parse(JSON.stringify(valid));
    change(m);
    return JSON.stringify(m);
  };

  it('refuses a rateLimit window longer than an hour', () => {
    const manifest = variant(m => {
      m.rateLimit = { requests: 1, perSeconds: 86400 };
    });
    assert.throws(
      () => new ManifestParser().parse(manifest),
      /rateLimit\.perSeconds must be at most 3600/
    );
  });

  it('refuses an async poll that could wait longer than the bounds allow', () => {
    const asyncNode = poll => ({
      destinationName: 'demo_rates',
      uniqueKeys: ['date'],
      fields: { date: { type: 'date' } },
      retriever: {
        type: 'async',
        submit: { method: 'POST', path: '/r', jobIdPath: ['id'] },
        poll: {
          method: 'GET',
          path: '/r/{{ job.id }}',
          statusPath: ['status'],
          readyValue: 'READY',
          resultUrlPath: ['url'],
          backoff: poll,
        },
        download: { recordPath: [] },
      },
    });
    for (const [backoff, message] of [
      [{ maxMs: 3_600_000 }, /poll\.backoff\.maxMs must be at most 300000/],
      [{ initialMs: 3_600_000 }, /poll\.backoff\.initialMs must be at most 300000/],
      [{ maxAttempts: 1_000_000 }, /poll\.backoff\.maxAttempts must be at most 1000/],
    ]) {
      const manifest = variant(m => {
        m.nodes.rates = asyncNode(backoff);
      });
      assert.throws(() => new ManifestParser().parse(manifest), message);
    }
  });
});

// A cleared codes field used to save [0]: no response has that status, so the filter never
// matched and its RETRY never ran, while Test and Publish passed.
describe('ManifestParser errorHandler status codes', () => {
  it('refuses a status code outside 100 to 599', () => {
    const m = JSON.parse(JSON.stringify(valid));
    m.nodes.rates.errorHandler = {
      responseFilters: [{ httpCodes: [0], messageContains: 'rate limit', action: 'RETRY' }],
    };
    assert.throws(
      () => new ManifestParser().parse(JSON.stringify(m)),
      /httpCodes must be HTTP status codes between 100 and 599/
    );
  });
});

// A Credential carries a manifest's key parameters, and a run keeps them inside requests.
describe('ManifestParser key parameters', () => {
  const manifest = ({ authentication, parameters, accounts, node = {} }) => ({
    version: '1.0',
    name: 'KeyConn',
    baseUrl: 'https://api.example.com',
    authentication,
    ...(accounts ? { accounts } : {}),
    parameters,
    nodes: {
      items: {
        request: { method: 'GET', path: '/items' },
        recordSelector: { recordPath: [] },
        fields: { id: { type: 'string' }, label: { type: 'string' } },
        ...node,
      },
    },
  });
  const parse = m => new ManifestParser().parse(JSON.stringify(m));
  const sorted = names => [...names].sort();
  const apiKeyAuth = {
    type: 'apiKey',
    inject: { into: 'header', name: 'X-Key', format: '{{ parameters.ApiKey }}' },
  };
  const withApiKey = extra =>
    manifest({ authentication: apiKeyAuth, parameters: { ApiKey: {}, Label: {} }, ...extra });

  it('keyParameters includes clientId and username referenced by authentication', () => {
    const oauth = parse(
      manifest({
        authentication: {
          type: 'oauth2',
          tokenUrl: 'https://oauth.example.com/token',
          clientId: '{{ parameters.ClientId }}',
          clientSecret: '{{ parameters.ClientSecret }}',
          refreshToken: '{{ parameters.RefreshToken }}',
          inject: { into: 'header', name: 'Authorization', format: 'Bearer {{ auth.token }}' },
        },
        parameters: { ClientId: {}, ClientSecret: {}, RefreshToken: {}, Region: {} },
      })
    );
    assert.deepStrictEqual(sorted(oauth.keyParameters), [
      'ClientId',
      'ClientSecret',
      'GeneratedRefreshToken',
      'RefreshToken',
    ]);

    const basic = parse(
      manifest({
        authentication: {
          type: 'basic',
          username: '{{ parameters.User }}',
          password: '{{ parameters.Password }}',
        },
        parameters: { User: {}, Password: {} },
      })
    );
    assert.deepStrictEqual(sorted(basic.keyParameters), ['Password', 'User']);
  });

  const selective = parameters =>
    manifest({
      authentication: {
        type: 'selective',
        selectionParameter: 'AuthType',
        authenticators: {
          key: apiKeyAuth,
          token: {
            type: 'bearer',
            inject: {
              into: 'header',
              name: 'Authorization',
              format: 'Bearer {{ parameters.Token }}',
            },
          },
        },
      },
      parameters,
    });

  it('keyParameters excludes the selective selectionParameter', () => {
    const model = parse(selective({ AuthType: {}, ApiKey: {}, Token: {} }));
    assert.deepStrictEqual(sorted(model.keyParameters), ['ApiKey', 'Token']);
  });

  it('keyParameterBranches lists each selective branch', () => {
    const model = parse(
      selective({ AuthType: {}, ApiKey: {}, Token: {}, Webhook: { attributes: ['SECRET'] } })
    );
    assert.deepStrictEqual(model.keyParameterBranches, {
      key: ['ApiKey', 'Webhook'],
      token: ['Token', 'Webhook'],
    });
    assert.strictEqual(parse(withApiKey()).keyParameterBranches, null);
  });

  it('keyParameterMisuse reports a key parameter in transformations.add', () => {
    const model = parse(
      withApiKey({
        node: {
          transformations: [{ type: 'add', field: 'label', value: '{{ parameters.ApiKey.0 }}' }],
        },
      })
    );
    assert.deepStrictEqual(model.keyParameterMisuse, [
      { parameter: 'ApiKey', node: 'items', position: 'transformations.add' },
    ]);
  });

  it('keyParameterMisuse reports an author-declared GeneratedRefreshToken in transformations.add', () => {
    const model = parse(
      manifest({
        authentication: {
          type: 'oauth2',
          tokenUrl: 'https://oauth.example.com/token',
          clientId: '{{ parameters.ClientId }}',
          clientSecret: '{{ parameters.ClientSecret }}',
          refreshToken: '{{ parameters.RefreshToken }}',
          inject: { into: 'header', name: 'Authorization', format: 'Bearer {{ auth.token }}' },
        },
        parameters: {
          ClientId: {},
          ClientSecret: {},
          RefreshToken: {},
          GeneratedRefreshToken: {},
        },
        node: {
          transformations: [
            { type: 'add', field: 'label', value: '{{ parameters.GeneratedRefreshToken }}' },
          ],
        },
      })
    );
    assert.deepStrictEqual(model.keyParameterMisuse, [
      { parameter: 'GeneratedRefreshToken', node: 'items', position: 'transformations.add' },
    ]);
  });

  it('keyParameterMisuse reports accounts.from', () => {
    const model = parse(withApiKey({ accounts: { from: '{{ parameters.ApiKey }}' } }));
    assert.deepStrictEqual(model.keyParameterMisuse, [
      { parameter: 'ApiKey', node: null, position: 'accounts.from' },
    ]);
  });

  it('keyParameterMisuse reports recordFilter, valueList and auth values in transformations.add', () => {
    const model = parse(
      withApiKey({
        node: {
          recordFilter: { path: ['id'], operator: 'inList', valuesFromParameter: 'ApiKey' },
          partitionRouter: { type: 'list', partitionField: 'k', valuesFromParameter: 'ApiKey' },
          transformations: [{ type: 'add', field: 'label', value: '{{ auth.token }}' }],
        },
      })
    );
    assert.deepStrictEqual(model.keyParameterMisuse, [
      { parameter: 'auth.token', node: 'items', position: 'transformations.add' },
      { parameter: 'ApiKey', node: 'items', position: 'recordFilter' },
      { parameter: 'ApiKey', node: 'items', position: 'valueList' },
    ]);
  });

  it('keyParameterMisuse reports a key parameter in any condition of a recordFilter array', () => {
    const model = parse(
      withApiKey({
        node: {
          recordFilter: [
            { path: ['id'], operator: 'isNotNull' },
            { path: ['id'], operator: 'inList', valuesFromParameter: 'ApiKey' },
          ],
        },
      })
    );
    assert.deepStrictEqual(model.keyParameterMisuse, [
      { parameter: 'ApiKey', node: 'items', position: 'recordFilter' },
    ]);
  });

  it('a non-key parameter in transformations.add is not misuse', () => {
    const model = parse(
      withApiKey({
        accounts: { from: '{{ parameters.Label }}' },
        node: {
          transformations: [{ type: 'add', field: 'label', value: '{{ parameters.Label }}' }],
        },
      })
    );
    assert.deepStrictEqual(model.keyParameterMisuse, []);
  });

  describe('optionsFrom', () => {
    const block = extra => ({
      request: { method: 'GET', path: '/accounts' },
      recordSelector: { recordPath: ['data'] },
      value: '{{ record.id }}',
      ...extra,
    });
    const manifestWith = (parameters, authentication) => ({
      version: '1.0',
      name: 'X',
      baseUrl: 'https://api.x.com',
      ...(authentication ? { authentication } : {}),
      parameters,
      nodes: {
        a: {
          request: { method: 'GET', path: '/a' },
          recordSelector: { recordPath: [] },
          fields: { id: { type: 'integer' } },
        },
      },
    });
    const parseWith = (parameters, options = { authoring: true }, authentication) =>
      new ManifestParser().parse(JSON.stringify(manifestWith(parameters, authentication)), options);
    const withBlock = (extra, param = {}) =>
      parseWith({ Account: { requiredType: 'string', optionsFrom: block(extra), ...param } });

    it('accepts request and value, and every optional key', () => {
      assert.doesNotThrow(() => withBlock({}));
      assert.doesNotThrow(() =>
        withBlock({
          label: '{{ record.name }}',
          pagination: { type: 'page', inject: { into: 'query', name: 'page' } },
          recordFilter: { path: ['id'], operator: 'isNotNull' },
          errorHandler: { responseFilters: [{ httpCodes: [429], action: 'RETRY' }] },
          partitionRouter: {
            type: 'list',
            partitionField: 'p',
            values: ['a'],
          },
        })
      );
    });

    it('refuses a missing request or value', () => {
      assert.throws(
        () => withBlock({ request: undefined }),
        /optionsFrom of parameter "Account" requires a request object/
      );
      assert.throws(
        () => withBlock({ value: undefined }),
        /optionsFrom of parameter "Account" requires a value template/
      );
    });

    it('refuses retriever, fields, transformations and incremental', () => {
      for (const key of ['retriever', 'fields', 'transformations', 'incremental']) {
        assert.throws(
          () => withBlock({ [key]: {} }),
          new RegExp(`optionsFrom of parameter "Account" does not support "${key}"`)
        );
      }
    });

    it('checks the inner keys with the node rules', () => {
      assert.throws(
        () => withBlock({ pagination: { type: 'zigzag' } }),
        /optionsFrom of parameter "Account" pagination\.type "zigzag" not supported/
      );
      assert.throws(
        () => withBlock({ recordSelector: { recordPath: 'data' } }),
        /optionsFrom of parameter "Account" recordSelector\.recordPath must be an array/
      );
    });

    it('refuses a request.method other than GET or POST', () => {
      assert.doesNotThrow(() =>
        withBlock({ request: { method: 'POST', path: '/accounts', body: {} } })
      );
      assert.throws(
        () => withBlock({ request: { method: 'DELETE', path: '/accounts' } }),
        /optionsFrom of parameter "Account" request\.method must be GET or POST/
      );
    });

    it('refuses dateWindow, account and node templates while authoring only', () => {
      for (const template of [
        '{{ dateWindow.start }}',
        '{{ account.id }}',
        '{{ node.selectedFields }}',
      ]) {
        const extra = { request: { method: 'GET', path: '/a', query: { q: template } } };
        assert.throws(
          () => withBlock(extra),
          /optionsFrom of parameter "Account" cannot use "\{\{ (dateWindow|account|node)/
        );
        assert.doesNotThrow(() =>
          parseWith({ Account: { requiredType: 'string', optionsFrom: block(extra) } }, {})
        );
      }
    });

    it('refuses a SECRET parameter, also one that authentication marked', () => {
      assert.throws(
        () => withBlock({}, { attributes: ['SECRET'] }),
        /optionsFrom of parameter "Account" cannot be used on a SECRET parameter/
      );
      assert.throws(
        () =>
          parseWith(
            { Account: { requiredType: 'string', optionsFrom: block({}) } },
            { authoring: true },
            {
              type: 'bearer',
              inject: {
                into: 'header',
                name: 'Authorization',
                format: 'Bearer {{ parameters.Account }}',
              },
            }
          ),
        /cannot be used on a SECRET parameter/
      );
    });

    it('refuses a non-string parameter and a static options list', () => {
      assert.throws(
        () => withBlock({}, { requiredType: 'number' }),
        /optionsFrom of parameter "Account" needs requiredType "string"/
      );
      assert.throws(
        () => withBlock({}, { options: ['a'] }),
        /optionsFrom of parameter "Account" cannot be used with a static "options" list/
      );
    });

    it('refuses a self-reference and two blocks that refer to each other', () => {
      assert.throws(
        () => withBlock({ request: { method: 'GET', path: '/a/{{ parameters.Account }}' } }),
        /optionsFrom of parameter "Account" refers to its own parameter/
      );
      const loop = to => ({
        requiredType: 'string',
        optionsFrom: block({ request: { method: 'GET', path: `/a/{{ parameters.${to} }}` } }),
      });
      assert.throws(
        () => parseWith({ A: loop('B'), B: loop('A') }),
        /optionsFrom of parameter "[AB]" and "[AB]" refer to each other/
      );
      assert.doesNotThrow(() =>
        parseWith({
          A: loop('B'),
          B: { requiredType: 'string', isRequired: true },
        })
      );
    });

    it('refuses an optionsFrom that is not an object', () => {
      for (const bad of [[], 'x']) {
        assert.throws(
          () => parseWith({ Account: { requiredType: 'string', optionsFrom: bad } }),
          /optionsFrom of parameter "Account" must be an object/
        );
      }
    });

    it('refuses a value or label that is not a template string', () => {
      assert.throws(
        () => withBlock({ value: 5 }),
        /optionsFrom of parameter "Account" requires a value template string/
      );
      assert.throws(
        () => withBlock({ value: '' }),
        /optionsFrom of parameter "Account" requires a value template string/
      );
      assert.throws(
        () => withBlock({ label: 5 }),
        /optionsFrom of parameter "Account" label must be a template string/
      );
    });

    it('refuses a cycle of three blocks', () => {
      const link = to => ({
        requiredType: 'string',
        optionsFrom: block({ request: { method: 'GET', path: `/a/{{ parameters.${to} }}` } }),
      });
      assert.throws(
        () => parseWith({ A: link('B'), B: link('C'), C: link('A') }),
        /optionsFrom of parameter "[ABC]" and "[ABC]" refer to each other/
      );
    });

    it('checks 30 blocks that each refer to every later block in less than 1 s', () => {
      const names = Array.from({ length: 30 }, (_, i) => `P${i}`);
      const linked = names.map((name, i) => ({
        requiredType: 'string',
        optionsFrom: block({
          request: {
            method: 'GET',
            path: '/a',
            query: Object.fromEntries(
              names.slice(i + 1).map(next => [next, `{{ parameters.${next} }}`])
            ),
          },
        }),
      }));
      const parameters = Object.fromEntries(names.map((name, i) => [name, linked[i]]));
      const started = Date.now();
      assert.doesNotThrow(() => parseWith(parameters));
      assert.ok(Date.now() - started < 1000);
      const back = {
        ...parameters,
        P29: {
          requiredType: 'string',
          optionsFrom: block({ request: { method: 'GET', path: '/a/{{ parameters.P0 }}' } }),
        },
      };
      assert.throws(
        () => parseWith(back),
        /optionsFrom of parameter "P\d+" and "P\d+" refer to each other/
      );
    });

    it('counts valuesFromParameter as a reference', () => {
      const list = from => ({
        requiredType: 'string',
        optionsFrom: block({
          partitionRouter: { type: 'list', partitionField: 'p', valuesFromParameter: from },
        }),
      });
      const inList = from => ({
        requiredType: 'string',
        optionsFrom: block({
          recordFilter: [{ path: ['id'], operator: 'inList', valuesFromParameter: from }],
        }),
      });
      for (const make of [list, inList]) {
        assert.deepEqual(
          parseWith({ Parent: { requiredType: 'string' }, Account: make('Parent') }).parameters
            .Account.optionsDependsOn,
          ['Parent']
        );
        assert.throws(
          () => parseWith({ Account: make('Account') }),
          /optionsFrom of parameter "Account" refers to its own parameter/
        );
        assert.throws(
          () => parseWith({ A: make('B'), B: make('A') }),
          /optionsFrom of parameter "[AB]" and "[AB]" refer to each other/
        );
      }
    });

    it('refuses a partitionRouter.parent.request.method other than GET or POST', () => {
      const parent = method => ({
        partitionRouter: {
          type: 'substream',
          partitionField: 'p',
          parent: {
            request: { method, path: '/parents' },
            recordSelector: { recordPath: [] },
            key: 'id',
          },
        },
      });
      assert.doesNotThrow(() => withBlock(parent('POST')));
      assert.throws(
        () => withBlock(parent('DELETE')),
        /optionsFrom of parameter "Account" partitionRouter\.parent\.request\.method must be GET or POST/
      );
    });

    describe('marks', () => {
      const accountsManifest = (parameters, accounts) =>
        new ManifestParser().parse(JSON.stringify({ ...manifestWith(parameters), accounts }), {
          authoring: true,
        });
      const account = { requiredType: 'string', optionsFrom: block({}) };

      it('adds DYNAMIC_OPTIONS and keeps the author attributes', () => {
        const { parameters } = parseWith({ Account: { ...account, attributes: ['ADVANCED'] } });
        assert.deepEqual(parameters.Account.attributes, ['ADVANCED', 'DYNAMIC_OPTIONS']);
        assert.deepEqual(parseWith({ Account: account }).parameters.Account.attributes, [
          'DYNAMIC_OPTIONS',
        ]);
      });

      it('adds MULTIPLE and parse.strip for an exact accounts.from, never parse.prefix', () => {
        for (const from of ['{{ parameters.Account }}', ' {{parameters.Account}} ']) {
          const m = accountsManifest(
            { Account: account },
            { from, parse: { strip: '-', prefix: 'act_' } }
          );
          assert.deepEqual(m.parameters.Account.attributes, ['DYNAMIC_OPTIONS', 'MULTIPLE']);
          assert.deepEqual(m.parameters.Account.parse, { strip: '-' });
          assert.equal(m.accountsSplitWarning, null);
        }
        const bare = accountsManifest({ Account: account }, { from: '{{ parameters.Account }}' });
        assert.equal(bare.parameters.Account.parse, undefined);
      });

      it('adds nothing for another template or a parameter without optionsFrom', () => {
        const other = accountsManifest(
          { Account: account, Other: { requiredType: 'string' } },
          { from: '{{ parameters.Account }},{{ parameters.Other }}' }
        );
        assert.deepEqual(other.parameters.Account.attributes, ['DYNAMIC_OPTIONS']);
        assert.equal(other.accountsSplitWarning, null);
        const plain = accountsManifest(
          { Other: { requiredType: 'string' } },
          { from: '{{ parameters.Other }}' }
        );
        assert.equal(plain.parameters.Other.attributes, undefined);
      });

      it('lists optionsDependsOn without key parameters and without the parameter', () => {
        const m = parseWith(
          {
            Token: { requiredType: 'string', attributes: ['SECRET'] },
            Parent: { requiredType: 'string' },
            Account: {
              requiredType: 'string',
              optionsFrom: block({
                request: {
                  method: 'GET',
                  path: '/a/{{ parameters.Parent }}',
                  headers: { 'X-T': '{{ parameters.Token }}' },
                },
              }),
            },
          },
          { authoring: true }
        );
        assert.deepEqual(m.parameters.Account.optionsDependsOn, ['Parent']);
      });

      it('lists the selection parameter of a selective authentication in optionsDependsOn', () => {
        const m = parseWith(
          {
            AuthMode: { requiredType: 'string' },
            Key: { requiredType: 'string', attributes: ['SECRET'] },
            Account: { requiredType: 'string', optionsFrom: block() },
          },
          { authoring: true },
          {
            type: 'selective',
            selectionParameter: 'AuthMode',
            authenticators: {
              apikey: {
                type: 'apiKey',
                inject: { into: 'header', name: 'X-API-Key', format: '{{ parameters.Key }}' },
              },
            },
          }
        );
        assert.deepEqual(m.parameters.Account.optionsDependsOn, ['AuthMode']);
      });

      it('lists only declared parameters in optionsDependsOn', () => {
        const m = parseWith({
          Parent: { requiredType: 'string' },
          Account: {
            requiredType: 'string',
            optionsFrom: block({
              request: {
                method: 'GET',
                path: '/a/{{ parameters.Nope }}',
                queryParameters: { p: '{{ parameters.Parent }}' },
              },
            }),
          },
        });
        assert.deepEqual(m.parameters.Account.optionsDependsOn, ['Parent']);
      });

      it('warns when MULTIPLE was added and accounts.parse.split does not split a,b', () => {
        const warn = accountsManifest(
          { Account: account },
          { from: '{{ parameters.Account }}', parse: { split: '\\|' } }
        );
        assert.equal(
          warn.accountsSplitWarning,
          'Parameter "Account" takes more than one value, but accounts.parse.split does not split "a,b". A run reads the picked values as one account.'
        );
        const fine = accountsManifest(
          { Account: account },
          { from: '{{ parameters.Account }}', parse: { split: ',' } }
        );
        assert.equal(fine.accountsSplitWarning, null);
        const notMultiple = accountsManifest(
          { Account: account },
          { from: 'x{{ parameters.Account }}', parse: { split: '\\|' } }
        );
        assert.equal(notMultiple.accountsSplitWarning, null);
      });
    });

    describe('key parameters and credentials', () => {
      const secret = { requiredType: 'string', attributes: ['SECRET'] };
      const misuseOf = (extra, token = 'Token') =>
        parseWith({
          [token]: secret,
          Account: { requiredType: 'string', optionsFrom: block(extra) },
        }).keyParameterMisuse;

      it('reports a key parameter in value, label, recordFilter and valueList', () => {
        const ref = '{{ parameters.Token }}';
        assert.deepEqual(misuseOf({ value: `${ref}` }), [
          { parameter: 'Token', node: 'optionsFrom:Account', position: 'value' },
        ]);
        assert.deepEqual(misuseOf({ label: `x ${ref}` }), [
          { parameter: 'Token', node: 'optionsFrom:Account', position: 'label' },
        ]);
        assert.deepEqual(
          misuseOf({
            recordFilter: { path: ['id'], operator: 'inList', valuesFromParameter: 'Token' },
          }),
          [{ parameter: 'Token', node: 'optionsFrom:Account', position: 'recordFilter' }]
        );
        assert.deepEqual(
          misuseOf({
            partitionRouter: { type: 'list', partitionField: 'p', valuesFromParameter: 'Token' },
          }),
          [{ parameter: 'Token', node: 'optionsFrom:Account', position: 'valueList' }]
        );
        assert.deepEqual(misuseOf({}), []);
      });

      it('warns about a credential-like parameter in optionsFrom requests', () => {
        const m = parseWith({
          ApiToken: { requiredType: 'string' },
          Account: {
            requiredType: 'string',
            optionsFrom: block({
              request: { method: 'GET', path: '/a', headers: { A: '{{ parameters.ApiToken }}' } },
              partitionRouter: {
                type: 'substream',
                partitionField: 'p',
                parent: {
                  request: {
                    method: 'GET',
                    path: '/p',
                    headers: { B: '{{ parameters.ApiToken }}' },
                  },
                  recordSelector: { recordPath: [] },
                  key: 'id',
                },
              },
            }),
          },
        });
        assert.deepEqual(m.unprotectedRequestParameters, [
          {
            parameter: 'ApiToken',
            usedIn: [
              'parameters.Account.optionsFrom.partitionRouter.parent.request.headers.B',
              'parameters.Account.optionsFrom.request.headers.A',
            ],
          },
        ]);
      });
    });
  });
});
