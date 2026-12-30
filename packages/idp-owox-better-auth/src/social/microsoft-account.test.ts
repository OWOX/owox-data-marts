import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { generateKeyPair, SignJWT } from 'jose';
import { getMigrations } from 'better-auth/db/migration';
import { SqliteDatabaseStore } from '../store/sqlite-database-store.js';
import {
  MicrosoftSignInRequired,
  UserAccountResolver,
} from '../services/core/user-account-resolver.js';
import { MagicLinkService } from '../services/auth/magic-link-service.js';
import type { MagicLinkEmailService } from '../services/email/magic-link-email-service.js';
import type { MagicLinkEmailPayload } from '../types/index.js';
import { CLIENT_IP_HEADER, MAGIC_LINK_INTENT } from '../core/constants.js';
import { BetterAuthSessionService } from '../services/auth/better-auth-session-service.js';
import type { PlatformAuthFlowClient } from '../services/auth/platform-auth-flow-client.js';
import { createBetterAuthConfig } from '../config/idp-better-auth-config.js';
import {
  MicrosoftProvider,
  resolveMicrosoftTenant,
  type MicrosoftProviderOptions,
} from './microsoft-provider.js';
import { withSocialCallback } from './microsoft-account.js';

const base = 'http://localhost:3000';
const path = base + '/auth/better-auth';
const oid = '00000000-0000-0000-0000-000000000001';
const tid = '10000000-0000-0000-0000-000000000002';
const email = 'fixture@example.com';
const config: MicrosoftProviderOptions = {
  clientId: 'fixture',
  clientSecret: 'fixture',
};
const claims = {
  oid,
  tid,
  aud: 'fixture',
  iss: `https://login.microsoftonline.com/${tid}/v2.0`,
  email,
  name: 'Example',
  email_verified: true,
};
const pair = oid + ':' + tid;
const profile = (data: object) =>
  'test.' + Buffer.from(JSON.stringify(data)).toString('base64url') + '.test';

describe('Microsoft profile', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });
  it('resolves a configured domain only from the configured authority', async () => {
    const discovery = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(Response.json({ issuer: claims.iss }));
    for (const tenantId of [tid, 'common', 'organizations', 'consumers']) {
      expect((await resolveMicrosoftTenant({ ...config, tenantId })).tenantId).toBe(tenantId);
    }
    expect(discovery).not.toHaveBeenCalled();
    const options = { ...config, tenantId: 'contoso.onmicrosoft.com' };
    expect((await resolveMicrosoftTenant(options)).tenantId).toBe(tid);
    expect(discovery).toHaveBeenCalledWith(
      'https://login.microsoftonline.com/contoso.onmicrosoft.com/v2.0/.well-known/openid-configuration',
      expect.objectContaining({ redirect: 'error' })
    );
    for (const issuer of [
      'https://other.invalid/' + tid + '/v2.0',
      claims.iss.replace(tid, 'common'),
    ]) {
      discovery.mockResolvedValueOnce(Response.json({ issuer }));
      await expect(resolveMicrosoftTenant(options)).rejects.toThrow('Unexpected tenant issuer');
    }
    discovery.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await expect(resolveMicrosoftTenant(options)).rejects.toThrow('Tenant discovery failed');
    await expect(
      resolveMicrosoftTenant({ ...options, tenantId: 'example.com/other' })
    ).rejects.toThrow('Invalid tenant');
  });
  const provider = new MicrosoftProvider(config);
  it.each([{ oid: 'missing' }, { tid: undefined }, { tid: oid + ':bad' }, { oid: 42 }])(
    'requires both GUIDs',
    overrides => {
      expect(() => provider.mapProfile({ ...claims, ...overrides })).toThrow();
    }
  );
  it('only treats a supported email claim as verified', () => {
    expect(
      provider.mapProfile({ ...claims, email: undefined, preferred_username: email }).emailVerified
    ).toBe(false);
    expect(provider.mapProfile({ ...claims, email_verified: false }).emailVerified).toBe(false);
    expect(
      provider.mapProfile({ ...claims, email_verified: undefined, xms_edov: '1' }).emailVerified
    ).toBe(true);
    expect(
      provider.mapProfile({ ...claims, email_verified: undefined, verified_primary_email: [email] })
        .emailVerified
    ).toBe(true);
  });
});

