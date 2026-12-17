import path from 'path';
import { fileURLToPath } from 'url';
import vm from 'vm';
import { beforeEach, describe, expect, it } from 'vitest';
import { AbstractSource } from '../../../src/Core/AbstractSource.js';
import { loadGasClass } from '../../support/loadGasClass.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// The real backoff adds jitter and really waits; record what was asked for instead.
const delays = [];
loadGasClass(path.join(__dirname, '../../../src/Sources/TikTokAds/TiktokMarketingApiProvider.js'), {
  AsyncUtils: {
    delay: async ms => {
      delays.push(ms);
    },
    backoffDelay: (initialDelayMs, attemptNumber) => initialDelayMs * 2 ** (attemptNumber - 1),
  },
  LOG_LEVEL: { INFO: 'INFO', WARN: 'WARN', ERROR: 'ERROR' },
  AbstractSource,
});

const TiktokMarketingApiProvider = vm.runInThisContext('TiktokMarketingApiProvider');

const SERVICE_ERROR = {
  code: 50002,
  message: 'Service Error: RPCError{Method:[GetAdByIds]}',
  request_id: '20261215033033ABC',
};
const THROTTLED = { code: 40100, message: 'Requests made too frequently' };
const OK = { code: 0, message: 'OK', data: { list: [{ ad_id: '1' }] } };

/** As Node's fetch reports a network failure: the reason is only in `cause`. */
const networkError = () =>
  new TypeError('fetch failed', {
    cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }),
  });

const answer = (body, status = 200) => ({
  status,
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});

/** Answers each call with the next item; the last one repeats. An Error is thrown. */
const stubFetch = (...answers) => {
  let calls = 0;
  globalThis.fetch = async () => {
    const next = answers[Math.min(calls, answers.length - 1)];
    calls++;
    if (next instanceof Error) throw next;
    return next;
  };
  return () => calls;
};

/** @param {{maxAttempts?: number, initialDelay?: number}} [retry] what the source passes in */
const providerWith = retry => {
  const logs = [];
  const context = { log: (level, message) => logs.push({ level, message }) };
  const provider = new TiktokMarketingApiProvider('app', 'token', 'secret', false, context, retry);
  return { provider, logs };
};

const request = provider => provider.makeRequest({ url: 'x', method: 'GET' });

