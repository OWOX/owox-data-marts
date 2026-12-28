import assert from 'node:assert';
import { describe, it } from 'node:test';
import { AsyncRetriever } from '../../src/Core/Declarative/AsyncRetriever.js';
import { RecordSelector } from '../../src/Core/Declarative/RecordSelector.js';
import { SsrfGuard } from '../../src/Core/Declarative/SsrfGuard.js';

// Stub DNS so SsrfGuard never hits the network. The download host resolves to a
// public IP; literal private IPs are echoed back (caught by the literal check).
const stubDns = async host => {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return [{ address: host, family: 4 }];
  return [{ address: '93.184.216.34', family: 4 }];
};
const guardFor = (hosts, plainHttpHosts) =>
  new SsrfGuard(hosts, { plainHttpHosts, lookup: stubDns });

describe('AsyncRetriever', () => {
  it('submits, polls until READY, downloads, and extracts', async () => {
    const sent = [];
    const requester = {
      async send(spec, scope) {
        // The poll path is marked opaque (it already carries the response-derived
        // job id and must not be rendered again), so read it through String().
        const path = String(spec.path);
        sent.push(path);
        if (path === '/reports') return { id: 'JOB1' };
        if (path === '/reports/JOB1/status') {
          return sent.filter(p => p.includes('status')).length < 2
            ? { status: 'PENDING' }
            : { status: 'READY', location_json: 'https://cdn.example/JOB1.json' };
        }
        throw new Error(`unexpected path ${path}`);
      },
    };
    const httpClient = {
      async urlFetchWithRetry(url) {
        assert.strictEqual(url, 'https://cdn.example/JOB1.json');
        return {
          async json() {
            return { rows: [{ a: 1 }, { a: 2 }] };
          },
        };
      },
    };
    const retriever = new AsyncRetriever({
      requester,
      httpClient,
      ssrfGuard: guardFor([]),
      recordSelector: new RecordSelector({ recordPath: ['rows'] }),
      config: {
        submit: { method: 'POST', path: '/reports', body: {}, jobIdPath: ['id'] },
        poll: {
          method: 'GET',
          path: '/reports/{{ job.id }}/status',
          statusPath: ['status'],
          readyValue: 'READY',
          failedValue: 'FAILED',
          resultUrlPath: ['location_json'],
          backoff: { initialMs: 1, maxMs: 1, maxAttempts: 5 },
        },
        download: { format: 'json', recordPath: ['rows'] },
      },
      sleep: async () => {},
    });

    const records = await retriever.run({ parameters: {} });
    assert.deepStrictEqual(records, [{ a: 1 }, { a: 2 }]);
  });

  it('passes a per-hop validator (assertPublicHttps) to the download fetch so redirects re-validate', async () => {
    let capturedValidate;
    const requester = {
      async send(spec) {
        if (spec.path === '/reports') return { id: 'JOB1' };
        return { status: 'READY', location_json: 'https://cdn.example/JOB1.json' };
      },
    };
    const httpClient = {
      async urlFetchWithRetry(url, options, validate) {
        capturedValidate = validate;
        return {
          async json() {
            return { rows: [{ a: 1 }] };
          },
        };
      },
    };
    const retriever = new AsyncRetriever({
      requester,
      httpClient,
      ssrfGuard: guardFor([]),
      recordSelector: new RecordSelector({ recordPath: ['rows'] }),
      config: {
        submit: { method: 'POST', path: '/reports', body: {}, jobIdPath: ['id'] },
        poll: {
          method: 'GET',
          path: '/reports/{{ job.id }}/status',
          statusPath: ['status'],
          readyValue: 'READY',
          failedValue: 'FAILED',
          resultUrlPath: ['location_json'],
          backoff: { initialMs: 1, maxMs: 1, maxAttempts: 5 },
        },
        download: { format: 'json', recordPath: ['rows'] },
      },
      sleep: async () => {},
    });
    await retriever.run({ parameters: {} });
    assert.strictEqual(
      typeof capturedValidate,
      'function',
      'AsyncRetriever must thread a validate callback'
    );
    // The validator enforces public-https (no allowlist) on a redirect Location:
    await assert.doesNotReject(() => capturedValidate('https://cdn.other.example/r.json'));
    await assert.rejects(() => capturedValidate('https://169.254.169.254/r'), /blocked IP/);
  });

  it('throws when the job reports FAILED', async () => {
    const requester = {
      async send(spec) {
        if (spec.path === '/reports') return { id: 'J' };
        return { status: 'FAILED' };
      },
    };
    const retriever = new AsyncRetriever({
      requester,
      httpClient: {
        async urlFetchWithRetry() {
          throw new Error('no download');
        },
      },
      ssrfGuard: guardFor([]),
      recordSelector: new RecordSelector({ recordPath: ['rows'] }),
      config: {
        submit: { method: 'POST', path: '/reports', body: {}, jobIdPath: ['id'] },
        poll: {
          method: 'GET',
          path: '/reports/{{ job.id }}/status',
          statusPath: ['status'],
          readyValue: 'READY',
          failedValue: 'FAILED',
          resultUrlPath: ['location_json'],
          backoff: { initialMs: 1, maxMs: 1, maxAttempts: 5 },
        },
        download: { format: 'json', recordPath: ['rows'] },
      },
      sleep: async () => {},
    });
    await assert.rejects(() => retriever.run({ parameters: {} }), /job failed/i);
  });
});

