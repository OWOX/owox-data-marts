import { describe, expect, it, jest } from '@jest/globals';
import type { Payload } from '@owox/idp-protocol';
import type { Request, Response } from 'express';
import type { DatabaseStore } from '../../store/database-store.js';
import { parseSignal, UserSignalsService, type SignalsConfig } from './user-signals-service.js';

const config: SignalsConfig = { cookiePrefix: 'sig_', cookieDomain: 'example.com' };
const payload = { userId: 'u1' } as Payload;
const NOW = Date.UTC(2026, 0, 10);
const DAY = 24 * 60 * 60 * 1000;

const json = (signal: unknown) => JSON.stringify(signal);
const fields = (count: number, value = 'v') =>
  Object.fromEntries(Array.from({ length: count }, (_, i) => [`f${i}`, value]));

function req(cookies: Record<string, string> = {}, raw = '') {
  const header = Object.entries(cookies)
    .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
    .concat(raw ? [raw] : [])
    .join('; ');
  return { headers: { cookie: header } } as unknown as Request;
}

function setup(enabled = true) {
  const res = { clearCookie: jest.fn(), cookie: jest.fn(), redirect: jest.fn() };
  const store = {
    recordUserSignal: jest.fn<DatabaseStore['recordUserSignal']>().mockResolvedValue(undefined),
    getUserSignals: jest.fn<DatabaseStore['getUserSignals']>().mockResolvedValue([]),
  };
  const service = new UserSignalsService(
    enabled ? config : undefined,
    store as unknown as DatabaseStore
  );
  return { res: res as unknown as Response, mocks: res, store, service };
}

describe('parseSignal', () => {
  it('reads the value with sorted keys', () => {
    expect(parseSignal(json({ value: { second: 'beta-two', first: 'alpha-1' } }), NOW)).toEqual({
      value: '{"first":"alpha-1","second":"beta-two"}',
    });
  });

  it('reads the context and the time', () => {
    expect(
      parseSignal(
        json({ value: { first: 'a' }, context: { page: '/Guides/a_b.c-d', area: 'top' }, at: NOW }),
        NOW
      )
    ).toEqual({
      value: '{"first":"a"}',
      context: '{"area":"top","page":"/Guides/a_b.c-d"}',
      occurredAt: NOW,
    });
  });

  it('accepts eight value fields and four context fields at their longest', () => {
    const signal = {
      value: fields(8, 'a'.repeat(64)),
      context: { p1: `/${'a'.repeat(199)}`, p2: '/', p3: 'a', p4: 'b' },
    };
    expect(parseSignal(json(signal), NOW)).toBeDefined();
  });

  it('leaves an empty context out', () => {
    expect(parseSignal(json({ value: { first: 'a' }, context: {} }), NOW)).toEqual({
      value: '{"first":"a"}',
    });
  });

  it.each([
    ['not JSON', 'first=a'],
    ['a string', json('a')],
    ['null', 'null'],
    ['an array', json([{ value: { first: 'a' } }])],
    ['no value', json({ context: { page: '/a' } })],
    ['an unknown key', json({ value: { first: 'a' }, extra: 1 })],
    ['a value that is a string', json({ value: 'a' })],
    ['a value that is an array', json({ value: ['a'] })],
    ['an empty value', json({ value: {} })],
    ['nine value fields', json({ value: fields(9) })],
    ['a nested value', json({ value: { first: { a: 'b' } } })],
    ['a numeric field', json({ value: { first: 1 } })],
    ['an empty field', json({ value: { first: '' } })],
    ['an uppercase field', json({ value: { first: 'Alpha' } })],
    ['a field with a space', json({ value: { first: 'a b' } })],
    ['a field with markup', json({ value: { first: '<script>' } })],
    ['a field that is a path', json({ value: { first: '/a' } })],
    ['a field of 65 characters', json({ value: { first: 'a'.repeat(65) } })],
    ['an uppercase field name', json({ value: { First: 'a' } })],
    ['a field name with a hyphen', json({ value: { 'first-name': 'a' } })],
    ['a field name of 33 characters', json({ value: { ['a'.repeat(33)]: 'a' } })],
    ['a __proto__ field', '{"value":{"__proto__":"a"}}'],
    ['a field named like an object member', json({ value: { constructor: 'a' } })],
    [
      'a context path with a host',
      json({ value: { first: 'a' }, context: { page: '//other.test/a' } }),
    ],
    [
      'a context path with a doubled slash',
      json({ value: { first: 'a' }, context: { page: '/a//b' } }),
    ],
    ['a context that is a string', json({ value: { first: 'a' }, context: '/a' })],
    ['five context fields', json({ value: { first: 'a' }, context: fields(5) })],
    ['a context path with a query', json({ value: { first: 'a' }, context: { page: '/a?b=c' } })],
    ['a context URL', json({ value: { first: 'a' }, context: { page: 'https://a.test/b' } })],
    ['a context script URL', json({ value: { first: 'a' }, context: { page: 'javascript:a' } })],
    [
      'a context path of 201 characters',
      json({ value: { first: 'a' }, context: { page: `/${'a'.repeat(200)}` } }),
    ],
    [
      'more than 1024 characters',
      json({ value: { first: 'a' }, context: fields(4, `/${'a'.repeat(260)}`) }),
    ],
  ])('refuses %s', (_label, raw) => {
    expect(parseSignal(raw, NOW)).toBeUndefined();
  });

  it.each([
    ['older than 90 days', NOW - 91 * DAY],
    ['more than 5 minutes ahead', NOW + 6 * 60 * 1000],
    ['not an integer', NOW + 0.5],
    ['a string', String(NOW)],
    ['negative', -1],
  ])('keeps the signal and drops a time that is %s', (_label, at) => {
    expect(parseSignal(json({ value: { first: 'a' }, at }), NOW)).toEqual({
      value: '{"first":"a"}',
    });
  });

  it.each([NOW - 89 * DAY, NOW + 4 * 60 * 1000])('accepts the time %p', at => {
    expect(parseSignal(json({ value: { first: 'a' }, at }), NOW)?.occurredAt).toBe(at);
  });
});