describe('makeRequest retries', () => {
  beforeEach(() => {
    delays.length = 0;
  });

  it('retries a TikTok service error and returns the next successful answer', async () => {
    const calls = stubFetch(answer(SERVICE_ERROR), answer(OK));
    const { provider } = providerWith({ maxAttempts: 3, initialDelay: 5000 });

    const result = await request(provider);

    expect(result.data.list).toEqual([{ ad_id: '1' }]);
    expect(calls()).toBe(2);
    expect(delays).toEqual([5000]);
  });

  it('logs a retry as information, with the request ID and the advertiser', async () => {
    stubFetch(answer(SERVICE_ERROR), answer(OK));
    const { provider, logs } = providerWith({ maxAttempts: 3, initialDelay: 5000 });

    await provider.getAds('777', ['ad_id']);

    expect(logs).toEqual([
      {
        level: 'INFO',
        message:
          'TikTok API error: Service Error: RPCError{Method:[GetAdByIds]} (code 50002), ' +
          'request ID 20261215033033ABC. Retrying for advertiser 777 in 5000ms (attempt 1/3)',
      },
    ]);
  });

  it('gives up after the allowed attempts and hands the request ID to the caller', async () => {
    const calls = stubFetch(answer(SERVICE_ERROR));
    const { provider, logs } = providerWith({ maxAttempts: 3, initialDelay: 5000 });

    const error = await request(provider).catch(e => e);

    expect(calls()).toBe(3);
    expect(delays).toEqual([5000, 10000]);
    expect(error.message).toBe(
      'TikTok API error: Service Error: RPCError{Method:[GetAdByIds]} (code 50002)'
    );
    expect(error.requestId).toBe('20261215033033ABC');
    expect(error.isWarning).toBe(false);
    // Only the two retries: the caller knows the advertiser, so it reports the final failure.
    expect(logs).toHaveLength(2);
  });

  // AbstractConnector._keepsFailing compares messages to let a failing account sit out.
  it('keeps the error message the same when only the request ID differs', async () => {
    const { provider } = providerWith({ maxAttempts: 1 });

    stubFetch(answer({ ...SERVICE_ERROR, request_id: 'first' }));
    const first = await request(provider).catch(e => e);
    stubFetch(answer({ ...SERVICE_ERROR, request_id: 'second' }));
    const second = await request(provider).catch(e => e);

    expect(second.message).toBe(first.message);
  });

  it('makes a single attempt when the caller allows one', async () => {
    const calls = stubFetch(answer(SERVICE_ERROR));
    const { provider } = providerWith({ maxAttempts: 1 });

    await request(provider).catch(e => e);

    expect(calls()).toBe(1);
    expect(delays).toEqual([]);
  });

  it('keeps its own defaults when the caller passes no retry budget', async () => {
    const calls = stubFetch(answer(SERVICE_ERROR));
    const provider = new TiktokMarketingApiProvider('app', 'token', 'secret');

    await request(provider).catch(e => e);

    expect(calls()).toBe(3);
    expect(delays).toEqual([1000, 2000]);
  });

  it('does not retry a request that TikTok rejected', async () => {
    const calls = stubFetch(answer({ code: 40002, message: 'Missing required field(s)' }));
    const { provider } = providerWith();

    const error = await request(provider).catch(e => e);

    expect(calls()).toBe(1);
    expect(delays).toEqual([]);
    expect(error.message).toBe('TikTok API error: Missing required field(s) (code 40002)');
  });

  it('does not retry a permission error and keeps it a warning', async () => {
    const calls = stubFetch(
      answer({ code: 40001, message: 'No permission to operate advertiser: 123' })
    );
    const { provider, logs } = providerWith();

    const error = await request(provider).catch(e => e);

    expect(calls()).toBe(1);
    expect(error.isWarning).toBe(true);
    expect(logs).toEqual([]);
  });

  it('retries a request that never got an answer', async () => {
    const calls = stubFetch(networkError(), answer(OK));
    const { provider } = providerWith();

    const result = await request(provider);

    expect(result.code).toBe(0);
    expect(calls()).toBe(2);
  });

  it('names the network reason in the retry notice and in the final error', async () => {
    stubFetch(networkError());
    const { provider, logs } = providerWith({ maxAttempts: 2, initialDelay: 5000 });

    const error = await request(provider).catch(e => e);

    expect(error.message).toBe('fetch failed (ECONNRESET: read ECONNRESET)');
    expect(logs.map(log => log.message)).toEqual([
      'fetch failed (ECONNRESET: read ECONNRESET). Retrying in 5000ms (attempt 1/2)',
    ]);
  });

  it('does not retry a request that fetch refused to send', async () => {
    // Node's own rejection of a header value, so the test follows what fetch really throws.
    let calls = 0;
    globalThis.fetch = async (_url, options) => {
      calls++;
      new Headers(options.headers);
    };
    const provider = new TiktokMarketingApiProvider('app', 'to\nken', 'secret');

    const error = await request(provider).catch(e => e);

    expect(error).toBeInstanceOf(TypeError);
    expect(calls).toBe(1);
    expect(delays).toEqual([]);
  });

  it('names the advertiser when the advertiser itself is requested', async () => {
    stubFetch(answer(SERVICE_ERROR), answer(OK));
    const { provider, logs } = providerWith();

    await provider.getAdvertisers('777');

    expect(logs[0].message).toContain('Retrying for advertiser 777 in');
  });

  it('names no advertiser when a list of them is requested', async () => {
    stubFetch(answer(SERVICE_ERROR), answer(OK));
    const { provider, logs } = providerWith();

    await provider.getAdvertisers(['777', '888']);

    expect(logs[0].message).toContain('Retrying in');
  });

  it('fails with the rate-limit error when every attempt was throttled', async () => {
    const calls = stubFetch(answer(THROTTLED));
    const { provider } = providerWith();

    const error = await request(provider).catch(e => e);

    expect(calls()).toBe(3);
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toContain('code 40100');
  });

  it('throws at once an error that is not about the answer', async () => {
    const calls = stubFetch(answer(OK));
    const { provider } = providerWith();
    const circular = {};
    circular.self = circular;

    const error = await provider
      .makeRequest({ url: 'x', method: 'POST', data: circular })
      .catch(e => e);

    expect(error).toBeInstanceOf(TypeError);
    expect(calls()).toBe(0);
    expect(delays).toEqual([]);
  });
});