let sqliteAvailable = false;
try {
  new Database(':memory:').close();
  sqliteAvailable = true;
} catch {
  /* Native binding skipped by some CI jobs. */
}
const describeSqlite = sqliteAvailable ? describe : describe.skip;
describeSqlite('Microsoft callback with the installed Better Auth version', () => {
  // All tests of this file share the counters of the request limit, so each one has its own address.
  let clientIp = '';
  let testNumber = 0;
  let auth: Awaited<ReturnType<typeof createBetterAuthConfig>>;
  let store: SqliteDatabaseStore;
  let db: InstanceType<typeof Database>;
  let resolver: UserAccountResolver;
  let sessions: BetterAuthSessionService;
  let mail: MagicLinkService;
  let messages: MagicLinkEmailPayload[];
  beforeEach(async () => {
    clientIp = `192.0.2.${++testNumber}`;
    store = new SqliteDatabaseStore(':memory:');
    db = (await store.getAdapter()) as InstanceType<typeof Database>;
    messages = [];
    mail = new MagicLinkService(
      store,
      {
        async send(message: MagicLinkEmailPayload) {
          messages.push(message);
        },
      } as MagicLinkEmailService,
      base
    );
    auth = await createBetterAuthConfig(
      {
        baseURL: base,
        secret: 'x'.repeat(40),
        database: { type: 'sqlite', filename: ':memory:' },
        socialProviders: { microsoft: config, google: config },
      },
      { adapter: db, magicLinkSender: mail.buildSender() }
    );
    mail.setAuth(auth);
    await (await getMigrations(auth.options)).runMigrations();
    await store.ensureMicrosoftAccountUniqueness();
    const provider = (await auth.$context).socialProviders.find(p => p.id === 'microsoft')!;
    // Stub only the exchange with Microsoft. No network or real credentials.
    provider.validateAuthorizationCode = async ({ code }) => ({
      idToken: profile(JSON.parse(code)),
    });
    const google = (await auth.$context).socialProviders.find(p => p.id === 'google')!;
    google.validateAuthorizationCode = async () => ({ accessToken: 'fixture' });
    google.getUserInfo = async () => ({
      user: { id: 'google-id', name: 'Example', email, emailVerified: true },
      data: { sub: 'google-id', name: 'Example', email, email_verified: true },
    });
    resolver = new UserAccountResolver(store);
    const platform = {
      completeAuthFlow: async () => ({ code: 'local-only' }),
    } as PlatformAuthFlowClient;
    sessions = new BetterAuthSessionService(auth, store, platform, resolver);
  });
  afterEach(async () => store.shutdown());

  function counts() {
    return db
      .prepare(
        'SELECT (SELECT COUNT(*) FROM user) users,(SELECT COUNT(*) FROM account) links, (SELECT COUNT(*) FROM session) sessions'
      )
      .get();
  }
  async function callback(
    overrides: Record<string, unknown>,
    cookie = '',
    provider = 'microsoft',
    link = false
  ) {
    const start = await auth.handler(
      new Request(path + (link ? '/link-social' : '/sign-in/social'), {
        method: 'POST',
        headers: {
          origin: base,
          'content-type': 'application/json',
          cookie,
          [CLIENT_IP_HEADER]: clientIp,
        },
        body: JSON.stringify({
          provider,
          callbackURL: base + '/done',
          disableRedirect: true,
        }),
      })
    );
    const dest = (await start.json()) as { url: string };
    const state = new URL(dest.url).searchParams.get('state')!;
    const cookies = start.headers
      .getSetCookie()
      .map(c => c.split(';')[0])
      .join('; ');
    const target = new URL(path + '/callback/' + provider);
    target.searchParams.set('state', state);
    target.searchParams.set('code', JSON.stringify({ ...claims, ...overrides }));
    const result = await auth.handler(
      new Request(target, { headers: { cookie: cookies, [CLIENT_IP_HEADER]: clientIp } })
    );
    expect(result.status).toBe(302);
    return result;
  }
  function sessionCookie(response: Response) {
    return (
      response.headers
        .getSetCookie()
        .find(c => c.startsWith('better-auth.session_token='))
        ?.split(';')[0] ?? ''
    );
  }
  async function login(overrides: Record<string, unknown> = {}, after?: () => Promise<void>) {
    return withSocialCallback(async () => {
      const result = await callback(overrides);
      const session = sessionCookie(result);
      if (!session) {
        expect(result.headers.get('location')).toMatch(/error|^\/auth\/microsoft\/confirm$/);
        return null;
      }
      if (after) await after();
      const sessionToken = decodeURIComponent(session.slice('better-auth.session_token='.length));
      const app = await sessions.resolveVerifiedIdentity(sessionToken, 'fixture', 'microsoft');
      const platform = await sessions.completeAuthFlowWithSessionToken(
        sessionToken,
        'fixture',
        'microsoft'
      );
      expect(platform.payload.userInfo).toEqual(app.userInfo);
      return app.userInfo.uid;
    });
  }
  async function legacy() {
    expect(await login()).toEqual(pair);
    db.prepare('UPDATE account SET accountId=?').run(oid);
  }
  it('rejects a different application, inconsistent issuer and unverified local owner', async () => {
    expect(await login({ aud: 'different' })).toBeNull();
    expect(await login({ iss: 'https://example.invalid' })).toBeNull();
    expect(await login()).toBe(pair);
    db.prepare('UPDATE user SET emailVerified=0').run();
    expect(await login()).toBeNull();
    expect(counts()).toEqual({ users: 1, links: 1, sessions: 1 });
  });
  it('checks personal-account GUIDs and refuses mismatched callback methods', async () => {
    const personal = '9188040d-6c67-4c5b-b112-36a304b66dad';
    const info = { tid: personal, iss: `https://login.microsoftonline.com/${personal}/v2.0` };
    expect(
      await login(info, async () => {
        const user = db.prepare('SELECT id FROM user').get() as { id: string };
        expect(await resolver.resolveByUserId(user.id, 'google')).toBeNull();
      })
    ).toBe(oid + ':' + personal);
    expect(await login({ ...info, email_verified: false })).toBe(oid + ':' + personal);
  });
  it('compares the historic tenant, audience and issuer before using an old oid', async () => {
    await legacy();
    for (const change of [{ aud: 'other' }, { iss: 'other' }, { tid: oid }, { oid: tid }]) {
      db.prepare('UPDATE account SET idToken=?').run(profile({ ...claims, ...change }));
      expect(await login()).toBeNull();
    }
    expect(counts()).toEqual({ users: 1, links: 1, sessions: 1 });
  });
  it('stores the composite account id and reuses it on a repeat and email change', async () => {
    expect(await login()).toEqual(pair);
    expect(await login()).toEqual(pair);
    expect(await login({ email: 'changed@example.com' })).toEqual(pair);
    expect(db.prepare('SELECT accountId FROM account').all()).toEqual([{ accountId: pair }]);
    expect(counts()).toEqual({ users: 1, links: 1, sessions: 3 });
  });
  it('proves a single legacy key before returning the pair without adding a link', async () => {
    await legacy();
    expect(await login()).toBe(pair);
    expect(counts()).toEqual({ users: 1, links: 1, sessions: 2 });
    expect(db.prepare('SELECT accountId FROM account').get()).toEqual({ accountId: oid });
  });
  it('does not provision a second user when a legacy email changed or tenant is different', async () => {
    await legacy();
    expect(await login({ email: 'changed@example.com' })).toBeNull();
    expect(await login({ tid: oid })).toBeNull();
    db.prepare('UPDATE account SET idToken=NULL').run();
    expect(await login()).toBeNull();
    expect(counts()).toEqual({ users: 1, links: 1, sessions: 1 });
  });
  it('uses the verified owner of the exact key for a missing email, phone or guest UPN', async () => {
    expect(await login()).toBe(pair);
    for (const preferred_username of [
      undefined,
      '+12025550123',
      'guest_example.com#EXT#@contoso.onmicrosoft.com',
    ]) {
      expect(await login({ email: undefined, preferred_username })).toBe(pair);
    }
    expect(await login({ oid: 'malformed' })).toBeNull();
    expect(await login({ tid: undefined })).toBeNull();
    expect(db.prepare('SELECT email FROM user').all()).toEqual([{ email }]);
    expect(counts()).toEqual({ users: 1, links: 1, sessions: 4 });
  });
  it('requires a matching mailbox for the historical short key', async () => {
    await legacy();
    expect(await login({ email: undefined, preferred_username: '+12025550123' })).toBeNull();
    expect(counts()).toEqual({ users: 1, links: 1, sessions: 1 });
  });
  it('uses a matching UPN only as an owner hint for the proven historical short key', async () => {
    await legacy();
    expect(await login({ email: undefined, preferred_username: email })).toBe(pair);
    expect(db.prepare('SELECT email FROM user').all()).toEqual([{ email }]);
    expect(counts()).toEqual({ users: 1, links: 1, sessions: 2 });
  });
  it('links Microsoft to the authenticated Google owner only through explicit link state', async () => {
    const google = await withSocialCallback(() => callback({}, '', 'google'));
    const cookie = sessionCookie(google);
    expect(cookie).toBeTruthy();
    const implicit = await withSocialCallback(() => callback({}, cookie));
    expect(sessionCookie(implicit)).toBe('');
    const different = await withSocialCallback(() =>
      callback({ email: 'different@example.com' }, cookie, 'microsoft', true)
    );
    expect(different.headers.get('location')).toContain('error');
    expect(counts()).toEqual({ users: 1, links: 1, sessions: 1 });
    const linked = await withSocialCallback(() => callback({}, cookie, 'microsoft', true));
    expect(linked.headers.get('location')).toBe(base + '/done');
    expect(sessionCookie(linked)).toBe('');
    expect(await login()).toBe(pair);
    expect(counts()).toEqual({ users: 1, links: 2, sessions: 2 });
  });
  it.each([
    { email_verified: undefined },
    { email_verified: false },
    { email: undefined, preferred_username: email },
    { email: undefined, preferred_username: 'upn-is-not-mailbox@example.com' },
    { email: undefined, preferred_username: '+12025550123' },
  ])('continues via mailbox verification and explicit linking with %j', async overrides => {
    await withSocialCallback(async () => {
      const result = await callback(overrides);
      expect(sessionCookie(result)).toBe('');
      expect(result.headers.get('location')).toBe('/auth/microsoft/confirm');
    });
    expect(messages).toHaveLength(0);
    expect(await mail.requestMagicLink(email, MAGIC_LINK_INTENT.MICROSOFT)).toEqual({ sent: true });
    expect(messages).toHaveLength(1);
    expect(messages[0]?.intent).toBe(MAGIC_LINK_INTENT.MICROSOFT);
    expect(counts()).toEqual({ users: 0, links: 0, sessions: 0 });
    const confirm = new URL(messages[0]!.magicLink);
    const verification = new URL(path + '/magic-link/verify');
    verification.searchParams.set('token', confirm.searchParams.get('token')!);
    verification.searchParams.set('callbackURL', confirm.searchParams.get('callbackURL')!);
    const verified = await auth.handler(new Request(verification));
    expect(verified.headers.get('location')).toBe(base + '/auth/microsoft/link?intent=microsoft');
    const cookie = sessionCookie(verified);
    expect(cookie).toBeTruthy();
    expect(sessionCookie(await auth.handler(new Request(verification)))).toBe('');
    expect(counts()).toEqual({ users: 1, links: 0, sessions: 1 });
    const linked = await withSocialCallback(() => callback(overrides, cookie, 'microsoft', true));
    expect(linked.headers.get('location')).toBe(base + '/done');
    expect(await login(overrides)).toBe(pair);
    expect(counts()).toEqual({ users: 1, links: 1, sessions: 2 });
  });

  it('does not treat a different unverified email claim as a username hint when linking', async () => {
    const overrides = { email: 'different@example.com', email_verified: false };
    await withSocialCallback(async () => {
      const result = await callback(overrides);
      expect(result.headers.get('location')).toBe('/auth/microsoft/confirm');
    });
    expect(await mail.requestMagicLink(email, MAGIC_LINK_INTENT.MICROSOFT)).toEqual({ sent: true });
    const confirm = new URL(messages[0]!.magicLink);
    const verification = new URL(path + '/magic-link/verify');
    verification.searchParams.set('token', confirm.searchParams.get('token')!);
    verification.searchParams.set('callbackURL', confirm.searchParams.get('callbackURL')!);
    const cookie = sessionCookie(await auth.handler(new Request(verification)));
    expect(cookie).toBeTruthy();
    const linked = await withSocialCallback(() => callback(overrides, cookie, 'microsoft', true));
    expect(linked.headers.get('location')).toContain('error');
    expect(counts()).toEqual({ users: 1, links: 0, sessions: 1 });
  });

  it('only accepts direct Microsoft linking with a verified token and an explicit owner session', async () => {
    const cookie = sessionCookie(await withSocialCallback(() => callback({}, '', 'google')));
    const provider = (await auth.$context).socialProviders.find(p => p.id === 'microsoft')!;
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    if (!provider.idToken || !('jwks' in provider.idToken))
      throw new Error('Expected Microsoft JWKS');
    provider.idToken.jwks = async () => publicKey;
    const token = await new SignJWT({ ...claims, sub: 'synthetic' })
      .setIssuedAt()
      .setExpirationTime('5m')
      .setProtectedHeader({ alg: 'RS256', kid: 'local' })
      .sign(privateKey);
    const submit = (route: string, value: string, ownerCookie: string) =>
      withSocialCallback(() =>
        auth.handler(
          new Request(path + route, {
            method: 'POST',
            headers: { origin: base, 'content-type': 'application/json', cookie: ownerCookie },
            body: JSON.stringify({ provider: 'microsoft', idToken: { token: value } }),
          })
        )
      );
    expect((await submit('/link-social', token, '')).ok).toBe(false);
    expect((await submit('/link-social', 'invalid', cookie)).ok).toBe(false);
    expect((await submit('/sign-in/social', token, cookie)).ok).toBe(false);
    expect(counts()).toEqual({ users: 1, links: 1, sessions: 1 });
    expect((await submit('/link-social', token, cookie)).status).toBe(200);
    expect((await submit('/sign-in/social', token, '')).status).toBe(200);
    expect(counts()).toEqual({ users: 1, links: 2, sessions: 2 });
  });

  it('blocks implicit linking by email and unverified account creation', async () => {
    expect(await login({ email_verified: false })).toBeNull();
    expect(await login({ email: undefined, preferred_username: email })).toBeNull();
    await login();
    db.prepare("UPDATE account SET providerId='google'").run();
    expect(await login()).toBeNull();
    expect(counts()).toEqual({ users: 1, links: 1, sessions: 1 });
  });
  it('keeps the canonical key for a callback and refresh even with a newer short key', async () => {
    await login();
    const id = (db.prepare('SELECT id FROM user').get() as { id: string }).id;
    const delayed = await login({}, async () => {
      db.prepare(
        "INSERT INTO account(id,userId,providerId,accountId,createdAt,updatedAt) VALUES ('old',?,'microsoft',?,1,9999999999999)"
      ).run(id, oid);
    });
    expect(delayed).toBe(pair);
    expect((await resolver.resolveByUserId(id, 'microsoft'))?.account.accountId).toBe(pair);
    expect(await login()).toBe(pair);
    expect(counts()).toEqual({ users: 1, links: 2, sessions: 3 });
  });
  it('keeps pre-existing pairs usable with provider proof but refuses a new second pair', async () => {
    expect(await login()).toBe(pair);
    const userId = (db.prepare('SELECT id FROM user').get() as { id: string }).id;
    const otherOid = '00000000-0000-0000-0000-000000000057';
    const otherPair = otherOid + ':' + tid;
    db.prepare(
      "INSERT INTO account(id,userId,providerId,accountId,createdAt,updatedAt) VALUES ('other-pair',?,'microsoft',?,1,1)"
    ).run(userId, otherPair);
    expect(await login({ oid: otherOid })).toBe(otherPair);
    expect(await login()).toBe(pair);
    await expect(resolver.resolveByEmail(email, 'microsoft')).rejects.toThrow(
      MicrosoftSignInRequired
    );

    const thirdOid = '00000000-0000-0000-0000-000000000058';
    const cookie = sessionCookie(await withSocialCallback(() => callback({})));
    expect(cookie).toBeTruthy();
    const linked = await withSocialCallback(() =>
      callback({ oid: thirdOid }, cookie, 'microsoft', true)
    );
    expect(linked.headers.get('location')).toContain('error');
    expect(db.prepare("SELECT accountId FROM account WHERE providerId='microsoft'").all()).toEqual([
      { accountId: pair },
      { accountId: otherPair },
    ]);
    expect(counts()).toEqual({ users: 1, links: 2, sessions: 4 });
  });
  it('lets only one concurrent explicit link create the owner Microsoft row', async () => {
    const google = await withSocialCallback(() => callback({}, '', 'google'));
    const cookie = sessionCookie(google);
    const userId = (db.prepare('SELECT id FROM user').get() as { id: string }).id;
    const otherOid = '00000000-0000-0000-0000-000000000057';
    const otherPair = otherOid + ':' + tid;
    const rowId = 'msl_' + createHash('sha256').update(userId).digest('hex').slice(0, 32);
    expect(rowId).toHaveLength(36);
    const googleRow = db.prepare("SELECT id FROM account WHERE providerId='google'").get();
    const adapter = (await auth.$context).adapter;
    const insert = adapter.create.bind(adapter);
    const paused = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const spy = jest.spyOn(adapter, 'create').mockImplementation(async input => {
      if (input.model === 'account' && input.data.accountId === pair) {
        expect(input.data.id).toBe(rowId);
        paused.resolve();
        await resume.promise;
      }
      return insert(input);
    });
    const first = withSocialCallback(() => callback({}, cookie, 'microsoft', true));
    let second: Response;
    try {
      await Promise.race([
        paused.promise,
        first.then(() => {
          throw new Error('First link did not pause before insert');
        }),
      ]);
      second = await withSocialCallback(() =>
        callback({ oid: otherOid }, cookie, 'microsoft', true)
      );
    } finally {
      resume.resolve();
    }
    expect(second!.headers.get('location')).toBe(base + '/done');
    const rejected = await first;
    spy.mockRestore();
    expect(rejected.headers.get('location')).toBe('/auth/error?error=unable_to_link_account');
    expect(
      db.prepare("SELECT id,accountId FROM account WHERE providerId='microsoft'").all()
    ).toEqual([{ id: rowId, accountId: otherPair }]);
    expect(db.prepare("SELECT id FROM account WHERE providerId='google'").get()).toEqual(googleRow);

    const retry = await withSocialCallback(() => callback({}, cookie, 'microsoft', true));
    expect(retry.headers.get('location')).toContain('error');
    expect(await login({ oid: otherOid })).toBe(otherPair);
    expect(counts()).toEqual({ users: 1, links: 2, sessions: 2 });
  });
  it('uses the verified owner of the exact key when the token email belongs to a reconciled user', async () => {
    await login();
    const other = '00000000-0000-0000-0000-000000000003';
    const another = 'other@example.com';
    expect(await login({ oid: other, email: another })).toBe(other + ':' + tid);
    db.prepare('DELETE FROM account WHERE accountId=?').run(other + ':' + tid);
    expect(await login({ email: another })).toBe(pair);
    expect(db.prepare('SELECT email FROM user ORDER BY email').all()).toEqual([
      { email: email },
      { email: another },
    ]);
    expect(db.prepare('SELECT accountId FROM account').all()).toEqual([{ accountId: pair }]);
    expect(counts()).toEqual({ users: 2, links: 1, sessions: 3 });
  });

  it('blocks the exact and short keys when they have conflicting owners', async () => {
    await login();
    const other = '00000000-0000-0000-0000-000000000003';
    const another = 'other@example.com';
    expect(await login({ oid: other, email: another })).toBe(other + ':' + tid);
    db.prepare('UPDATE account SET accountId=? WHERE accountId=?').run(oid, other + ':' + tid);
    expect(await login()).toBeNull();
    await expect(resolver.resolveByEmail(email, 'microsoft')).rejects.toThrow(
      MicrosoftSignInRequired
    );
    expect(counts()).toEqual({ users: 2, links: 2, sessions: 2 });
  });

  it('rolls back a delayed registration after another callback takes its expired reservation', async () => {
    const adapter = (await auth.$context).internalAdapter;
    const lookup = adapter.findUserByEmail.bind(adapter);
    const paused = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    // Let the first callback finish both ownership checks and pause before
    // Better Auth opens the user + account transaction.
    const spy = jest
      .spyOn(adapter, 'findUserByEmail')
      .mockImplementation(async (address, options) => {
        const result = await lookup(address, options);
        if (address === email && options?.includeAccounts) {
          paused.resolve();
          await resume.promise;
        }
        return result;
      });
    const delayed = withSocialCallback(() => callback({}));
    const winner = { email: 'winner@example.com' };
    try {
      await Promise.race([
        paused.promise,
        delayed.then(() => {
          throw new Error('Registration did not pause');
        }),
      ]);
      expect(
        db
          .prepare("UPDATE verification SET expiresAt = 0 WHERE identifier LIKE 'ms-signin:%'")
          .run().changes
      ).toBe(1);
      expect(await login(winner)).toBe(pair);
    } finally {
      spy.mockRestore();
      resume.resolve();
    }
    const response = await delayed;
    expect(response.headers.get('location')).toContain('microsoft_binding_conflict');
    expect(sessionCookie(response)).toBe('');
    expect(counts()).toEqual({ users: 1, links: 1, sessions: 1 });
    expect(db.prepare('SELECT email FROM user').all()).toEqual([winner]);
    expect(await login(winner)).toBe(pair);
    expect(counts()).toEqual({ users: 1, links: 1, sessions: 2 });
  });

  it.each(['expired', 'replaced'])(
    'aborts the entire signup if the reservation is %s',
    async state => {
      const adapter = (await auth.$context).internalAdapter;
      const insert = adapter.createAccount.bind(adapter);
      jest.spyOn(adapter, 'createAccount').mockImplementationOnce(async account => {
        expect(counts()).toEqual({ users: 1, links: 0, sessions: 0 });
        const update = state === 'expired' ? 'expiresAt = 0' : "value = 'another-callback'";
        db.prepare(`UPDATE verification SET ${update} WHERE identifier LIKE 'ms-signin:%'`).run();
        return insert(account);
      });
      const response = await withSocialCallback(() => callback({}));
      expect(response.headers.get('location')).toContain('microsoft_binding_conflict');
      expect(counts()).toEqual({ users: 0, links: 0, sessions: 0 });
      expect(await login()).toBe(pair);
    }
  );

  it('rolls back the new user if the unique index rejects the binding despite a valid reservation', async () => {
    expect(await login()).toBe(pair);
    db.prepare('UPDATE account SET accountId = ?').run(tid + ':' + tid);
    const adapter = (await auth.$context).internalAdapter;
    const lookup = adapter.findUserByEmail.bind(adapter);
    // Simulate an independent writer committing the pair after the last read.
    const spy = jest
      .spyOn(adapter, 'findUserByEmail')
      .mockImplementation(async (address, options) => {
        const result = await lookup(address, options);
        if (options?.includeAccounts) db.prepare('UPDATE account SET accountId = ?').run(pair);
        return result;
      });
    const response = await withSocialCallback(() => callback({ email: 'late@example.com' }));
    spy.mockRestore();
    expect(response.headers.get('location')).toContain('unable_to_create_user');
    expect(sessionCookie(response)).toBe('');
    expect(counts()).toEqual({ users: 1, links: 1, sessions: 1 });
    expect(await login()).toBe(pair);
    expect(counts()).toEqual({ users: 1, links: 1, sessions: 2 });
  });

  it('stops initialization without modifying existing duplicate bindings', async () => {
    expect(await login()).toBe(pair);
    db.exec('DROP INDEX account_microsoft_subject_uq');
    db.exec(`INSERT INTO account(id,userId,providerId,accountId,createdAt,updatedAt)
             SELECT 'duplicate',userId,providerId,accountId,1,1 FROM account`);
    await expect(store.ensureMicrosoftAccountUniqueness()).rejects.toMatchObject({
      code: 'SQLITE_CONSTRAINT_UNIQUE',
      message: expect.stringContaining('UNIQUE constraint failed: account.accountId'),
    });
    expect(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type='index' AND name=?")
        .get('account_microsoft_subject_uq')
    ).toBeUndefined();
    expect(counts()).toEqual({ users: 1, links: 2, sessions: 1 });
  });

  it('enforces Microsoft uniqueness on insert and update without restricting other providers', async () => {
    await store.ensureMicrosoftAccountUniqueness();
    expect(await login()).toBe(pair);
    const copy = db.prepare(
      'INSERT INTO account(id,userId,providerId,accountId,createdAt,updatedAt) SELECT ?,userId,?,?,1,1 FROM account LIMIT 1'
    );
    expect(() => copy.run('duplicate', 'microsoft', pair)).toThrow(/unique/i);
    copy.run('another', 'google', pair);
    copy.run('other-google', 'google', pair);
    copy.run('short', 'microsoft', oid);
    expect(() =>
      db.prepare("UPDATE account SET accountId = ? WHERE id = 'short'").run(pair)
    ).toThrow(/unique/i);
    expect(counts()).toEqual({ users: 1, links: 4, sessions: 1 });
  });

  it('keeps the first reservation until its callback finishes and permits a retry', async () => {
    expect(
      await login({}, async () => {
        expect(await login({ email: 'another@example.com' })).toBeNull();
      })
    ).toBe(pair);
    expect(await login()).toBe(pair);
    expect(counts()).toEqual({ users: 1, links: 1, sessions: 2 });
  });
  it('isolates overlapping callbacks and resolves a normalized key outside the callback', async () => {
    const another = '00000000-0000-0000-0000-000000000057';
    expect(
      await login({}, async () => {
        expect(await login({ oid: another, email: 'different@example.com' })).toBe(
          another + ':' + tid
        );
      })
    ).toBe(pair);
    expect((await resolver.resolveByEmail(email, 'microsoft'))?.account.accountId).toBe(pair);
    db.prepare('UPDATE account SET accountId=? WHERE accountId=?').run(oid, pair);
    await expect(resolver.resolveByEmail(email, 'microsoft')).rejects.toThrow(
      MicrosoftSignInRequired
    );
    expect(counts()).toEqual({ users: 2, links: 2, sessions: 2 });
  });
});
