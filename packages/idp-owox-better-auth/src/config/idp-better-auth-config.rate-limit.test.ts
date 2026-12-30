import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import Database from 'better-sqlite3';
import { getMigrations } from 'better-auth/db/migration';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { PasswordFlowController } from '../controllers/password-flow-controller.js';
import { MAGIC_LINK_INTENT } from '../core/constants.js';
import type { BetterAuthSessionService } from '../services/auth/better-auth-session-service.js';
import { MagicLinkService } from '../services/auth/magic-link-service.js';
import type { PkceFlowOrchestrator } from '../services/auth/pkce-flow-orchestrator.js';
import type { MagicLinkEmailService } from '../services/email/magic-link-email-service.js';
import { BetterAuthProxyHandler } from '../services/middleware/better-auth-proxy-handler.js';
import type { DatabaseStore } from '../store/database-store.js';
import type { BetterAuthConfig } from '../types/index.js';
import { createBetterAuthConfig } from './idp-better-auth-config.js';

let sqliteAvailable = false;
try {
  new Database(':memory:').close();
  sqliteAvailable = true;
} catch {
  /* Native binding skipped by some CI jobs. */
}
const describeSqlite = sqliteAvailable ? describe : describe.skip;

describeSqlite('idp-owox-better-auth — request limits', () => {
  let db: InstanceType<typeof Database>;
  let server: Server;
  let base: string;
  const send = jest.fn(async (_message: { magicLink: string }) => undefined);

  beforeEach(async () => {
    db = new Database(':memory:');
    const magicLinks = new MagicLinkService(
      { findActiveMagicLink: async () => null } as unknown as DatabaseStore,
      { send } as unknown as MagicLinkEmailService,
      'http://localhost:3000'
    );
    const auth = await createBetterAuthConfig(
      {
        baseURL: 'http://localhost:3000',
        secret: 'x'.repeat(40),
        socialProviders: { google: { clientId: 'fixture', clientSecret: 'fixture' } },
      } as unknown as BetterAuthConfig,
      { adapter: db, magicLinkSender: magicLinks.buildSender() }
    );
    await (await getMigrations(auth.options)).runMigrations();
    magicLinks.setAuth(auth);

    const app = express();
    app.set('trust proxy', 2);
    app.use(express.json());
    new BetterAuthProxyHandler(auth, {} as PkceFlowOrchestrator).setupBetterAuthHandler(app);
    new PasswordFlowController(auth, {} as BetterAuthSessionService, magicLinks).registerRoutes(
      app
    );
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/auth`;
    send.mockClear();
  });

  afterEach(async () => {
    await new Promise(resolve => server.close(resolve));
    db.close();
  });

  async function post(path: string, client: string, headers: Record<string, string>, body: object) {
    return fetch(base + path, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'http://localhost:3000',
        // The load balancer adds the client and itself to the list.
        'x-forwarded-for': `${client}, 198.51.100.1`,
        ...headers,
      },
      body: JSON.stringify(body),
    });
  }

  const signIn = (client: string, headers: Record<string, string> = {}) =>
    post('/better-auth/sign-in/email', client, headers, {
      email: 'user@owox.com',
      password: 'Passw0rd1',
    });

  const requestLink = (client: string, index: number) =>
    post(
      '/api/magic-link',
      client,
      {},
      { email: `user${index}@owox.com`, intent: MAGIC_LINK_INTENT.SIGNUP }
    );

  async function statuses(count: number, request: (index: number) => Promise<Response>) {
    const result: number[] = [];
    for (let index = 0; index < count; index++) result.push((await request(index)).status);
    return result;
  }

  it('limits password sign-in for each client address', async () => {
    expect(await statuses(4, () => signIn('203.0.113.1'))).toEqual([401, 401, 401, 429]);
    expect((await signIn('203.0.113.1')).headers.get('x-retry-after')).toMatch(/^\d+$/);
    expect((await signIn('203.0.113.2')).status).toBe(401);
  });

  it('takes the client address only from Express', async () => {
    const withOwnHeaders = (index: number) =>
      signIn(`192.0.2.${index}, 203.0.113.3`, { 'x-owox-client-ip': `192.0.2.${index}` });

    expect(await statuses(4, withOwnHeaders)).toEqual([401, 401, 401, 429]);
  });

  it('counts one IPv6 network and one IPv4-mapped address as one client', async () => {
    const ipv6 = (index: number) => signIn(`2001:db8:1:1::${index + 1}`);
    expect(await statuses(4, ipv6)).toEqual([401, 401, 401, 429]);
    expect((await signIn('2001:db8:1:2::1')).status).toBe(401);

    const mapped = (index: number) => signIn(index % 2 ? '203.0.113.4' : '::ffff:203.0.113.4');
    expect(await statuses(4, mapped)).toEqual([401, 401, 401, 429]);
  });

  it('lets many people behind one address start social sign-in and confirm an email', async () => {
    const social = () =>
      post(
        '/better-auth/sign-in/social',
        '203.0.113.5',
        {},
        { provider: 'google', callbackURL: '/' }
      );
    expect(await statuses(10, social)).toEqual(Array(10).fill(200));

    const confirm = () =>
      fetch(`${base}/better-auth/magic-link/verify?token=unknown&callbackURL=/`, {
        headers: { 'x-forwarded-for': '203.0.113.5, 198.51.100.1' },
        redirect: 'manual',
      });
    expect(await statuses(10, confirm)).toEqual(Array(10).fill(302));
  });

  it('counts email link requests for each client address', async () => {
    expect(await statuses(20, index => requestLink('203.0.113.7', index))).toEqual(
      Array(20).fill(200)
    );
    const limited = await requestLink('203.0.113.7', 20);
    expect(limited.status).toBe(429);
    const { waitSeconds } = (await limited.json()) as { waitSeconds: number };
    expect(waitSeconds).toBeGreaterThan(0);
    expect(waitSeconds).toBeLessThanOrEqual(60);

    expect((await requestLink('203.0.113.8', 21)).status).toBe(200);
    expect(send).toHaveBeenCalledTimes(21);
  });

  it('does not store the client address in a session', async () => {
    await requestLink('203.0.113.6', 0);
    const { searchParams } = new URL(send.mock.calls[0]![0].magicLink);

    await fetch(`${base}/better-auth/magic-link/verify?${searchParams}`, {
      headers: { 'x-forwarded-for': '203.0.113.6, 198.51.100.1' },
      redirect: 'manual',
    });

    expect(db.prepare('SELECT ipAddress FROM session').all()).toEqual([{ ipAddress: '' }]);
  });
});