describe('UserSignalsService.collect', () => {
  const choice = json({ value: { first: 'alpha-one' }, context: { page: '/a' } });

  it('records each signal cookie under the name after the prefix and clears it', async () => {
    const { service, store, res, mocks } = setup();
    await service.collect(
      req({ sig_choice: choice, sig_other: json({ value: { plan: 'team' } }), unrelated: 'x' }),
      res,
      payload
    );
    expect(store.recordUserSignal.mock.calls.map(([signal]) => signal)).toEqual([
      { userId: 'u1', name: 'choice', value: '{"first":"alpha-one"}', context: '{"page":"/a"}' },
      { userId: 'u1', name: 'other', value: '{"plan":"team"}' },
    ]);
    expect(mocks.clearCookie.mock.calls).toEqual([
      ['sig_choice', { domain: 'example.com', path: '/' }],
      ['sig_other', { domain: 'example.com', path: '/' }],
    ]);
  });

  it('clears a cookie with an invalid value without recording it', async () => {
    const { service, store, res, mocks } = setup();
    await service.collect(req({ sig_choice: json({ value: {} }) }), res, payload);
    expect(store.recordUserSignal).not.toHaveBeenCalled();
    expect(mocks.clearCookie).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['an uppercase letter', { sig_Choice: choice }],
    ['nothing after the prefix', { sig_: choice }],
    ['a character a cookie name cannot be cleared with', { 'sig_a"b': choice }],
  ])('leaves alone a cookie whose name has %s', async (_label, cookies) => {
    const { service, store, res, mocks } = setup();
    await service.collect(req({ ...cookies, sig_choice: choice }), res, payload);
    expect(store.recordUserSignal).toHaveBeenCalledTimes(1);
    expect(mocks.clearCookie.mock.calls.map(([name]) => name)).toEqual(['sig_choice']);
  });

  it('refuses a value that cannot be decoded', async () => {
    const { service, store, res, mocks } = setup();
    await service.collect(req({}, 'sig_choice=%E0%A4%A'), res, payload);
    expect(store.recordUserSignal).not.toHaveBeenCalled();
    expect(mocks.clearCookie).toHaveBeenCalledTimes(1);
  });

  it('handles at most ten signal cookies per request', async () => {
    const { service, store, res, mocks } = setup();
    const cookies = Object.fromEntries(
      Array.from({ length: 12 }, (_, i) => [`sig_s${i}`, json({ value: { first: 'a' } })])
    );
    await service.collect(req(cookies), res, payload);
    expect(store.recordUserSignal).toHaveBeenCalledTimes(10);
    expect(mocks.clearCookie).toHaveBeenCalledTimes(10);
  });

  it('reads a repeated cookie name once', async () => {
    const { service, store, res } = setup();
    await service.collect(
      req(
        { sig_choice: choice },
        `sig_choice=${encodeURIComponent(json({ value: { first: 'b' } }))}`
      ),
      res,
      payload
    );
    expect(store.recordUserSignal).toHaveBeenCalledTimes(1);
    expect(store.recordUserSignal).toHaveBeenCalledWith(
      expect.objectContaining({ value: '{"first":"alpha-one"}' })
    );
  });

  it('keeps the cookie of a signal that failed to record and goes on with the rest', async () => {
    const { service, store, res, mocks } = setup();
    store.recordUserSignal.mockRejectedValueOnce(new Error('store down'));
    await expect(
      service.collect(
        req({ sig_choice: choice, sig_other: json({ value: { plan: 'team' } }) }),
        res,
        payload
      )
    ).resolves.toBeUndefined();
    expect(mocks.clearCookie.mock.calls.map(([name]) => name)).toEqual(['sig_other']);
  });

  it('does not throw when a cookie cannot be cleared', async () => {
    const { service, store, res, mocks } = setup();
    mocks.clearCookie.mockImplementation(() => {
      throw new TypeError('argument name is invalid');
    });
    await expect(
      service.collect(req({ sig_choice: choice, sig_other: choice }), res, payload)
    ).resolves.toBeUndefined();
    expect(store.recordUserSignal).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['the feature is off', false, payload],
    ['there is no user', true, null],
    ['the session is view-only', true, { userId: 'u1', viewOnly: true } as Payload],
  ])('does nothing when %s', async (_label, enabled, user) => {
    const { service, store, res, mocks } = setup(enabled);
    await service.collect(req({ sig_choice: choice }), res, user);
    expect(store.recordUserSignal).not.toHaveBeenCalled();
    expect(mocks.clearCookie).not.toHaveBeenCalled();
  });

  it('does nothing without signal cookies', async () => {
    const { service, store, res, mocks } = setup();
    await service.collect(req({ unrelated: 'x' }), res, payload);
    await service.collect({ headers: {} } as unknown as Request, res, payload);
    expect(store.recordUserSignal).not.toHaveBeenCalled();
    expect(mocks.clearCookie).not.toHaveBeenCalled();
  });
});

