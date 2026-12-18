import { afterEach, describe, expect, it, jest } from '@jest/globals';
import Database from 'better-sqlite3';
import { getMigrations } from 'better-auth/db/migration';
import { generateKeyPair, SignJWT } from 'jose';
import { withSocialCallback } from '../social/microsoft-account.js';
import type { BetterAuthConfig } from '../types/index.js';
import { createBetterAuthConfig } from './idp-better-auth-config.js';

const base = 'http://localhost:3000';
const tenantId = '10000000-0000-4000-8000-000000000002';
const otherTenantId = '20000000-0000-4000-8000-000000000003';
const authority = 'https://login.microsoftonline.com';

let sqliteAvailable = false;
try {
  new Database(':memory:').close();
  sqliteAvailable = true;
} catch {
  /* Native binding is absent in some dependency-only CI jobs. */
}
const describeSqlite = sqliteAvailable ? describe : describe.skip;

describeSqlite('Microsoft domain discovery isolation', () => {
  let db: InstanceType<typeof Database>;

  afterEach(() => {
    jest.restoreAllMocks();
    db?.close();
  });

  it('keeps other auth usable, recovers on the same instance and rejects another tenant', async () => {
    const discovery = jest
      .spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new Error('Synthetic discovery outage'))
      .mockResolvedValue(Response.json({ issuer: `${authority}/${tenantId}/v2.0` }));
    db = new Database(':memory:');
    const config: BetterAuthConfig = {
      baseURL: base,
      secret: 'x'.repeat(40),
      database: { type: 'sqlite', filename: ':memory:' },
      socialProviders: {
        google: { clientId: 'google-client', clientSecret: 'google-secret' },
        microsoft: {
          clientId: 'microsoft-client',
          clientSecret: 'microsoft-secret',
          tenantId: 'contoso.onmicrosoft.com',
        },
      },
    };
    const magicLinkSender = jest.fn(async () => {});
    const auth = await createBetterAuthConfig(config, {
      adapter: db,
      magicLinkSender,
    });
    await (await getMigrations(auth.options)).runMigrations();
    const ctx = await auth.$context;
    const microsoft = ctx.socialProviders.find(provider => provider.id === 'microsoft');
    if (!microsoft?.idToken || !('jwks' in microsoft.idToken)) {
      throw new Error('Expected Microsoft JWKS');
    }
    expect(ctx.socialProviders.map(provider => provider.id)).toEqual(['google', 'microsoft']);
    expect(microsoft.idToken.issuer).toBe(`${authority}/contoso.onmicrosoft.com/v2.0`);
    expect(discovery).not.toHaveBeenCalled();

    const passwordUser = await ctx.internalAdapter.createUser({
      email: 'password@example.com',
      name: 'Password User',
      emailVerified: true,
    });
    await ctx.internalAdapter.linkAccount({
      userId: passwordUser.id,
      providerId: 'credential',
      accountId: passwordUser.id,
      password: await ctx.password.hash('Passw0rd1'),
    });
    const passwordResponse = await auth.api.signInEmail({
      body: { email: 'password@example.com', password: 'Passw0rd1' },
      asResponse: true,
    });
    expect(passwordResponse.status).toBe(200);
    const magicLinkResponse = await auth.handler(
      new Request(`${base}/auth/better-auth/sign-in/magic-link`, {
        method: 'POST',
        headers: { origin: base, 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'magic-link@example.com' }),
      })
    );
    expect(magicLinkResponse.status).toBe(200);
    expect(magicLinkSender).toHaveBeenCalledTimes(1);
    expect(discovery).not.toHaveBeenCalled();

    const { publicKey, privateKey } = await generateKeyPair('RS256');
    microsoft.idToken.jwks = async () => publicKey;
    const sign = (tid: string) =>
      new SignJWT({
        oid: '00000000-0000-4000-8000-000000000001',
        tid,
        aud: 'microsoft-client',
        iss: `${authority}/${tid}/v2.0`,
        sub: 'synthetic',
        email: 'microsoft@example.com',
        name: 'Microsoft User',
        email_verified: true,
      })
        .setIssuedAt()
        .setExpirationTime('5m')
        .setProtectedHeader({ alg: 'RS256', kid: 'local' })
        .sign(privateKey);
    const submit = (token: string) =>
      withSocialCallback(() =>
        auth.handler(
          new Request(`${base}/auth/better-auth/sign-in/social`, {
            method: 'POST',
            headers: { origin: base, 'content-type': 'application/json' },
            body: JSON.stringify({
              provider: 'microsoft',
              idToken: { token },
              requestSignUp: true,
            }),
          })
        )
      );

    const token = await sign(tenantId);
    const unavailable = await submit(token);
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toMatchObject({ code: 'microsoft_tenant_unavailable' });

    expect((await submit(token)).status).toBe(200);
    expect(microsoft.idToken.issuer).toBe(`${authority}/${tenantId}/v2.0`);
    expect((await submit(await sign(otherTenantId))).status).toBe(401);
    expect(discovery).toHaveBeenCalledTimes(2);
  });
});
