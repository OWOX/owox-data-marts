import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { PkceFlowOrchestrator } from '../services/auth/pkce-flow-orchestrator.js';
import { BetterAuthProxyHandler } from '../services/middleware/better-auth-proxy-handler.js';
import type { BetterAuthConfig } from '../types/index.js';
import {
  createBetterAuthConfig,
  refuseReturnAddressOutsideSite,
} from './idp-better-auth-config.js';

const OUTSIDE = [
  '/.//evil.test',
  '/x/..//evil.test',
  '/%2e//evil.test',
  '/x/%2E%2e//evil.test?a=b',
];

// Better Auth skips its own address checks when NODE_ENV is `test`, so the refusals here come only from our check.
// To see if Better Auth refuses these paths itself, remove our check and run this file with NODE_ENV=production.
describe('idp-owox-better-auth — return address after sign-in', () => {
  let server: Server;
  let base: string;

  beforeAll(async () => {
    // The library prints each refusal.
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const fixture = { clientId: 'fixture', clientSecret: 'fixture' };
    // No adapter: the memory database needs no native bindings.
    const auth = await createBetterAuthConfig({
      baseURL: 'http://localhost:3000',
      secret: 'x'.repeat(40),
      socialProviders: { google: fixture, microsoft: { ...fixture, tenantId: 'common' } },
    } as unknown as BetterAuthConfig);

    const app = express();
    app.use(express.json());
    new BetterAuthProxyHandler(auth, {} as PkceFlowOrchestrator).setupBetterAuthHandler(app);
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/auth/better-auth`;
  });

  afterAll(async () => {
    await new Promise(resolve => server.close(resolve));
    jest.restoreAllMocks();
  });

  const get = (path: string) => fetch(base + path, { redirect: 'manual' });

  const verifyEmail = (callbackURL: string) =>
    get(`/verify-email?token=x&callbackURL=${encodeURIComponent(callbackURL)}`);

  const signIn = (body: object) =>
    fetch(`${base}/sign-in/social`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:3000' },
      body: JSON.stringify(body),
      redirect: 'manual',
    });

  it.each(OUTSIDE)('refuses %s in an email verification link', async value => {
    const res = await verifyEmail(value);

    expect(res.status).toBe(403);
    expect(res.headers.get('location')).toBeNull();
    expect(await res.json()).toEqual({
      code: 'INVALID_CALLBACK_URL',
      message: 'Invalid callbackURL',
    });
  });

  it.each([
    ['google', 'callbackURL'],
    ['google', 'errorCallbackURL'],
    ['google', 'newUserCallbackURL'],
    ['microsoft', 'errorCallbackURL'],
  ])('refuses to start a sign-in with %s when %s leaves the site', async (provider, name) => {
    const res = await signIn({ provider, [name]: '/.//evil.test' });

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ code: 'INVALID_CALLBACK_URL', message: `Invalid ${name}` });
  });

  it.each([
    ['/', '/?error=INVALID_TOKEN'],
    ['/ui/p/data-marts?a=b', '/ui/p/data-marts?a=b&error=INVALID_TOKEN'],
    ['/ui/p?next=//x', '/ui/p?next=//x&error=INVALID_TOKEN'],
  ])('keeps the usual address %s', async (value, location) => {
    const res = await verifyEmail(value);

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(location);
  });

  it('keeps magic links and password reset links on our site', async () => {
    for (const path of [
      '/magic-link/verify?token=x&callbackURL=/ui',
      '/reset-password/x?callbackURL=/ui',
    ]) {
      const res = await get(path);

      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe('http://localhost:3000/ui?error=INVALID_TOKEN');
    }
  });

  it.each(['google', 'microsoft'])('still starts a sign-in with %s', async provider => {
    const res = await signIn({ provider, callbackURL: '/ui' });

    expect(res.status).toBe(200);
    expect(((await res.json()) as { url: unknown }).url).toEqual(expect.any(String));
  });

  it('answers a repeated callbackURL without a server error', async () => {
    const res = await get('/verify-email?token=x&callbackURL=/.//evil.test&callbackURL=/');

    expect(res.status).toBe(400);
    expect(res.headers.get('location')).toBeNull();
  });

  it('leaves other values to the library', () => {
    for (const ctx of [
      {},
      { query: { callbackURL: '//[' } },
      { body: { callbackURL: 5 } },
      { query: { callbackURL: 'https://app.test//x' } },
    ]) {
      expect(() => refuseReturnAddressOutsideSite(ctx)).not.toThrow();
    }
  });
});