describe('UserSignalsService.adopt', () => {
  const pageRequest = (originalUrl: string, method = 'GET') =>
    ({
      originalUrl,
      method,
      protocol: 'https',
      hostname: 'app.example.com',
      headers: {},
    }) as unknown as Request;
  const withCookies = (request: Request, cookies: Record<string, string>) =>
    ({ ...request, headers: req(cookies).headers }) as unknown as Request;
  const raw = json({ value: { first: 'alpha-one' } });

  it('turns a signal parameter into a cookie and redirects without it', () => {
    const { service, res, mocks } = setup();
    const handled = service.adopt(
      pageRequest(`/auth/sign-up?state=s1&sig_choice=${encodeURIComponent(raw)}&next=%2Fa%3Fb`),
      res
    );
    expect(handled).toBe(true);
    expect(mocks.cookie.mock.calls).toEqual([
      [
        'sig_choice',
        raw,
        { domain: 'example.com', path: '/', sameSite: 'lax', secure: true, maxAge: DAY },
      ],
    ]);
    expect(mocks.redirect).toHaveBeenCalledWith('/auth/sign-up?state=s1&next=%2Fa%3Fb');
  });

  it.each([
    ['an invalid name', `sig_Choice=${encodeURIComponent(raw)}`],
    ['an empty value', 'sig_choice='],
    ['a value that is not a signal', 'sig_choice=x'],
    ['a value over 1024 characters', `sig_choice=${'%22'.repeat(1025)}`],
  ])('drops a parameter with %s and still redirects without it', (_label, query) => {
    const { service, res, mocks } = setup();
    expect(service.adopt(pageRequest(`/auth/sign-in?${query}`), res)).toBe(true);
    expect(mocks.cookie).not.toHaveBeenCalled();
    expect(mocks.redirect).toHaveBeenCalledWith('/auth/sign-in');
  });

  it('counts the signal cookies already held toward the 4096 bytes', () => {
    const { service, res, mocks } = setup();
    const large = json({ value: fields(8, 'a'.repeat(64)) });
    const held = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`sig_h${i}`, large]));
    const link = pageRequest(`/auth/sign-in?sig_choice=${encodeURIComponent(large)}`);
    service.adopt(withCookies(link, held), res);
    expect(mocks.cookie).not.toHaveBeenCalled();
    expect(mocks.redirect).toHaveBeenCalledWith('/auth/sign-in');
  });

  it('replaces a held cookie of the same name within the budget', () => {
    const { service, res, mocks } = setup();
    const large = json({ value: fields(8, 'a'.repeat(64)) });
    const held = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`sig_h${i}`, large]));
    const link = pageRequest(`/auth/sign-in?sig_h0=${encodeURIComponent(raw)}`);
    service.adopt(withCookies(link, held), res);
    expect(mocks.cookie.mock.calls.map(([name]) => name)).toEqual(['sig_h0']);
  });

  it('writes no more cookies once ten signal cookies are held', () => {
    const { service, res, mocks } = setup();
    const held = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`sig_h${i}`, raw]));
    const link = pageRequest(`/auth/sign-in?sig_choice=${encodeURIComponent(raw)}`);
    service.adopt(withCookies(link, held), res);
    expect(mocks.cookie).not.toHaveBeenCalled();
  });

  it('clears a held cookie the link names but does not replace', () => {
    const { service, res, mocks } = setup();
    const held = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`sig_h${i}`, raw]));
    const query = [
      ...Object.keys(held).map(name => `${name}=`),
      ...Array.from({ length: 10 }, (_, i) => `sig_n${i}=${encodeURIComponent(raw)}`),
    ];
    service.adopt(withCookies(pageRequest(`/auth/sign-in?${query.join('&')}`), held), res);
    expect(mocks.clearCookie.mock.calls.map(([name]) => name)).toEqual(Object.keys(held));
    expect(mocks.cookie.mock.calls.length).toBeLessThanOrEqual(10);
  });

  it('keeps the cookies written from one link within 4096 bytes', () => {
    const { service, res, mocks } = setup();
    const large = json({ value: fields(8, 'a'.repeat(64)) });
    const query = Array.from({ length: 12 }, (_, i) => `sig_s${i}=${encodeURIComponent(large)}`);
    service.adopt(pageRequest(`/auth/sign-in?${query.join('&')}`), res);
    const written = mocks.cookie.mock.calls.reduce(
      (sum, [name, value]) => sum + String(name).length + encodeURIComponent(String(value)).length,
      0
    );
    expect(mocks.cookie.mock.calls.length).toBeGreaterThan(0);
    expect(mocks.cookie.mock.calls.length).toBeLessThan(12);
    expect(written).toBeLessThanOrEqual(4096);
    expect(mocks.redirect).toHaveBeenCalledWith('/auth/sign-in');
  });

  it('keeps the other parameters of the page in the redirect', () => {
    const { service, res, mocks } = setup();
    service.adopt(
      pageRequest(
        `/auth/sign-in?state=s1&code=c1&sig_choice=${encodeURIComponent(raw)}&prompt=login`
      ),
      res
    );
    expect(mocks.redirect).toHaveBeenCalledWith('/auth/sign-in?state=s1&code=c1&prompt=login');
  });

  it('leaves a request that is not a GET alone', () => {
    const { service, res, mocks } = setup();
    expect(service.adopt(pageRequest('/auth/sign-in?sig_choice=x', 'POST'), res)).toBe(false);
    expect(mocks.redirect).not.toHaveBeenCalled();
  });

  it('redirects only within the site', () => {
    const { service, res, mocks } = setup();
    service.adopt(pageRequest('//other.example/auth/sign-in?sig_choice=x'), res);
    expect(mocks.cookie).not.toHaveBeenCalled();
    expect(mocks.redirect).toHaveBeenCalledWith('/auth/sign-in');
  });

  it('leaves a request without signal parameters alone', () => {
    const { service, res, mocks } = setup();
    expect(service.adopt(pageRequest('/auth/sign-in?state=s1'), res)).toBe(false);
    expect(mocks.cookie).not.toHaveBeenCalled();
    expect(mocks.redirect).not.toHaveBeenCalled();
  });

  it('leaves every request alone when the feature is off', () => {
    const { service, res, mocks } = setup(false);
    expect(service.adopt(pageRequest('/auth/sign-in?sig_choice=x'), res)).toBe(false);
    expect(mocks.redirect).not.toHaveBeenCalled();
  });
});