/** An async retriever whose polls answer from `statuses`, one per attempt, then READY-less. */
function pollingRetriever({ poll, statuses }) {
  let polls = 0;
  const requester = {
    async send(spec) {
      if (spec.path === '/reports') return { id: 'J' };
      return statuses[Math.min(polls++, statuses.length - 1)];
    },
  };
  return new AsyncRetriever({
    requester,
    httpClient: {
      async urlFetchWithRetry() {
        return {
          async json() {
            return { rows: [{ a: 1 }] };
          },
        };
      },
    },
    ssrfGuard: guardFor([]),
    recordSelector: new RecordSelector({ recordPath: ['rows'] }),
    config: {
      submit: { method: 'POST', path: '/reports', body: {}, jobIdPath: ['id'] },
      poll: {
        method: 'GET',
        path: '/reports/{{ job.id }}/status',
        statusPath: ['status'],
        resultUrlPath: ['url'],
        backoff: { initialMs: 1, maxMs: 1, maxAttempts: 3 },
        ...poll,
      },
      download: { format: 'json', recordPath: ['rows'] },
    },
    sleep: async () => {},
  });
}

describe('AsyncRetriever — a poll without a status', () => {
  // failedValue is optional and the builder leaves it unset; a poll that carries no status yet
  // (a queued job, or a statusPath with a typo) matched it as undefined === undefined.
  it('keeps polling while the status is missing and no failedValue is set', async () => {
    const retriever = pollingRetriever({
      poll: { readyValue: 'READY' },
      statuses: [{}, { status: 'READY', url: 'https://cdn.example/J.json' }],
    });

    assert.deepStrictEqual(await retriever.run({ parameters: {} }), [{ a: 1 }]);
  });

  it('names poll.statusPath when no poll ever carried a status', async () => {
    const retriever = pollingRetriever({ poll: { readyValue: 'READY' }, statuses: [{}] });

    await assert.rejects(
      () => retriever.run({ parameters: {} }),
      /no status at poll\.statusPath \["status"\] in any of 3 polls/
    );
  });
});

// The builder saves readyValue and failedValue as the text typed, so an API answering
// {"done": true} or {"status": 2} never matched "true" or "2", and the job ran out its polls.
describe('AsyncRetriever — a status that is not a string', () => {
  it('reads a boolean or a number status as ready when its text matches readyValue', async () => {
    for (const status of [true, 2]) {
      const retriever = pollingRetriever({
        poll: { readyValue: String(status) },
        statuses: [{ status, url: 'https://cdn.example/J.json' }],
      });

      assert.deepStrictEqual(await retriever.run({ parameters: {} }), [{ a: 1 }]);
    }
  });

  it('reads a number status as failed when its text matches failedValue', async () => {
    const retriever = pollingRetriever({
      poll: { readyValue: '2', failedValue: '3' },
      statuses: [{ status: 3 }],
    });

    await assert.rejects(() => retriever.run({ parameters: {} }), /job failed \(status "3"\)/);
  });
});

describe('AsyncRetriever — the scheme of the download', () => {
  /** Runs a job whose API is at `baseUrl` and whose download answers with `redirect`, if any. */
  const download = async ({ baseUrl, resultUrl, redirect }) => {
    const requested = [];
    const retriever = pollingRetriever({
      poll: { readyValue: 'READY' },
      statuses: [{ status: 'READY', url: resultUrl }],
    });
    retriever.requester.baseUrl = baseUrl;
    retriever.ssrfGuard = guardFor([], ['tracker.example.com']);
    retriever.httpClient = {
      async urlFetchWithRetry(url, options, validate) {
        requested.push(url);
        if (redirect) {
          await validate(redirect, url);
          requested.push(redirect);
        }
        return { json: async () => ({ rows: [{ a: 1 }] }) };
      },
    };
    const error = await retriever.run({ parameters: {} }).then(
      () => null,
      e => e
    );
    return { requested, message: error?.message };
  };

  it('follows a download redirect from http to https', async () => {
    const resultUrl = 'http://tracker.example.com/r.json';
    const redirect = 'https://tracker.example.com/r.json';
    assert.deepStrictEqual(
      await download({ baseUrl: 'http://tracker.example.com', resultUrl, redirect }),
      { requested: [resultUrl, redirect], message: undefined }
    );
  });

  it('refuses an http download link from an https API', async () => {
    assert.deepStrictEqual(
      await download({
        baseUrl: 'https://api.example.com',
        resultUrl: 'http://tracker.example.com/r.json?sig=1',
      }),
      {
        requested: [],
        message:
          'The API at https://api.example.com gave the address http://tracker.example.com. ' +
          'A connector that uses HTTPS does not send requests over HTTP.',
      }
    );
  });

  it('refuses a download redirect from https to http', async () => {
    const resultUrl = 'https://cdn.example/r.json?sig=1';
    assert.deepStrictEqual(
      await download({
        baseUrl: 'http://tracker.example.com',
        resultUrl,
        redirect: 'http://tracker.example.com/r.json?sig=1',
      }),
      {
        requested: [resultUrl],
        message:
          'The API at https://cdn.example gave the address http://tracker.example.com. ' +
          'A connector that uses HTTPS does not send requests over HTTP.',
      }
    );
  });
});
