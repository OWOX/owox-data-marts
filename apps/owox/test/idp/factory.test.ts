import { expect } from 'chai';

import type { BaseCommand } from '../../src/commands/base.js';

import { IdpFactory, IdpProviderType } from '../../src/idp/factory.js';

describe('IdpFactory MySQL TLS warning', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  async function warningsFor(env: Record<string, string>): Promise<string[]> {
    for (const name of Object.keys(process.env)) {
      if (/^(DB_|IDP_)/.test(name)) delete process.env[name];
    }

    Object.assign(process.env, {
      DB_DATABASE: 'd',
      DB_HOST: '127.0.0.1',
      DB_PASSWORD: 'p',
      DB_PORT: '1',
      DB_TYPE: 'mysql',
      DB_USERNAME: 'u',
      IDP_BETTER_AUTH_SECRET: 'x'.repeat(40),
      ...env,
    });

    const warnings: string[] = [];
    const command = {
      error(message: string) {
        throw new Error(message);
      },
      warn(message: string) {
        warnings.push(message);
      },
    } as unknown as BaseCommand;

    const provider = await IdpFactory.createProvider(
      { provider: IdpProviderType.BetterAuth },
      command
    );
    await provider.shutdown();
    return warnings;
  }

  it('names IDP_BETTER_AUTH_MYSQL_SSL when that variable turns TLS off', async () => {
    const warnings = await warningsFor({
      DB_MYSQL_SSL: 'true',
      IDP_BETTER_AUTH_MYSQL_SSL: 'false',
    });

    expect(warnings).to.have.length(1);
    expect(warnings[0]).to.include('set IDP_BETTER_AUTH_MYSQL_SSL.');
  });

  it('does not name DB_MYSQL_SSL for a separate identity host', async () => {
    // The helper warns once per variable, and the previous test used IDP_BETTER_AUTH_MYSQL_SSL.
    const warnings = await warningsFor({ IDP_BETTER_AUTH_MYSQL_HOST: '127.0.0.1' });

    expect(warnings).to.deep.equal([]);
  });

  it('names DB_MYSQL_SSL when only DB_* variables are set', async () => {
    const warnings = await warningsFor({});

    expect(warnings).to.have.length(1);
    expect(warnings[0]).to.include('set DB_MYSQL_SSL.');
  });
});