describe('UserSignalsService.list', () => {
  const stored = {
    userId: 'u1',
    name: 'choice',
    value: '{"first":"alpha-one"}',
    firstSeenAt: '2026-01-01T00:00:00.000Z',
    lastSeenAt: '2026-01-02T00:00:00.000Z',
    seenCount: 2,
  };

  it('returns signals with parsed value and context', async () => {
    const { service, store } = setup();
    store.getUserSignals.mockResolvedValue([
      { ...stored, context: '{"page":"/a"}', occurredAt: '2026-01-01T00:00:00.000Z' },
      stored,
    ]);
    expect(await service.list('u1')).toEqual([
      {
        name: 'choice',
        value: { first: 'alpha-one' },
        context: { page: '/a' },
        occurredAt: '2026-01-01T00:00:00.000Z',
        firstSeenAt: stored.firstSeenAt,
        lastSeenAt: stored.lastSeenAt,
        seenCount: 2,
      },
      {
        name: 'choice',
        value: { first: 'alpha-one' },
        firstSeenAt: stored.firstSeenAt,
        lastSeenAt: stored.lastSeenAt,
        seenCount: 2,
      },
    ]);
  });

  it('skips a row whose value is not a JSON object', async () => {
    const { service, store } = setup();
    store.getUserSignals.mockResolvedValue([{ ...stored, value: 'broken' }, stored]);
    expect(await service.list('u1')).toHaveLength(1);
  });

  it('returns undefined when the feature is off or the read fails', async () => {
    expect(await setup(false).service.list('u1')).toBeUndefined();
    const { service, store } = setup();
    store.getUserSignals.mockRejectedValue(new Error('store down'));
    expect(await service.list('u1')).toBeUndefined();
  });
});
