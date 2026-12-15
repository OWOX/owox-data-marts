import path from 'path';
import { fileURLToPath } from 'url';
import vm from 'vm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
});

const TiktokMarketingApiProvider = vm.runInThisContext('TiktokMarketingApiProvider');

const SERVICE_ERROR = {
  code: 50002,
  message: 'Service Error: RPCError{Method:[GetAdByIds]}',
  request_id: '20261215033033ABC',
};
const OK = { code: 0, message: 'OK', data: { list: [{ ad_id: '1' }] } };

const answer = (json, status = 200) => ({
  status,
  text: async () => (typeof json === 'string' ? json : JSON.stringify(json)),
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

const providerWith = (parameters = {}) => {
  const logs = [];
  const context = {
    log: (level, message) => logs.push({ level, message }),
    getParameter: name => (name in parameters ? { value: parameters[name] } : undefined),
  };
  const provider = new TiktokMarketingApiProvider('app', 'token', 'secret', false, context);
  return { provider, logs };
};

const request = provider => provider.makeRequest({ url: 'x', method: 'GET' });

describe('makeRequest retries', () => {
  beforeEach(() => {
    delays.length = 0;
  });

  afterEach(() => {
    delete process.env.OW_TEST;
  });

  it('retries a TikTok service error and returns the next successful answer', async () => {
    const calls = stubFetch(answer(SERVICE_ERROR), answer(OK));
    const { provider } = providerWith({ MaxFetchRetries: 3, InitialRetryDelay: 5000 });

    const result = await request(provider);

    expect(result.data.list).toEqual([{ ad_id: '1' }]);
    expect(calls()).toBe(2);
    expect(delays).toEqual([5000]);
  });

  it('logs a retry as information, not as a warning of the run', async () => {
    stubFetch(answer(SERVICE_ERROR), answer(OK));
    const { provider, logs } = providerWith();

    await request(provider);

    expect(logs).toHaveLength(1);
    expect(logs[0].level).toBe('INFO');
    expect(logs[0].message).toContain('attempt 1/3');
  });

  it('gives up after MaxFetchRetries attempts and reports the code and the request ID', async () => {
    const calls = stubFetch(answer(SERVICE_ERROR));
    const { provider, logs } = providerWith({ MaxFetchRetries: 3, InitialRetryDelay: 5000 });

    const error = await request(provider).catch(e => e);

    expect(calls()).toBe(3);
    expect(delays).toEqual([5000, 10000]);
    expect(error.message).toBe(
      'TikTok API error: Service Error: RPCError{Method:[GetAdByIds]} (code 50002)'
    );
    expect(error.isWarning).toBe(false);
    expect(logs.at(-1)).toEqual({
      level: 'INFO',
      message: 'TikTok request ID of the failed call: 20261215033033ABC',
    });
  });

  // AbstractConnector._keepsFailing compares messages to let a failing account sit out.
  it('keeps the error message the same when only the request ID differs', async () => {
    const { provider } = providerWith({ MaxFetchRetries: 1 });

    stubFetch(answer({ ...SERVICE_ERROR, request_id: 'first' }));
    const first = await request(provider).catch(e => e);
    stubFetch(answer({ ...SERVICE_ERROR, request_id: 'second' }));
    const second = await request(provider).catch(e => e);

    expect(second.message).toBe(first.message);
  });

  it('makes a single attempt when MaxFetchRetries is 0, as other sources do', async () => {
    const calls = stubFetch(answer(SERVICE_ERROR));
    const { provider } = providerWith({ MaxFetchRetries: 0 });

    await request(provider).catch(e => e);

    expect(calls()).toBe(1);
    expect(delays).toEqual([]);
  });

  it('takes the number of attempts and the delay from the connector settings', async () => {
    const calls = stubFetch(answer(SERVICE_ERROR));
    const { provider } = providerWith({ MaxFetchRetries: 2, InitialRetryDelay: 100 });

    await request(provider).catch(e => e);

    expect(calls()).toBe(2);
    expect(delays).toEqual([100]);
  });

  it('keeps its own defaults when it has no context', async () => {
    const calls = stubFetch(answer(SERVICE_ERROR));
    const provider = new TiktokMarketingApiProvider('app', 'token', 'secret');

    await request(provider).catch(e => e);

    expect(calls()).toBe(3);
    expect(delays).toEqual([1000, 2000]);
  });

  it('keeps retries short in a Test run', async () => {
    process.env.OW_TEST = '1';
    const calls = stubFetch(answer(SERVICE_ERROR));
    const { provider } = providerWith({ MaxFetchRetries: 5, InitialRetryDelay: 5000 });

    await request(provider).catch(e => e);

    expect(calls()).toBe(2);
    expect(delays).toEqual([500]);
  });

  it('does not retry a request that TikTok rejected', async () => {
    const calls = stubFetch(answer({ code: 40002, message: 'Missing required field(s)' }));
    const { provider } = providerWith();

    const error = await request(provider).catch(e => e);

    expect(calls()).toBe(1);
    expect(delays).toEqual([]);
    expect(error.message).toContain('code 40002');
  });

  it('does not retry a permission error and keeps it a warning', async () => {
    const calls = stubFetch(
      answer({
        code: 40001,
        message: 'No permission to operate advertiser: 123',
        request_id: 'skipped',
      })
    );
    const { provider, logs } = providerWith();

    const error = await request(provider).catch(e => e);

    expect(calls()).toBe(1);
    expect(error.isWarning).toBe(true);
    expect(logs).toEqual([]);
  });

  it('retries a request that never got an answer', async () => {
    const calls = stubFetch(new TypeError('fetch failed'), answer(OK));
    const { provider } = providerWith();

    const result = await request(provider);

    expect(result.code).toBe(0);
    expect(calls()).toBe(2);
  });

  it('retries an HTTP 5xx answer', async () => {
    const calls = stubFetch(answer('Bad Gateway', 502), answer(OK));
    const { provider } = providerWith();

    const result = await request(provider);

    expect(result.code).toBe(0);
    expect(calls()).toBe(2);
  });

  it('does not retry an HTTP 4xx answer', async () => {
    const calls = stubFetch(answer('404 page not found', 404));
    const { provider } = providerWith();

    const error = await request(provider).catch(e => e);

    expect(calls()).toBe(1);
    expect(error.message).toBe('TikTok API error: 404 page not found');
  });

  it('fails with the rate-limit error when every attempt was throttled', async () => {
    const calls = stubFetch(answer({ code: 40100, message: 'Requests made too frequently' }));
    const { provider } = providerWith();

    const error = await request(provider).catch(e => e);

    expect(calls()).toBe(3);
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toContain('code 40100');
  });
});
