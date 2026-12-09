import { afterEach, describe, expect, it } from '@jest/globals';
import Database from 'better-sqlite3';
import { getMigrations } from 'better-auth/db/migration';
import { createBetterAuthConfig } from './idp-better-auth-config.js';
import type { BetterAuthConfig } from '../types/index.js';

/**
 * Regression test: `/sign-up/email` is reachable through BetterAuthProxyHandler,
 * so email and password sign-up must stay disabled.
 *
 * Needs better-sqlite3's native binding; skipped when it isn't built.
 */
let sqliteAvailable = false;
try {
  new Database(':memory:').close();
  sqliteAvailable = true;
} catch {
  sqliteAvailable = false;
}
const describeSqlite = sqliteAvailable ? describe : describe.skip;

describeSqlite('idp-owox-better-auth — email sign-up is disabled', () => {
  let db: InstanceType<typeof Database>;

  afterEach(() => {
    db?.close();
  });

  it('rejects sign-up and creates no user', async () => {
    db = new Database(':memory:');
    const config = {
      baseURL: 'http://localhost:3000',
      secret: 'x'.repeat(40),
      magicLinkTtl: 3600,
    } as unknown as BetterAuthConfig;
    const auth = await createBetterAuthConfig(config, {
      adapter: db,
      magicLinkSender: async () => {},
      resetPasswordSender: async () => {},
    });
    const { runMigrations } = await getMigrations(auth.options);
    await runMigrations();

    const res = await auth.api.signUpEmail({
      body: { email: 'new@test.io', password: 'Passw0rd1', name: 'New' },
      asResponse: true,
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: 'EMAIL_PASSWORD_SIGN_UP_DISABLED' });
    expect(db.prepare('SELECT COUNT(*) AS n FROM user').get()).toEqual({ n: 0 });
  });
});
