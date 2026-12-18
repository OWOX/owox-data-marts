import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import Database from 'better-sqlite3';
import { getMigrations } from 'better-auth/db/migration';
import { SqliteDatabaseStore } from '../store/sqlite-database-store.js';
import { UserAccountResolver } from '../services/core/user-account-resolver.js';
import { BetterAuthSessionService } from '../services/auth/better-auth-session-service.js';
import type { PlatformAuthFlowClient } from '../services/auth/platform-auth-flow-client.js';
import { createBetterAuthConfig } from '../config/idp-better-auth-config.js';
import { MicrosoftProvider } from './microsoft-provider.js';
import { withSocialCallback } from './microsoft-account.js';

const base = 'http://localhost:3000';
const path = base + '/auth/better-auth';
const oid = '00000000-0000-0000-0000-000000000001';
const tid = '10000000-0000-0000-0000-000000000002';
const email = 'fixture@example.com';
const config = { clientId: 'fixture', clientSecret: 'fixture' };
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
  let auth: Awaited<ReturnType<typeof createBetterAuthConfig>>;
  let store: SqliteDatabaseStore;
  let db: InstanceType<typeof Database>;
  let resolver: UserAccountResolver;
  let sessions: BetterAuthSessionService;
  beforeEach(async () => {
    store = new SqliteDatabaseStore(':memory:');
    db = (await store.getAdapter()) as InstanceType<typeof Database>;
    auth = await createBetterAuthConfig(
      {
        baseURL: base,
        secret: 'x'.repeat(40),
        database: { type: 'sqlite', filename: ':memory:' },
        socialProviders: { microsoft: config },
      },
      { adapter: db }
    );
    await (await getMigrations(auth.options)).runMigrations();
    const provider = (await auth.$context).socialProviders.find(p => p.id === 'microsoft')!;
    // Stub only the exchange with Microsoft. No network or real credentials.
    provider.validateAuthorizationCode = async ({ code }) => ({
      idToken: profile(JSON.parse(code)),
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
  async function login(overrides: Record<string, unknown> = {}, after?: () => Promise<void>) {
    return withSocialCallback(async () => {
      const start = await auth.handler(
        new Request(path + '/sign-in/social', {
          method: 'POST',
          headers: { origin: base, 'content-type': 'application/json' },
          body: JSON.stringify({
            provider: 'microsoft',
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
      const target = new URL(path + '/callback/microsoft');
      target.searchParams.set('state', state);
      target.searchParams.set('code', JSON.stringify({ ...claims, ...overrides }));
      const result = await auth.handler(new Request(target, { headers: { cookie: cookies } }));
      const session = result.headers
        .getSetCookie()
        .find(c => c.startsWith('better-auth.session_token='));
      if (!session) {
        expect(result.headers.get('location')).toContain('error');
        return null;
      }
      if (after) await after();
      const sessionToken = decodeURIComponent(
        session.split(';')[0]!.slice('better-auth.session_token='.length)
      );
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
  it('blocks implicit linking by email and unverified account creation', async () => {
    expect(await login({ email_verified: false })).toBeNull();
    expect(await login({ email: undefined, preferred_username: email })).toBeNull();
    await login();
    db.prepare("UPDATE account SET providerId='google'").run();
    expect(await login()).toBeNull();
    expect(counts()).toEqual({ users: 1, links: 1, sessions: 1 });
  });
  it('does not let the newest row select the subject and rejects ambiguous refresh', async () => {
    await login();
    const id = (db.prepare('SELECT id FROM user').get() as { id: string }).id;
    const delayed = await login({}, async () => {
      db.prepare(
        "INSERT INTO account(id,userId,providerId,accountId,createdAt,updatedAt) VALUES ('old',?,'microsoft',?,1,9999999999999)"
      ).run(id, oid);
    });
    expect(delayed).toBe(pair);
    expect(await resolver.resolveByUserId(id, 'microsoft')).toBeNull();
    expect(await login()).toBe(pair);
    expect(counts()).toEqual({ users: 1, links: 2, sessions: 3 });
  });
  it('blocks keys with conflicting owners and conflicting email addresses', async () => {
    await login();
    const other = '00000000-0000-0000-0000-000000000003';
    const another = 'other@example.com';
    expect(await login({ oid: other, email: another })).toBe(other + ':' + tid);
    expect(await login({ email: another })).toBeNull();
    db.prepare('UPDATE account SET accountId=? WHERE accountId=?').run(oid, other + ':' + tid);
    expect(await login()).toBeNull();
    expect(counts()).toEqual({ users: 2, links: 2, sessions: 2 });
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
    expect(await resolver.resolveByEmail(email, 'microsoft')).toBeNull();
    expect(counts()).toEqual({ users: 2, links: 2, sessions: 2 });
  });
});
