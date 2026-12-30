import { expect } from 'chai';

import type { BaseCommand } from '../../src/commands/base.js';

import { IdpFactory, IdpProviderType } from '../../src/idp/factory.js';

describe('IdpFactory Better Auth secret', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  async function errorFor(secret: string): Promise<string | undefined> {
    for (const name of Object.keys(process.env)) {
      if (/^(DB_|IDP_)/.test(name)) delete process.env[name];
    }

    Object.assign(process.env, {
      DB_DATABASE: 'd',
      DB_HOST: '127.0.0.1',
      // Without TLS, this would use up the warning that factory.test.ts expects once.
      DB_MYSQL_SSL: 'true',
      DB_PASSWORD: 'p',
      DB_PORT: '1',
      DB_TYPE: 'mysql',
      DB_USERNAME: 'u',
      IDP_BETTER_AUTH_SECRET: secret,
    });

    const command = {
      error(message: string) {
        throw new Error(message);
      },
      warn() {},
    } as unknown as BaseCommand;

    try {
      const provider = await IdpFactory.createProvider(
        { provider: IdpProviderType.BetterAuth },
        command
      );
      await provider.shutdown();
    } catch (error) {
      return (error as Error).message;
    }
  }

  for (const secret of [
    'pw/1VHJStJeLThUeFtHoRlKSdRHHIYKPMnYMSO+86bA=',
    ' your-super-secret-key-min-32-chars-long ',
    'your-super-secret-key-at-least-32-characters-long',
    '<random-secret-of-at-least-32-characters>',
    'your_secret_key',
  ]) {
    it(`refuses the example value ${secret.trim()}`, async () => {
      expect(await errorFor(secret)).to.include('openssl rand -base64 32');
    });
  }

  it('accepts any other value', async () => {
    expect(await errorFor('x'.repeat(40))).to.equal(undefined);
  });
});