describe('makeRequest with an answer that is not HTTP 200', () => {
  beforeEach(() => {
    delays.length = 0;
  });

  it.each([
    ['a server error', answer('Bad Gateway', 502)],
    ['a throttled request that carries the TikTok code', answer(THROTTLED, 429)],
    ['a throttled request without a TikTok body', answer('Too Many Requests', 429)],
    ['a request that timed out', answer('Request Timeout', 408)],
    ['a service error sent with a client status', answer(SERVICE_ERROR, 400)],
  ])('retries %s', async (_name, failure) => {
    const calls = stubFetch(failure, answer(OK));
    const { provider } = providerWith();

    const result = await request(provider);

    expect(result.code).toBe(0);
    expect(calls()).toBe(2);
  });

  it('does not retry a client error and names the status', async () => {
    const calls = stubFetch(answer('404 page not found', 404));
    const { provider } = providerWith();

    const error = await request(provider).catch(e => e);

    expect(calls()).toBe(1);
    expect(error.message).toBe('TikTok API error: HTTP 404: 404 page not found');
  });

  it('builds the message from the TikTok code when the body has one', async () => {
    const calls = stubFetch(
      answer({ code: 40002, message: 'Missing required field(s)', request_id: 'R1' }, 400)
    );
    const { provider } = providerWith();

    const error = await request(provider).catch(e => e);

    expect(calls()).toBe(1);
    expect(error.message).toBe('TikTok API error: Missing required field(s) (code 40002)');
    expect(error.requestId).toBe('R1');
  });

  it('keeps only the start of a long body in the message', async () => {
    stubFetch(answer('x'.repeat(5000), 502));
    const { provider } = providerWith({ maxAttempts: 1 });

    const error = await request(provider).catch(e => e);

    expect(error.message).toBe(`TikTok API error: HTTP 502: ${'x'.repeat(300)}`);
  });
});

describe('makeRequest with an HTTP 200 answer that is not a TikTok answer', () => {
  beforeEach(() => {
    delays.length = 0;
  });

  it('retries a body that was cut off', async () => {
    const calls = stubFetch(answer('{"code":0,"da'), answer(OK));
    const { provider } = providerWith();

    const result = await request(provider);

    expect(result.code).toBe(0);
    expect(calls()).toBe(2);
  });

  it('fails with a TikTok error, not a TypeError, when the body is null', async () => {
    const calls = stubFetch(answer('null'));
    const { provider } = providerWith();

    const error = await request(provider).catch(e => e);

    expect(calls()).toBe(3);
    expect(error).not.toBeInstanceOf(TypeError);
    expect(error.message).toBe('TikTok API error: HTTP 200: null');
  });

  it.each(['{"code":null}', '{"code":"INTERNAL_ERROR"}'])(
    'treats %s as a broken answer: a TikTok code is a number',
    async body => {
      const calls = stubFetch(answer(body));
      const { provider } = providerWith();

      const error = await request(provider).catch(e => e);

      expect(calls()).toBe(3);
      expect(error.message).toBe(`TikTok API error: HTTP 200: ${body}`);
    }
  );
});
